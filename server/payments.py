"""Payment application API. An idempotency receipt is never an authorization."""
from flask import abort, jsonify, request

from . import payment_flow as flow
from . import payment_form as form
from . import payment_query as query
from . import payment_risk as risk
from .operations import authorize, create_once, record

CHECK = ("opinion", "preview", "confirmed", "supplement")
COMMANDS = {"edit": form.FORM, "delete": (), "submit": CHECK, "approve": (*CHECK, "files"),
            "withdraw": ("opinion",), "reject": ("opinion", "files"), "void": ("confirm", "reason"),
            "close": ("preview", "reason", *form.ACCOUNT)}


def register(app, signed_in, fields):
    @app.post("/api/payment-requests/search")
    @app.post("/api/workbench/payment-requests")
    @app.get("/api/sales/<uuid:sale>/payment-requests")
    @app.get("/api/purchases/<uuid:purchase>/payment-requests")
    @signed_in(business=True, read_only=True)
    def list_payments(db, key, person, sale=None, purchase=None):
        params = fields("query", "status") if request.method == "POST" else {}
        return query.search(db, person, sale=sale, purchase=purchase,
                            inbox=request.path == "/api/workbench/payment-requests", **params)

    @app.get("/api/payment-requests/<uuid:target>")
    @signed_in(business=True)
    def get_payment(db, key, person, target):
        return jsonify(flow.details(db, person, query.find(db, person, target)))

    @app.post("/api/payment-requests/<uuid:target>/reveal")
    @signed_in(business=True, read_only=True)
    def reveal_payment(db, key, person, target):
        fields()
        row = query.find(db, person, target)
        if not query.can_reveal(row):
            abort(403)
        number = form.number(db, row)
        record(db, person, "payment.reveal", target, None, {"account": row["account"]["id"]})
        return jsonify(number=number)

    @app.post("/api/payment-requests")
    @signed_in(business=True)
    def new_payment(db, key, person):
        authorize(db, person, "payment.create")
        data = fields("key", *form.FORM)
        values = form.form(db, person, data, form.lines(data["items"]))

        def create():
            return form.save(db, person, data, values)

        target = create_once(db, person, "payment.create", data, create, secret=form.secret(data))
        return jsonify(id=target), 201

    @app.post("/api/payment-requests/<uuid:target>/<action>")
    @signed_in(business=True)
    def change_payment(db, key, person, target, action):
        if action not in COMMANDS:
            abort(404)
        data = fields("revision", "key", *COMMANDS[action])
        items = form.lines(data["items"]) if action == "edit" else []
        row = risk.lock(db, person, target, items)
        if "payment."+query.ACTIONS[action] not in row["rights"]:
            abort(403)
        if action in ("approve", "submit") and row["has_files"] and "payment.download" not in row["rights"]:
            abort(403)
        if data.get("files") and not query.visible(row)["review_files"]:
            abort(403)

        def save():
            if row["revision"] != data["revision"]:
                abort(409, "申请已变更，请重新打开核对")
            operations = query.operations(row)
            if action not in operations:
                abort(409, "当前状态不能执行此操作，请重新打开核对")
            if operations[action]:
                abort(409, operations[action])
            if action == "edit":
                return form.save(db, person, data, form.form(db, person, data, items), row)
            if action == "close":
                return flow.close(db, person, row, data)
            if action in ("delete", "void"):
                flow.retire(db, person, row, action, data)
            else:
                flow.approval(db, person, row, action, data)
            return target

        result = create_once(db, person, "payment."+action, dict(data, id=str(target)), save, secret=form.secret(data))
        return jsonify(id=result)
