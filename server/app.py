"""Same-origin API. The browser supplies neither actor IDs nor permissions."""
import os
import re
from functools import wraps
from pathlib import Path
from urllib.parse import urlsplit

import psycopg
from flask import Flask, abort, jsonify, request, send_from_directory
from werkzeug.exceptions import HTTPException

from . import (
    accounts,
    attachments,
    parties,
    payments,
    permissions,
    purchases,
    storage,
    trade,
)

BUILD = Path(__file__).resolve().parents[1] / "dist"


def fields(*names):
    data = request.get_json()
    if not isinstance(data, dict) or data.keys() != set(names):
        abort(400)
    for key, value in data.items():
        if key == "revision":
            if type(value) is not int or not 0 < value < 2**31:
                abort(400)
        elif key in ("categories", "items", "files"):
            if not isinstance(value, list):
                abort(400)
        elif key in ("is_default", "invoice_required", "confirmed"):
            if type(value) is not bool:
                abort(400)
        else:
            long_number = (key in ("query", "confirm") and request.endpoint in ("list_payments", "change_payment")
                           or key in ("number", "confirm") and request.endpoint in ("new_purchase", "change_purchase")
                           or key == "query" and (request.endpoint == "list_purchases"
                                                 or request.path == "/api/workbench/search"))
            limit = 160 if long_number else 128
            if not isinstance(value, str) or len(value) > limit or "\0" in value:
                abort(400)
    return data


def application():
    with accounts.connection(verify=True):
        pass
    origin = os.environ.get("TF_ORIGIN", "")
    try:
        parsed = urlsplit(origin)
        port = parsed.port  # urlsplit defers numeric and range checks until access.
    except ValueError:
        raise accounts.manage.Refused("TF_ORIGIN 地址或端口无效") from None
    if port == 0 or parsed.netloc.endswith(":"):
        raise accounts.manage.Refused("TF_ORIGIN 端口须为 1 至 65535 的整数")
    local = parsed.hostname == "127.0.0.1" and os.getenv("TF_DB_ENV") == "staging"
    secure = parsed.scheme == "https"
    if not (parsed.hostname and not parsed.username and not parsed.password
            and origin == f"{parsed.scheme}://{parsed.netloc}" and "@" not in origin
            and (secure or (local and parsed.scheme == "http"))):
        raise accounts.manage.Refused("需要有效的 TF_ORIGIN，正式环境必须使用 HTTPS")
    index = BUILD / "index.html"
    if not index.is_file() or '<meta name="application-name" content="TradeFinance">' not in index.read_text("utf-8"):
        raise accounts.manage.Refused("请先运行 npm run build")
    cookie = "__Host-tf_session" if secure else "tf_session"
    app = Flask(__name__, static_folder=None)
    app.config.update(MAX_CONTENT_LENGTH=8192, FILE_LIMIT=storage.size_limit(), TRUSTED_HOSTS=[parsed.hostname])

    @app.before_request
    def require_origin():
        if request.headers.get("Host") != parsed.netloc or request.query_string:
            abort(400)
        if request.method == "POST":
            if request.headers.get("Origin") != origin or request.headers.get("X-TradeFinance") != "1":
                abort(403)
            if request.endpoint == "upload_file":
                if request.content_type != "application/octet-stream" or "Content-Encoding" in request.headers:
                    abort(403)
                request.max_content_length = app.config["FILE_LIMIT"]
            elif request.mimetype != "application/json":
                abort(403)
            elif request.endpoint in ("new_payment", "change_payment"):
                request.max_content_length = 65536
            if request.content_length and request.content_length > request.max_content_length:
                abort(413)

    @app.after_request
    def headers(response):
        response.headers.update({
            "Cache-Control": "no-store",
            "Content-Security-Policy": "default-src 'self'; img-src 'self' data:; base-uri 'none'; frame-ancestors 'none'; "
                                       "object-src 'none'; form-action 'self'",
            "X-Content-Type-Options": "nosniff",
            "Referrer-Policy": "no-referrer",
        })
        if secure:
            response.headers["Strict-Transport-Security"] = "max-age=31536000"
        return response

    @app.errorhandler(Exception)
    def failure(error):
        if isinstance(error, storage.Unavailable):
            return jsonify(error=str(error)), 503
        if isinstance(error, accounts.Invalid):
            return jsonify(error=str(error)), 400
        if isinstance(error, HTTPException):
            return jsonify(error={401: "请重新登录", 403: "无权执行此操作", 404: "未找到记录",
                                      409: error.description, 413: "请求内容过大",
                                      503: "银行账号暂不可用，请联系管理员核对密钥配置"}
                           .get(error.code, "请核对请求内容")), error.code
        if isinstance(error, psycopg.IntegrityError):
            if request.endpoint in ("new_payment", "change_payment"):
                return jsonify(error="申请、账户或来源已变更，请重新核对"), 409
            if request.endpoint == "save_rule":
                return jsonify(error="请核对授权方式、数据范围和所选对象"), 409
            if request.endpoint in ("new_purchase", "change_purchase"):
                if error.diag.constraint_name == "document_number_key":
                    return jsonify(error="采购合同号已使用，请更换合同号"), 409
                return jsonify(error="请核对采购状态、合同金额与关联单据"), 409
            if error.diag.constraint_name == "document_number_key":
                return jsonify(error="订单号已使用，请更换订单号"), 409
            if error.diag.constraint_name == "party_code_key":
                return jsonify(error="单位编码已使用，请更换编码"), 409
            if error.diag.constraint_name == "category_key":
                return jsonify(error="供货类别名称已使用"), 409
            if request.endpoint in ("new_party", "change_party", "change_bank", "new_category", "disable_category"):
                return jsonify(error="档案或账户已变更，请重新打开后核对"), 409
            if request.endpoint in ("new_sale", "change_sale"):
                return jsonify(error="请核对订单状态及合同金额"), 409
        if isinstance(error, psycopg.errors.UniqueViolation):
            return jsonify(error="该账号已使用，请更换账号"), 409
        if isinstance(error, psycopg.errors.SerializationFailure):
            return jsonify(error="人员或权限已变更，请刷新后再操作"), 409
        if isinstance(error, psycopg.errors.CheckViolation):
            return jsonify(error="操作与当前状态冲突，须保留至少一位已完成首次登录的老板"), 409
        if isinstance(error, psycopg.errors.InsufficientPrivilege):
            return jsonify(error="无权执行此操作"), 403
        # No exception details, request fields, cookies or SQL parameters in logs.
        app.logger.error("Request failed (%s)", type(error).__name__)
        return jsonify(error="暂时无法处理，请稍后重试"), 503

    def session_key():
        token = request.cookies.get(cookie, "")
        return accounts.session_digest(token) if re.fullmatch("[A-Za-z0-9_-]{43}", token) else None

    def signed_in(*, manager=False, business=False, read_only=False):
        def decorate(handler):
            @wraps(handler)
            def verified(**kwargs):
                key = session_key()
                if key is None:
                    abort(401)
                reading = request.method != "POST" or read_only
                with accounts.connection(write=not reading) as db:
                    person = accounts.current(db, key)
                    if not person:
                        abort(401)
                    if business and person["must_change"]:
                        abort(403)
                    if manager and (person["role"] != "owner" or person["must_change"]):
                        abort(403)
                    revision = person.pop("access_revision")
                    version = accounts.digest(f"{person['id']}:{revision}").hex()
                    if request.headers.get("X-TradeFinance-Access", version) != version:
                        abort(403)
                    response = handler(db, key, person, **kwargs)
                    if reading:
                        # Same lock and transaction as the authorized read. This is
                        # a view invalidation hint, never input to authorization.
                        response = app.make_response(response)
                        response.headers["X-TradeFinance-Access"] = version
                    return response
            return verified
        return decorate

    def forget():
        response = jsonify(ok=True)
        response.delete_cookie(cookie, secure=secure, httponly=True, samesite="Strict")
        return response

    @app.get("/")
    def home():
        return send_from_directory(BUILD, "index.html")

    @app.get("/assets/<name>")
    def asset(name):
        return send_from_directory(BUILD / "assets", name)

    @app.post("/api/login")
    def login():
        data = fields("login", "password")
        name = accounts.username(data["login"])
        with accounts.connection() as db:
            result = accounts.check_password(db, name, data["password"])
            if result != 200:
                return bad_password(result)
            token = accounts.issue_session(db, name, session_key())
        response = jsonify(ok=True)
        response.set_cookie(cookie, token, secure=secure, httponly=True, samesite="Strict")
        return response

    def bad_password(result):
        if result == 429:
            return jsonify(error="尝试次数过多，请在 10 分钟后重试"), 429
        return jsonify(error="账号或密码有误，或账号已不可用"), 401

    @app.post("/api/logout")
    def logout():
        fields()
        with accounts.connection(write=True) as db:
            db.execute("DELETE FROM login_session WHERE digest=%s", (session_key(),))
        return forget()

    @app.get("/api/me")
    @signed_in()
    def me(db, key, person):
        return jsonify({**person, "access": permissions.actions(db, person)})

    @app.post("/api/password")
    @signed_in()
    def password(db, key, person):
        data = fields("current", "password")
        if data["password"] == data["current"]:
            raise accounts.Invalid("新密码不能与原密码相同")
        result = accounts.check_password(db, person["login"], data["current"])
        if result != 200:
            # A wrong current password does not itself end the session.
            return bad_password(429) if result == 429 else (jsonify(error="当前密码不正确"), 400)
        accounts.change(db, key, person["id"], person["revision"], "password", accounts.encode(data["password"]))
        return forget()

    @app.get("/api/people")
    @signed_in(manager=True)
    def directory(db, key, person):
        return jsonify(db.execute("SELECT * FROM account_directory ORDER BY disabled_at NULLS FIRST,login").fetchall())

    @app.post("/api/people")
    @signed_in(manager=True)
    def create(db, key, person):
        data = fields("login", "name", "role", "password")
        return jsonify(accounts.create(db, key, **data)), 201

    @app.post("/api/people/<uuid:target>/<action>")
    @signed_in(manager=True)
    def update(db, key, person, target, action):
        if action == "role":
            data = fields("revision", "role")
            value = data["role"]
            if value not in accounts.ROLES:
                abort(400)
        elif action == "reset":
            data = fields("revision", "password")
            value = accounts.encode(data["password"])
        elif action in ("disable", "enable"):
            data = fields("revision")
            value = None
        else:
            abort(404)
        accounts.change(db, key, target, data["revision"], action, value)
        return jsonify(ok=True)

    @app.get("/api/people/<uuid:target>/history")
    @signed_in(manager=True)
    def history(db, key, person, target):
        return jsonify(db.execute("""
            SELECT a.actor_id,u.display_name AS actor,u.login,a.entity_id,a.action,a.occurred_at,
                   a.before_state,a.after_state
            FROM audit_event a JOIN app_user u ON a.actor_id=u.id
            WHERE a.entity_type='app_user' AND a.entity_id=%s AND starts_with(a.action,'account.')
            ORDER BY a.occurred_at DESC
        """, (target,)).fetchall())

    permissions.register(app, signed_in)
    parties.register(app, signed_in, fields)
    trade.register(app, signed_in, fields)
    purchases.register(app, signed_in, fields)
    payments.register(app, signed_in, fields)
    attachments.register(app, signed_in, fields)
    return app
