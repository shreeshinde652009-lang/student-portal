-- ============================================================================
-- MANUAL-ONLY ROLLBACK PLAN
-- Migration: 202612220001_cap_phase1_settings.sql
-- File:      supabase/rollbacks/202612220001_cap_phase1_settings.rollback.sql
-- ============================================================================
--
-- STATUS: MANUAL-ONLY. This file is NOT a migration.
--
--   * Do NOT move this file into supabase/migrations/. The Supabase CLI applies
--     every file in that directory automatically.
--   * Do NOT run this file automatically, from CI, or as part of a deploy.
--   * Do NOT run it on production without explicit DBA/owner approval.
--   * Review every statement against the baseline captured BEFORE the forward
--     migration was applied.
--
-- ROLLBACK ORDER (REQUIRED: R3 → R2 → R1 — DO NOT REORDER)
--   Revert the application to the pre-Phase-1 deployment BEFORE executing any
--   rollback file. Then run the rollbacks in this order:
--     R3: supabase/rollbacks/202612220003_module_settings_admin_rpc.rollback.sql
--     R2: supabase/rollbacks/202612220002_cap_phase1_security_remediation.rollback.sql
--     R1: this file.
--   The executable order guard in SECTION 2 aborts this rollback if the
--   objects created by migration 202612220002 or 202612220003 are still
--   present, so R2 (and R3) must be rolled back before R1 can run.
--   See supabase/release-notes/phase-1-operational-sequence.md for the exact
--   staging and production sequence.
--
-- WHAT THIS ROLLBACK DOES
--   1. Stops auditing module_settings changes.
--   2. Removes the three Phase 1 admin RPCs and the updated_at trigger function.
--   3. Restores the pre-Phase-1 write_cap_audit_log(), submit_cap_registration()
--      and save_cap_options() bodies (from 202612180001).
--   4. Restores the module_settings student allowlist policy without
--      cap_option_form_enabled. The forward default key is handled from the
--      captured baseline: archived and deleted only if it was absent from the
--      baseline; otherwise the baseline value/updated_at is restored (M-1).
--   5. Archives every cap_settings row carrying Phase 1 deadline/emergency-close
--      data into public.cap_phase1_rollback_archive and aborts if archiving
--      cannot be verified, then drops the Phase 1 cap_settings columns (M-2).
--   6. Restores the pre-Phase-1 module_settings key/value from the baseline.
--
-- WHAT THIS ROLLBACK DOES NOT DO
--   * It does not enable CAP registration or the Option Form.
--   * It does not touch Student Registration, College Portal, Exam Portal, or
--     any unrelated table, policy, function or row.
--   * It does not revert application code; revert the matching UI/student code
--     changes alongside this SQL when rolling back.
--
-- DATA WARNING
--   Dropping the Phase 1 columns discards the live columns, so this rollback
--   first copies every row that has final_submission_deadline or emergency
--   closure data into public.cap_phase1_rollback_archive (created by this
--   rollback, revoked from client roles). It aborts if any populated row is not
--   present in the archive. The archive table remains after rollback.
--
-- BASELINE REQUIREMENT
--   The values below reflect the repository migrations (202612180001,
--   202612190001) plus the verified live state of module_settings. They are NOT
--   a substitute for the baseline captured from the live database before the
--   forward migration ran. If the captured baseline differs, use the baseline.
--   The rollback also requires the operator to populate the temporary
--   cap_phase1_baseline table (Section 2.0) from the captured Section 0.4
--   inventory before it will proceed; it aborts if that baseline is missing.
--
-- ============================================================================
-- SECTION 0 — PRE-FLIGHT BASELINE CAPTURE (READ-ONLY, RUN BEFORE THE FORWARD MIGRATION)
-- ============================================================================
-- Run these read-only queries and save the output with the change record.
-- They are commented out so this file never runs them by accident.
--
-- 0.1 Applied migration state
-- SELECT version, name
-- FROM supabase_migrations.schema_migrations
-- ORDER BY version;
--
-- 0.2 cap_settings columns, constraints and policies
-- SELECT column_name, data_type, is_nullable, column_default
-- FROM information_schema.columns
-- WHERE table_schema = 'public' AND table_name = 'cap_settings'
-- ORDER BY ordinal_position;
--
-- SELECT conname, pg_get_constraintdef(oid)
-- FROM pg_constraint
-- WHERE conrelid = 'public.cap_settings'::regclass
-- ORDER BY conname;
--
-- SELECT schemaname, tablename, policyname, permissive, roles, cmd, qual, with_check
-- FROM pg_policies
-- WHERE schemaname = 'public' AND tablename IN ('cap_settings', 'module_settings')
-- ORDER BY tablename, policyname;
--
-- 0.3 Column privileges
-- SELECT grantee, table_name, column_name, privilege_type
-- FROM information_schema.column_privileges
-- WHERE table_schema = 'public'
--   AND table_name IN ('cap_settings', 'module_settings')
-- ORDER BY table_name, column_name, grantee, privilege_type;
--
-- 0.4 module_settings key inventory
-- SELECT key, value, updated_at
-- FROM public.module_settings
-- ORDER BY key;
--
-- 0.5 Triggers
-- SELECT c.relname, t.tgname, pg_get_triggerdef(t.oid)
-- FROM pg_trigger t
-- JOIN pg_class c ON c.oid = t.tgrelid
-- JOIN pg_namespace n ON n.oid = c.relnamespace
-- WHERE n.nspname = 'public' AND NOT t.tgisinternal
--   AND c.relname IN ('cap_settings', 'module_settings')
-- ORDER BY c.relname, t.tgname;
--
-- 0.6 Function definitions, SECURITY DEFINER flag and search_path
-- SELECT p.oid::regprocedure AS signature,
--        p.prosecdef,
--        p.proconfig,
--        pg_get_functiondef(p.oid) AS definition
-- FROM pg_proc p
-- JOIN pg_namespace n ON n.oid = p.pronamespace
-- WHERE n.nspname = 'public'
--   AND p.proname IN (
--     'write_cap_audit_log','set_cap_settings_updated_at',
--     'submit_cap_registration','save_cap_options',
--     'admin_set_cap_module_enabled','admin_emergency_close_cap_module',
--     'admin_lift_cap_emergency_close'
--   )
-- ORDER BY p.proname, p.oid::regprocedure::text;
--
-- 0.7 Function EXECUTE ACLs
-- SELECT p.oid::regprocedure AS signature,
--        a.grantee::regrole AS grantee,
--        a.privilege_type
-- FROM pg_proc p
-- JOIN pg_namespace n ON n.oid = p.pronamespace
-- CROSS JOIN LATERAL aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) AS a
-- WHERE n.nspname = 'public'
--   AND p.proname IN (
--     'write_cap_audit_log','set_cap_settings_updated_at',
--     'submit_cap_registration','save_cap_options',
--     'admin_set_cap_module_enabled','admin_emergency_close_cap_module',
--     'admin_lift_cap_emergency_close'
--   )
-- ORDER BY signature, grantee, privilege_type;
--
-- 0.8 Phase 1 data inventory (M-2) and exact module_settings baseline row (M-1)
-- SELECT id, name, final_submission_deadline,
--        registration_emergency_closed_at, registration_emergency_close_reason,
--        option_form_emergency_closed_at, option_form_emergency_close_reason
-- FROM public.cap_settings
-- WHERE final_submission_deadline IS NOT NULL
--    OR registration_emergency_closed_at IS NOT NULL
--    OR registration_emergency_close_reason IS NOT NULL
--    OR option_form_emergency_closed_at IS NOT NULL
--    OR option_form_emergency_close_reason IS NOT NULL
-- ORDER BY id;
--
-- SELECT key, value, updated_at, updated_by
-- FROM public.module_settings
-- WHERE key = 'cap_option_form_enabled';
--
-- ============================================================================
-- SECTION 1 — SAFETY GUARD
-- ============================================================================
-- The guard below aborts the transaction before any rollback statement runs.
-- After reviewing this file and confirming the baseline, remove the guard block
-- (or replace it with a comment) and run the file in a single transaction.
--
-- ============================================================================
-- SECTION 2 — ROLLBACK STATEMENTS
-- ============================================================================

BEGIN;

DO $guard$
BEGIN
  RAISE EXCEPTION 'MANUAL-ONLY ROLLBACK: review this file, confirm the captured baseline, and remove the safety guard before running.';
END;
$guard$;

-- Order guard (MED-2): abort before touching anything while migration
-- 202612220002 (or 202612220003) is still applied. Detection uses objects
-- that the R2 rollback actually removes; it deliberately does not test the
-- cap_audit_log.actor_email / actor_role columns because R2 retains them.
DO $rollback_order_guard$
BEGIN
  IF to_regprocedure('public.admin_set_module_setting(text, jsonb)') IS NOT NULL THEN
    RAISE EXCEPTION 'ABORT: migration 202612220003_module_settings_admin_rpc is still applied. Execute supabase/rollbacks/202612220003_module_settings_admin_rpc.rollback.sql first (required order: R3 → R2 → R1).';
  END IF;
  IF to_regprocedure('public.admin_save_cap_cycle(uuid, text, timestamptz, timestamptz, timestamptz, timestamptz, timestamptz)') IS NOT NULL
     OR to_regprocedure('public.prevent_cap_audit_log_mutation()') IS NOT NULL
     OR EXISTS (
       SELECT 1
       FROM pg_trigger t
       JOIN pg_class c ON c.oid = t.tgrelid
       JOIN pg_namespace n ON n.oid = c.relnamespace
       WHERE n.nspname = 'public'
         AND c.relname = 'cap_audit_log'
         AND NOT t.tgisinternal
         AND t.tgname IN ('prevent_cap_audit_log_mutation_row_trigger', 'prevent_cap_audit_log_mutation_truncate_trigger')
     ) THEN
    RAISE EXCEPTION 'ABORT: remediation migration 202612220002_cap_phase1_security_remediation is still applied. Execute supabase/rollbacks/202612220002_cap_phase1_security_remediation.rollback.sql first (required order: R3 → R2 → R1).';
  END IF;
END;
$rollback_order_guard$;

-- 2.0 Baseline + archive storage (M-1, M-2).
--     After removing the safety guard above, the operator MUST populate
--     cap_phase1_baseline from the captured Section 0.4 baseline before this
--     rollback continues. Example statements (uncomment and fill from capture):
--       INSERT INTO cap_phase1_baseline (key, existed, value, updated_at, updated_by)
--       VALUES ('cap_option_form_enabled', true, '<captured jsonb value>'::jsonb,
--               '<captured updated_at>'::timestamptz, '<captured updated_by>'::uuid);
--     If Section 0.4 showed the key did not exist before the forward migration:
--       INSERT INTO cap_phase1_baseline (key, existed) VALUES ('cap_option_form_enabled', false);
CREATE TEMP TABLE cap_phase1_baseline (
  key text PRIMARY KEY,
  existed boolean NOT NULL,
  value jsonb,
  updated_at timestamptz,
  updated_by uuid
) ON COMMIT DROP;

CREATE TABLE IF NOT EXISTS public.cap_phase1_rollback_archive (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  archived_at timestamptz NOT NULL DEFAULT now(),
  kind text NOT NULL,
  record_key text,
  payload jsonb NOT NULL
);
REVOKE ALL PRIVILEGES ON TABLE public.cap_phase1_rollback_archive
  FROM PUBLIC, anon, authenticated;

DO $baseline_guard$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM cap_phase1_baseline WHERE key = 'cap_option_form_enabled'
  ) THEN
    RAISE EXCEPTION 'ABORT: populate cap_phase1_baseline from the captured Section 0.4 baseline before running the rollback.';
  END IF;
END;
$baseline_guard$;

-- 2.1 Stop auditing module_settings changes before touching that table.
DROP TRIGGER IF EXISTS cap_audit_log_trigger ON public.module_settings;

-- 2.2 Restore the pre-Phase-1 audit function (202612180001) that does not
--     reference the new columns and does not handle module_settings.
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
  IF TG_OP <> 'INSERT' THEN
    v_record_id := OLD.id;
    CASE TG_TABLE_NAME
      WHEN 'documents' THEN v_before := jsonb_build_object('verification_status', OLD.verification_status, 'reviewed_by', OLD.reviewed_by, 'reviewed_at', OLD.reviewed_at, 'reviewer_note', OLD.reviewer_note);
      WHEN 'cap_registrations' THEN v_before := jsonb_build_object('status', OLD.status, 'cap_setting_id', OLD.cap_setting_id, 'submitted_at', OLD.submitted_at);
      WHEN 'cap_options' THEN v_before := jsonb_build_object('registration_id', OLD.registration_id, 'course_id', OLD.course_id, 'preference_rank', OLD.preference_rank);
      WHEN 'seat_intake' THEN v_before := jsonb_build_object('course_id', OLD.course_id, 'cap_setting_id', OLD.cap_setting_id, 'category', OLD.category, 'seats', OLD.seats);
      WHEN 'courses' THEN v_before := jsonb_build_object('college_id', OLD.college_id, 'name', OLD.name, 'code', OLD.code, 'status', OLD.status, 'seat_capacity', OLD.seat_capacity);
      WHEN 'colleges' THEN v_before := jsonb_build_object('name', OLD.name, 'code', OLD.code, 'status', OLD.status, 'district', OLD.district);
      WHEN 'cap_settings' THEN v_before := jsonb_build_object('name', OLD.name, 'is_active', OLD.is_active, 'registration_opens_at', OLD.registration_opens_at, 'registration_closes_at', OLD.registration_closes_at, 'option_form_opens_at', OLD.option_form_opens_at, 'option_form_closes_at', OLD.option_form_closes_at);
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
      WHEN 'cap_settings' THEN v_after := jsonb_build_object('name', NEW.name, 'is_active', NEW.is_active, 'registration_opens_at', NEW.registration_opens_at, 'registration_closes_at', NEW.registration_closes_at, 'option_form_opens_at', NEW.option_form_opens_at, 'option_form_closes_at', NEW.option_form_closes_at);
    END CASE;
  END IF;
  INSERT INTO public.cap_audit_log (actor_id, table_name, record_id, action, before_state, after_state)
  VALUES ((SELECT auth.uid()), TG_TABLE_NAME, v_record_id, TG_OP, v_before, v_after);
  IF TG_OP = 'DELETE' THEN
    RETURN OLD;
  END IF;
  RETURN NEW;
END;
$function$;

-- 2.3 Restore the pre-Phase-1 student RPCs (202612180001).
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
  IF NOT EXISTS (
    SELECT 1 FROM public.cap_settings cs
    WHERE cs.id = p_cap_setting_id AND cs.is_active = true
      AND (cs.registration_opens_at IS NULL OR cs.registration_opens_at <= v_now)
      AND (cs.registration_closes_at IS NULL OR cs.registration_closes_at >= v_now)
  ) THEN RAISE EXCEPTION 'CAP registration is not open'; END IF;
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
  IF v_registration.status <> 'submitted' THEN RAISE EXCEPTION 'Only submitted registrations can edit options'; END IF;
  SELECT CASE
    WHEN ms.value = 'true'::jsonb THEN true
    WHEN ms.value = 'false'::jsonb THEN false
    WHEN jsonb_typeof(ms.value) = 'object' THEN COALESCE((ms.value ->> 'enabled')::boolean, false)
    ELSE false
  END INTO v_enabled FROM public.module_settings ms WHERE ms.key = 'cap_registration_enabled';
  IF coalesce(v_enabled, false) IS NOT TRUE THEN RAISE EXCEPTION 'CAP registration is currently disabled'; END IF;
  IF NOT EXISTS (
    SELECT 1 FROM public.cap_settings cs WHERE cs.id = v_registration.cap_setting_id AND cs.is_active = true
      AND (cs.option_form_opens_at IS NULL OR cs.option_form_opens_at <= v_now)
      AND (cs.option_form_closes_at IS NULL OR cs.option_form_closes_at >= v_now)
  ) THEN RAISE EXCEPTION 'The CAP option form is not open'; END IF;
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

-- 2.4 Remove the updated_at trigger function created by the forward migration.
DROP TRIGGER IF EXISTS set_cap_settings_updated_at_trigger ON public.cap_settings;
DROP FUNCTION IF EXISTS public.set_cap_settings_updated_at();

-- 2.5 Remove the Phase 1 admin RPCs.
DROP FUNCTION IF EXISTS public.admin_set_cap_module_enabled(text, boolean);
DROP FUNCTION IF EXISTS public.admin_emergency_close_cap_module(uuid, text, text);
DROP FUNCTION IF EXISTS public.admin_lift_cap_emergency_close(uuid, text);

-- 2.6 Restore the module_settings student allowlist policy (202612190001) and
--     handle cap_option_form_enabled from the captured baseline (M-1). The
--     audit trigger was already detached in 2.1, so these writes are not
--     audited. The current row is archived before any delete/restore so live
--     configuration is never silently lost.
DROP POLICY IF EXISTS "Authenticated users can read published module flags" ON public.module_settings;
CREATE POLICY "Authenticated users can read published module flags"
  ON public.module_settings
  FOR SELECT TO authenticated
  USING (
    key IN (
      'announcement_text',
      'cap_registration_enabled',
      'documents_enabled',
      'exam_enabled',
      'hall_ticket_enabled',
      'notices_enabled',
      'results_enabled',
      'score_card_enabled',
      'score_card_published'
    )
  );

DO $module_key$
DECLARE
  v_baseline cap_phase1_baseline%rowtype;
  v_current public.module_settings%rowtype;
BEGIN
  SELECT * INTO v_baseline
  FROM cap_phase1_baseline
  WHERE key = 'cap_option_form_enabled';
  IF NOT FOUND THEN
    RAISE EXCEPTION 'ABORT: cap_phase1_baseline is missing cap_option_form_enabled.';
  END IF;

  SELECT * INTO v_current
  FROM public.module_settings
  WHERE key = 'cap_option_form_enabled';
  IF v_current.key IS NOT NULL THEN
    INSERT INTO public.cap_phase1_rollback_archive (kind, record_key, payload)
    VALUES (
      'module_settings',
      v_current.key,
      jsonb_build_object(
        'key', v_current.key,
        'value', v_current.value,
        'updated_at', v_current.updated_at,
        'updated_by', v_current.updated_by
      )
    );
  END IF;

  IF v_baseline.existed IS FALSE THEN
    -- Key was absent before the forward migration: remove the forward default.
    DELETE FROM public.module_settings WHERE key = 'cap_option_form_enabled';
  ELSIF v_baseline.existed IS TRUE THEN
    -- Key pre-existed: restore the captured baseline value instead of deleting.
    IF v_baseline.value IS NULL THEN
      RAISE EXCEPTION 'ABORT: baseline records cap_option_form_enabled as existing but value is missing.';
    END IF;
    IF v_current.key IS NULL THEN
      INSERT INTO public.module_settings (key, value, updated_at, updated_by)
      VALUES (
        'cap_option_form_enabled',
        v_baseline.value,
        coalesce(v_baseline.updated_at, now()),
        v_baseline.updated_by
      );
    ELSE
      UPDATE public.module_settings
      SET value = v_baseline.value,
          updated_at = coalesce(v_baseline.updated_at, updated_at),
          updated_by = v_baseline.updated_by
      WHERE key = 'cap_option_form_enabled';
    END IF;
  ELSE
    RAISE EXCEPTION 'ABORT: cap_phase1_baseline.existed must be true or false.';
  END IF;
END;
$module_key$;

-- 2.7 Archive every cap_settings row that carries Phase 1 data before the
--     columns are dropped (M-2). If any populated row cannot be verified in
--     the archive, abort the whole transaction before any DROP COLUMN runs.
DO $archive_phase1_data$
DECLARE
  v_missing integer;
BEGIN
  INSERT INTO public.cap_phase1_rollback_archive (kind, record_key, payload)
  SELECT 'cap_settings', cs.id::text, to_jsonb(cs)
  FROM public.cap_settings cs
  WHERE cs.final_submission_deadline IS NOT NULL
     OR cs.registration_emergency_closed_at IS NOT NULL
     OR cs.registration_emergency_close_reason IS NOT NULL
     OR cs.option_form_emergency_closed_at IS NOT NULL
     OR cs.option_form_emergency_close_reason IS NOT NULL;

  SELECT count(*)::integer INTO v_missing
  FROM public.cap_settings cs
  WHERE (cs.final_submission_deadline IS NOT NULL
     OR cs.registration_emergency_closed_at IS NOT NULL
     OR cs.registration_emergency_close_reason IS NOT NULL
     OR cs.option_form_emergency_closed_at IS NOT NULL
     OR cs.option_form_emergency_close_reason IS NOT NULL)
    AND NOT EXISTS (
      SELECT 1
      FROM public.cap_phase1_rollback_archive a
      WHERE a.kind = 'cap_settings'
        AND a.record_key = cs.id::text
        AND a.payload = to_jsonb(cs)
    );

  IF v_missing > 0 THEN
    RAISE EXCEPTION 'ABORT: % CAP cycle row(s) with Phase 1 data could not be safely archived; no columns were dropped.', v_missing;
  END IF;
END;
$archive_phase1_data$;

-- 2.8 Drop the Phase 1 cap_settings columns. Dropping a column removes its
--     column-level grants and any CHECK constraints that reference it.
ALTER TABLE public.cap_settings
  DROP COLUMN IF EXISTS registration_emergency_close_reason,
  DROP COLUMN IF EXISTS registration_emergency_closed_at,
  DROP COLUMN IF EXISTS option_form_emergency_close_reason,
  DROP COLUMN IF EXISTS option_form_emergency_closed_at,
  DROP COLUMN IF EXISTS final_submission_deadline;

COMMIT;

-- ============================================================================
-- SECTION 3 — POST-ROLLBACK VERIFICATION (READ-ONLY)
-- ============================================================================
-- Run these after COMMIT and compare with the baseline captured in section 0.
--
-- 3.1 cap_settings columns (Phase 1 columns gone), module_settings key gone
-- SELECT column_name FROM information_schema.columns
-- WHERE table_schema = 'public' AND table_name = 'cap_settings'
-- ORDER BY ordinal_position;
-- SELECT key FROM public.module_settings ORDER BY key;
--
-- 3.2 Policies restored for module_settings
-- SELECT policyname, roles, cmd, qual
-- FROM pg_policies
-- WHERE schemaname = 'public' AND tablename = 'module_settings'
-- ORDER BY policyname;
--
-- 3.3 Functions and EXECUTE ACLs
-- SELECT p.oid::regprocedure AS signature, p.prosecdef, p.proconfig
-- FROM pg_proc p
-- JOIN pg_namespace n ON n.oid = p.pronamespace
-- WHERE n.nspname = 'public'
--   AND p.proname IN ('write_cap_audit_log','submit_cap_registration','save_cap_options')
-- ORDER BY signature;
--
-- SELECT p.oid::regprocedure AS signature, a.grantee::regrole AS grantee, a.privilege_type
-- FROM pg_proc p
-- JOIN pg_namespace n ON n.oid = p.pronamespace
-- CROSS JOIN LATERAL aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) AS a
-- WHERE n.nspname = 'public'
--   AND p.proname IN ('write_cap_audit_log','submit_cap_registration','save_cap_options','admin_review_cap_registration')
-- ORDER BY signature, grantee, privilege_type;
--
-- 3.4 Triggers (only the pre-Phase-1 audit and actor triggers remain)
-- SELECT c.relname, t.tgname
-- FROM pg_trigger t
-- JOIN pg_class c ON c.oid = t.tgrelid
-- JOIN pg_namespace n ON n.oid = c.relnamespace
-- WHERE n.nspname = 'public' AND NOT t.tgisinternal
--   AND c.relname IN ('cap_settings', 'module_settings')
-- ORDER BY c.relname, t.tgname;
--
-- ============================================================================
-- SECTION 4 — OPERATOR NOTES
-- ============================================================================
--   * Run the whole file in one transaction with stop-on-error enabled (L-5).
--     If any statement fails, the transaction aborts and nothing is changed.
--   * L-4: before running the drops in 2.3-2.5, compare the Section 0.6
--     baseline. If a function or trigger with the same name/signature existed
--     before Phase 1, restore the captured definition instead of dropping it.
--   * Test on staging first. Do not run on production without explicit approval.
--   * Before removing the guard, populate cap_phase1_baseline from the captured
--     Section 0.4/0.8 baseline; the rollback aborts if it is missing.
--   * After rollback, public.cap_phase1_rollback_archive retains the archived
--     cap_settings Phase 1 data and the module_settings snapshot.
--   * Record the rollback execution, the operator, the timestamp, and the
--     baseline output in the change record.
--   * Revert the matching application code changes (admin panel, student gating,
--     tests) together with this rollback.
--   * The rollback never enables CAP registration or the Option Form.
-- ============================================================================
