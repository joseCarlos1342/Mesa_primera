\set ON_ERROR_STOP on
BEGIN;
DO $$ BEGIN
  IF to_regclass('public.beta_campaign') IS NOT NULL THEN
    RAISE EXCEPTION 'El esquema no corresponde a la edición estable del administrador';
  END IF;
END $$;

GRANT USAGE ON SCHEMA auth TO authenticated;
INSERT INTO auth.users(id) VALUES ('70000000-0000-4000-8100-000000000001'),('70000000-0000-4000-8100-000000000002');
INSERT INTO public.profiles(id,username,role) VALUES
 ('70000000-0000-4000-8100-000000000001','adminqa','admin'),
 ('70000000-0000-4000-8100-000000000002','playerqa','player')
 ON CONFLICT (id) DO UPDATE SET role=excluded.role;
DO $$ BEGIN
 IF NOT (SELECT relrowsecurity FROM pg_class WHERE oid='public.site_settings'::regclass)
 OR has_function_privilege('anon','public.admin_cleanup_waiting_games()','EXECUTE')
 OR has_table_privilege('authenticated','public.admin_audit_log','TRUNCATE')
 THEN RAISE EXCEPTION 'Permisos de administración incorrectos'; END IF;
END $$;
INSERT INTO public.tables(id,name,game_type)
 VALUES ('70000000-0000-4000-8100-000000000010','Mesa QA limpieza','primera');
INSERT INTO public.games(table_id, status, created_at, started_at)
 VALUES ('70000000-0000-4000-8100-000000000010','waiting',now()-interval '3 hours',null),
        ('70000000-0000-4000-8100-000000000010','waiting',now(),null),
        ('70000000-0000-4000-8100-000000000010','in_progress',now()-interval '3 hours',now()-interval '3 hours');
INSERT INTO public.deposit_requests(id,user_id,amount_cents,status)
 VALUES ('70000000-0000-4000-8100-000000000011','70000000-0000-4000-8100-000000000002',5000000,'pending');
INSERT INTO public.withdrawal_requests(id,user_id,amount_cents,status)
 VALUES ('70000000-0000-4000-8100-000000000012','70000000-0000-4000-8100-000000000002',1000000,'pending');
INSERT INTO public.deposit_requests(id,user_id,amount_cents,status)
 VALUES ('70000000-0000-4000-8100-000000000014','70000000-0000-4000-8100-000000000002',1000000,'pending');
CREATE FUNCTION pg_temp.fail_audit() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF NEW.target_id='70000000-0000-4000-8100-000000000014' AND NEW.action='transaction_approved' THEN
   RAISE EXCEPTION 'Auditoría interrumpida' USING ERRCODE='P7001';
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER fail_audit BEFORE INSERT ON public.admin_audit_log FOR EACH ROW EXECUTE FUNCTION pg_temp.fail_audit();
SET LOCAL ROLE authenticated;
DO $$
DECLARE a uuid:='70000000-0000-4000-8100-000000000001'; p uuid:='70000000-0000-4000-8100-000000000002';
BEGIN
 PERFORM set_config('request.jwt.claim.sub',a::text,true);
 PERFORM set_config('request.jwt.claims',jsonb_build_object('sub',a,'aal','aal1')::text,true);
 BEGIN
   PERFORM public.admin_cleanup_waiting_games();
   RAISE EXCEPTION 'Admin sin MFA limpió partidas';
 EXCEPTION WHEN insufficient_privilege THEN NULL; END;
 BEGIN
   INSERT INTO public.admin_audit_log(admin_id,action,actor_kind) VALUES(a,'prueba','admin');
   RAISE EXCEPTION 'Admin sin MFA registró una operación';
 EXCEPTION WHEN insufficient_privilege THEN NULL; END;
 BEGIN
   PERFORM public.get_admin_dashboard_metrics(7);
   RAISE EXCEPTION 'Admin sin MFA accedió a las métricas';
 EXCEPTION WHEN insufficient_privilege THEN NULL; END;
 BEGIN
   PERFORM public.admin_send_broadcast('promo','Título','Mensaje');
   RAISE EXCEPTION 'Admin sin MFA envió una difusión';
 EXCEPTION WHEN insufficient_privilege THEN NULL; END;
 PERFORM set_config('request.jwt.claims',jsonb_build_object('sub',a,'aal','aal2')::text,true);
 PERFORM public.get_admin_dashboard_metrics(7);
 IF has_column_privilege('authenticated','public.admin_mfa_recovery_codes','code_hash','SELECT')
    OR has_function_privilege('authenticated','public.admin_consume_recovery_code(uuid,text,uuid)','EXECUTE')
 THEN RAISE EXCEPTION 'Operaciones reservadas de recuperación expuestas'; END IF;
 IF has_function_privilege('authenticated','public.admin_rotate_recovery_codes(uuid,text[])','EXECUTE')
    OR has_function_privilege('authenticated','public.admin_rotate_recovery_codes_verified(uuid,uuid,text[])','EXECUTE')
    OR has_function_privilege('anon','public.admin_rotate_recovery_codes_verified(uuid,uuid,text[])','EXECUTE')
 THEN RAISE EXCEPTION 'Se permite sustituir los códigos sin una verificación reciente'; END IF;
 BEGIN
   PERFORM public.set_player_ban(a,true,'Prueba de rol');
   RAISE EXCEPTION 'Se bloqueó al administrador' USING ERRCODE='22023';
 EXCEPTION WHEN SQLSTATE 'P0001' THEN NULL; END;
 PERFORM public.set_player_ban(p,true,'Prueba de bloqueo');
 IF (SELECT is_banned FROM public.profiles WHERE id=p) IS DISTINCT FROM true THEN RAISE EXCEPTION 'Sin bloqueo'; END IF;
 PERFORM public.set_player_ban(p,false,NULL);
 IF (SELECT is_banned FROM public.profiles WHERE id=p) IS DISTINCT FROM false THEN RAISE EXCEPTION 'Sin desbloqueo'; END IF;
 IF has_table_privilege('authenticated','public.game_replays','SELECT') THEN RAISE EXCEPTION 'Lectura directa de repeticiones'; END IF;
 PERFORM public.get_admin_replays_summary();
 BEGIN
   PERFORM public.process_admin_transaction('70000000-0000-4000-8100-000000000014','completed');
   RAISE EXCEPTION 'No se revirtió el pago al interrumpir la auditoría';
 EXCEPTION WHEN SQLSTATE 'P7001' THEN NULL; END;
 IF public.process_admin_transaction('70000000-0000-4000-8100-000000000014','failed')->>'success' IS DISTINCT FROM 'true'
 THEN RAISE EXCEPTION 'Rechazo sin confirmar'; END IF;
 IF public.process_admin_transaction('70000000-0000-4000-8100-000000000011','completed')->>'success' IS DISTINCT FROM 'true'
 THEN RAISE EXCEPTION 'Depósito no confirmado'; END IF;
 IF public.process_admin_transaction('70000000-0000-4000-8100-000000000011','completed')->>'error' IS NULL
 THEN RAISE EXCEPTION 'Doble aprobación de depósito'; END IF;
 IF public.process_admin_transaction('70000000-0000-4000-8100-000000000012','completed')->>'success' IS DISTINCT FROM 'true'
 THEN RAISE EXCEPTION 'Retiro no confirmado'; END IF;
 IF (SELECT count(*) FROM public.admin_audit_log WHERE action='transaction_approved' AND admin_id=a)<>2
   OR (SELECT count(*) FROM public.admin_audit_log WHERE action='transaction_rejected' AND admin_id=a)<>1
   OR has_function_privilege('authenticated','public.process_admin_transaction_core(uuid,text)','EXECUTE')
 THEN RAISE EXCEPTION 'El pago no se auditó exactamente una vez'; END IF;
 IF (SELECT balance_cents FROM public.wallets WHERE user_id=p) IS DISTINCT FROM 4000000
 THEN RAISE EXCEPTION 'Saldo inesperado'; END IF;
 PERFORM public.admin_adjust_user_balance(p,100000,'Prueba','70000000-0000-4000-8100-000000000013');
 PERFORM public.admin_adjust_user_balance(p,100000,'Prueba','70000000-0000-4000-8100-000000000013');
 BEGIN
   PERFORM public.admin_adjust_user_balance(p,-100000,'Cambio','70000000-0000-4000-8100-000000000013');
   RAISE EXCEPTION 'Referencia reutilizada con datos distintos';
 EXCEPTION WHEN invalid_parameter_value THEN NULL; END;
 IF (SELECT balance_cents FROM public.wallets WHERE user_id=p) IS DISTINCT FROM 4100000
    OR (SELECT count(*) FROM public.admin_audit_log WHERE action='balance_adjusted' AND admin_id=a)<>1
 THEN RAISE EXCEPTION 'Ajuste duplicado o sin auditoría'; END IF;
 PERFORM public.get_admin_ledger_summary();
 PERFORM public.list_admin_recovery_incidents_v2();
 IF has_function_privilege('authenticated','public.internal_get_admin_ledger_summary()','EXECUTE')
 THEN RAISE EXCEPTION 'Control MFA evitable'; END IF;
 IF has_table_privilege('authenticated','public.broadcast_messages','INSERT')
    OR has_table_privilege('authenticated','public.broadcast_deliveries','INSERT')
 THEN RAISE EXCEPTION 'Se permite crear difusiones sin confirmar las entregas'; END IF;
 IF (public.admin_send_broadcast('promo','Título','Mensaje')->>'audienceCount')::int IS DISTINCT FROM 1
 THEN RAISE EXCEPTION 'Audiencia incorrecta'; END IF;
 BEGIN
   INSERT INTO public.notifications(user_id,type,title,body,broadcast_id)
     VALUES(a,'promo','Título','Mensaje',(SELECT id FROM public.broadcast_messages WHERE admin_id=a AND title='Título'));
   RAISE EXCEPTION 'Se admitió una entrega fuera de la audiencia y sin recibo';
 EXCEPTION WHEN insufficient_privilege THEN NULL; END;
 IF has_table_privilege('authenticated','public.notifications','INSERT')
    OR has_table_privilege('anon','public.notifications','INSERT')
 THEN RAISE EXCEPTION 'La entrega directa sigue habilitada'; END IF;
 IF NOT EXISTS(SELECT 1 FROM public.admin_broadcast_history(50) WHERE audience_count=1 AND read_count=0)
 THEN RAISE EXCEPTION 'Historial incorrecto'; END IF;
 BEGIN
   PERFORM public.admin_send_broadcast('promo','Segundo','Mensaje repetido');
   RAISE EXCEPTION 'No se limitó la frecuencia' USING ERRCODE='22023';
 EXCEPTION WHEN SQLSTATE 'P0001' THEN NULL; END;
 PERFORM public.admin_publish_rulebook('Primera publicación');
 PERFORM public.admin_publish_rulebook('Anexo de prueba');
 IF NOT EXISTS(SELECT 1 FROM public.admin_audit_log WHERE admin_id=a AND action='rulebook_updated'
   AND before_state->>'content'='Primera publicación' AND after_state->>'content'='Anexo de prueba')
 THEN RAISE EXCEPTION 'Falta auditoría del anexo'; END IF;
 IF public.admin_cleanup_waiting_games() IS DISTINCT FROM 1 THEN RAISE EXCEPTION 'No se cerró solo la espera vacía'; END IF;
 IF NOT EXISTS(SELECT 1 FROM public.admin_audit_log WHERE admin_id=a AND action='stale_games_cleanup')
 THEN RAISE EXCEPTION 'Falta auditoría de la limpieza'; END IF;
 IF public.admin_cleanup_waiting_games() IS DISTINCT FROM 0 THEN RAISE EXCEPTION 'Limpieza inesperada'; END IF;
 BEGIN
   INSERT INTO public.admin_audit_log(admin_id,action,actor_kind) VALUES(a,'balance_adjusted','admin');
   RAISE EXCEPTION 'Se permitió registrar un ajuste sin operación';
 EXCEPTION WHEN insufficient_privilege THEN NULL; END;
 BEGIN
   INSERT INTO public.admin_audit_log(admin_id,action,actor_kind) VALUES(p,'prueba','admin');
   RAISE EXCEPTION 'Identidad administrativa ajena aceptada';
 EXCEPTION WHEN insufficient_privilege THEN NULL; END;
 PERFORM set_config('request.jwt.claim.sub',p::text,true);
 PERFORM set_config('request.jwt.claims',jsonb_build_object('sub',p,'aal','aal2')::text,true);
 IF (SELECT count(*) FROM public.notifications WHERE user_id=p AND type='balance_adjustment')<>1
 THEN RAISE EXCEPTION 'Notificación de ajuste duplicada o ausente'; END IF;
 IF (SELECT count(*) FROM public.notifications WHERE user_id=p AND broadcast_id IS NOT NULL)<>1
 THEN RAISE EXCEPTION 'Entrega ausente o duplicada'; END IF;
 IF (SELECT value->>'content' FROM public.site_settings WHERE id='rulebook') IS DISTINCT FROM 'Anexo de prueba'
 THEN RAISE EXCEPTION 'El jugador no ve el anexo publicado'; END IF;
 BEGIN
   PERFORM public.admin_publish_rulebook('Nuevo anexo');
   RAISE EXCEPTION 'El jugador modificó el anexo';
 EXCEPTION WHEN insufficient_privilege THEN NULL; END;
 BEGIN
   PERFORM public.admin_cleanup_waiting_games();
   RAISE EXCEPTION 'Jugador con MFA limpió partidas';
 EXCEPTION WHEN insufficient_privilege THEN NULL; END;
 PERFORM set_config('request.jwt.claim.sub',a::text,true);
 PERFORM set_config('request.jwt.claims',jsonb_build_object('sub',a,
   'aal','aal2','amr',jsonb_build_array(jsonb_build_object('method','totp','timestamp',floor(extract(epoch FROM clock_timestamp())))))::text,true);
 PERFORM public.admin_approve_recovery_batch('70000000-0000-4000-8100-000000000003',
    ARRAY(SELECT repeat(n::text,64) FROM generate_series(1,8) n));
END $$;
SET LOCAL ROLE service_role;
DO $$
DECLARE a uuid:='70000000-0000-4000-8100-000000000001';
BEGIN
 BEGIN
   PERFORM public.admin_rotate_recovery_codes_verified('70000000-0000-4000-8100-000000000002',gen_random_uuid(),
     ARRAY(SELECT repeat(n::text,64) FROM generate_series(1,8) n));
   RAISE EXCEPTION 'Se sustituyeron los códigos de un jugador';
 EXCEPTION WHEN insufficient_privilege THEN NULL; END;
 PERFORM public.admin_rotate_recovery_codes_verified(a,'70000000-0000-4000-8100-000000000003',
    ARRAY(SELECT repeat(n::text,64) FROM generate_series(1,8) n));
 BEGIN
   PERFORM public.admin_rotate_recovery_codes_verified(a,gen_random_uuid(),ARRAY['inválido']);
   RAISE EXCEPTION 'Lote incompleto aceptado';
 EXCEPTION WHEN invalid_parameter_value THEN NULL; END;
 IF public.admin_consume_recovery_code(a,repeat('1',64),'71000000-0000-4000-8100-000000000055') IS DISTINCT FROM true
    OR public.admin_consume_recovery_code(a,repeat('1',64),'71000000-0000-4000-8100-000000000055') IS DISTINCT FROM true
    OR public.admin_consume_recovery_code(a,repeat('1',64),gen_random_uuid()) IS DISTINCT FROM false THEN RAISE EXCEPTION 'No se consumió el código'; END IF;
 IF public.admin_consume_recovery_code(a,repeat('1',64)) IS DISTINCT FROM false THEN RAISE EXCEPTION 'Código reutilizado'; END IF;
END $$;
RESET ROLE;
DO $$ BEGIN
 IF (SELECT count(*) FROM public.admin_mfa_recovery_codes WHERE admin_id='70000000-0000-4000-8100-000000000001')<>8
 THEN RAISE EXCEPTION 'Se perdió el lote anterior'; END IF;
END $$;
ROLLBACK;
