"""Directory and payment lookups share the same party visibility boundary."""
from flask import abort, jsonify

from .operations import authorize
from .permissions import actions, identifier

KINDS = ("customer", "supplier", "forwarder", "other")
READABLE = """permits(%(actor)s,CASE WHEN p.kind='customer' THEN 'customer.read' ELSE 'party.read' END,
                      p.owner_id,p.id)"""
SELECTABLE = READABLE + " AND p.disabled_at IS NULL AND permits(%(actor)s,'payee.select',p.owner_id,p.id)"


def supplier(db, actor, purchase):
    row = db.execute(f"""
        SELECT p.id FROM purchase_contract c JOIN document d ON d.id=c.id
        JOIN party p ON p.id=c.supplier_id
        WHERE d.id=%(id)s AND d.status<>'void' AND permits(%(actor)s,'purchase.reference',NULL,c.id)
          AND {SELECTABLE}
    """, {"id": identifier(purchase), "actor": actor}).fetchone()
    if not row:
        abort(403)
    return row["id"]


def search(db, person, data, *, payees):
    actor = person["id"]
    params = {"actor": actor, "query": data["query"].strip(),
              "cursor": identifier(data["cursor"]) if data["cursor"] else None}
    if payees:
        authorize(db, person, "payee.select")
        scenes = {"": "", "goods": "supplier", "freight": "forwarder"}
        if data["scene"] not in scenes:
            abort(400)
        params.update(preferred=scenes[data["scene"]],
                      supplier=supplier(db, actor, data["purchase"]) if data["purchase"] else None)
        condition = SELECTABLE
        # Rank the five most recent *visible* parties once, before keyword filtering.
        recent = """
            LEFT JOIN (
                SELECT r.payee_id,row_number() OVER (ORDER BY r.used_at DESC,r.payee_id) AS position
                FROM v_recent_payee r JOIN visible v ON v.id=r.payee_id
                WHERE r.user_id=%(actor)s ORDER BY r.used_at DESC,r.payee_id LIMIT 5
            ) r ON r.payee_id=v.id
        """
        priority = """CASE WHEN v.id=%(supplier)s THEN 0 WHEN r.position IS NOT NULL THEN r.position
                           WHEN v.kind=%(preferred)s THEN 6 ELSE 7 END"""
        columns = "CASE WHEN priority=0 THEN 'purchase' WHEN priority<=5 THEN 'recent' " \
                  "WHEN priority=6 THEN 'recommended' ELSE '' END AS source"
        extra = ""
    else:
        if not {"customer.read", "party.read"}.intersection(actions(db, person)):
            abort(403)
        if data["kind"] not in ("", *KINDS) or data["status"] not in ("active", "disabled", ""):
            abort(400)
        params.update(kind=data["kind"], status=data["status"])
        condition = READABLE + """ AND (%(kind)s='' OR p.kind=%(kind)s)
            AND (%(status)s='' OR (p.disabled_at IS NULL)=(%(status)s='active'))"""
        recent = ""
        priority = "0"
        columns = "v.owner,v.contact,v.disabled"
        extra = ",v.contact,v.owner"

    # Cursor is only a visible ID. Recompute its sort key in this authorized result,
    # never accept a client's rank, count, actor, or choice of bank account.
    rows = db.execute(f"""
        WITH visible AS MATERIALIZED (
            SELECT p.id,p.name,p.code,p.short_name,p.kind,p.contact,u.display_name AS owner,
                   p.disabled_at IS NOT NULL AS disabled
            FROM party p JOIN app_user u ON u.id=p.owner_id WHERE {condition}
        ), ranked AS (
            SELECT v.*,tags.categories,{priority} AS priority
            FROM visible v {recent}
            CROSS JOIN LATERAL (
                SELECT coalesce(array_agg(c.name::text ORDER BY c.name),'{{}}') AS categories
                FROM supplier_category s JOIN supply_category c ON c.id=s.category_id
                WHERE s.party_id=v.id AND c.disabled_at IS NULL
            ) tags
            WHERE strpos(lower(concat_ws(' ',v.code,v.name,v.short_name,array_to_string(tags.categories,' '){extra})),
                         lower(%(query)s))>0
        ), matches AS MATERIALIZED (
            SELECT *,count(*) OVER () AS total,lower(name) AS sort_name FROM ranked
        )
        SELECT id,name,code,short_name,kind,categories,total,{columns}
        FROM matches v
        WHERE %(cursor)s::uuid IS NULL OR (priority,sort_name,id)>
            (SELECT priority,sort_name,id FROM matches WHERE id=%(cursor)s)
        ORDER BY priority,sort_name,id LIMIT 21
    """, params).fetchall()
    if not rows and params["cursor"]:
        abort(409, "候选已变更，请重新查询")
    total = rows[0]["total"] if rows else 0
    for row in rows:
        del row["total"]
    return jsonify(rows=rows[:20], count=total, next=rows[19]["id"] if len(rows) > 20 else None)
