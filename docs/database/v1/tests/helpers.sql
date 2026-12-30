-- 仅在临时集群由建库账号安装。调用按运行账号权限执行。
DO $$
BEGIN
  IF NOT EXISTS (SELECT FROM tf_control.target WHERE environment='ci' AND db_name=current_database()) THEN
    RAISE EXCEPTION '只允许在隔离验收库安装辅助函数'; END IF;
END $$;
CREATE SCHEMA tf_test AUTHORIZATION tf_migrator;
SET ROLE tf_migrator;
GRANT USAGE ON SCHEMA tf_test TO tf_runtime;
CREATE OR REPLACE FUNCTION tf_test.approve_doc(doc uuid,actor uuid)
RETURNS void LANGUAGE plpgsql SET search_path=tf,pg_catalog AS $$
BEGIN
 INSERT INTO approval_event(document_id,round_no,revision,action,actor_id,basis)
 SELECT id,1,revision,'submit',actor,jsonb_build_object('number',number)
 FROM document WHERE id=doc;
 INSERT INTO approval_event(document_id,round_no,revision,action,actor_id,basis)
 SELECT id,1,revision,'approve',actor,jsonb_build_object('number',number)
 FROM document WHERE id=doc;
END $$;

-- 0002 收回运行角色的人员写入。旧业务夹具只建不可登录的合成经办人。
CREATE FUNCTION tf_test.actor(person uuid, username text, title text, subject text)
RETURNS uuid LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog,tf,pg_temp AS $$
    INSERT INTO app_user(id,login,display_name,identity_provider,identity_subject)
    VALUES(person,username,title,'test',subject) RETURNING id
$$;
REVOKE EXECUTE ON FUNCTION tf_test.actor(uuid,text,text,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION tf_test.actor(uuid,text,text,text) TO tf_runtime;
RESET ROLE;
