-- ============================================================================
-- PUP-CRS: Password Reset Audit Log Function
-- Run ONCE in the Supabase SQL Editor (after audit_logs.sql).
--
-- Records self-service password reset completions under the 'AUTH' category.
-- Uses auth.uid() inside a SECURITY DEFINER function so an authenticated user
-- can only log their own reset event without gaining write access to audit_logs.
-- ============================================================================

CREATE OR REPLACE FUNCTION public.log_password_reset()
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_uid UUID := auth.uid();
    v_name TEXT;
    v_program TEXT;
    v_year SMALLINT;
    v_section SMALLINT;
    v_class TEXT;
BEGIN
    IF v_uid IS NULL THEN
        RAISE EXCEPTION 'Authentication required to log password reset.';
    END IF;

    SELECT full_name, program_course, year_level, section
      INTO v_name, v_program, v_year, v_section
      FROM public.users
     WHERE user_id = v_uid;

    v_class := public.class_label(v_program, v_year, v_section);

    PERFORM public.write_audit_log(
        'AUTH',
        'PASSWORD_RESET',
        NULL,
        'User completed a self-service password reset.',
        'SUCCESS',
        v_name,
        v_class
    );
EXCEPTION WHEN OTHERS THEN
    PERFORM public.audit_log_failure('AUTH', 'PASSWORD_RESET', SQLERRM);
END;
$$;

REVOKE ALL ON FUNCTION public.log_password_reset() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.log_password_reset() TO authenticated;
