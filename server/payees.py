"""Directory and payment lookups share the same party visibility boundary."""
import json

from flask import abort, jsonify

from .accounts import digest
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


def page_cursor(actor, data, row):
    # A change detector only. The query still applies current permissions on every page.
    filters = {key: value for key, value in data.items() if key != "cursor"}
    marker = [str(actor), filters, row["position"], row["priority"], row["sort_name"], str(row["id"])]
    return f"{row['id']}.{digest(json.dumps(marker, sort_keys=True)).hex()}"


def search(db, person, data, *, payees):
    actor = person["id"]
    cursor = data["cursor"]
    params = {"actor": actor, "query": data["query"].strip(),
              "cursor": identifier(cursor.partition(".")[0]) if cursor else None}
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

    # Include the previous page's last row in the same statement as the next page.
    # A second query could observe a different order.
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
            SELECT *,count(*) OVER () AS total,lower(name) AS sort_name,
                   row_number() OVER (ORDER BY priority,lower(name),id) AS position
            FROM ranked
        )
        SELECT id,name,code,short_name,kind,categories,total,position,priority,sort_name,{columns}
        FROM matches v
        WHERE %(cursor)s::uuid IS NULL OR position >= (SELECT position FROM matches WHERE id=%(cursor)s)
        ORDER BY position LIMIT 22
    """, params).fetchall()
    if cursor:
        if len(rows) < 2 or page_cursor(actor, data, rows[0]) != cursor:
            abort(409, "候选已变更，请重新查询")
        rows.pop(0)
    total = rows[0]["total"] if rows else 0
    next_cursor = page_cursor(actor, data, rows[19]) if len(rows) > 20 else None
    rows = rows[:20]
    for row in rows:
        del row["total"], row["position"], row["priority"], row["sort_name"]
    return jsonify(rows=rows, count=total, next=next_cursor)
