-- ============================================================================
-- enforce_lead_time.sql
-- Documents the 2-hour student reservation lead-time trigger on room_reservations.
-- Matches the live database trigger and function (idempotent / safe to re-run).
-- ============================================================================

CREATE OR REPLACE FUNCTION public.enforce_reservation_lead_time()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_role TEXT;
    v_now TIMESTAMP := date_trunc('minute', now() AT TIME ZONE 'Asia/Manila');
BEGIN
    IF auth.uid() IS NULL THEN
        RETURN NEW;  -- SQL editor or a system routine
    END IF;

    SELECT role::TEXT INTO v_role FROM public.users WHERE user_id = auth.uid();

    IF v_role = 'student'
       AND (NEW.reservation_date + NEW.start_time) < v_now + INTERVAL '120 minutes' THEN
        RAISE EXCEPTION 'Reservations must be requested at least 2 hours before the start time.';
    END IF;

    RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS enforce_lead_time ON public.room_reservations;
CREATE TRIGGER enforce_lead_time
    BEFORE INSERT ON public.room_reservations
    FOR EACH ROW EXECUTE FUNCTION public.enforce_reservation_lead_time();
