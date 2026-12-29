-- 仅由建库账号在新库执行一次，角色由集群管理员预先建立。环境标记不随业务备份复制。
\set ON_ERROR_STOP on
BEGIN;
SELECT current_database() AS db \gset
CREATE SCHEMA tf_control;
CREATE TABLE tf_control.target (
    singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
    environment text NOT NULL CHECK (environment IN ('production','staging','ci')),
    db_name name NOT NULL CHECK (db_name = current_database()),
    CONSTRAINT environment_prefix CHECK (starts_with(db_name::text, CASE environment
           WHEN 'production' THEN 'tf_prod_' WHEN 'staging' THEN 'tf_stage_' ELSE 'tf_ci_' END))
);
INSERT INTO tf_control.target(environment, db_name) VALUES (:'environment', current_database());
REVOKE ALL ON DATABASE :"db" FROM PUBLIC;
REVOKE ALL ON SCHEMA public FROM PUBLIC;
GRANT CONNECT, CREATE ON DATABASE :"db" TO tf_migrator;
GRANT CONNECT ON DATABASE :"db" TO tf_runtime;
GRANT USAGE ON SCHEMA tf_control TO tf_migrator,tf_runtime;
GRANT SELECT ON tf_control.target TO tf_migrator,tf_runtime;
COMMIT;
