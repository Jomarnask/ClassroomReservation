-- ============================================================================
-- all_rooms_occupied_slots.sql
-- Run ONCE in the Supabase SQL Editor (safe to re-run).
--
-- Returns approved reservations and uncancelled scheduled classes across all
-- active rooms for a given date. Uses SECURITY DEFINER so Faculty (whose
-- room_schedules SELECT RLS restricts them to their own classes) still see
-- accurate occupied/fully-booked room statuses on Browse Rooms.
-- ============================================================================

CREATE OR REPLACE FUNCTION public.get_all_rooms_occupied_slots(p_date DATE)
RETURNS TABLE (
    room_id INTEGER,
    reservation_date DATE,
    start_time TIME WITHOUT TIME ZONE,
    end_time TIME WITHOUT TIME ZONE,
    status TEXT
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
    IF auth.uid() IS NULL OR NOT EXISTS (
        SELECT 1
        FROM public.users u
        WHERE u.user_id = auth.uid()
          AND u.account_status = 'active'
    ) THEN
        RAISE EXCEPTION 'Unauthorized: Active account required.';
    END IF;

    RETURN QUERY
    SELECT
        r.room_id,
        r.reservation_date,
        r.start_time,
        r.end_time,
        r.status::TEXT AS status
    FROM public.room_reservations r
    INNER JOIN public.rooms rm ON rm.room_id = r.room_id
    WHERE rm.is_active = TRUE
      AND r.reservation_date = p_date
      AND r.status = 'approved'

    UNION ALL

    SELECT
        s.room_id,
        p_date AS reservation_date,
        s.start_time,
        s.end_time,
        'class'::TEXT AS status
    FROM public.room_schedules s
    INNER JOIN public.rooms rm ON rm.room_id = s.room_id
    WHERE rm.is_active = TRUE
      AND s.is_active = TRUE
      AND LOWER(s.day_of_week) = LOWER(TRIM(to_char(p_date, 'FMDay')))
      AND NOT EXISTS (
          SELECT 1
          FROM public.schedule_cancellations sc
          WHERE sc.schedule_id = s.schedule_id
            AND sc.cancelled_date = p_date
      );
END;
$$;

REVOKE ALL ON FUNCTION public.get_all_rooms_occupied_slots(DATE) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_all_rooms_occupied_slots(DATE) TO authenticated;
