-- ============================================================================
-- PUP-CRS: Auto-Reserved Class Schedules & Per-Date Cancellations
-- Run ONCE in the Supabase SQL Editor (safe to run again).
-- Run after: schema.sql, schedule_manager.sql, admin_booking_class.sql,
--            notifications.sql, audit_logs.sql, faculty_daily_email.sql.
--
-- What this migration does:
--   1. Adds schedule_cancellations (per-date cancellations of recurring classes).
--   2. Adds cancelled_by and cancellation_remarks to room_reservations.
--   3. Updates create_student_reservation() so uncancelled scheduled classes are
--      treated as already reserved (no manual student reservation needed);
--      cancelled class sessions open the slot for normal pending requests.
--   4. Updates cancel_reservation(p_id, p_remarks) so Students (own + section
--      class bookings), tagged Faculty, and Admins can cancel pending/approved
--      reservations with optional remarks.
--   5. Adds cancel_schedule_session(p_schedule_id, p_date, p_remarks) so
--      section Students, tagged Faculty, and Admins can cancel a single date
--      of a recurring schedule with optional remarks.
--   6. Updates audit log triggers, notification triggers, and faculty daily
--      digest queries to include cancellation remarks and skip cancelled sessions.
-- ============================================================================

-- ---------------------------------------------------------------------------
-- 1. Table: schedule_cancellations
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.schedule_cancellations (
    cancellation_id SERIAL PRIMARY KEY,
    schedule_id INTEGER NOT NULL REFERENCES public.room_schedules(schedule_id) ON DELETE CASCADE,
    cancelled_date DATE NOT NULL,
    cancelled_by UUID REFERENCES public.users(user_id) ON DELETE SET NULL,
    remarks TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    CONSTRAINT uq_schedule_cancellation_date UNIQUE (schedule_id, cancelled_date)
);

CREATE INDEX IF NOT EXISTS idx_schedule_cancellations_date
    ON public.schedule_cancellations (cancelled_date, schedule_id);

ALTER TABLE public.schedule_cancellations ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Authenticated users can view schedule cancellations" ON public.schedule_cancellations;
CREATE POLICY "Authenticated users can view schedule cancellations"
    ON public.schedule_cancellations FOR SELECT
    TO authenticated
    USING (true);

REVOKE ALL ON public.schedule_cancellations FROM anon, authenticated;
GRANT SELECT ON public.schedule_cancellations TO authenticated;

-- ---------------------------------------------------------------------------
-- 2. Columns on room_reservations
-- ---------------------------------------------------------------------------
ALTER TABLE public.room_reservations
    ADD COLUMN IF NOT EXISTS cancelled_by UUID REFERENCES public.users(user_id) ON DELETE SET NULL,
    ADD COLUMN IF NOT EXISTS cancellation_remarks TEXT;

-- ---------------------------------------------------------------------------
-- 3. Auto-reserved schedule enforcement in create_student_reservation()
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.create_student_reservation(
    p_room_id INTEGER,
    p_faculty_id UUID,
    p_subject VARCHAR,
    p_date DATE,
    p_start TIME WITHOUT TIME ZONE,
    p_end TIME WITHOUT TIME ZONE
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_uid UUID := auth.uid();
    v_me RECORD;
    v_class RECORD;
    v_day TEXT;
    v_id INTEGER;
BEGIN
    SELECT role::TEXT AS role, account_status::TEXT AS account_status,
           program_course, year_level, section
    INTO v_me
    FROM public.users
    WHERE user_id = v_uid;

    IF NOT FOUND OR v_me.role <> 'student' OR v_me.account_status <> 'active' THEN
        RAISE EXCEPTION 'Only active students can submit reservation requests.';
    END IF;

    IF EXTRACT(ISODOW FROM p_date) = 7 THEN
        RAISE EXCEPTION 'Reservations are available Monday to Saturday only.';
    END IF;

    IF NOT EXISTS (SELECT 1 FROM public.rooms WHERE room_id = p_room_id AND is_active) THEN
        RAISE EXCEPTION 'This room is not available for reservations.';
    END IF;

    v_day := (ARRAY['monday','tuesday','wednesday','thursday','friday','saturday'])
             [EXTRACT(ISODOW FROM p_date)::INT];

    -- Any uncancelled active class schedule on this date reserves the slot.
    SELECT s.program_course, s.year_level, s.section, s.subject_title,
           s.start_time, s.end_time,
           COALESCE(
               public.program_key(s.program_course) = public.program_key(v_me.program_course)
               AND s.year_level = v_me.year_level
               AND s.section = v_me.section,
               FALSE
           ) AS is_own_class
    INTO v_class
    FROM public.room_schedules s
    WHERE s.room_id = p_room_id
      AND s.is_active
      AND LOWER(s.day_of_week) = v_day
      AND s.start_time < p_end
      AND s.end_time > p_start
      AND NOT EXISTS (
          SELECT 1
          FROM public.schedule_cancellations sc
          WHERE sc.schedule_id = s.schedule_id
            AND sc.cancelled_date = p_date
      )
    ORDER BY s.start_time
    LIMIT 1;

    IF FOUND THEN
        IF v_class.is_own_class THEN
            RAISE EXCEPTION 'This slot is already automatically reserved for your class schedule (% from % to %). No manual reservation is needed.',
                v_class.subject_title,
                to_char(v_class.start_time, 'HH24:MI'),
                to_char(v_class.end_time, 'HH24:MI');
        ELSE
            RAISE EXCEPTION 'Class schedule conflict: this slot is reserved for % (%) from % to %.',
                COALESCE(NULLIF(BTRIM(CONCAT_WS(' ', v_class.program_course,
                    CASE WHEN v_class.year_level IS NOT NULL
                         THEN v_class.year_level::TEXT || '-' || COALESCE(v_class.section::TEXT, '?') END)), ''),
                    'another class'),
                v_class.subject_title,
                to_char(v_class.start_time, 'HH24:MI'),
                to_char(v_class.end_time, 'HH24:MI');
        END IF;
    END IF;

    INSERT INTO public.room_reservations (
        room_id, student_id, faculty_id, subject,
        reservation_date, start_time, end_time,
        status
    ) VALUES (
        p_room_id, v_uid, p_faculty_id, p_subject,
        p_date, p_start, p_end,
        'pending'
    )
    RETURNING reservation_id INTO v_id;

    RETURN jsonb_build_object(
        'reservation_id', v_id,
        'status', 'pending',
        'auto_approved', FALSE,
        'auto_rejected_competing_count', 0
    );
END;
$$;

REVOKE ALL ON FUNCTION public.create_student_reservation(INTEGER, UUID, VARCHAR, DATE, TIME, TIME) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.create_student_reservation(INTEGER, UUID, VARCHAR, DATE, TIME, TIME) TO authenticated;

-- ---------------------------------------------------------------------------
-- 4. Updated cancel_reservation(p_id, p_remarks)
-- ---------------------------------------------------------------------------
DROP FUNCTION IF EXISTS public.cancel_reservation(INTEGER);

CREATE OR REPLACE FUNCTION public.cancel_reservation(
    p_id INTEGER,
    p_remarks TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_user_id UUID := auth.uid();
    v_me RECORD;
    v_target RECORD;
    v_is_section_student BOOLEAN := FALSE;
    v_raw_remarks TEXT := NULLIF(BTRIM(COALESCE(p_remarks, '')), '');
    v_final_remarks TEXT;
BEGIN
    SELECT role::TEXT AS role, account_status::TEXT AS account_status,
           program_course, year_level, section
    INTO v_me
    FROM public.users
    WHERE user_id = v_user_id;

    IF NOT FOUND OR v_me.account_status <> 'active' THEN
        RAISE EXCEPTION 'Unauthorized: Active account required.';
    END IF;

    SELECT * INTO v_target
    FROM public.room_reservations
    WHERE reservation_id = p_id
    FOR UPDATE;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Reservation not found.';
    END IF;

    IF v_me.role = 'student' AND v_target.program_course IS NOT NULL THEN
        v_is_section_student :=
            public.program_key(v_target.program_course) = public.program_key(v_me.program_course)
            AND v_target.year_level = v_me.year_level
            AND v_target.section = v_me.section;
    END IF;

    -- Allowed: owner, tagged faculty, matching-section student (class booking), or admin
    IF v_target.student_id <> v_user_id
       AND v_me.role <> 'admin'
       AND NOT (v_me.role = 'faculty' AND v_target.faculty_id = v_user_id)
       AND NOT v_is_section_student THEN
        RAISE EXCEPTION 'Unauthorized: You cannot cancel this reservation.';
    END IF;

    IF v_target.status NOT IN ('pending', 'approved') THEN
        RAISE EXCEPTION 'Cannot cancel reservation in status "%".', v_target.status;
    END IF;

    IF v_raw_remarks IS NOT NULL THEN
        v_final_remarks := left(v_raw_remarks, 500);
    ELSE
        v_final_remarks := CASE v_me.role
            WHEN 'admin' THEN 'Cancelled by administrator.'
            WHEN 'faculty' THEN 'Cancelled by faculty.'
            ELSE 'Cancelled by student.'
        END;
    END IF;

    UPDATE public.room_reservations
    SET status = 'cancelled',
        responded_at = now(),
        cancelled_by = v_user_id,
        cancellation_remarks = v_final_remarks,
        admin_remarks = v_final_remarks
    WHERE reservation_id = p_id;

    RETURN jsonb_build_object(
        'success', true,
        'status', 'cancelled',
        'remarks', v_final_remarks
    );
END;
$$;

REVOKE ALL ON FUNCTION public.cancel_reservation(INTEGER, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.cancel_reservation(INTEGER, TEXT) TO authenticated;

-- ---------------------------------------------------------------------------
-- 5. Per-date schedule cancellation: cancel_schedule_session()
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.cancel_schedule_session(
    p_schedule_id INTEGER,
    p_date DATE,
    p_remarks TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_uid UUID := auth.uid();
    v_me RECORD;
    v_sched RECORD;
    v_today DATE := (now() AT TIME ZONE 'Asia/Manila')::DATE;
    v_date_day TEXT;
    v_is_section_student BOOLEAN := FALSE;
    v_raw_remarks TEXT := NULLIF(BTRIM(COALESCE(p_remarks, '')), '');
    v_final_remarks TEXT;
    v_cid INTEGER;
BEGIN
    SELECT role::TEXT AS role, account_status::TEXT AS account_status,
           program_course, year_level, section
    INTO v_me
    FROM public.users
    WHERE user_id = v_uid;

    IF NOT FOUND OR v_me.account_status <> 'active' THEN
        RAISE EXCEPTION 'Unauthorized: Active account required.';
    END IF;

    SELECT * INTO v_sched
    FROM public.room_schedules
    WHERE schedule_id = p_schedule_id
      AND is_active = TRUE;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Schedule not found.';
    END IF;

    IF v_me.role = 'student' AND v_sched.program_course IS NOT NULL THEN
        v_is_section_student :=
            public.program_key(v_sched.program_course) = public.program_key(v_me.program_course)
            AND v_sched.year_level = v_me.year_level
            AND v_sched.section = v_me.section;
    END IF;

    IF v_me.role <> 'admin'
       AND NOT (v_me.role = 'faculty' AND v_sched.faculty_id = v_uid)
       AND NOT v_is_section_student THEN
        RAISE EXCEPTION 'Unauthorized: You cannot cancel this class session.';
    END IF;

    IF p_date IS NULL OR p_date < v_today THEN
        RAISE EXCEPTION 'You can only cancel today''s or an upcoming class session.';
    END IF;

    IF p_date > v_today + 7 THEN
        RAISE EXCEPTION 'You can only cancel the upcoming session within the next 7 days.';
    END IF;

    IF EXTRACT(ISODOW FROM p_date) = 7 THEN
        RAISE EXCEPTION 'No classes are scheduled on Sundays.';
    END IF;

    v_date_day := (ARRAY['monday','tuesday','wednesday','thursday','friday','saturday'])
                  [EXTRACT(ISODOW FROM p_date)::INT];

    IF LOWER(v_sched.day_of_week) <> v_date_day THEN
        RAISE EXCEPTION 'The selected date (%) does not match this class''s day (%).',
            to_char(p_date, 'Mon DD, YYYY'), v_sched.day_of_week;
    END IF;

    IF EXISTS (
        SELECT 1 FROM public.schedule_cancellations
        WHERE schedule_id = p_schedule_id AND cancelled_date = p_date
    ) THEN
        RAISE EXCEPTION 'This class session is already cancelled for %.', to_char(p_date, 'Mon DD, YYYY');
    END IF;

    IF v_raw_remarks IS NOT NULL THEN
        v_final_remarks := left(v_raw_remarks, 500);
    ELSE
        v_final_remarks := CASE v_me.role
            WHEN 'admin' THEN 'Cancelled by administrator.'
            WHEN 'faculty' THEN 'Cancelled by faculty.'
            ELSE 'Cancelled by student.'
        END;
    END IF;

    INSERT INTO public.schedule_cancellations (schedule_id, cancelled_date, cancelled_by, remarks)
    VALUES (p_schedule_id, p_date, v_uid, v_final_remarks)
    RETURNING cancellation_id INTO v_cid;

    RETURN jsonb_build_object(
        'cancellation_id', v_cid,
        'schedule_id', p_schedule_id,
        'cancelled_date', p_date,
        'remarks', v_final_remarks
    );
END;
$$;

REVOKE ALL ON FUNCTION public.cancel_schedule_session(INTEGER, DATE, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.cancel_schedule_session(INTEGER, DATE, TEXT) TO authenticated;

-- ---------------------------------------------------------------------------
-- 6. Audit logs: include cancellation actor/remarks & class session cancellations
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.audit_on_reservation_status()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_student RECORD;
    v_actor_name TEXT := NULL;
    v_actor_role TEXT := NULL;
    v_action TEXT;
    v_result TEXT;
    v_verb TEXT;
    v_auto BOOLEAN;
    v_remarks TEXT;
    v_class TEXT;
BEGIN
    BEGIN
        SELECT full_name, program_course, year_level, section INTO v_student
        FROM public.users WHERE user_id = NEW.student_id;

        IF NEW.cancelled_by IS NOT NULL THEN
            SELECT full_name, role::TEXT INTO v_actor_name, v_actor_role
            FROM public.users WHERE user_id = NEW.cancelled_by;
        END IF;

        CASE NEW.status::TEXT
            WHEN 'approved' THEN v_action := 'RESERVATION_APPROVED'; v_result := 'APPROVED';  v_verb := 'Approved';
            WHEN 'rejected' THEN v_action := 'RESERVATION_DECLINED'; v_result := 'DECLINED';  v_verb := 'Declined';
            ELSE                 v_action := 'RESERVATION_CANCELLED'; v_result := 'CANCELLED'; v_verb := 'Cancelled';
        END CASE;

        v_auto := NEW.status = 'rejected' AND COALESCE(NEW.admin_remarks, '') LIKE 'Auto-rejected%';
        v_remarks := COALESCE(NULLIF(NEW.cancellation_remarks, ''), NULLIF(NEW.admin_remarks, ''), '');

        v_class := public.class_label(
            COALESCE(NEW.program_course, v_student.program_course),
            COALESCE(NEW.year_level, v_student.year_level),
            COALESCE(NEW.section, v_student.section)
        );

        PERFORM public.write_audit_log(
            'RESERVATION', v_action, public.room_label(NEW.room_id),
            CASE
                WHEN NEW.status = 'cancelled' AND v_actor_name IS NOT NULL THEN
                    v_actor_name || ' (' || v_actor_role || ') cancelled '
                        || LOWER(OLD.status::TEXT) || ' reservation #' || NEW.reservation_id
                        || ' (' || NEW.subject || ') for '
                        || to_char(NEW.reservation_date, 'Mon DD, YYYY') || ', '
                        || to_char(NEW.start_time, 'HH12:MI AM') || ' - ' || to_char(NEW.end_time, 'HH12:MI AM') || '.'
                        || CASE WHEN v_remarks <> '' THEN ' Remarks: ' || v_remarks ELSE '' END
                ELSE
                    v_verb || ' reservation #' || NEW.reservation_id || ' (' || NEW.subject || ') for '
                        || to_char(NEW.reservation_date, 'Mon DD, YYYY') || ', '
                        || to_char(NEW.start_time, 'HH12:MI AM') || ' - ' || to_char(NEW.end_time, 'HH12:MI AM') || '.'
                        || CASE WHEN v_remarks <> '' AND NEW.status <> 'approved'
                                THEN ' Reason: ' || v_remarks ELSE '' END
            END,
            v_result,
            v_student.full_name,
            v_class,
            v_auto
        );
    EXCEPTION WHEN OTHERS THEN
        RAISE WARNING 'audit_on_reservation_status failed: %', SQLERRM;
        PERFORM public.audit_log_failure('RESERVATION', 'RESERVATION_STATUS', SQLERRM);
    END;
    RETURN NULL;
END;
$$;

CREATE OR REPLACE FUNCTION public.audit_on_schedule_cancellation()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_sched RECORD;
    v_actor RECORD;
    v_faculty_name TEXT;
    v_when TEXT;
BEGIN
    BEGIN
        SELECT * INTO v_sched FROM public.room_schedules WHERE schedule_id = NEW.schedule_id;
        IF NOT FOUND THEN
            RETURN NULL;
        END IF;

        IF NEW.cancelled_by IS NOT NULL THEN
            SELECT full_name, role::TEXT AS role INTO v_actor
            FROM public.users WHERE user_id = NEW.cancelled_by;
        END IF;

        IF v_sched.faculty_id IS NOT NULL THEN
            SELECT full_name INTO v_faculty_name FROM public.users WHERE user_id = v_sched.faculty_id;
        END IF;

        v_when := to_char(NEW.cancelled_date, 'Mon DD, YYYY') || ', '
                  || to_char(v_sched.start_time, 'HH12:MI AM') || ' - '
                  || to_char(v_sched.end_time, 'HH12:MI AM');

        PERFORM public.write_audit_log(
            'SCHEDULE',
            'SCHEDULE_SESSION_CANCELLED',
            public.room_label(v_sched.room_id),
            COALESCE(v_actor.full_name, 'User') || COALESCE(' (' || v_actor.role || ')', '')
                || ' cancelled scheduled class (' || v_sched.subject_title
                || COALESCE(' - ' || NULLIF(v_sched.subject_code, ''), '') || ') for '
                || v_when || '.'
                || CASE WHEN COALESCE(NEW.remarks, '') <> '' THEN ' Remarks: ' || NEW.remarks ELSE '' END,
            'CANCELLED',
            COALESCE(v_faculty_name, v_actor.full_name),
            public.class_label(v_sched.program_course, v_sched.year_level, v_sched.section)
        );
    EXCEPTION WHEN OTHERS THEN
        RAISE WARNING 'audit_on_schedule_cancellation failed: %', SQLERRM;
        PERFORM public.audit_log_failure('SCHEDULE', 'SCHEDULE_SESSION_CANCELLED', SQLERRM);
    END;
    RETURN NULL;
END;
$$;

DROP TRIGGER IF EXISTS audit_schedule_cancellation ON public.schedule_cancellations;
CREATE TRIGGER audit_schedule_cancellation
    AFTER INSERT ON public.schedule_cancellations
    FOR EACH ROW
    EXECUTE FUNCTION public.audit_on_schedule_cancellation();

-- ---------------------------------------------------------------------------
-- 7. Notifications: reservation cancellations (with remarks) + class cancellations
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.notify_on_reservation_status()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_student TEXT;
    v_actor_id UUID := COALESCE(NEW.cancelled_by, auth.uid());
    v_actor RECORD;
    v_room TEXT;
    v_when TEXT;
    v_label TEXT;
    v_reason TEXT := '';
    v_sec_student RECORD;
BEGIN
    BEGIN
        v_label := CASE NEW.status::TEXT
                       WHEN 'approved' THEN 'approved'
                       WHEN 'rejected' THEN 'declined'
                       ELSE 'cancelled'
                   END;

        SELECT full_name INTO v_student FROM public.users WHERE user_id = NEW.student_id;
        SELECT 'Room ' || room_number INTO v_room FROM public.rooms WHERE room_id = NEW.room_id;

        IF v_actor_id IS NOT NULL THEN
            SELECT full_name, role::TEXT AS role INTO v_actor FROM public.users WHERE user_id = v_actor_id;
        END IF;

        v_student := COALESCE(v_student, 'A student');
        v_room := COALESCE(v_room, 'a room');
        v_when := to_char(NEW.reservation_date, 'Mon DD, YYYY') || ', '
                  || to_char(NEW.start_time, 'HH12:MI AM') || ' - ' || to_char(NEW.end_time, 'HH12:MI AM');

        IF NEW.status IN ('rejected', 'cancelled') AND COALESCE(NEW.admin_remarks, '') <> '' THEN
            v_reason := ' Remarks: ' || NEW.admin_remarks;
        END IF;

        -- Notify requester (unless they cancelled it themselves)
        IF NOT (NEW.status = 'cancelled' AND v_actor_id IS NOT DISTINCT FROM NEW.student_id) THEN
            PERFORM public.push_notification(
                NEW.student_id,
                'reservation_' || v_label,
                'Reservation ' || v_label,
                'Your reservation for ' || v_room || ' on ' || v_when || ' (' || NEW.subject || ') was ' || v_label
                    || CASE WHEN NEW.status = 'cancelled' AND v_actor.full_name IS NOT NULL
                            THEN ' by ' || v_actor.full_name || ' (' || v_actor.role || ')' ELSE '' END
                    || '.' || v_reason,
                'my-reservations.html',
                NEW.reservation_id
            );
        END IF;

        -- For admin class bookings cancelled by faculty/student/admin, notify section students
        IF NEW.status = 'cancelled' AND NEW.program_course IS NOT NULL AND NEW.year_level IS NOT NULL AND NEW.section IS NOT NULL THEN
            FOR v_sec_student IN
                SELECT user_id FROM public.users
                WHERE role = 'student'
                  AND account_status = 'active'
                  AND year_level = NEW.year_level
                  AND section = NEW.section
                  AND public.program_key(program_course) = public.program_key(NEW.program_course)
                  AND user_id IS DISTINCT FROM v_actor_id
                  AND user_id IS DISTINCT FROM NEW.student_id
            LOOP
                PERFORM public.push_notification(
                    v_sec_student.user_id,
                    'reservation_cancelled',
                    'Class reservation cancelled',
                    'The class reservation for ' || v_room || ' on ' || v_when || ' (' || NEW.subject || ') was cancelled'
                        || CASE WHEN v_actor.full_name IS NOT NULL THEN ' by ' || v_actor.full_name ELSE '' END
                        || '.' || v_reason,
                    'my-reservations.html',
                    NEW.reservation_id
                );
            END LOOP;
        END IF;

        -- Notify tagged faculty (unless the faculty cancelled it themselves)
        IF NEW.faculty_id IS NOT NULL AND NOT (NEW.status = 'cancelled' AND v_actor_id IS NOT DISTINCT FROM NEW.faculty_id) THEN
            PERFORM public.push_notification(
                NEW.faculty_id,
                'faculty_reservation_' || v_label,
                'Tagged reservation ' || v_label,
                COALESCE(v_actor.full_name, v_student) || '''s reservation for ' || v_room || ' on ' || v_when
                    || ' (' || NEW.subject || ') was ' || v_label || '.' || v_reason,
                'schedule.html',
                NEW.reservation_id
            );
        END IF;
    EXCEPTION WHEN OTHERS THEN
        RAISE WARNING 'notify_on_reservation_status failed: %', SQLERRM;
    END;
    RETURN NULL;
END;
$$;

CREATE OR REPLACE FUNCTION public.notify_on_schedule_cancellation()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_sched RECORD;
    v_actor RECORD;
    v_room TEXT;
    v_when TEXT;
    v_remarks TEXT;
    v_student RECORD;
BEGIN
    BEGIN
        SELECT * INTO v_sched FROM public.room_schedules WHERE schedule_id = NEW.schedule_id;
        IF NOT FOUND THEN
            RETURN NULL;
        END IF;

        IF NEW.cancelled_by IS NOT NULL THEN
            SELECT full_name, role::TEXT AS role INTO v_actor
            FROM public.users WHERE user_id = NEW.cancelled_by;
        END IF;

        SELECT 'Room ' || room_number INTO v_room FROM public.rooms WHERE room_id = v_sched.room_id;
        v_room := COALESCE(v_room, 'a room');
        v_when := to_char(NEW.cancelled_date, 'Mon DD, YYYY') || ', '
                  || to_char(v_sched.start_time, 'HH12:MI AM') || ' - ' || to_char(v_sched.end_time, 'HH12:MI AM');
        v_remarks := CASE WHEN COALESCE(NEW.remarks, '') <> '' THEN ' Remarks: ' || NEW.remarks ELSE '' END;

        -- Notify tagged faculty (unless faculty cancelled it themselves)
        IF v_sched.faculty_id IS NOT NULL AND v_sched.faculty_id IS DISTINCT FROM NEW.cancelled_by THEN
            PERFORM public.push_notification(
                v_sched.faculty_id,
                'schedule_session_cancelled',
                'Class session cancelled',
                COALESCE(v_actor.full_name, 'A student') || ' cancelled the ' || v_sched.subject_title
                    || ' session in ' || v_room || ' on ' || v_when || '.' || v_remarks,
                'schedule.html',
                NULL,
                v_sched.schedule_id
            );
        END IF;

        -- Notify active students of that section (excluding the student who cancelled)
        IF v_sched.program_course IS NOT NULL AND v_sched.year_level IS NOT NULL AND v_sched.section IS NOT NULL THEN
            FOR v_student IN
                SELECT user_id FROM public.users
                WHERE role = 'student'
                  AND account_status = 'active'
                  AND year_level = v_sched.year_level
                  AND section = v_sched.section
                  AND public.program_key(program_course) = public.program_key(v_sched.program_course)
                  AND user_id IS DISTINCT FROM NEW.cancelled_by
            LOOP
                PERFORM public.push_notification(
                    v_student.user_id,
                    'schedule_session_cancelled',
                    'Class session cancelled',
                    'Your ' || v_sched.subject_title || ' session in ' || v_room || ' on ' || v_when
                        || ' was cancelled' || CASE WHEN v_actor.full_name IS NOT NULL THEN ' by ' || v_actor.full_name ELSE '' END
                        || '.' || v_remarks,
                    'my-reservations.html',
                    NULL,
                    v_sched.schedule_id
                );
            END LOOP;
        END IF;
    EXCEPTION WHEN OTHERS THEN
        RAISE WARNING 'notify_on_schedule_cancellation failed: %', SQLERRM;
    END;
    RETURN NULL;
END;
$$;

DROP TRIGGER IF EXISTS notify_schedule_cancellation ON public.schedule_cancellations;
CREATE TRIGGER notify_schedule_cancellation
    AFTER INSERT ON public.schedule_cancellations
    FOR EACH ROW
    EXECUTE FUNCTION public.notify_on_schedule_cancellation();

-- ---------------------------------------------------------------------------
-- 8. Faculty Daily Email: skip cancelled class sessions
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.get_daily_faculty_unreserved_schedules(
    p_date DATE DEFAULT (now() AT TIME ZONE 'Asia/Manila')::DATE
)
RETURNS TABLE (
    faculty_id UUID,
    faculty_name TEXT,
    faculty_email TEXT,
    schedule_id INTEGER,
    room_id INTEGER,
    room_number TEXT,
    room_name TEXT,
    start_time TIME WITHOUT TIME ZONE,
    end_time TIME WITHOUT TIME ZONE,
    program_course TEXT,
    year_level SMALLINT,
    section SMALLINT,
    course_section TEXT,
    subject_code TEXT,
    subject_title TEXT
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
    SELECT
        f.user_id AS faculty_id,
        f.full_name AS faculty_name,
        f.pup_webmail AS faculty_email,
        s.schedule_id,
        s.room_id,
        rm.room_number,
        rm.room_name,
        s.start_time,
        s.end_time,
        s.program_course,
        s.year_level,
        s.section,
        s.course_section,
        s.subject_code,
        s.subject_title
    FROM public.room_schedules s
    INNER JOIN public.users f
        ON f.user_id = s.faculty_id
       AND f.role = 'faculty'
       AND f.account_status = 'active'
    LEFT JOIN public.rooms rm
        ON rm.room_id = s.room_id
    WHERE s.is_active = TRUE
      AND LOWER(s.day_of_week) = LOWER(TO_CHAR(p_date, 'FMDay'))
      AND NOT EXISTS (
          SELECT 1
          FROM public.schedule_cancellations sc
          WHERE sc.schedule_id = s.schedule_id
            AND sc.cancelled_date = p_date
      )
      AND NOT EXISTS (
          SELECT 1
          FROM public.room_reservations r
          WHERE r.faculty_id = s.faculty_id
            AND r.room_id = s.room_id
            AND r.reservation_date = p_date
            AND r.status IN ('approved', 'pending')
            AND r.start_time < s.end_time
            AND r.end_time > s.start_time
      )
    ORDER BY f.user_id ASC, s.start_time ASC, s.end_time ASC, s.schedule_id ASC;
$$;
