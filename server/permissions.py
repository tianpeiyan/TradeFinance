"""Grant management is owner-only. Always resolve access against the current session."""
from uuid import UUID

from flask import abort, jsonify, request


def identifier(value):
    if not isinstance(value, str):
        abort(400)
    try:
        return UUID(value)
    except ValueError:
        abort(400)


def actions(db, person):
    return [row["action_key"] for row in db.execute("""
        SELECT action_key FROM effective_permission WHERE user_id=%s AND scope<>'deny' ORDER BY action_key
    """, (person["id"],))]


def register(app, signed_in):
    @app.get("/api/permissions")
    @signed_in(manager=True)
    def settings(db, key, person):
        return jsonify(
            revision=db.execute("SELECT revision FROM permission_version").fetchone()["revision"],
            roles=db.execute("""
                SELECT id,name,code FROM app_role
                WHERE code IN ('finance','purchase','sales') AND disabled_at IS NULL ORDER BY code
            """).fetchall(),
            people=db.execute("""
                SELECT id,login,display_name,role,disabled_at FROM account_directory
                WHERE role<>'owner' ORDER BY login
            """).fetchall(),
            actions=db.execute("SELECT * FROM permission_action").fetchall(),
            rules=db.execute("SELECT * FROM permission_rule JOIN permission_action USING(action_key)").fetchall(),
        )

    @app.get("/api/permissions/objects/<kind>")
    @signed_in(manager=True)
    def objects(db, key, person, kind):
        if kind in ("customer", "partner", "party"):
            rows = db.execute("""
                SELECT p.id,p.code||' · '||p.name AS label,u.display_name AS owner
                FROM party p JOIN app_user u ON u.id=p.owner_id
                WHERE p.disabled_at IS NULL AND (%s='party' OR (%s='customer')=(p.kind='customer'))
                ORDER BY p.code
            """, (kind, kind))
        elif kind == "payment":
            rows = db.execute("""
                SELECT d.id,d.number AS label,p.payee_name AS owner
                FROM payment_request p JOIN document d ON p.id=d.id
                WHERE d.status<>'void' ORDER BY d.biz_date DESC,d.number
            """)
        elif kind == "purchase":
            rows = db.execute("""
                SELECT d.id,d.number AS label,p.supplier_name AS owner
                FROM purchase_contract p JOIN document d ON p.id=d.id
                WHERE d.status<>'void' ORDER BY d.biz_date DESC,d.number
            """)
        elif kind == "sale":
            rows = db.execute("""
                SELECT d.id,d.number||' · '||s.customer_name AS label,u.display_name AS owner
                FROM sales_order s JOIN document d ON s.id=d.id JOIN app_user u ON u.id=s.owner_id
                WHERE d.status<>'void' ORDER BY d.biz_date DESC,d.number
            """)
        else:
            abort(404)
        return jsonify(rows.fetchall())

    @app.post("/api/permissions")
    @signed_in(manager=True)
    def save_rule(db, key, person):
        data = request.get_json()
        if not isinstance(data, dict) or data.keys() != {"revision", "kind", "target", "action", "scope", "objects"}:
            abort(400)
        if (type(data["revision"]) is not int or not 0 < data["revision"] < 2**31
                or not isinstance(data["objects"], list)
                or any(not isinstance(data[k], str) or "\0" in data[k] for k in ("kind", "action", "scope"))):
            abort(400)
        db.execute("SELECT save_permission(%s,%s,%s,%s,%s,%s,%s::uuid[])", (
            key, data["revision"], data["kind"], identifier(data["target"]), data["action"],
            data["scope"], [identifier(item) for item in data["objects"]]))
        return jsonify(ok=True)

    @app.get("/api/permissions/history")
    @signed_in(manager=True)
    def changes(db, key, person):
        return jsonify(db.execute("""
            SELECT a.action,a.actor_id,u.display_name AS actor,u.login,a.occurred_at,a.reason,
                   a.entity_id,a.entity_type,a.before_state,a.after_state,
                   coalesce(r.name,p.display_name||' · '||p.login) AS target
            FROM audit_event a JOIN app_user u ON u.id=a.actor_id
            LEFT JOIN app_role r ON a.entity_type='permission_role' AND a.entity_id=r.id
            LEFT JOIN app_user p ON a.entity_type='permission_person' AND a.entity_id=p.id
            WHERE a.entity_type IN ('permission_role','permission_person') AND starts_with(a.action,'permission.')
            ORDER BY a.occurred_at DESC,a.id
        """).fetchall())
