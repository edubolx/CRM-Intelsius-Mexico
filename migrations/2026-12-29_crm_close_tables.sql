-- Step 2 of 2: closes the CRM tables to anyone who has not signed in or is not in crm_members.
-- Run it only when the app with sign-in is live and at least one admin has signed in:
-- from then on, older open tabs stop loading and saving until they are refreshed.
BEGIN;

DO $$ BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM auth.users u JOIN public.crm_members m ON m.email = lower(u.email)
    WHERE m.role = 'admin' AND u.email_confirmed_at IS NOT NULL AND u.last_sign_in_at IS NOT NULL
  ) THEN
    RAISE EXCEPTION 'Ningún administrador ha iniciado sesión todavía; cerrar ahora dejaría a todos fuera.';
  END IF;
END $$;

DO $$ DECLARE t text; p record; BEGIN
  FOREACH t IN ARRAY ARRAY['companies','contacts','deals','meddic_evals','pipeline_stages','deal_activities',
    'deal_journal_entries','deal_projections','monthly_targets_actuals','crm_users','special_tasks',
    'special_task_subtasks','prospecting_companies','prospecting_contacts','prospecting_activities'] LOOP
    CONTINUE WHEN to_regclass('public.'||t) IS NULL;  -- the two projection tables are not in supabase_schema.sql
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', t);
    FOR p IN SELECT policyname FROM pg_policies WHERE schemaname = 'public' AND tablename = t LOOP
      EXECUTE format('DROP POLICY %I ON public.%I', p.policyname, t);
    END LOOP;
    EXECUTE format('CREATE POLICY %I ON public.%I FOR ALL TO authenticated
                    USING ((SELECT public.crm_can_edit())) WITH CHECK ((SELECT public.crm_can_edit()))', 'members_only_'||t, t);
    EXECUTE format('REVOKE ALL ON public.%I FROM PUBLIC, anon', t);
    EXECUTE format('REVOKE TRUNCATE, REFERENCES, TRIGGER ON public.%I FROM authenticated', t);
  END LOOP;
  SELECT string_agg(c.relname, ', ') INTO t FROM pg_class c
  WHERE c.relnamespace = 'public'::regnamespace AND c.relkind IN ('r','p','v','m','f')
    AND has_table_privilege('anon', c.oid, 'SELECT, INSERT, UPDATE, DELETE');
  IF t IS NOT NULL THEN RAISE EXCEPTION 'Siguen abiertas sin iniciar sesión: %', t; END IF;
END $$;

NOTIFY pgrst, 'reload schema';
COMMIT;
