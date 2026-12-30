"""One directory for customers, suppliers, forwarders and other counterparties."""
from uuid import uuid4

from flask import abort, jsonify, request

from . import bank, payees
from .accounts import Invalid
from .operations import authorize, create_once, record, responsible
from .permissions import actions, identifier

PROFILE = ("kind", "code", "name", "short_name", "contact", "owner", "categories", "key")


def find(db, person, target, *, lock=False):
    row = db.execute(f"""
        SELECT p.id,p.kind,p.code,p.name,p.short_name,p.contact,p.owner_id,u.display_name AS owner,
               p.disabled_at IS NOT NULL AS disabled,p.revision,
               permits(%(actor)s,'license.download',p.owner_id,p.id) AS license_files,
               permits(%(actor)s,'bank_file.download',p.owner_id,p.id)
                   AND permits(%(actor)s,'bank.read',p.owner_id,p.id) AS bank_files,
               permits(%(actor)s,'party.edit',p.owner_id,p.id) AS edit,
               permits(%(actor)s,'party.disable',p.owner_id,p.id) AS disable,
               permits(%(actor)s,'bank.manage',p.owner_id,p.id) AS manage,
               permits(%(actor)s,'bank.read',p.owner_id,p.id) AS reveal,
               permits(%(actor)s,'payee.select',p.owner_id,p.id) AS selectable
        FROM party p JOIN app_user u ON u.id=p.owner_id
        WHERE p.id=%(id)s AND {payees.READABLE}
    """ + (" FOR UPDATE OF p" if lock else ""), {"actor": person["id"], "id": target}).fetchone()
    if not row:
        abort(403)
    return row


def categories(db, target):
    return db.execute("""
        SELECT c.id,c.name,c.disabled_at IS NOT NULL AS disabled
        FROM supplier_category s JOIN supply_category c ON c.id=s.category_id
        WHERE party_id=%s ORDER BY c.name
    """, (target,)).fetchall()


def profile(db, person, data, prior=None):
    kind = data["kind"]
    if kind not in payees.KINDS or prior and kind != prior["kind"]:
        abort(400)
    owner = identifier(data["owner"])
    if prior is None or owner != prior["owner_id"]:
        if prior is not None and person["role"] != "owner":
            abort(403)
        responsible(db, person, data["owner"])
    values = {k: data[k].strip() for k in ("code", "name", "short_name", "contact")}
    if not values["name"] or prior and not values["code"]:
        raise Invalid("请填写单位名称和编码")
    links = [identifier(i) for i in data["categories"]]
    if links and (kind != "supplier" or len(links) != len(set(links))):
        abort(400)
    return {**values, "kind": kind, "owner": str(owner), "categories": sorted(map(str, links))}


def link_categories(db, target, selected):
    # Retain retired associations for historical reference, even on a later edit.
    db.execute("""
        DELETE FROM supplier_category s USING supply_category c
        WHERE s.party_id=%s AND c.id=s.category_id AND c.disabled_at IS NULL
          AND NOT (s.category_id=ANY(%s::uuid[]))
    """, (target, selected))
    if selected:
        active = db.execute("""
            SELECT id FROM supply_category WHERE id=ANY(%s::uuid[]) AND disabled_at IS NULL FOR SHARE
        """, (selected,)).fetchall()
        if len(active) != len(selected):
            abort(409, "供货类别已变更，请重新核对")
        db.execute("""
            INSERT INTO supplier_category(party_id,category_id)
            SELECT %s,unnest(%s::uuid[]) ON CONFLICT DO NOTHING
        """, (target, selected))


def register(app, signed_in, fields):
    @app.post("/api/parties/search")
    @signed_in(business=True, read_only=True)
    def directory_search(db, key, person):
        return payees.search(db, person, fields("query", "kind", "status", "cursor"), payees=False)

    @app.post("/api/payees/search")
    @signed_in(business=True, read_only=True)
    def payee_search(db, key, person):
        return payees.search(db, person, fields("query", "scene", "purchase", "cursor"), payees=True)

    @app.get("/api/payees/<uuid:target>/accounts")
    @signed_in(business=True)
    def payee_accounts(db, key, person, target):
        row = find(db, person, target)
        if row["disabled"] or not row["selectable"]:
            abort(403)
        return jsonify(rows=bank.summaries(db, target, active_only=True))

    @app.get("/api/parties/<uuid:target>")
    @signed_in(business=True)
    def party_details(db, key, person, target):
        row = find(db, person, target)
        row["categories"] = categories(db, target)
        if row["manage"] or row["reveal"] or row["selectable"]:
            row["accounts"] = bank.summaries(db, target)
        return jsonify(row)

    @app.post("/api/customers")
    @app.post("/api/parties")
    @signed_in(business=True)
    def new_party(db, key, person):
        if request.path == "/api/customers":
            # Preserve the F2.2 customer contract and its idempotency keys.
            data = fields("code", "name", "contact", "owner", "key")
            payload = {**data, "kind": "customer", "short_name": "", "categories": []}
        else:
            data = payload = fields(*PROFILE)
        operation = "customer.create" if payload["kind"] == "customer" else "party.create"
        authorize(db, person, operation)
        values = profile(db, person, payload)

        def create():
            if not values["code"]:
                values["code"] = "WL-" + uuid4().hex[:12].upper()
            target = db.execute("""
                INSERT INTO party(kind,code,name,short_name,contact,owner_id,created_by)
                VALUES(%(kind)s,%(code)s,%(name)s,nullif(%(short_name)s,''),nullif(%(contact)s,''),
                       %(owner)s,%(actor)s) RETURNING id
            """, {**values, "actor": person["id"]}).fetchone()["id"]
            if values["categories"]:
                link_categories(db, target, values["categories"])
            record(db, person, operation, target, None, values)
            return target

        return jsonify(id=create_once(db, person, operation, data, create)), 201

    @app.post("/api/parties/<uuid:target>/<any(edit,disable):action>")
    @signed_in(business=True)
    def change_party(db, key, person, target, action):
        row = find(db, person, target, lock=True)
        if not row[action]:
            abort(403)
        data = fields(*PROFILE, "revision") if action == "edit" else fields("key", "revision")
        operation = "party." + action

        def change():
            if row["disabled"] or row["revision"] != data["revision"]:
                abort(409, "档案已变更，请重新打开后核对")
            before = {"revision": row["revision"]}
            after = {"revision": row["revision"] + 1}
            if action == "disable":
                db.execute("UPDATE party SET disabled_at=now(),revision=revision+1 WHERE id=%s", (target,))
                after["disabled"] = True
            else:
                after.update(profile(db, person, data, row))
                before.update({k: row[k] for k in ("kind", "code", "name", "short_name", "contact")})
                before.update(owner=str(row["owner_id"]),
                              categories=sorted(str(c["id"]) for c in categories(db, target) if not c["disabled"]))
                db.execute("""
                    UPDATE party SET code=%(code)s,name=%(name)s,short_name=nullif(%(short_name)s,''),
                        contact=nullif(%(contact)s,''),owner_id=%(owner)s,revision=revision+1 WHERE id=%(target)s
                """, {**after, "target": target})
                if row["kind"] == "supplier":
                    link_categories(db, target, after["categories"])
            record(db, person, operation, target, before, after)
            return target

        return jsonify(id=create_once(db, person, operation, {**data, "id": str(target)}, change))

    @app.get("/api/categories")
    @signed_in(business=True)
    def list_categories(db, key, person):
        rights = actions(db, person)
        if not {"category.manage", "party.create", "party.edit"}.intersection(rights):
            abort(403)
        return jsonify(rows=db.execute("""
            SELECT id,name,disabled_at IS NOT NULL AS disabled FROM supply_category
            WHERE disabled_at IS NULL OR %s ORDER BY disabled_at NULLS FIRST,name
        """, ("category.manage" in rights,)).fetchall())

    @app.post("/api/categories")
    @signed_in(business=True)
    def new_category(db, key, person):
        authorize(db, person, "category.manage")
        data = fields("name", "key")
        name = data["name"].strip()
        if not name:
            raise Invalid("请填写供货类别名称")

        def create():
            target = db.execute("INSERT INTO supply_category(name,created_by) VALUES(%s,%s) RETURNING id",
                                (name, person["id"])).fetchone()["id"]
            record(db, person, "category.create", target, None, {"name": name})
            return target

        return jsonify(id=create_once(db, person, "category.create", data, create)), 201

    @app.post("/api/categories/<uuid:target>/disable")
    @signed_in(business=True)
    def disable_category(db, key, person, target):
        authorize(db, person, "category.manage")
        data = fields("key")

        def disable():
            row = db.execute("""
                UPDATE supply_category SET disabled_at=now() WHERE id=%s AND disabled_at IS NULL RETURNING name
            """, (target,)).fetchone()
            if not row:
                abort(409, "类别已停用")
            record(db, person, "category.disable", target, {"name": row["name"]}, {"disabled": True})
            return target

        return jsonify(id=create_once(db, person, "category.disable", {**data, "id": str(target)}, disable))

    @app.post("/api/parties/<uuid:target>/accounts", defaults={"account": None, "action": "add"})
    @app.post("/api/parties/<uuid:target>/accounts/<uuid:account>/<any(default,disable,replace):action>")
    @signed_in(business=True)
    def change_bank(db, key, person, target, account, action):
        return bank.change(db, person, find(db, person, target, lock=True), account, action, fields)

    @app.post("/api/parties/<uuid:target>/accounts/<uuid:account>/reveal")
    @signed_in(business=True, read_only=True)
    def reveal_bank(db, key, person, target, account):
        fields()
        return bank.reveal(db, person, find(db, person, target), account)
