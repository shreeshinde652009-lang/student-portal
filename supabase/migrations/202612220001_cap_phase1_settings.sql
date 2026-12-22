BEGIN;

-- Cap DDL lock wait so a busy production table fails cleanly instead of queuing
-- behind a long transaction (MED-1, consistent with migration
-- 202612220002_cap_phase1_security_remediation).
SET LOCAL lock_timeout = '5s';

-- ============================================================================
-- CAP Phase 1 — settings, independent module switches, emergency close,
-- final submission deadline, audit coverage, and the cap_settings.updated_at
-- update-permission fix.
--
-- Additive only. This migration does NOT enable CAP Registration or the
-- Option Form: every module switch stays false (OFF by default), and no
-- existing cycle, registration, option, document or audit row is modified.
-- ============================================================================

-- 1. Independent Option Form module switch. Defaults to false (OFF) and is
--    inserted only when missing so a reviewed live value is never overwritten.
INSERT INTO public.module_settings (key, value)
VALUES ('cap_option_form_enabled', 'false'::jsonb)
ON CONFLICT (key) DO NOTHING;

-- Extend the student-readable allowlist (created in 202612190001) with the new
-- switch. The admin read-all policy and all write policies are unchanged.
DROP POLICY IF EXISTS "Authenticated users can read published module flags" ON public.module_settings;
CREATE POLICY "Authenticated users can read published module flags"
  ON public.module_settings
  FOR SELECT TO authenticated
  USING (
    key IN (
      'announcement_text',
      'cap_registration_enabled',
      'cap_option_form_enabled',
      'documents_enabled',
      'exam_enabled',
      'hall_ticket_enabled',
      'notices_enabled',
      'results_enabled',
      'score_card_enabled',
      'score_card_published'
    )
  );

-- 2. Cycle columns: one final submission deadline plus per-module emergency
--    closure state. A closure timestamp and its reason must always be set
--    together, and the reason is mandatory (3–500 characters after trimming).
ALTER TABLE public.cap_settings
  ADD COLUMN IF NOT EXISTS final_submission_deadline timestamptz,
  ADD COLUMN IF NOT EXISTS registration_emergency_closed_at timestamptz,
  ADD COLUMN IF NOT EXISTS registration_emergency_close_reason text,
  ADD COLUMN IF NOT EXISTS option_form_emergency_closed_at timestamptz,
  ADD COLUMN IF NOT EXISTS option_form_emergency_close_reason text;

DO $block$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'cap_settings_registration_emergency_check'
      AND conrelid = 'public.cap_settings'::regclass
  ) THEN
    ALTER TABLE public.cap_settings
      ADD CONSTRAINT cap_settings_registration_emergency_check
      CHECK (
        (registration_emergency_closed_at IS NULL AND registration_emergency_close_reason IS NULL)
        OR (
          registration_emergency_closed_at IS NOT NULL
          AND registration_emergency_close_reason IS NOT NULL
          AND char_length(btrim(registration_emergency_close_reason)) BETWEEN 3 AND 500
        )
      );
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'cap_settings_option_form_emergency_check'
      AND conrelid = 'public.cap_settings'::regclass
  ) THEN
    ALTER TABLE public.cap_settings
      ADD CONSTRAINT cap_settings_option_form_emergency_check
      CHECK (
        (option_form_emergency_closed_at IS NULL AND option_form_emergency_close_reason IS NULL)
        OR (
          option_form_emergency_closed_at IS NOT NULL
          AND option_form_emergency_close_reason IS NOT NULL
          AND char_length(btrim(option_form_emergency_close_reason)) BETWEEN 3 AND 500
        )
      );
  END IF;
END;
$block$;

-- Only the final submission deadline is writable by the admin cycle form.
-- Emergency closure columns are written exclusively through the admin RPCs
-- below, so authenticated receives no direct column UPDATE grant for them.
-- SELECT keeps the existing table-level grant (anon, authenticated) plus the
-- existing row policies.
GRANT INSERT (final_submission_deadline) ON TABLE public.cap_settings TO authenticated;
GRANT UPDATE (final_submission_deadline) ON TABLE public.cap_settings TO authenticated;

-- 3. Fix cap_settings.updated_at without broadening permissions: a BEFORE
--    UPDATE trigger owns the timestamp, and the admin panel no longer sends
--    updated_at in its UPDATE payload.
CREATE OR REPLACE FUNCTION public.set_cap_settings_updated_at()
RETURNS trigger
LANGUAGE plpgsql
SET search_path TO ''
AS $function$
BEGIN
  NEW.updated_at := now();
  RETURN NEW;
END;
$function$;
REVOKE EXECUTE ON FUNCTION public.set_cap_settings_updated_at() FROM PUBLIC, anon;

DROP TRIGGER IF EXISTS set_cap_settings_updated_at_trigger ON public.cap_settings;
CREATE TRIGGER set_cap_settings_updated_at_trigger
  BEFORE UPDATE ON public.cap_settings
  FOR EACH ROW EXECUTE FUNCTION public.set_cap_settings_updated_at();

-- 4. Audit history. Extend write_cap_audit_log() so cap_settings entries carry
--    the final deadline and emergency closure fields, and record
--    module_settings changes (the ON/OFF switches) in the same CAP audit log.
--    module_settings is keyed by text, so its audit record_id is the
--    deterministic UUID form of md5(key); the key itself is stored in
--    before_state / after_state.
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
BEGIN
  IF TG_TABLE_NAME = 'module_settings' THEN
    IF TG_OP <> 'INSERT' THEN
      v_record_id := md5(OLD.key)::uuid;
      v_before := jsonb_build_object('key', OLD.key, 'value', OLD.value);
    END IF;
    IF TG_OP <> 'DELETE' THEN
      v_record_id := md5(NEW.key)::uuid;
      v_after := jsonb_build_object('key', NEW.key, 'value', NEW.value);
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
  INSERT INTO public.cap_audit_log (actor_id, table_name, record_id, action, before_state, after_state)
  VALUES ((SELECT auth.uid()), TG_TABLE_NAME, v_record_id, TG_OP, v_before, v_after);
  IF TG_OP = 'DELETE' THEN
    RETURN OLD;
  END IF;
  RETURN NEW;
END;
$function$;

DROP TRIGGER IF EXISTS cap_audit_log_trigger ON public.module_settings;
CREATE TRIGGER cap_audit_log_trigger
  AFTER INSERT OR UPDATE OR DELETE ON public.module_settings
  FOR EACH ROW EXECUTE FUNCTION public.write_cap_audit_log();

-- 5. Student submission RPCs respect the new controls while keeping the
--    existing per-cycle window, ownership and permanent Option Form lock
--    rules unchanged.
CREATE OR REPLACE FUNCTION public.submit_cap_registration(p_application_id uuid, p_cap_setting_id uuid)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
  v_now timestamptz := now();
  v_registration_id uuid;
  v_module_enabled boolean;
  v_cycle public.cap_settings%rowtype;
BEGIN
  IF (SELECT auth.uid()) IS NULL THEN RAISE EXCEPTION 'Authentication required'; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.applications a WHERE a.id = p_application_id AND a.user_id = (SELECT auth.uid())) THEN
    RAISE EXCEPTION 'Application not found';
  END IF;
  SELECT CASE
    WHEN ms.value = 'true'::jsonb THEN true
    WHEN ms.value = 'false'::jsonb THEN false
    WHEN jsonb_typeof(ms.value) = 'object' THEN COALESCE((ms.value ->> 'enabled')::boolean, false)
    ELSE false
  END INTO v_module_enabled
  FROM public.module_settings ms WHERE ms.key = 'cap_registration_enabled';
  IF COALESCE(v_module_enabled, false) IS NOT TRUE THEN RAISE EXCEPTION 'CAP registration is currently disabled'; END IF;
  SELECT cs.* INTO v_cycle
  FROM public.cap_settings cs
  WHERE cs.id = p_cap_setting_id AND cs.is_active = true;
  IF NOT FOUND THEN RAISE EXCEPTION 'CAP registration is not open'; END IF;
  IF v_cycle.registration_emergency_closed_at IS NOT NULL THEN
    RAISE EXCEPTION 'CAP registration has been closed by the CET Cell';
  END IF;
  IF v_cycle.final_submission_deadline IS NOT NULL AND v_cycle.final_submission_deadline < v_now THEN
    RAISE EXCEPTION 'The CAP final submission deadline has passed';
  END IF;
  IF (v_cycle.registration_opens_at IS NOT NULL AND v_cycle.registration_opens_at > v_now)
     OR (v_cycle.registration_closes_at IS NOT NULL AND v_cycle.registration_closes_at < v_now) THEN
    RAISE EXCEPTION 'CAP registration is not open';
  END IF;
  INSERT INTO public.cap_registrations (application_id, cap_setting_id, status, submitted_at, updated_at)
  VALUES (p_application_id, p_cap_setting_id, 'submitted', v_now, v_now)
  ON CONFLICT (application_id) DO UPDATE
    SET cap_setting_id = EXCLUDED.cap_setting_id, status = 'submitted', submitted_at = v_now, updated_at = v_now
    WHERE public.cap_registrations.status = 'draft'
  RETURNING id INTO v_registration_id;
  IF v_registration_id IS NULL THEN RAISE EXCEPTION 'CAP registration has already been submitted or locked'; END IF;
  RETURN v_registration_id;
END;
$function$;

CREATE OR REPLACE FUNCTION public.save_cap_options(p_registration_id uuid, p_course_ids uuid[])
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
  v_now timestamptz := now();
  v_registration public.cap_registrations%rowtype;
  v_cycle public.cap_settings%rowtype;
  v_enabled boolean;
  v_requested uuid[] := coalesce(p_course_ids, ARRAY[]::uuid[]);
  v_valid_count integer;
  v_rank integer := 0;
  v_course_id uuid;
BEGIN
  IF (SELECT auth.uid()) IS NULL THEN RAISE EXCEPTION 'Authentication required'; END IF;
  IF cardinality(v_requested) > 20 THEN RAISE EXCEPTION 'A maximum of 20 course preferences is allowed'; END IF;
  SELECT r.* INTO v_registration
  FROM public.cap_registrations r
  JOIN public.applications a ON a.id = r.application_id
  WHERE r.id = p_registration_id AND a.user_id = (SELECT auth.uid())
  FOR UPDATE OF r;
  IF NOT FOUND THEN RAISE EXCEPTION 'Registration not found'; END IF;
  -- Existing permanent Option Form lock: only a submitted (unlocked)
  -- registration may edit options; a locked registration is refused.
  IF v_registration.status <> 'submitted' THEN RAISE EXCEPTION 'Only submitted registrations can edit options'; END IF;
  SELECT CASE
    WHEN ms.value = 'true'::jsonb THEN true
    WHEN ms.value = 'false'::jsonb THEN false
    WHEN jsonb_typeof(ms.value) = 'object' THEN COALESCE((ms.value ->> 'enabled')::boolean, false)
    ELSE false
  END INTO v_enabled FROM public.module_settings ms WHERE ms.key = 'cap_option_form_enabled';
  IF coalesce(v_enabled, false) IS NOT TRUE THEN RAISE EXCEPTION 'The CAP option form is currently disabled'; END IF;
  SELECT cs.* INTO v_cycle
  FROM public.cap_settings cs
  WHERE cs.id = v_registration.cap_setting_id AND cs.is_active = true;
  IF NOT FOUND THEN RAISE EXCEPTION 'The CAP option form is not open'; END IF;
  IF v_cycle.option_form_emergency_closed_at IS NOT NULL THEN
    RAISE EXCEPTION 'The CAP option form has been closed by the CET Cell';
  END IF;
  IF v_cycle.final_submission_deadline IS NOT NULL AND v_cycle.final_submission_deadline < v_now THEN
    RAISE EXCEPTION 'The CAP final submission deadline has passed';
  END IF;
  IF (v_cycle.option_form_opens_at IS NOT NULL AND v_cycle.option_form_opens_at > v_now)
     OR (v_cycle.option_form_closes_at IS NOT NULL AND v_cycle.option_form_closes_at < v_now) THEN
    RAISE EXCEPTION 'The CAP option form is not open';
  END IF;
  SELECT count(DISTINCT c.id)::integer INTO v_valid_count
  FROM unnest(v_requested) requested(course_id)
  JOIN public.courses c ON c.id = requested.course_id AND c.status = 'active'
  JOIN public.colleges col ON col.id = c.college_id AND col.status = 'approved';
  IF v_valid_count <> cardinality(v_requested) THEN
    RAISE EXCEPTION 'Choose distinct courses from approved colleges';
  END IF;
  DELETE FROM public.cap_options WHERE registration_id = v_registration.id;
  FOREACH v_course_id IN ARRAY v_requested LOOP
    v_rank := v_rank + 1;
    INSERT INTO public.cap_options (registration_id, course_id, preference_rank)
    VALUES (v_registration.id, v_course_id, v_rank);
  END LOOP;
  RETURN v_rank;
END;
$function$;

-- 6. Admin RPCs for the new controls. Every function re-checks the admin role
--    on the server; the table triggers above record the resulting changes in
--    cap_audit_log (including the emergency close reason).
CREATE OR REPLACE FUNCTION public.admin_set_cap_module_enabled(p_key text, p_enabled boolean)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
  v_updated integer;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.profiles p WHERE p.id = (SELECT auth.uid()) AND p.role IN ('admin', 'super_admin')) THEN
    RAISE EXCEPTION 'Admin access required';
  END IF;
  IF p_key IS NULL OR p_key NOT IN ('cap_registration_enabled', 'cap_option_form_enabled') THEN
    RAISE EXCEPTION 'Unsupported CAP module setting';
  END IF;
  IF p_enabled IS NULL THEN
    RAISE EXCEPTION 'A module state is required';
  END IF;
  UPDATE public.module_settings
  SET value = to_jsonb(p_enabled), updated_at = now()
  WHERE key = p_key;
  GET DIAGNOSTICS v_updated = ROW_COUNT;
  IF v_updated = 0 THEN
    RAISE EXCEPTION 'CAP module setting not found';
  END IF;
  RETURN p_enabled;
END;
$function$;

CREATE OR REPLACE FUNCTION public.admin_emergency_close_cap_module(p_cap_setting_id uuid, p_module text, p_reason text)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
  v_reason text := btrim(coalesce(p_reason, ''));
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
  IF p_module = 'registration' THEN
    UPDATE public.cap_settings
    SET registration_emergency_closed_at = coalesce(registration_emergency_closed_at, now()),
        registration_emergency_close_reason = v_reason
    WHERE id = p_cap_setting_id;
  ELSE
    UPDATE public.cap_settings
    SET option_form_emergency_closed_at = coalesce(option_form_emergency_closed_at, now()),
        option_form_emergency_close_reason = v_reason
    WHERE id = p_cap_setting_id;
  END IF;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'CAP cycle not found';
  END IF;
END;
$function$;

CREATE OR REPLACE FUNCTION public.admin_lift_cap_emergency_close(p_cap_setting_id uuid, p_module text)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.profiles p WHERE p.id = (SELECT auth.uid()) AND p.role IN ('admin', 'super_admin')) THEN
    RAISE EXCEPTION 'Admin access required';
  END IF;
  IF p_module IS NULL OR p_module NOT IN ('registration', 'option_form') THEN
    RAISE EXCEPTION 'Unsupported CAP module';
  END IF;
  IF p_module = 'registration' THEN
    UPDATE public.cap_settings
    SET registration_emergency_closed_at = NULL,
        registration_emergency_close_reason = NULL
    WHERE id = p_cap_setting_id AND registration_emergency_closed_at IS NOT NULL;
  ELSE
    UPDATE public.cap_settings
    SET option_form_emergency_closed_at = NULL,
        option_form_emergency_close_reason = NULL
    WHERE id = p_cap_setting_id AND option_form_emergency_closed_at IS NOT NULL;
  END IF;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'No emergency closure is active for this CAP module';
  END IF;
END;
$function$;

REVOKE ALL ON FUNCTION public.admin_set_cap_module_enabled(text, boolean) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.admin_emergency_close_cap_module(uuid, text, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.admin_lift_cap_emergency_close(uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.admin_set_cap_module_enabled(text, boolean) TO authenticated;
GRANT EXECUTE ON FUNCTION public.admin_emergency_close_cap_module(uuid, text, text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.admin_lift_cap_emergency_close(uuid, text) TO authenticated;

COMMIT;
