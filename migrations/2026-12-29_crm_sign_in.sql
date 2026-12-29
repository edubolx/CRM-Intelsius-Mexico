-- Step 1 of 2: who may use the CRM. Additive for the CRM tables, so the published app keeps working.
-- Run after 2026-12-29_inventory_module.sql (and again if that file is ever re-run).
-- Step 2 is 2026-12-29_crm_close_tables.sql; run it only when the app with sign-in is live and tested.
--
-- Access = a confirmed Supabase Auth account whose email is listed in crm_members.
-- Roles: admin and operador use the whole CRM; contador only reads the inventory.
-- Do not write real emails in this file: the repository is public.
BEGIN;

CREATE TABLE IF NOT EXISTS public.crm_members (
  email      text PRIMARY KEY CHECK (email = lower(btrim(email)) AND email LIKE '%_@_%'),
  name       text NOT NULL CHECK (btrim(name) <> ''),
  role       text NOT NULL CHECK (role IN ('admin','operador','contador')),
  created_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.crm_members ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.crm_members FROM PUBLIC, anon, authenticated;
CREATE OR REPLACE TRIGGER trg_crm_members_audit AFTER INSERT OR UPDATE OR DELETE ON public.crm_members
FOR EACH ROW EXECUTE FUNCTION public.inv_log_change();

-- Reads the account, not the token: removing a person or changing their role applies at once.
CREATE OR REPLACE FUNCTION public.crm_me() RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT jsonb_build_object('name', m.name, 'role', m.role)
  FROM auth.users u JOIN public.crm_members m ON m.email = lower(u.email)
  WHERE u.id = auth.uid() AND u.email_confirmed_at IS NOT NULL
$$;

CREATE OR REPLACE FUNCTION public.crm_can_edit() RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$ SELECT coalesce(public.crm_me()->>'role' IN ('admin','operador'), false) $$;

-- The inventory uses the same list of people.
CREATE OR REPLACE FUNCTION public.inv_role() RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$ SELECT public.crm_me()->>'role' $$;

CREATE OR REPLACE FUNCTION public.inv_require(VARIADIC allowed text[]) RETURNS text
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE me jsonb := public.crm_me();
BEGIN
  IF NOT coalesce(me->>'role' = ANY(allowed), false) THEN
    RAISE EXCEPTION 'Tu usuario no tiene permiso para esta acción.' USING ERRCODE = '42501';
  END IF;
  RETURN me->>'name';
END $$;
DROP TABLE IF EXISTS public.inv_members;  -- replaced by crm_members before it was ever used

REVOKE ALL ON FUNCTION public.crm_me(), public.crm_can_edit() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.crm_me(), public.crm_can_edit() TO authenticated;

NOTIFY pgrst, 'reload schema';
COMMIT;
