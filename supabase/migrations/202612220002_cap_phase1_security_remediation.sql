BEGIN;

-- Cap DDL lock wait so a busy production table fails cleanly instead of queuing
-- behind a long transaction (L-6).
SET LOCAL lock_timeout = '5s';

-- ============================================================================
-- CAP Phase 1 — focused SQL security remediation
-- Additive follow-up to 202612220001_cap_phase1_settings.sql.
--
-- Fixes:
--   H-1  Direct authenticated writes to cap_settings (including
--        final_submission_deadline) are revoked. Cycle create/update runs
--        through the admin-verified admin_save_cap_cycle() RPC.
--   H-2  Direct authenticated writes to module_settings.value are revoked.
--        Module switches must use the admin-verified
--        admin_set_cap_module_enabled() RPC.
--   M-4  cap_audit_log records immutable actor_email / actor_role snapshots,
--        keeps actor_id after auth user deletion (FK removed), captures
--        module_settings updated_by / updated_at, and rejects UPDATE/DELETE/
--        TRUNCATE through append-only triggers.
--   L-1  Repeated emergency close is rejected instead of overwriting the
--        recorded reason while keeping the original timestamp.
--   L-2  Emergency close/lift RPCs require the target cycle to be active.
--   L-3  admin_save_cap_cycle() validates window ordering and that the final
--        deadline is not before registration/option entry opens, server-side.
--   L-6  SET LOCAL lock_timeout above.
--
-- Safety:
--   * Does NOT enable CAP Registration or the Option Form.
--   * Does NOT update, delete, or seed any module_settings / cap_settings row.
--   * Does NOT modify existing cap_audit_log rows.
--   * Preserves submit_cap_registration(), save_cap_options(), the permanent
--     Option Form lock, and all examination / profile behavior.
--   * Does not rely on unknown live cap_settings/module_settings write RLS
--     policies: direct INSERT/UPDATE privileges are revoked from every client
--     role, and SECURITY DEFINER RPCs perform the writes with admin checks.
--
-- M-3 RELEASE NOTE: the Phase 1 migration inserts cap_option_form_enabled with
-- value 'false'::jsonb (ON CONFLICT DO NOTHING). It defaults to OFF; after
-- applying migrations an admin must explicitly enable the Option Form switch if
-- it should be available. See supabase/release-notes/ for details.
-- ============================================================================

-- ----------------------------------------------------------------------------
-- H-1: admin-verified cycle mutation RPC and removal of direct write grants
-- ----------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.admin_save_cap_cycle(
  p_id uuid,
  p_name text,
  p_registration_opens_at timestamptz,
  p_registration_closes_at timestamptz,
  p_option_form_opens_at timestamptz,
  p_option_form_closes_at timestamptz,
  p_final_submission_deadline timestamptz
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
  v_name text := btrim(coalesce(p_name, ''));
  v_id uuid;
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM public.profiles p
    WHERE p.id = (SELECT auth.uid())
      AND p.role IN ('admin', 'super_admin')
  ) THEN
    RAISE EXCEPTION 'Admin access required';
  END IF;
  IF char_length(v_name) < 1 OR char_length(v_name) > 100 THEN
    RAISE EXCEPTION 'A CAP cycle name between 1 and 100 characters is required';
  END IF;
  IF p_registration_opens_at IS NOT NULL
     AND p_registration_closes_at IS NOT NULL
     AND p_registration_opens_at > p_registration_closes_at THEN
    RAISE EXCEPTION 'Registration opening time must be before its closing time';
  END IF;
  IF p_option_form_opens_at IS NOT NULL
     AND p_option_form_closes_at IS NOT NULL
     AND p_option_form_opens_at > p_option_form_closes_at THEN
    RAISE EXCEPTION 'Option form opening time must be before its closing time';
  END IF;
  IF p_final_submission_deadline IS NOT NULL AND (
    (p_registration_opens_at IS NOT NULL AND p_final_submission_deadline < p_registration_opens_at)
    OR (p_option_form_opens_at IS NOT NULL AND p_final_submission_deadline < p_option_form_opens_at)
  ) THEN
    RAISE EXCEPTION 'The final submission deadline cannot be before registration or option entry opens';
  END IF;

  IF p_id IS NULL THEN
    INSERT INTO public.cap_settings (
      name,
      registration_opens_at,
      registration_closes_at,
      option_form_opens_at,
      option_form_closes_at,
      final_submission_deadline,
      is_active
    )
    VALUES (
      v_name,
      p_registration_opens_at,
      p_registration_closes_at,
      p_option_form_opens_at,
      p_option_form_closes_at,
      p_final_submission_deadline,
      false
    )
    RETURNING id INTO v_id;
  ELSE
    UPDATE public.cap_settings
    SET name = v_name,
        registration_opens_at = p_registration_opens_at,
        registration_closes_at = p_registration_closes_at,
        option_form_opens_at = p_option_form_opens_at,
        option_form_closes_at = p_option_form_closes_at,
        final_submission_deadline = p_final_submission_deadline
    WHERE id = p_id
    RETURNING id INTO v_id;
    IF v_id IS NULL THEN
      RAISE EXCEPTION 'CAP cycle not found';
    END IF;
  END IF;
  RETURN v_id;
END;
$function$;

REVOKE ALL ON FUNCTION public.admin_save_cap_cycle(uuid, text, timestamptz, timestamptz, timestamptz, timestamptz, timestamptz)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.admin_save_cap_cycle(uuid, text, timestamptz, timestamptz, timestamptz, timestamptz, timestamptz)
  TO authenticated;

-- Remove every direct write privilege from client roles. SELECT stays intact
-- for the existing read policies. Writes now only happen through SECURITY
-- DEFINER RPCs (admin_save_cap_cycle, admin_set_active_cap_cycle,
-- admin_emergency_close_cap_module, admin_lift_cap_emergency_close).
REVOKE INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER
  ON TABLE public.cap_settings FROM PUBLIC, anon, authenticated;
REVOKE INSERT (name, registration_opens_at, registration_closes_at, option_form_opens_at, option_form_closes_at, is_active, final_submission_deadline)
  ON TABLE public.cap_settings FROM PUBLIC, anon, authenticated;
REVOKE UPDATE (name, registration_opens_at, registration_closes_at, option_form_opens_at, option_form_closes_at, is_active, final_submission_deadline)
  ON TABLE public.cap_settings FROM PUBLIC, anon, authenticated;

-- ----------------------------------------------------------------------------
-- H-2: remove direct module_settings write privileges
-- ----------------------------------------------------------------------------

REVOKE INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER
  ON TABLE public.module_settings FROM PUBLIC, anon, authenticated;
REVOKE UPDATE (value, updated_at)
  ON TABLE public.module_settings FROM PUBLIC, anon, authenticated;
REVOKE INSERT (key, value, updated_at)
  ON TABLE public.module_settings FROM PUBLIC, anon, authenticated;

-- ----------------------------------------------------------------------------
-- M-4: append-only audit log with durable actor attribution
-- ----------------------------------------------------------------------------

ALTER TABLE public.cap_audit_log
  ADD COLUMN IF NOT EXISTS actor_email text,
  ADD COLUMN IF NOT EXISTS actor_role text;

-- The original cap_audit_log.actor_id FK used ON DELETE SET NULL, which erased
-- the historical actor when a user was deleted. Drop that FK so audit rows are
-- never mutated by account cleanup; actor_id is retained as a historical UUID
-- and the snapshot columns preserve email/role at the time of the action.
DO $drop_actor_fk$
DECLARE
  v_constraint text;
BEGIN
  FOR v_constraint IN
    SELECT c.conname
    FROM pg_constraint c
    WHERE c.conrelid = 'public.cap_audit_log'::regclass
      AND c.contype = 'f'
      AND c.confrelid = 'auth.users'::regclass
  LOOP
    EXECUTE format('ALTER TABLE public.cap_audit_log DROP CONSTRAINT %I', v_constraint);
  END LOOP;
END;
$drop_actor_fk$;

CREATE OR REPLACE FUNCTION public.write_cap_audit_log()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
  v_before jsonb;
  v_after jsonb;
  v_record_id uuid;
  v_actor_id uuid := (SELECT auth.uid());
  v_actor_email text;
  v_actor_role text;
BEGIN
  IF v_actor_id IS NOT NULL THEN
    SELECT p.role INTO v_actor_role
    FROM public.profiles p
    WHERE p.id = v_actor_id;
    BEGIN
      SELECT u.email::text INTO v_actor_email
      FROM auth.users u
      WHERE u.id = v_actor_id;
    EXCEPTION WHEN insufficient_privilege THEN
      v_actor_email := NULL;
    END;
  END IF;
  IF TG_TABLE_NAME = 'module_settings' THEN
    IF TG_OP <> 'INSERT' THEN
      v_record_id := md5(OLD.key)::uuid;
      v_before := jsonb_build_object('key', OLD.key, 'value', OLD.value, 'updated_at', OLD.updated_at, 'updated_by', OLD.updated_by);
    END IF;
    IF TG_OP <> 'DELETE' THEN
      v_record_id := md5(NEW.key)::uuid;
      v_after := jsonb_build_object('key', NEW.key, 'value', NEW.value, 'updated_at', NEW.updated_at, 'updated_by', NEW.updated_by);
    END IF;
  ELSE
    IF TG_OP <> 'INSERT' THEN
      v_record_id := OLD.id;
      CASE TG_TABLE_NAME
        WHEN 'documents' THEN v_before := jsonb_build_object('verification_status', OLD.verification_status, 'reviewed_by', OLD.reviewed_by, 'reviewed_at', OLD.reviewed_at, 'reviewer_note', OLD.reviewer_note);
        WHEN 'cap_registrations' THEN v_before := jsonb_build_object('status', OLD.status, 'cap_setting_id', OLD.cap_setting_id, 'submitted_at', OLD.submitted_at);
        WHEN 'cap_options' THEN v_before := jsonb_build_object('registration_id', OLD.registration_id, 'course_id', OLD.course_id, 'preference_rank', OLD.preference_rank);
        WHEN 'seat_intake' THEN v_before := jsonb_build_object('course_id', OLD.course_id, 'cap_setting_id', OLD.cap_setting_id, 'category', OLD.category, 'seats', OLD.seats);
        WHEN 'courses' THEN v_before := jsonb_build_object('college_id', OLD.college_id, 'name', OLD.name, 'code', OLD.code, 'status', OLD.status, 'seat_capacity', OLD.seat_capacity);
        WHEN 'colleges' THEN v_before := jsonb_build_object('name', OLD.name, 'code', OLD.code, 'status', OLD.status, 'district', OLD.district);
        WHEN 'cap_settings' THEN v_before := jsonb_build_object('name', OLD.name, 'is_active', OLD.is_active, 'registration_opens_at', OLD.registration_opens_at, 'registration_closes_at', OLD.registration_closes_at, 'option_form_opens_at', OLD.option_form_opens_at, 'option_form_closes_at', OLD.option_form_closes_at, 'final_submission_deadline', OLD.final_submission_deadline, 'registration_emergency_closed_at', OLD.registration_emergency_closed_at, 'registration_emergency_close_reason', OLD.registration_emergency_close_reason, 'option_form_emergency_closed_at', OLD.option_form_emergency_closed_at, 'option_form_emergency_close_reason', OLD.option_form_emergency_close_reason);
      END CASE;
    END IF;
    IF TG_OP <> 'DELETE' THEN
      v_record_id := NEW.id;
      CASE TG_TABLE_NAME
        WHEN 'documents' THEN v_after := jsonb_build_object('verification_status', NEW.verification_status, 'reviewed_by', NEW.reviewed_by, 'reviewed_at', NEW.reviewed_at, 'reviewer_note', NEW.reviewer_note);
        WHEN 'cap_registrations' THEN v_after := jsonb_build_object('status', NEW.status, 'cap_setting_id', NEW.cap_setting_id, 'submitted_at', NEW.submitted_at);
        WHEN 'cap_options' THEN v_after := jsonb_build_object('registration_id', NEW.registration_id, 'course_id', NEW.course_id, 'preference_rank', NEW.preference_rank);
        WHEN 'seat_intake' THEN v_after := jsonb_build_object('course_id', NEW.course_id, 'cap_setting_id', NEW.cap_setting_id, 'category', NEW.category, 'seats', NEW.seats);
        WHEN 'courses' THEN v_after := jsonb_build_object('college_id', NEW.college_id, 'name', NEW.name, 'code', NEW.code, 'status', NEW.status, 'seat_capacity', NEW.seat_capacity);
        WHEN 'colleges' THEN v_after := jsonb_build_object('name', NEW.name, 'code', NEW.code, 'status', NEW.status, 'district', NEW.district);
        WHEN 'cap_settings' THEN v_after := jsonb_build_object('name', NEW.name, 'is_active', NEW.is_active, 'registration_opens_at', NEW.registration_opens_at, 'registration_closes_at', NEW.registration_closes_at, 'option_form_opens_at', NEW.option_form_opens_at, 'option_form_closes_at', NEW.option_form_closes_at, 'final_submission_deadline', NEW.final_submission_deadline, 'registration_emergency_closed_at', NEW.registration_emergency_closed_at, 'registration_emergency_close_reason', NEW.registration_emergency_close_reason, 'option_form_emergency_closed_at', NEW.option_form_emergency_closed_at, 'option_form_emergency_close_reason', NEW.option_form_emergency_close_reason);
      END CASE;
    END IF;
  END IF;
  INSERT INTO public.cap_audit_log (actor_id, actor_email, actor_role, table_name, record_id, action, before_state, after_state)
  VALUES (v_actor_id, v_actor_email, v_actor_role, TG_TABLE_NAME, v_record_id, TG_OP, v_before, v_after);
  IF TG_OP = 'DELETE' THEN
    RETURN OLD;
  END IF;
  RETURN NEW;
END;
$function$;

-- Defense in depth: reject normal-session mutation of audit rows. Limitation:
-- table owners / superusers can still disable or drop triggers, set
-- session_replication_role = replica, or alter the table; this trigger is not
-- cryptographic WORM. See supabase/release-notes/ for the documented limits.
CREATE OR REPLACE FUNCTION public.prevent_cap_audit_log_mutation()
RETURNS trigger
LANGUAGE plpgsql
SET search_path TO ''
AS $function$
BEGIN
  RAISE EXCEPTION 'CAP audit log entries are append-only and cannot be modified, deleted or truncated';
END;
$function$;
REVOKE EXECUTE ON FUNCTION public.prevent_cap_audit_log_mutation() FROM PUBLIC, anon;

DROP TRIGGER IF EXISTS prevent_cap_audit_log_mutation_row_trigger ON public.cap_audit_log;
CREATE TRIGGER prevent_cap_audit_log_mutation_row_trigger
  BEFORE UPDATE OR DELETE ON public.cap_audit_log
  FOR EACH ROW EXECUTE FUNCTION public.prevent_cap_audit_log_mutation();

DROP TRIGGER IF EXISTS prevent_cap_audit_log_mutation_truncate_trigger ON public.cap_audit_log;
CREATE TRIGGER prevent_cap_audit_log_mutation_truncate_trigger
  BEFORE TRUNCATE ON public.cap_audit_log
  FOR EACH STATEMENT EXECUTE FUNCTION public.prevent_cap_audit_log_mutation();

-- ----------------------------------------------------------------------------
-- L-1 / L-2: emergency close + lift require an active cycle and do not
-- overwrite an existing closure reason.
-- ----------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.admin_emergency_close_cap_module(p_cap_setting_id uuid, p_module text, p_reason text)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
  v_reason text := btrim(coalesce(p_reason, ''));
  v_cycle public.cap_settings%rowtype;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.profiles p WHERE p.id = (SELECT auth.uid()) AND p.role IN ('admin', 'super_admin')) THEN
    RAISE EXCEPTION 'Admin access required';
  END IF;
  IF p_module IS NULL OR p_module NOT IN ('registration', 'option_form') THEN
    RAISE EXCEPTION 'Unsupported CAP module';
  END IF;
  IF char_length(v_reason) < 3 OR char_length(v_reason) > 500 THEN
    RAISE EXCEPTION 'An emergency close reason between 3 and 500 characters is required';
  END IF;
  SELECT cs.* INTO v_cycle
  FROM public.cap_settings cs
  WHERE cs.id = p_cap_setting_id AND cs.is_active = true
  FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Active CAP cycle not found';
  END IF;
  IF p_module = 'registration' THEN
    IF v_cycle.registration_emergency_closed_at IS NOT NULL THEN
      RAISE EXCEPTION 'CAP registration is already emergency-closed. Lift the existing closure before closing it again';
    END IF;
    UPDATE public.cap_settings
    SET registration_emergency_closed_at = now(),
        registration_emergency_close_reason = v_reason
    WHERE id = p_cap_setting_id;
  ELSE
    IF v_cycle.option_form_emergency_closed_at IS NOT NULL THEN
      RAISE EXCEPTION 'The Option Form is already emergency-closed. Lift the existing closure before closing it again';
    END IF;
    UPDATE public.cap_settings
    SET option_form_emergency_closed_at = now(),
        option_form_emergency_close_reason = v_reason
    WHERE id = p_cap_setting_id;
  END IF;
END;
$function$;

CREATE OR REPLACE FUNCTION public.admin_lift_cap_emergency_close(p_cap_setting_id uuid, p_module text)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
  v_cycle public.cap_settings%rowtype;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.profiles p WHERE p.id = (SELECT auth.uid()) AND p.role IN ('admin', 'super_admin')) THEN
    RAISE EXCEPTION 'Admin access required';
  END IF;
  IF p_module IS NULL OR p_module NOT IN ('registration', 'option_form') THEN
    RAISE EXCEPTION 'Unsupported CAP module';
  END IF;
  SELECT cs.* INTO v_cycle
  FROM public.cap_settings cs
  WHERE cs.id = p_cap_setting_id AND cs.is_active = true
  FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Active CAP cycle not found';
  END IF;
  IF p_module = 'registration' THEN
    IF v_cycle.registration_emergency_closed_at IS NULL THEN
      RAISE EXCEPTION 'No emergency closure is active for this CAP module';
    END IF;
    UPDATE public.cap_settings
    SET registration_emergency_closed_at = NULL,
        registration_emergency_close_reason = NULL
    WHERE id = p_cap_setting_id;
  ELSE
    IF v_cycle.option_form_emergency_closed_at IS NULL THEN
      RAISE EXCEPTION 'No emergency closure is active for this CAP module';
    END IF;
    UPDATE public.cap_settings
    SET option_form_emergency_closed_at = NULL,
        option_form_emergency_close_reason = NULL
    WHERE id = p_cap_setting_id;
  END IF;
END;
$function$;

REVOKE ALL ON FUNCTION public.admin_emergency_close_cap_module(uuid, text, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.admin_lift_cap_emergency_close(uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.admin_emergency_close_cap_module(uuid, text, text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.admin_lift_cap_emergency_close(uuid, text) TO authenticated;

COMMIT;
