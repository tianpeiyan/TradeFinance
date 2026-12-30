-- 已有身份、单据和审计原样保留。只有新开通并绑定本地凭据的人员可以登录。
SET LOCAL search_path = pg_catalog, tf;
REVOKE INSERT ON app_user, app_role, user_role, role_permission FROM tf_runtime;
INSERT INTO app_role(code,name) VALUES
    ('owner','老板'),('finance','财务'),('purchase','采购'),('sales','业务员')
ON CONFLICT (code) DO NOTHING;

CREATE TABLE tf.login_credential (
    user_id uuid PRIMARY KEY REFERENCES app_user,
    password_hash text NOT NULL CHECK (starts_with(password_hash,'$argon2id$')),
    temporary_until timestamptz,
    revision integer NOT NULL DEFAULT 1 CHECK (revision>0)
);
CREATE TABLE tf.login_session (
    digest bytea PRIMARY KEY CHECK (octet_length(digest)=32),
    user_id uuid NOT NULL REFERENCES login_credential,
    expires_at timestamptz NOT NULL
);
CREATE INDEX session_person ON login_session(user_id);
CREATE INDEX session_expiry ON login_session(expires_at);
CREATE TABLE tf.login_limit (
    bucket bytea PRIMARY KEY CHECK (octet_length(bucket)=32),
    started_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    attempts integer NOT NULL DEFAULT 1 CHECK (attempts>0)
);
CREATE INDEX limit_expiry ON login_limit(started_at);

-- 审计和网页共享白名单，禁止将凭据、会话或临时口令写入快照。
CREATE VIEW tf.account_directory AS
    SELECT u.id,u.login,u.display_name,r.code AS role,u.disabled_at,
           c.temporary_until IS NOT NULL AS must_change,c.revision
      FROM app_user u JOIN login_credential c ON c.user_id=u.id
      JOIN user_role ur ON ur.user_id=u.id JOIN app_role r ON r.id=ur.role_id
     WHERE u.identity_provider='local' AND r.disabled_at IS NULL;

CREATE FUNCTION tf.guard_identity_audit() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,tf AS $$
BEGIN
    IF current_user<>'tf_migrator' AND
       (NEW.entity_type='app_user' OR starts_with(NEW.action,'account.')) THEN
        RAISE EXCEPTION '需通过人员操作记录审计' USING ERRCODE='42501';
    END IF;
    RETURN NEW;
END $$;
CREATE TRIGGER identity_audit BEFORE INSERT ON audit_event
    FOR EACH ROW EXECUTE FUNCTION guard_identity_audit();

-- 小团队的人员写入串行化。服务在核验会话前取同一把锁，登录取共享锁。
-- 只有迁移账号的离线命令可用空会话开通第一人或恢复本人老板账号。
CREATE FUNCTION tf.open_account(session_key bytea, username text, full_name text,
                                position_code text, encoded text)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,tf,pg_temp AS $$
DECLARE
    person uuid:=gen_random_uuid();
    actor uuid;
    position_id uuid;
BEGIN
    PERFORM pg_advisory_xact_lock(73001);
    IF session_user='tf_migrator' AND session_key IS NULL AND position_code='owner' THEN
        IF EXISTS (SELECT FROM login_credential) THEN
            RAISE EXCEPTION '已经初始化' USING ERRCODE='23514';
        END IF;
        actor:=person;
    ELSE
        SELECT a.id INTO actor FROM login_session s JOIN account_directory a ON a.id=s.user_id
         WHERE s.digest=session_key AND s.expires_at>clock_timestamp()
           AND a.role='owner' AND a.disabled_at IS NULL AND NOT a.must_change;
        IF NOT FOUND THEN RAISE EXCEPTION '需要老板身份' USING ERRCODE='42501'; END IF;
    END IF;
    SELECT id INTO position_id FROM app_role WHERE code=position_code AND disabled_at IS NULL;
    IF NOT FOUND OR position_code NOT IN ('owner','finance','purchase','sales')
        OR username !~ '^[a-z0-9][a-z0-9._-]{2,39}$' OR length(full_name)>50 THEN
        RAISE EXCEPTION '账号资料无效' USING ERRCODE='23514';
    END IF;
    INSERT INTO app_user(id,login,display_name,identity_provider,identity_subject)
    VALUES(person,username,full_name,'local',person::text);
    INSERT INTO user_role(user_id,role_id,assigned_by) VALUES(person,position_id,actor);
    INSERT INTO login_credential(user_id,password_hash,temporary_until)
    VALUES(person,encoded,CASE WHEN actor<>person THEN clock_timestamp()+interval '24 hours' END);
    INSERT INTO audit_event(actor_id,operation_id,action,entity_type,entity_id,after_state)
    SELECT actor,gen_random_uuid(),CASE WHEN actor=person THEN 'account.init' ELSE 'account.create' END,
           'app_user',person,to_jsonb(a) FROM account_directory a WHERE a.id=person;
    RETURN person;
END $$;

CREATE FUNCTION tf.change_account(session_key bytea, person uuid, expected integer,
                                  operation text, value text)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,tf,pg_temp AS $$
DECLARE
    actor account_directory%ROWTYPE;
    prior account_directory%ROWTYPE;
    position_id uuid;
BEGIN
    PERFORM pg_advisory_xact_lock(73001);
    SELECT * INTO prior FROM account_directory WHERE id=person;
    IF NOT FOUND OR expected IS DISTINCT FROM prior.revision THEN
        RAISE EXCEPTION '人员已变更' USING ERRCODE='40001';
    END IF;
    IF session_user='tf_migrator' AND session_key IS NULL AND operation='recover'
       AND prior.disabled_at IS NULL AND prior.role='owner' THEN
        actor:=prior;
    ELSE
        SELECT a.* INTO actor FROM login_session s JOIN account_directory a ON a.id=s.user_id
        JOIN login_credential c ON c.user_id=a.id
        WHERE s.digest=session_key AND s.expires_at>clock_timestamp() AND a.disabled_at IS NULL
          AND (c.temporary_until IS NULL OR c.temporary_until>clock_timestamp());
        IF NOT FOUND OR operation='recover'
           OR (operation='password' AND person<>actor.id)
           OR (operation<>'password' AND (actor.role<>'owner' OR actor.must_change)) THEN
            RAISE EXCEPTION '没有操作权限' USING ERRCODE='42501';
        END IF;
    END IF;
    IF operation='role' AND value IN ('owner','finance','purchase','sales') AND value<>prior.role THEN
        SELECT id INTO STRICT position_id FROM app_role WHERE code=value AND disabled_at IS NULL;
        DELETE FROM user_role WHERE user_id=person;
        INSERT INTO user_role(user_id,role_id,assigned_by) VALUES(person,position_id,actor.id);
    ELSIF operation='disable' AND prior.disabled_at IS NULL THEN
        UPDATE app_user SET disabled_at=clock_timestamp() WHERE id=person;
    ELSIF operation='enable' AND prior.disabled_at IS NOT NULL THEN
        UPDATE app_user SET disabled_at=NULL WHERE id=person;
    ELSIF operation IN ('password','recover','reset') AND prior.disabled_at IS NULL
          AND (operation<>'reset' OR person<>actor.id) THEN
        UPDATE login_credential SET password_hash=value,
            temporary_until=CASE WHEN operation='reset' THEN clock_timestamp()+interval '24 hours' END
        WHERE user_id=person;
    ELSE
        RAISE EXCEPTION '不支持此操作' USING ERRCODE='23514';
    END IF;
    -- 尚未完成首登或持临时口令的人不能作为唯一可用的老板。
    IF NOT EXISTS (SELECT FROM account_directory WHERE role='owner'
                   AND disabled_at IS NULL AND NOT must_change) THEN
        RAISE EXCEPTION '须保留至少一位已完成首次登录的老板' USING ERRCODE='23514';
    END IF;
    IF operation<>'role' THEN
        DELETE FROM login_session WHERE user_id=person;
    END IF;
    UPDATE login_credential SET revision=revision+1 WHERE user_id=person;
    INSERT INTO audit_event(actor_id,operation_id,action,entity_type,entity_id,before_state,after_state,reason)
    SELECT actor.id,gen_random_uuid(),'account.'||operation,'app_user',person,to_jsonb(prior),to_jsonb(a),
           CASE WHEN operation='recover' THEN '本人通过离线运维恢复' END
      FROM account_directory a WHERE a.id=person;
END $$;

REVOKE EXECUTE ON FUNCTION guard_identity_audit(),open_account(bytea,text,text,text,text),
    change_account(bytea,uuid,integer,text,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION open_account(bytea,text,text,text,text),
    change_account(bytea,uuid,integer,text,text) TO tf_runtime;
GRANT SELECT ON account_directory,login_credential TO tf_runtime;
GRANT SELECT,INSERT,DELETE ON login_session,login_limit TO tf_runtime;
GRANT UPDATE(attempts,started_at) ON login_limit TO tf_runtime;
