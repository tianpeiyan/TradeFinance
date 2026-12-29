-- 仅在临时集群由建库账号安装。调用按运行账号权限执行。
DO $$
BEGIN
  IF NOT EXISTS (SELECT FROM tf_control.target WHERE environment='ci' AND db_name=current_database()) THEN
    RAISE EXCEPTION '只允许在隔离验收库安装辅助函数'; END IF;
END $$;
CREATE SCHEMA tf_test;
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
