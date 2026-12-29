-- Complete coolers: a cooler and the accumulator set inside it count as one physical piece.
-- Both keep their own SKU and cost. inv_items.kit names the size they share, and a set that travels
-- inside a cooler has content 'en_hielera' (a loose set keeps 'no_aplica').
-- Run after 2026-12-29_crm_sign_in.sql (and again if 2026-12-29_inventory_module.sql is ever re-run).
BEGIN;

ALTER TABLE public.inv_items ADD COLUMN IF NOT EXISTS kit text CHECK (btrim(kit) <> '');

ALTER TABLE public.inv_entries DROP CONSTRAINT IF EXISTS inv_entries_content_check;
ALTER TABLE public.inv_entries ADD CONSTRAINT inv_entries_content_check
  CHECK (content IN ('vacia','con_acumuladores','por_confirmar','no_aplica','en_hielera'));

-- Same as before, plus 'en_hielera' for sets that belong to a kit.
CREATE OR REPLACE FUNCTION public.inv_apply_entry() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE available integer; tracks boolean; v_kit text;
BEGIN
  SELECT tracks_content, kit INTO tracks, v_kit FROM public.inv_items WHERE sku = NEW.sku;
  IF tracks = (NEW.content IN ('no_aplica','en_hielera')) OR (NEW.content = 'en_hielera' AND v_kit IS NULL) THEN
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

-- Checked when the operation is complete: every full cooler of a kit has exactly one set inside.
CREATE OR REPLACE FUNCTION public.inv_check_kit() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE v_kit text; full_boxes bigint; sets_inside bigint;
BEGIN
  SELECT kit INTO v_kit FROM public.inv_items WHERE sku = NEW.sku;
  IF v_kit IS NULL THEN RETURN NULL; END IF;
  SELECT coalesce(sum(b.qty) FILTER (WHERE b.content = 'con_acumuladores'),0),
         coalesce(sum(b.qty) FILTER (WHERE b.content = 'en_hielera'),0)
  INTO full_boxes, sets_inside
  FROM public.inv_balances b JOIN public.inv_items i ON i.sku = b.sku
  WHERE i.kit = v_kit AND b.location = NEW.location AND b.condition = NEW.condition;
  IF full_boxes <> sets_inside THEN
    RAISE EXCEPTION '%: una hielera completa se mueve junto con su set de acumuladores. Recarga la página y vuelve a intentarlo.', NEW.sku
      USING ERRCODE = 'P0001';
  END IF;
  RETURN NULL;
END $$;
DROP TRIGGER IF EXISTS trg_inv_check_kit ON public.inv_entries;
CREATE CONSTRAINT TRIGGER trg_inv_check_kit AFTER INSERT ON public.inv_entries
DEFERRABLE INITIALLY DEFERRED FOR EACH ROW
WHEN (NEW.content IN ('con_acumuladores','en_hielera'))
EXECUTE FUNCTION public.inv_check_kit();

-- Same as before, plus the kit. Maintenance from the SQL editor (no signed-in person) may still set it.
CREATE OR REPLACE FUNCTION public.inv_guard_item() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$ BEGIN
  IF NEW.sku <> OLD.sku THEN RAISE EXCEPTION 'El SKU no se puede cambiar.' USING ERRCODE = 'P0001'; END IF;
  IF NEW.tracks_content <> OLD.tracks_content AND EXISTS (SELECT 1 FROM public.inv_entries WHERE sku = OLD.sku) THEN
    RAISE EXCEPTION 'El producto ya tiene movimientos; no se puede cambiar si lleva acumuladores.' USING ERRCODE = 'P0001';
  END IF;
  IF NEW.kit IS DISTINCT FROM OLD.kit AND auth.uid() IS NOT NULL
     AND EXISTS (SELECT 1 FROM public.inv_entries WHERE sku = OLD.sku) THEN
    RAISE EXCEPTION 'El producto ya tiene movimientos; no se puede cambiar su medida.' USING ERRCODE = 'P0001';
  END IF;
  IF OLD.active AND NOT NEW.active AND EXISTS (SELECT 1 FROM public.inv_balances WHERE sku = OLD.sku AND qty > 0) THEN
    RAISE EXCEPTION 'El producto todavía tiene existencias.' USING ERRCODE = 'P0001';
  END IF;
  NEW.updated_at := now();
  RETURN NEW;
END $$;

REVOKE ALL ON FUNCTION public.inv_apply_entry(), public.inv_check_kit(), public.inv_guard_item() FROM PUBLIC, anon, authenticated;

NOTIFY pgrst, 'reload schema';
COMMIT;
