-- Independent inventory module (tables inv_*). Additive: no existing table, policy or grant changes.
--
-- Access: unlike the rest of the CRM, these tables are NOT open to the anon key.
-- A person needs a Supabase Auth account AND a row in inv_members.
-- Roles: admin (everything), operador (daily operations), contador (read only).
--
-- Stock is an append-only ledger. inv_operations + inv_entries are written only by the
-- inv_* functions below; mistakes are corrected with a reversing operation, never edited.
BEGIN;

-- ── Tables ───────────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.inv_members (
  user_id    uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  name       text NOT NULL CHECK (btrim(name) <> ''),
  role       text NOT NULL CHECK (role IN ('admin','operador','contador')),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.inv_items (
  sku            text PRIMARY KEY CHECK (sku = upper(btrim(sku)) AND sku <> ''),
  description    text NOT NULL CHECK (btrim(description) <> ''),
  family         text NOT NULL DEFAULT '',
  unit           text NOT NULL DEFAULT 'pieza',
  tracks_content boolean NOT NULL DEFAULT false,  -- can hold accumulators inside
  aliases        text[] NOT NULL DEFAULT '{}',    -- codes used by the warehouses
  active         boolean NOT NULL DEFAULT true,
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.inv_locations (
  code   text PRIMARY KEY CHECK (code = upper(btrim(code)) AND code <> ''),
  name   text NOT NULL CHECK (btrim(name) <> ''),
  -- renta/prestamo: goods held by a client but still owned by the company.
  kind   text NOT NULL DEFAULT 'bodega' CHECK (kind IN ('bodega','renta','prestamo')),
  active boolean NOT NULL DEFAULT true
);
CREATE UNIQUE INDEX IF NOT EXISTS inv_locations_one_virtual
  ON public.inv_locations(kind) WHERE kind <> 'bodega';
INSERT INTO public.inv_locations(code,name,kind) VALUES
  ('EN_RENTA','En renta con cliente','renta'),
  ('EN_PRESTAMO','En préstamo con cliente','prestamo')
ON CONFLICT (code) DO NOTHING;

CREATE TABLE IF NOT EXISTS public.inv_imports (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  -- entrada: receives new stock. historica: only gives cost to stock already in the opening count.
  kind            text NOT NULL CHECK (kind IN ('entrada','historica')),
  pedimento       text NOT NULL CHECK (btrim(pedimento) <> ''),
  import_date     date NOT NULL,
  supplier        text NOT NULL DEFAULT '',
  invoice         text NOT NULL DEFAULT '',
  currency        text NOT NULL DEFAULT 'USD' CHECK (currency ~ '^[A-Z]{3}$'),
  fx_rate         numeric(14,6) NOT NULL CHECK (fx_rate > 0),
  -- Capitalised costs, MXN without IVA.
  freight_mxn     numeric(14,2) NOT NULL DEFAULT 0 CHECK (freight_mxn >= 0),
  igi_mxn         numeric(14,2) NOT NULL DEFAULT 0 CHECK (igi_mxn >= 0),
  dta_mxn         numeric(14,2) NOT NULL DEFAULT 0 CHECK (dta_mxn >= 0),
  prv_mxn         numeric(14,2) NOT NULL DEFAULT 0 CHECK (prv_mxn >= 0),
  agent_mxn       numeric(14,2) NOT NULL DEFAULT 0 CHECK (agent_mxn >= 0),
  other_mxn       numeric(14,2) NOT NULL DEFAULT 0 CHECK (other_mxn >= 0),
  iva_mxn         numeric(14,2) NOT NULL DEFAULT 0 CHECK (iva_mxn >= 0), -- informative, not a cost
  notes           text NOT NULL DEFAULT '',
  cancelled_at    timestamptz,
  created_by      uuid NOT NULL,
  created_by_name text NOT NULL,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS inv_imports_live_document
  ON public.inv_imports(pedimento, invoice, kind) WHERE cancelled_at IS NULL;

CREATE TABLE IF NOT EXISTS public.inv_import_lines (
  import_id uuid NOT NULL REFERENCES public.inv_imports(id),
  sku       text NOT NULL REFERENCES public.inv_items(sku),
  qty       integer NOT NULL CHECK (qty > 0),
  unit_cost numeric(14,4) NOT NULL CHECK (unit_cost >= 0),  -- invoice currency
  PRIMARY KEY (import_id, sku)
);

CREATE TABLE IF NOT EXISTS public.inv_operations (
  id              bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  request_id      uuid NOT NULL UNIQUE,  -- makes retries safe
  type            text NOT NULL CHECK (type IN ('inventario_inicial','importacion','venta',
                    'renta_salida','renta_retorno','prestamo_salida','prestamo_retorno',
                    'transferencia','cambio_estado','ajuste_entrada','ajuste_salida','reverso')),
  op_date         date NOT NULL,
  client_id       text,  -- companies.id; no FK so deleting a company never alters the ledger
  client_name     text NOT NULL DEFAULT '',
  document        text NOT NULL DEFAULT '',
  reason          text NOT NULL DEFAULT '',
  notes           text NOT NULL DEFAULT '',
  expected_return date,
  origin_op       bigint REFERENCES public.inv_operations(id),          -- return -> rental/loan
  reverses_op     bigint UNIQUE REFERENCES public.inv_operations(id),   -- reverso -> original
  import_id       uuid REFERENCES public.inv_imports(id),
  created_by      uuid NOT NULL,
  created_by_name text NOT NULL,
  created_at      timestamptz NOT NULL DEFAULT now(),
  CHECK ((type = 'reverso') = (reverses_op IS NOT NULL)),
  CHECK (type NOT IN ('ajuste_entrada','ajuste_salida','cambio_estado','reverso') OR btrim(reason) <> ''),
  CHECK (type NOT IN ('venta','renta_salida','prestamo_salida') OR btrim(client_name) <> '')
);
CREATE INDEX IF NOT EXISTS inv_operations_date ON public.inv_operations(op_date, id);
CREATE INDEX IF NOT EXISTS inv_operations_origin ON public.inv_operations(origin_op);

CREATE TABLE IF NOT EXISTS public.inv_entries (
  id        bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  op_id     bigint NOT NULL REFERENCES public.inv_operations(id),
  sku       text NOT NULL REFERENCES public.inv_items(sku),
  location  text NOT NULL REFERENCES public.inv_locations(code),
  condition text NOT NULL CHECK (condition IN ('disponible','muestra','danado')),
  content   text NOT NULL CHECK (content IN ('vacia','con_acumuladores','por_confirmar','no_aplica')),
  qty       integer NOT NULL CHECK (qty <> 0),
  note      text NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS inv_entries_op ON public.inv_entries(op_id);
CREATE INDEX IF NOT EXISTS inv_entries_stock ON public.inv_entries(sku, location, condition, content);

CREATE TABLE IF NOT EXISTS public.inv_balances (
  sku       text NOT NULL REFERENCES public.inv_items(sku),
  location  text NOT NULL REFERENCES public.inv_locations(code),
  condition text NOT NULL,
  content   text NOT NULL,
  qty       integer NOT NULL CHECK (qty >= 0),
  PRIMARY KEY (sku, location, condition, content)
);

CREATE TABLE IF NOT EXISTS public.inv_audit (
  id         bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  table_name text NOT NULL,
  action     text NOT NULL,
  old_row    jsonb,
  new_row    jsonb,
  user_id    uuid,
  at         timestamptz NOT NULL DEFAULT now()
);

-- ── Helpers ──────────────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.inv_role() RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$ SELECT role FROM public.inv_members WHERE user_id = auth.uid() $$;

CREATE OR REPLACE FUNCTION public.inv_require(VARIADIC allowed text[]) RETURNS text
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE member public.inv_members;
BEGIN
  SELECT * INTO member FROM public.inv_members WHERE user_id = auth.uid();
  IF member.user_id IS NULL OR NOT (member.role = ANY(allowed)) THEN
    RAISE EXCEPTION 'Tu usuario no tiene permiso para esta acción.' USING ERRCODE = '42501';
  END IF;
  RETURN member.name;
END $$;

CREATE OR REPLACE FUNCTION public.inv_today() RETURNS date
LANGUAGE sql STABLE SET search_path = ''
AS $$ SELECT (now() AT TIME ZONE 'America/Mexico_City')::date $$;

-- Every entry moves the balance in the same transaction. Stock can never go negative.
CREATE OR REPLACE FUNCTION public.inv_apply_entry() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE available integer; tracks boolean;
BEGIN
  SELECT tracks_content INTO tracks FROM public.inv_items WHERE sku = NEW.sku;
  IF tracks = (NEW.content = 'no_aplica') THEN
    RAISE EXCEPTION '%: el contenido (acumuladores) no corresponde a este producto.', NEW.sku USING ERRCODE = 'P0001';
  END IF;
  IF NEW.qty > 0 THEN
    INSERT INTO public.inv_balances AS b (sku,location,condition,content,qty)
    VALUES (NEW.sku,NEW.location,NEW.condition,NEW.content,NEW.qty)
    ON CONFLICT (sku,location,condition,content) DO UPDATE SET qty = b.qty + EXCLUDED.qty;
  ELSE
    UPDATE public.inv_balances SET qty = qty + NEW.qty
    WHERE sku=NEW.sku AND location=NEW.location AND condition=NEW.condition AND content=NEW.content
      AND qty + NEW.qty >= 0;
    IF NOT FOUND THEN
      SELECT coalesce(sum(qty),0) INTO available FROM public.inv_balances
      WHERE sku=NEW.sku AND location=NEW.location AND condition=NEW.condition AND content=NEW.content;
      RAISE EXCEPTION 'Existencia insuficiente de % en %: hay % y se intentan sacar %.',
        NEW.sku, NEW.location, available, -NEW.qty USING ERRCODE = 'P0001';
    END IF;
  END IF;
  RETURN NEW;
END $$;
CREATE OR REPLACE TRIGGER trg_inv_apply_entry AFTER INSERT ON public.inv_entries
FOR EACH ROW EXECUTE FUNCTION public.inv_apply_entry();

CREATE OR REPLACE FUNCTION public.inv_block_change() RETURNS trigger
LANGUAGE plpgsql SET search_path = ''
AS $$ BEGIN
  RAISE EXCEPTION 'El historial de inventario no se modifica; registra un reverso.' USING ERRCODE = 'P0001';
END $$;
CREATE OR REPLACE TRIGGER trg_inv_entries_immutable BEFORE UPDATE OR DELETE ON public.inv_entries
FOR EACH ROW EXECUTE FUNCTION public.inv_block_change();
CREATE OR REPLACE TRIGGER trg_inv_operations_immutable BEFORE UPDATE OR DELETE ON public.inv_operations
FOR EACH ROW EXECUTE FUNCTION public.inv_block_change();

CREATE OR REPLACE FUNCTION public.inv_log_change() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$ BEGIN
  INSERT INTO public.inv_audit(table_name,action,old_row,new_row,user_id)
  VALUES (TG_TABLE_NAME, TG_OP,
    CASE WHEN TG_OP <> 'INSERT' THEN to_jsonb(OLD) END,
    CASE WHEN TG_OP <> 'DELETE' THEN to_jsonb(NEW) END, auth.uid());
  RETURN NULL;
END $$;
DO $$ DECLARE t text; BEGIN
  FOREACH t IN ARRAY ARRAY['inv_members','inv_items','inv_locations','inv_imports','inv_import_lines'] LOOP
    EXECUTE format('CREATE OR REPLACE TRIGGER trg_%1$s_audit AFTER INSERT OR UPDATE OR DELETE ON public.%1$I
                    FOR EACH ROW EXECUTE FUNCTION public.inv_log_change()', t);
  END LOOP;
END $$;

-- A back-dated operation must not leave any past date with negative stock.
CREATE OR REPLACE FUNCTION public.inv_check_history(p_op bigint) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE bad record;
BEGIN
  SELECT * INTO bad FROM (
    SELECT e.sku, e.location, o.op_date,
           sum(sum(e.qty)) OVER (PARTITION BY e.sku,e.location,e.condition,e.content ORDER BY o.op_date) AS running
    FROM public.inv_entries e JOIN public.inv_operations o ON o.id = e.op_id
    WHERE (e.sku,e.location,e.condition,e.content) IN
          (SELECT x.sku,x.location,x.condition,x.content FROM public.inv_entries x WHERE x.op_id = p_op)
    GROUP BY e.sku,e.location,e.condition,e.content,o.op_date
  ) h WHERE h.running < 0 ORDER BY h.op_date LIMIT 1;
  IF FOUND THEN
    RAISE EXCEPTION 'Con esa fecha, % quedaría en negativo en % el %.',
      bad.sku, bad.location, to_char(bad.op_date,'DD/MM/YYYY') USING ERRCODE = 'P0001';
  END IF;
END $$;

-- Units of a rental/loan still held by the client.
CREATE OR REPLACE FUNCTION public.inv_outstanding(p_origin bigint)
RETURNS TABLE(sku text, condition text, content text, qty bigint)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT e.sku, e.condition, e.content, sum(e.qty)
  FROM public.inv_entries e
  JOIN public.inv_operations o ON o.id = e.op_id
  JOIN public.inv_locations l ON l.code = e.location AND l.kind <> 'bodega'
  WHERE o.id = p_origin OR o.origin_op = p_origin
  GROUP BY 1,2,3 HAVING sum(e.qty) <> 0
$$;

CREATE OR REPLACE FUNCTION public.inv_check_date(p_date date) RETURNS date
LANGUAGE plpgsql STABLE SET search_path = ''
AS $$ BEGIN
  IF p_date IS NULL THEN RAISE EXCEPTION 'La fecha es obligatoria.' USING ERRCODE = 'P0001'; END IF;
  IF p_date > public.inv_today() THEN RAISE EXCEPTION 'La fecha no puede ser futura.' USING ERRCODE = 'P0001'; END IF;
  RETURN p_date;
END $$;

-- ── Write API ────────────────────────────────────────────────────────────────
-- payload: {request_id,type,date,client_id,client_name,document,reason,notes,expected_return,origin_op,
--   lines:[{sku,qty,location,condition,content,to_location,to_condition,to_content,note}]}
CREATE OR REPLACE FUNCTION public.inv_register_movement(payload jsonb) RETURNS bigint
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  op_type text := payload->>'type';
  v_request uuid := (payload->>'request_id')::uuid;
  v_date date;
  v_origin public.inv_operations;
  v_client_id text := payload->>'client_id';
  v_client_name text := btrim(coalesce(payload->>'client_name',''));
  who text; new_id bigint; ln jsonb; n integer := 0;
  v_qty integer; v_sku text; v_from text; v_to text; virtual_code text;
  c1 text; k1 text; c2 text; k2 text;
BEGIN
  IF op_type = 'inventario_inicial' THEN who := public.inv_require('admin');
  ELSE who := public.inv_require('admin','operador'); END IF;
  IF op_type IS NULL OR op_type NOT IN ('inventario_inicial','venta','renta_salida','renta_retorno','prestamo_salida',
      'prestamo_retorno','transferencia','cambio_estado','ajuste_entrada','ajuste_salida') THEN
    RAISE EXCEPTION 'Tipo de movimiento no válido.' USING ERRCODE = 'P0001';
  END IF;
  -- Operations are serialised: history and outstanding checks see a stable ledger.
  PERFORM pg_advisory_xact_lock(hashtext('inv_ledger'));
  SELECT id INTO new_id FROM public.inv_operations WHERE request_id = v_request;
  IF FOUND THEN RETURN new_id; END IF;
  v_date := public.inv_check_date((payload->>'date')::date);
  IF op_type IN ('venta','renta_salida','prestamo_salida') AND v_client_name = '' THEN
    RAISE EXCEPTION 'El cliente es obligatorio.' USING ERRCODE = 'P0001';
  END IF;
  IF op_type IN ('ajuste_entrada','ajuste_salida','cambio_estado') AND btrim(coalesce(payload->>'reason','')) = '' THEN
    RAISE EXCEPTION 'El motivo es obligatorio.' USING ERRCODE = 'P0001';
  END IF;

  IF op_type IN ('renta_salida','renta_retorno','prestamo_salida','prestamo_retorno') THEN
    SELECT code INTO STRICT virtual_code FROM public.inv_locations WHERE kind = split_part(op_type,'_',1);
  END IF;
  IF op_type IN ('renta_retorno','prestamo_retorno') THEN
    SELECT * INTO v_origin FROM public.inv_operations
    WHERE id = (payload->>'origin_op')::bigint AND type = replace(op_type,'retorno','salida');
    IF v_origin.id IS NULL THEN
      RAISE EXCEPTION 'Selecciona la salida que se está devolviendo.' USING ERRCODE = 'P0001';
    END IF;
    IF v_date < v_origin.op_date THEN
      RAISE EXCEPTION 'El retorno no puede ser anterior a la salida.' USING ERRCODE = 'P0001';
    END IF;
    v_client_id := v_origin.client_id; v_client_name := v_origin.client_name;
  END IF;

  INSERT INTO public.inv_operations(request_id,type,op_date,client_id,client_name,document,reason,notes,
    expected_return,origin_op,created_by,created_by_name)
  VALUES (v_request, op_type, v_date, v_client_id, v_client_name, btrim(coalesce(payload->>'document','')),
    btrim(coalesce(payload->>'reason','')), btrim(coalesce(payload->>'notes','')),
    CASE WHEN op_type IN ('renta_salida','prestamo_salida') THEN (payload->>'expected_return')::date END,
    v_origin.id, auth.uid(), who)
  RETURNING id INTO new_id;

  FOR ln IN SELECT value FROM jsonb_array_elements(coalesce(payload->'lines','[]'::jsonb)) LOOP
    n := n + 1;
    IF coalesce(ln->>'qty','') !~ '^[1-9][0-9]{0,8}$' THEN
      RAISE EXCEPTION 'La cantidad debe ser un entero mayor a 0.' USING ERRCODE = 'P0001';
    END IF;
    v_qty := (ln->>'qty')::integer;
    SELECT sku INTO v_sku FROM public.inv_items WHERE sku = upper(btrim(ln->>'sku')) AND (active OR op_type LIKE '%retorno');
    IF v_sku IS NULL THEN RAISE EXCEPTION 'El SKU % no existe o está inactivo.', ln->>'sku' USING ERRCODE = 'P0001'; END IF;
    c1 := ln->>'condition'; k1 := ln->>'content';
    c2 := coalesce(ln->>'to_condition', c1); k2 := coalesce(ln->>'to_content', k1);
    v_from := CASE WHEN op_type IN ('inventario_inicial','ajuste_entrada') THEN NULL
                   WHEN op_type LIKE '%retorno' THEN virtual_code ELSE ln->>'location' END;
    v_to := CASE WHEN op_type IN ('venta','ajuste_salida') THEN NULL
                 WHEN op_type IN ('renta_salida','prestamo_salida') THEN virtual_code
                 WHEN op_type IN ('inventario_inicial','ajuste_entrada','cambio_estado') THEN ln->>'location'
                 ELSE ln->>'to_location' END;
    IF op_type NOT IN ('cambio_estado') AND op_type NOT LIKE '%retorno' THEN c2 := c1; k2 := k1; END IF;
    IF op_type = 'transferencia' AND v_from = v_to THEN
      RAISE EXCEPTION 'La transferencia necesita dos ubicaciones distintas.' USING ERRCODE = 'P0001';
    END IF;
    IF op_type = 'cambio_estado' AND c1 = c2 AND k1 = k2 THEN
      RAISE EXCEPTION '%: elige un estado o contenido distinto al actual.', v_sku USING ERRCODE = 'P0001';
    END IF;
    IF (v_from IS NULL AND op_type NOT IN ('inventario_inicial','ajuste_entrada'))
       OR (v_to IS NULL AND op_type NOT IN ('venta','ajuste_salida'))
       OR EXISTS (SELECT 1 FROM unnest(ARRAY[v_from,v_to]) AS u(code)
                  WHERE u.code IS NOT NULL AND u.code IS DISTINCT FROM virtual_code
                  AND NOT EXISTS (SELECT 1 FROM public.inv_locations l WHERE l.code=u.code AND l.kind='bodega'
                                  AND (l.active OR u.code = v_from))) THEN
      RAISE EXCEPTION '%: selecciona una bodega válida.', v_sku USING ERRCODE = 'P0001';
    END IF;
    IF v_from IS NOT NULL THEN
      INSERT INTO public.inv_entries(op_id,sku,location,condition,content,qty,note)
      VALUES (new_id,v_sku,v_from,c1,k1,-v_qty,coalesce(ln->>'note',''));
    END IF;
    IF v_to IS NOT NULL THEN
      INSERT INTO public.inv_entries(op_id,sku,location,condition,content,qty,note)
      VALUES (new_id,v_sku,v_to,c2,k2,v_qty,coalesce(ln->>'note',''));
    END IF;
  END LOOP;
  IF n = 0 THEN RAISE EXCEPTION 'Agrega al menos un producto.' USING ERRCODE = 'P0001'; END IF;
  IF v_origin.id IS NOT NULL AND EXISTS (SELECT 1 FROM public.inv_outstanding(v_origin.id) q WHERE q.qty < 0) THEN
    RAISE EXCEPTION 'Se están devolviendo más piezas de las que tiene el cliente en esa salida.' USING ERRCODE = 'P0001';
  END IF;
  PERFORM public.inv_check_history(new_id);
  RETURN new_id;
END $$;

-- payload: {request_id,kind,pedimento,import_date,supplier,invoice,currency,fx_rate,*_mxn,notes,
--   received_date,location, lines:[{sku,qty,unit_cost,condition,content}]}
CREATE OR REPLACE FUNCTION public.inv_register_import(payload jsonb) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  who text := public.inv_require('admin','operador');
  v_id uuid := (payload->>'request_id')::uuid;
  v_kind text := payload->>'kind';
  v_location text := payload->>'location';
  op bigint; ln jsonb; n integer := 0; v_sku text;
BEGIN
  IF v_id IS NULL THEN RAISE EXCEPTION 'Falta el identificador de la solicitud.' USING ERRCODE = 'P0001'; END IF;
  PERFORM pg_advisory_xact_lock(hashtext('inv_ledger'));
  IF EXISTS (SELECT 1 FROM public.inv_imports WHERE id = v_id) THEN RETURN v_id; END IF;
  IF v_kind IS NULL OR v_kind NOT IN ('entrada','historica') THEN
    RAISE EXCEPTION 'Tipo de importación no válido.' USING ERRCODE = 'P0001';
  END IF;
  IF btrim(coalesce(payload->>'pedimento','')) = '' THEN RAISE EXCEPTION 'El pedimento es obligatorio.' USING ERRCODE = 'P0001'; END IF;
  IF coalesce((payload->>'fx_rate')::numeric,0) <= 0 THEN RAISE EXCEPTION 'El tipo de cambio debe ser mayor a 0.' USING ERRCODE = 'P0001'; END IF;
  IF EXISTS (SELECT 1 FROM public.inv_imports WHERE pedimento = btrim(payload->>'pedimento')
             AND invoice = btrim(coalesce(payload->>'invoice','')) AND kind = v_kind AND cancelled_at IS NULL) THEN
    RAISE EXCEPTION 'Ese pedimento y factura ya están registrados.' USING ERRCODE = 'P0001';
  END IF;
  INSERT INTO public.inv_imports(id,kind,pedimento,import_date,supplier,invoice,currency,fx_rate,
    freight_mxn,igi_mxn,dta_mxn,prv_mxn,agent_mxn,other_mxn,iva_mxn,notes,created_by,created_by_name)
  VALUES (v_id, v_kind, btrim(payload->>'pedimento'), public.inv_check_date((payload->>'import_date')::date),
    btrim(coalesce(payload->>'supplier','')), btrim(coalesce(payload->>'invoice','')),
    upper(coalesce(payload->>'currency','USD')), (payload->>'fx_rate')::numeric,
    coalesce((payload->>'freight_mxn')::numeric,0), coalesce((payload->>'igi_mxn')::numeric,0),
    coalesce((payload->>'dta_mxn')::numeric,0), coalesce((payload->>'prv_mxn')::numeric,0),
    coalesce((payload->>'agent_mxn')::numeric,0), coalesce((payload->>'other_mxn')::numeric,0),
    coalesce((payload->>'iva_mxn')::numeric,0), btrim(coalesce(payload->>'notes','')), auth.uid(), who);

  IF v_kind = 'entrada' THEN
    IF NOT EXISTS (SELECT 1 FROM public.inv_locations WHERE code = v_location AND kind = 'bodega' AND active) THEN
      RAISE EXCEPTION 'Selecciona la bodega que recibe.' USING ERRCODE = 'P0001';
    END IF;
    INSERT INTO public.inv_operations(request_id,type,op_date,document,import_id,created_by,created_by_name)
    VALUES (v_id,'importacion', public.inv_check_date((payload->>'received_date')::date),
      btrim(payload->>'pedimento'), v_id, auth.uid(), who) RETURNING id INTO op;
  END IF;

  FOR ln IN SELECT value FROM jsonb_array_elements(coalesce(payload->'lines','[]'::jsonb)) LOOP
    n := n + 1;
    IF coalesce(ln->>'qty','') !~ '^[1-9][0-9]{0,8}$' THEN
      RAISE EXCEPTION 'La cantidad debe ser un entero mayor a 0.' USING ERRCODE = 'P0001';
    END IF;
    IF coalesce((ln->>'unit_cost')::numeric,-1) < 0 THEN
      RAISE EXCEPTION '%: falta el costo unitario.', ln->>'sku' USING ERRCODE = 'P0001';
    END IF;
    SELECT sku INTO v_sku FROM public.inv_items WHERE sku = upper(btrim(ln->>'sku'));
    IF v_sku IS NULL THEN RAISE EXCEPTION 'El SKU % no existe.', ln->>'sku' USING ERRCODE = 'P0001'; END IF;
    IF EXISTS (SELECT 1 FROM public.inv_import_lines WHERE import_id = v_id AND sku = v_sku) THEN
      RAISE EXCEPTION '% está repetido; súmalo en un solo renglón.', v_sku USING ERRCODE = 'P0001';
    END IF;
    INSERT INTO public.inv_import_lines(import_id,sku,qty,unit_cost)
    VALUES (v_id, v_sku, (ln->>'qty')::integer, (ln->>'unit_cost')::numeric);
    IF op IS NOT NULL THEN
      INSERT INTO public.inv_entries(op_id,sku,location,condition,content,qty)
      VALUES (op, v_sku, v_location, coalesce(ln->>'condition','disponible'), ln->>'content', (ln->>'qty')::integer);
    END IF;
  END LOOP;
  IF n = 0 THEN RAISE EXCEPTION 'Agrega al menos un producto.' USING ERRCODE = 'P0001'; END IF;
  RETURN v_id;
END $$;

-- Late invoices: costs may change, SKUs and quantities may not. Every change is kept in inv_audit.
CREATE OR REPLACE FUNCTION public.inv_update_import_costs(p_id uuid, payload jsonb) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE ln jsonb;
BEGIN
  PERFORM public.inv_require('admin','operador');
  IF coalesce((payload->>'fx_rate')::numeric,0) <= 0 THEN RAISE EXCEPTION 'El tipo de cambio debe ser mayor a 0.' USING ERRCODE = 'P0001'; END IF;
  UPDATE public.inv_imports SET
    supplier = btrim(coalesce(payload->>'supplier','')), invoice = btrim(coalesce(payload->>'invoice','')),
    currency = upper(payload->>'currency'), fx_rate = (payload->>'fx_rate')::numeric,
    freight_mxn = coalesce((payload->>'freight_mxn')::numeric,0), igi_mxn = coalesce((payload->>'igi_mxn')::numeric,0),
    dta_mxn = coalesce((payload->>'dta_mxn')::numeric,0), prv_mxn = coalesce((payload->>'prv_mxn')::numeric,0),
    agent_mxn = coalesce((payload->>'agent_mxn')::numeric,0), other_mxn = coalesce((payload->>'other_mxn')::numeric,0),
    iva_mxn = coalesce((payload->>'iva_mxn')::numeric,0), notes = btrim(coalesce(payload->>'notes','')), updated_at = now()
  WHERE id = p_id AND cancelled_at IS NULL;
  IF NOT FOUND THEN RAISE EXCEPTION 'La importación no existe o está cancelada.' USING ERRCODE = 'P0001'; END IF;
  FOR ln IN SELECT value FROM jsonb_array_elements(coalesce(payload->'lines','[]'::jsonb)) LOOP
    UPDATE public.inv_import_lines SET unit_cost = (ln->>'unit_cost')::numeric
    WHERE import_id = p_id AND sku = ln->>'sku';
  END LOOP;
END $$;

CREATE OR REPLACE FUNCTION public.inv_reverse_operation(p_request uuid, p_op bigint, p_date date, p_reason text) RETURNS bigint
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE who text := public.inv_require('admin','operador'); original public.inv_operations; new_id bigint;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtext('inv_ledger'));
  SELECT id INTO new_id FROM public.inv_operations WHERE request_id = p_request;
  IF FOUND THEN RETURN new_id; END IF;
  SELECT * INTO original FROM public.inv_operations WHERE id = p_op;
  IF original.id IS NULL OR original.type = 'reverso' THEN
    RAISE EXCEPTION 'Ese movimiento no se puede cancelar.' USING ERRCODE = 'P0001';
  END IF;
  IF original.type = 'inventario_inicial' THEN PERFORM public.inv_require('admin'); END IF;
  IF EXISTS (SELECT 1 FROM public.inv_operations WHERE reverses_op = p_op) THEN
    RAISE EXCEPTION 'Ese movimiento ya fue cancelado.' USING ERRCODE = 'P0001';
  END IF;
  IF btrim(coalesce(p_reason,'')) = '' THEN RAISE EXCEPTION 'El motivo es obligatorio.' USING ERRCODE = 'P0001'; END IF;
  IF public.inv_check_date(p_date) < original.op_date THEN
    RAISE EXCEPTION 'La cancelación no puede ser anterior al movimiento.' USING ERRCODE = 'P0001';
  END IF;
  INSERT INTO public.inv_operations(request_id,type,op_date,client_id,client_name,document,reason,origin_op,
    reverses_op,import_id,created_by,created_by_name)
  VALUES (p_request,'reverso',p_date,original.client_id,original.client_name,original.document,btrim(p_reason),
    CASE WHEN original.type IN ('renta_salida','prestamo_salida') THEN original.id ELSE original.origin_op END,
    p_op,original.import_id,auth.uid(),who) RETURNING id INTO new_id;
  -- Give back first, then take out, so a move between two states nets correctly.
  INSERT INTO public.inv_entries(op_id,sku,location,condition,content,qty,note)
  SELECT new_id,sku,location,condition,content,-qty,note FROM public.inv_entries WHERE op_id = p_op ORDER BY qty, id;
  IF original.type IN ('renta_salida','prestamo_salida')
     AND EXISTS (SELECT 1 FROM public.inv_outstanding(original.id) q WHERE q.qty <> 0) THEN
    RAISE EXCEPTION 'Esa salida ya tiene retornos; cancela primero los retornos.' USING ERRCODE = 'P0001';
  END IF;
  PERFORM public.inv_check_history(new_id);
  RETURN new_id;
END $$;

-- Historical imports carry no stock, so cancelling one only drops its costs.
CREATE OR REPLACE FUNCTION public.inv_cancel_historical_import(p_id uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$ BEGIN
  PERFORM public.inv_require('admin','operador');
  UPDATE public.inv_imports SET cancelled_at = now(), updated_at = now()
  WHERE id = p_id AND kind = 'historica' AND cancelled_at IS NULL;
  IF NOT FOUND THEN RAISE EXCEPTION 'La importación no existe o ya está cancelada.' USING ERRCODE = 'P0001'; END IF;
END $$;

CREATE OR REPLACE FUNCTION public.inv_mark_import_cancelled() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$ BEGIN
  UPDATE public.inv_imports SET cancelled_at = now(), updated_at = now() WHERE id = NEW.import_id;
  RETURN NULL;
END $$;
CREATE OR REPLACE TRIGGER trg_inv_import_reversed AFTER INSERT ON public.inv_operations
FOR EACH ROW WHEN (NEW.type = 'reverso' AND NEW.import_id IS NOT NULL)
EXECUTE FUNCTION public.inv_mark_import_cancelled();

CREATE OR REPLACE FUNCTION public.inv_guard_item() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$ BEGIN
  IF NEW.sku <> OLD.sku THEN RAISE EXCEPTION 'El SKU no se puede cambiar.' USING ERRCODE = 'P0001'; END IF;
  IF NEW.tracks_content <> OLD.tracks_content AND EXISTS (SELECT 1 FROM public.inv_entries WHERE sku = OLD.sku) THEN
    RAISE EXCEPTION 'El producto ya tiene movimientos; no se puede cambiar si lleva acumuladores.' USING ERRCODE = 'P0001';
  END IF;
  IF OLD.active AND NOT NEW.active AND EXISTS (SELECT 1 FROM public.inv_balances WHERE sku = OLD.sku AND qty > 0) THEN
    RAISE EXCEPTION 'El producto todavía tiene existencias.' USING ERRCODE = 'P0001';
  END IF;
  NEW.updated_at := now();
  RETURN NEW;
END $$;
CREATE OR REPLACE TRIGGER trg_inv_guard_item BEFORE UPDATE ON public.inv_items
FOR EACH ROW EXECUTE FUNCTION public.inv_guard_item();

-- ── Permissions ──────────────────────────────────────────────────────────────
DO $$ DECLARE t text; BEGIN
  FOREACH t IN ARRAY ARRAY['inv_members','inv_items','inv_locations','inv_imports','inv_import_lines',
                           'inv_operations','inv_entries','inv_balances','inv_audit'] LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('REVOKE ALL ON public.%I FROM PUBLIC, anon, authenticated', t);
    EXECUTE format('GRANT SELECT ON public.%I TO authenticated', t);
    EXECUTE format('DROP POLICY IF EXISTS %I ON public.%I', t||'_read', t);
  END LOOP;
  FOREACH t IN ARRAY ARRAY['inv_items','inv_locations','inv_imports','inv_import_lines',
                           'inv_operations','inv_entries','inv_balances'] LOOP
    EXECUTE format('CREATE POLICY %I ON public.%I FOR SELECT TO authenticated
                    USING ((SELECT public.inv_role()) IS NOT NULL)', t||'_read', t);
  END LOOP;
END $$;
CREATE POLICY inv_members_read ON public.inv_members FOR SELECT TO authenticated
  USING (user_id = (SELECT auth.uid()) OR (SELECT public.inv_role()) = 'admin');
CREATE POLICY inv_audit_read ON public.inv_audit FOR SELECT TO authenticated
  USING ((SELECT public.inv_role()) IN ('admin','contador'));

GRANT INSERT, UPDATE ON public.inv_items TO authenticated;
DROP POLICY IF EXISTS inv_items_insert ON public.inv_items;
CREATE POLICY inv_items_insert ON public.inv_items FOR INSERT TO authenticated
  WITH CHECK ((SELECT public.inv_role()) IN ('admin','operador'));
DROP POLICY IF EXISTS inv_items_update ON public.inv_items;
CREATE POLICY inv_items_update ON public.inv_items FOR UPDATE TO authenticated
  USING ((SELECT public.inv_role()) IN ('admin','operador'))
  WITH CHECK ((SELECT public.inv_role()) IN ('admin','operador'));

DO $$ DECLARE f record; BEGIN
  FOR f IN SELECT p.oid::regprocedure AS sig, p.proname FROM pg_proc p
           WHERE p.pronamespace = 'public'::regnamespace AND p.proname LIKE 'inv\_%' LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon, authenticated', f.sig);
    IF f.proname IN ('inv_role','inv_register_movement','inv_register_import','inv_update_import_costs',
                     'inv_reverse_operation','inv_cancel_historical_import') THEN
      EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO authenticated', f.sig);
    END IF;
  END LOOP;
END $$;

NOTIFY pgrst, 'reload schema';
COMMIT;
