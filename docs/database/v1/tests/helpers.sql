-- 仅在隔离验收库中装载，函数随连接结束而消失。
CREATE OR REPLACE FUNCTION pg_temp.approve_doc(doc uuid,actor uuid)
RETURNS void LANGUAGE plpgsql SET search_path=tf,pg_catalog AS $$
BEGIN
 INSERT INTO approval_event(document_id,round_no,revision,action,actor_id,basis)
 SELECT id,1,revision,'submit',actor,jsonb_build_object('number',number)
 FROM document WHERE id=doc;
 INSERT INTO approval_event(document_id,round_no,revision,action,actor_id,basis)
 SELECT id,1,revision,'approve',actor,jsonb_build_object('number',number)
 FROM document WHERE id=doc;
END $$;
