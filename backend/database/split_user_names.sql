-- ============================================================================
-- split_user_names.sql
-- Run ONCE in the Supabase SQL Editor (safe to re-run, non-destructive).
--
-- Adds nullable name component columns (last_name, first_name, middle_name,
-- suffix) to public.users while keeping full_name intact for all existing
-- records, queries, triggers, and emails.
-- New registrations store all name parts in ALL CAPS and assemble full_name
-- in ALL CAPS as: "SURNAME, FIRST NAME M., SUFFIX" (omitting missing parts).
-- ============================================================================

ALTER TABLE public.users
    ADD COLUMN IF NOT EXISTS last_name TEXT,
    ADD COLUMN IF NOT EXISTS first_name TEXT,
    ADD COLUMN IF NOT EXISTS middle_name TEXT,
    ADD COLUMN IF NOT EXISTS suffix TEXT;

CREATE OR REPLACE FUNCTION public.handle_new_auth_user()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_raw_role TEXT;
    v_role user_role;
    v_email TEXT;
    v_last_name TEXT;
    v_first_name TEXT;
    v_middle_name TEXT;
    v_suffix TEXT;
    v_middle_initial TEXT;
    v_full_name TEXT;
BEGIN
    v_email := LOWER(COALESCE(NEW.email, ''));
    v_raw_role := LOWER(COALESCE(NEW.raw_user_meta_data->>'role', 'student'));

    IF v_raw_role = 'admin' THEN
        v_role := 'admin'::user_role;
        IF NOT v_email LIKE '%@pup.edu.ph' THEN
            RAISE EXCEPTION 'Admin accounts must use official @pup.edu.ph email.';
        END IF;
    ELSIF v_raw_role = 'faculty' THEN
        v_role := 'faculty'::user_role;
        IF NOT v_email LIKE '%@pup.edu.ph' THEN
            RAISE EXCEPTION 'Faculty accounts must use official @pup.edu.ph email.';
        END IF;
    ELSE
        v_role := 'student'::user_role;
        IF NOT v_email LIKE '%@iskolarngbayan.pup.edu.ph' THEN
            RAISE EXCEPTION 'Student accounts must use official @iskolarngbayan.pup.edu.ph email.';
        END IF;
    END IF;

    -- Auto-confirm the user in auth.users so NO confirmation email is needed
    UPDATE auth.users
    SET email_confirmed_at = COALESCE(email_confirmed_at, now())
    WHERE id = NEW.id;

    v_last_name := UPPER(NULLIF(BTRIM(regexp_replace(COALESCE(NEW.raw_user_meta_data->>'last_name', ''), '\s+', ' ', 'g')), ''));
    v_first_name := UPPER(NULLIF(BTRIM(regexp_replace(COALESCE(NEW.raw_user_meta_data->>'first_name', ''), '\s+', ' ', 'g')), ''));
    v_middle_name := UPPER(NULLIF(BTRIM(regexp_replace(COALESCE(NEW.raw_user_meta_data->>'middle_name', ''), '\s+', ' ', 'g')), ''));
    v_suffix := UPPER(NULLIF(BTRIM(regexp_replace(COALESCE(NEW.raw_user_meta_data->>'suffix', ''), '\s+', ' ', 'g')), ''));

    IF v_last_name IS NOT NULL AND (
        char_length(v_last_name) > 60
        OR v_last_name !~ '^[A-Za-zÀ-ÖØ-öø-ÿ]+\.?([ ''-][A-Za-zÀ-ÖØ-öø-ÿ]+\.?)*$'
    ) THEN
        RAISE EXCEPTION 'Surname may only contain letters, spaces, hyphens (-), apostrophes (''), and periods (.).';
    END IF;

    IF v_first_name IS NOT NULL AND (
        char_length(v_first_name) > 60
        OR v_first_name !~ '^[A-Za-zÀ-ÖØ-öø-ÿ]+\.?([ ''-][A-Za-zÀ-ÖØ-öø-ÿ]+\.?)*$'
    ) THEN
        RAISE EXCEPTION 'First Name may only contain letters, spaces, hyphens (-), apostrophes (''), and periods (.).';
    END IF;

    IF v_middle_name IS NOT NULL AND (
        char_length(v_middle_name) > 60
        OR v_middle_name !~ '^[A-Za-zÀ-ÖØ-öø-ÿ]+\.?([ ''-][A-Za-zÀ-ÖØ-öø-ÿ]+\.?)*$'
    ) THEN
        RAISE EXCEPTION 'Middle Name may only contain letters, spaces, hyphens (-), apostrophes (''), and periods (.).';
    END IF;

    IF v_suffix IS NOT NULL AND (
        char_length(v_suffix) > 10
        OR v_suffix !~ '^[A-Za-z]+([ .-][A-Za-z]+)*\.?$'
    ) THEN
        RAISE EXCEPTION 'Suffix may only contain letters and an optional period (e.g. JR., SR., II, III).';
    END IF;

    IF v_last_name IS NOT NULL AND v_first_name IS NOT NULL THEN
        v_middle_initial := CASE
            WHEN v_middle_name IS NOT NULL THEN LEFT(v_middle_name, 1) || '.'
            ELSE NULL
        END;
        v_full_name := v_last_name || ', ' || v_first_name
            || COALESCE(' ' || v_middle_initial, '')
            || COALESCE(', ' || v_suffix, '');
    ELSE
        v_full_name := UPPER(COALESCE(NULLIF(BTRIM(COALESCE(NEW.raw_user_meta_data->>'full_name', '')), ''), 'UNNAMED USER'));
    END IF;

    INSERT INTO public.users (
        user_id,
        full_name,
        last_name,
        first_name,
        middle_name,
        suffix,
        pup_webmail,
        role,
        account_status,
        student_number,
        program_course,
        year_level,
        section
    ) VALUES (
        NEW.id,
        v_full_name,
        v_last_name,
        v_first_name,
        v_middle_name,
        v_suffix,
        v_email,
        v_role,
        'pending'::account_status_type,
        COALESCE(NEW.raw_user_meta_data->>'student_number', 'N/A'),
        NEW.raw_user_meta_data->>'program',
        NULLIF(NEW.raw_user_meta_data->>'year_level', '')::SMALLINT,
        NULLIF(NEW.raw_user_meta_data->>'section', '')::SMALLINT
    )
    ON CONFLICT (user_id) DO UPDATE SET
        full_name = EXCLUDED.full_name,
        last_name = COALESCE(EXCLUDED.last_name, public.users.last_name),
        first_name = COALESCE(EXCLUDED.first_name, public.users.first_name),
        middle_name = COALESCE(EXCLUDED.middle_name, public.users.middle_name),
        suffix = COALESCE(EXCLUDED.suffix, public.users.suffix),
        pup_webmail = EXCLUDED.pup_webmail,
        updated_at = now();

    RETURN NEW;
END;
$$;
