\set ON_ERROR_STOP on
BEGIN;
DO $$ BEGIN
  IF current_database()<>'beta_preparation' OR current_setting('listen_addresses')<>'' THEN
    RAISE EXCEPTION 'Solo en el clon desechable de preparación';
  END IF;
END $$;

-- El volcado de esquema excluye el disparador de Auth y las filas de Storage.
CREATE TRIGGER on_auth_user_created AFTER INSERT ON auth.users
  FOR EACH ROW EXECUTE FUNCTION public.handle_new_user();
INSERT INTO storage.buckets(id,name,public)
  SELECT b,b,false FROM unnest(ARRAY['support-attachments','deposits','issue-attachments']) b;
\ir ../snippets/prepare_beta1.sql

-- Cada subtransacción revierte la avería y exige un rechazo antes de insertar mesas.
DO $$ DECLARE cambio text;
BEGIN
  FOREACH cambio IN ARRAY ARRAY[
    'ALTER TABLE public.table_seats DROP COLUMN beta_lease_id',
    'ALTER TABLE public.beta_session_fence ALTER COLUMN session_started_at DROP NOT NULL',
    'DROP TABLE public.beta_session_fence',
    'GRANT SELECT ON public.beta_session_fence TO authenticated',
    'GRANT UPDATE(session_started_at) ON public.beta_session_fence TO service_role',
    'DROP FUNCTION public.recover_beta_seat(uuid,text,uuid,text)',
    'REVOKE EXECUTE ON FUNCTION public.recover_beta_seat(uuid,text,uuid,text) FROM service_role',
    'GRANT EXECUTE ON FUNCTION public.recover_beta_seat(uuid,text,uuid,text) TO authenticated',
    'ALTER FUNCTION public.recover_beta_seat(uuid,text,uuid,text) SECURITY INVOKER',
    'ALTER FUNCTION public.rotate_my_profile_device() RESET search_path',
    'REVOKE EXECUTE ON FUNCTION public.rotate_my_profile_device() FROM authenticated',
    'GRANT EXECUTE ON FUNCTION public.rotate_my_profile_device() TO anon',
    'DROP FUNCTION public.beta_before_signup(jsonb)',
    'REVOKE EXECUTE ON FUNCTION public.beta_before_signup(jsonb) FROM supabase_auth_admin',
    'GRANT EXECUTE ON FUNCTION public.beta_before_signup(jsonb) TO service_role',
    'GRANT EXECUTE ON FUNCTION public.beta_reserve_sms(text,text,text) TO PUBLIC',
    'DROP TABLE public.beta_sms_attempts',
    'GRANT SELECT ON public.beta_sms_limits TO anon',
    'ALTER TABLE public.beta_sms_limits DROP CONSTRAINT beta_sms_budget_maxima',
    'ALTER TABLE public.beta_sms_limits DROP CONSTRAINT beta_sms_budget_maxima;
     ALTER TABLE public.beta_sms_limits ADD CONSTRAINT beta_sms_budget_maxima CHECK (total_cap<=999)',
    'ALTER TABLE public.games DISABLE TRIGGER guard_beta_settlement',
    'DROP TRIGGER guard_beta_settlement ON public.games;
     CREATE TRIGGER guard_beta_settlement BEFORE INSERT ON public.games
       FOR EACH ROW EXECUTE FUNCTION public.beta_guard_settlement()',
    'ALTER TABLE public.ledger DISABLE TRIGGER guard_beta_banda_credit',
    'ALTER TABLE public.ledger DISABLE TRIGGER guard_user_hand_limit',
    'ALTER TABLE public.ledger DISABLE TRIGGER ledger_append_only_rows',
    'ALTER TABLE public.profiles DISABLE TRIGGER profile_retire_phone_alias',
    'ALTER TABLE public.games DISABLE TRIGGER beta_guard_new_game',
    'ALTER TABLE storage.objects DISABLE ROW LEVEL SECURITY',
    'DROP POLICY beta_voice_private_objects ON storage.objects',
    'DROP POLICY beta_voice_private_bucket ON storage.buckets',
    'ALTER POLICY beta_voice_private_objects ON storage.objects USING (bucket_id=''beta-voice'')',
    'ALTER POLICY beta_issue_files_mfa ON storage.objects USING (true)',
    'DROP POLICY beta_support_upload_limit ON storage.objects',
    'ALTER POLICY beta_support_upload_limit ON storage.objects WITH CHECK (true)',
    'ALTER POLICY beta_support_upload_limit ON storage.objects WITH CHECK (true OR public.beta_support_upload_available())',
    'UPDATE storage.buckets SET file_size_limit=NULL WHERE id=''beta-voice'''
  ] LOOP
    BEGIN
      EXECUTE cambio;
      PERFORM pg_temp.prepare_beta1('beta1-demo',now()+interval '1 day');
      RAISE EXCEPTION 'Se preparó una campaña incompleta tras %',cambio;
    EXCEPTION WHEN SQLSTATE 'P0423' THEN NULL;
    END;
  END LOOP;
  IF EXISTS (SELECT FROM public.tables) OR EXISTS (SELECT FROM public.beta_campaign) THEN
    RAISE EXCEPTION 'Se crearon mesas o una campaña antes de validar los controles';
  END IF;
  PERFORM pg_temp.prepare_beta1('beta1-demo',now()+interval '1 day');
  IF (SELECT count(*) FROM public.tables)<>3 OR NOT EXISTS (
    SELECT FROM public.beta_campaign WHERE target='beta1-demo' AND NOT enabled
      AND ends_at-starts_at=interval '720 hours'
  ) THEN RAISE EXCEPTION 'Preparación incompleta o abierta'; END IF;
  IF NOT EXISTS (SELECT FROM public.beta_sms_limits WHERE NOT enabled
                 AND total_cap=150 AND day_cap=30 AND phone_cap=3)
  THEN RAISE EXCEPTION 'Falta el presupuesto SMS pausado'; END IF;
  BEGIN
    PERFORM pg_temp.prepare_beta1('beta1-demo',now()+interval '2 days');
    RAISE EXCEPTION 'Se permitió repetir la preparación';
  EXCEPTION WHEN SQLSTATE 'P0421' THEN NULL;
  END;
END $$;
ROLLBACK;
