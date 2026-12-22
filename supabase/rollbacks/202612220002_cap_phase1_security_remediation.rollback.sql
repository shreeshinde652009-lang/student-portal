-- ============================================================================
-- MANUAL-ONLY ROLLBACK PLAN
-- Migration: 202612220002_cap_phase1_security_remediation.sql
-- File:      supabase/rollbacks/202612220002_cap_phase1_security_remediation.rollback.sql
-- ============================================================================
--
-- STATUS: MANUAL-ONLY. This file is NOT a migration.
--
--   * Do NOT move this file into supabase/migrations/. The Supabase CLI applies
--     every file in that directory automatically.
--   * Do NOT run this file automatically, from CI, or as part of a deploy.
--   * Do NOT run it on production without explicit DBA/owner approval.
--   * Run it only after the matching application code changes
--     (CapManagementPanel using admin_save_cap_cycle) are reverted, and only
--     against a reviewed baseline.
--
-- ROLLBACK ORDER (REQUIRED: R3 → R2 → R1 — DO NOT REORDER)
--   Revert the application to the pre-Phase-1 deployment BEFORE executing any
--   rollback file. Then run the rollbacks in this order:
--     R3: supabase/rollbacks/202612220003_module_settings_admin_rpc.rollback.sql
--     R2: this file
--     R1: supabase/rollbacks/202612220001_cap_phase1_settings.rollback.sql
--   The executable order guard in SECTION 2 aborts this file if migration
--   202612220003 is still applied (R3 must run first). R1 in turn aborts
--   until this file has completed.
--   See supabase/release-notes/phase-1-operational-sequence.md for the exact
--   staging and production sequence.
--
-- WHAT THIS ROLLBACK DOES
--   1. Removes the cap_audit_log append-only triggers and the
--      prevent_cap_audit_log_mutation() function.
--   2. Restores the Phase 1 (202612220001) bodies of write_cap_audit_log(),
--      admin_emergency_close_cap_module() and admin_lift_cap_emergency_close().
--   3. Drops the admin_save_cap_cycle() RPC.
--   4. Restores the Phase 1 direct column grants on cap_settings and
--      module_settings.
--
-- WHAT THIS ROLLBACK DOES NOT DO (INTENTIONAL DATA / INTEGRITY RETENTION)
--   * It does NOT drop cap_audit_log.actor_email or actor_role, and it does NOT
--     modify or delete any cap_audit_log row. Snapshot data is preserved.
--   * It does NOT restore cap_audit_log.actor_id -> auth.users FK. Keeping the
--     FK removed prevents future auth-user deletions from erasing actor_id on
--     historical audit rows.
--   * It does NOT enable CAP registration or the Option Form.
--   * It does NOT touch Student Registration, examination RPCs, the permanent
--     Option Form lock, or any unrelated table, policy, function or row.
--
-- SECURITY WARNING
--   Step 4 restores direct client write grants on cap_settings and
--   module_settings. That re-opens findings H-1 and H-2 from the Phase 1 SQL
--   security review. Only use this rollback to return to the pre-remediation
--   state; do not combine it with a production CAP enablement.
--
-- ============================================================================
-- SECTION 0 — PRE-ROLLBACK BASELINE CAPTURE (READ-ONLY)
-- ============================================================================
-- Save the output with the change record before editing/removing the guard.
--
-- 0.1 Table / column privileges
-- SELECT grantee, table_name, column_name, privilege_type
-- FROM information_schema.column_privileges
-- WHERE table_schema = 'public'
--   AND table_name IN ('cap_settings', 'module_settings', 'cap_audit_log')
-- ORDER BY table_name, column_name, grantee, privilege_type;
--
-- SELECT grantee, table_name, privilege_type
-- FROM information_schema.table_privileges
-- WHERE table_schema = 'public'
--   AND table_name IN ('cap_settings', 'module_settings', 'cap_audit_log')
-- ORDER BY table_name, grantee, privilege_type;
--
-- 0.2 Function definitions and ACLs
-- SELECT p.oid::regprocedure AS signature, p.prosecdef, p.proconfig,
--        pg_get_functiondef(p.oid) AS definition
-- FROM pg_proc p
-- JOIN pg_namespace n ON n.oid = p.pronamespace
-- WHERE n.nspname = 'public'
--   AND p.proname IN (
--     'admin_save_cap_cycle','admin_emergency_close_cap_module',
--     'admin_lift_cap_emergency_close','write_cap_audit_log',
--     'prevent_cap_audit_log_mutation'
--   )
-- ORDER BY p.proname;
--
-- 0.3 Audit triggers and actor FK
-- SELECT c.relname, t.tgname, pg_get_triggerdef(t.oid)
-- FROM pg_trigger t
-- JOIN pg_class c ON c.oid = t.tgrelid
-- JOIN pg_namespace n ON n.oid = c.relnamespace
-- WHERE n.nspname = 'public' AND NOT t.tgisinternal
--   AND c.relname = 'cap_audit_log'
-- ORDER BY t.tgname;
--
-- SELECT conname, pg_get_constraintdef(oid)
-- FROM pg_constraint
-- WHERE conrelid = 'public.cap_audit_log'::regclass
-- ORDER BY conname;
--
-- ============================================================================
-- SECTION 1 — SAFETY GUARD
-- ============================================================================
-- The guard aborts the transaction before any rollback statement runs.
-- After reviewing this file and confirming the baseline, remove the guard block
-- (or replace it with a comment) and run the file in a single transaction with
-- stop-on-error enabled.
-- ============================================================================
-- SECTION 2 — ROLLBACK STATEMENTS
-- ============================================================================

BEGIN;

DO $guard$
BEGIN
  RAISE EXCEPTION 'MANUAL-ONLY ROLLBACK: review this file, confirm the captured baseline, and remove the safety guard before running.';
END;
$guard$;

-- Order guard: migration 202612220003 adds admin_set_module_setting() on top
-- of this remediation. Abort until R3 has dropped that function so the
-- rollbacks always execute in the required order R3 → R2 → R1.
DO $rollback_order_guard$
BEGIN
  IF to_regprocedure('public.admin_set_module_setting(text, jsonb)') IS NOT NULL THEN
    RAISE EXCEPTION 'ABORT: migration 202612220003_module_settings_admin_rpc is still applied. Execute supabase/rollbacks/202612220003_module_settings_admin_rpc.rollback.sql first (required order: R3 → R2 → R1).';
  END IF;
END;
$rollback_order_guard$;

-- 2.1 Stop blocking audit mutation before restoring the Phase 1 functions.
DROP TRIGGER IF EXISTS prevent_cap_audit_log_mutation_truncate_trigger ON public.cap_audit_log;
DROP TRIGGER IF EXISTS prevent_cap_audit_log_mutation_row_trigger ON public.cap_audit_log;
DROP FUNCTION IF EXISTS public.prevent_cap_audit_log_mutation();

-- 2.2 Restore the Phase 1 write_cap_audit_log() body (202612220001).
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

-- 2.3 Restore the Phase 1 emergency close RPC (coalesce timestamp, no active or
--     already-closed guard).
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

-- 2.4 Restore the Phase 1 lift RPC.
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

-- 2.5 Drop the remediation-only admin RPC.
DROP FUNCTION IF EXISTS public.admin_save_cap_cycle(uuid, text, timestamptz, timestamptz, timestamptz, timestamptz, timestamptz);

-- 2.6 Restore the Phase 1 direct write grants (re-opens H-1 / H-2 by design).
REVOKE INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER
  ON TABLE public.cap_settings FROM PUBLIC, anon, authenticated;
GRANT INSERT (name, registration_opens_at, registration_closes_at, option_form_opens_at, option_form_closes_at, is_active, final_submission_deadline)
  ON TABLE public.cap_settings TO authenticated;
GRANT UPDATE (name, registration_opens_at, registration_closes_at, option_form_opens_at, option_form_closes_at, is_active, final_submission_deadline)
  ON TABLE public.cap_settings TO authenticated;

REVOKE INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER
  ON TABLE public.module_settings FROM PUBLIC, anon, authenticated;
GRANT UPDATE (value, updated_at) ON TABLE public.module_settings TO authenticated;

COMMIT;

-- ============================================================================
-- SECTION 3 — POST-ROLLBACK VERIFICATION (READ-ONLY)
-- ============================================================================
-- 3.1 admin_save_cap_cycle is gone; Phase 1 RPCs restored
-- SELECT p.oid::regprocedure AS signature
-- FROM pg_proc p
-- JOIN pg_namespace n ON n.oid = p.pronamespace
-- WHERE n.nspname = 'public'
--   AND p.proname IN ('admin_save_cap_cycle','admin_emergency_close_cap_module',
--                     'admin_lift_cap_emergency_close','prevent_cap_audit_log_mutation')
-- ORDER BY signature;
--
-- 3.2 audit mutation triggers are gone; actor_email/actor_role retained
-- SELECT c.relname, t.tgname
-- FROM pg_trigger t
-- JOIN pg_class c ON c.oid = t.tgrelid
-- WHERE c.relname = 'cap_audit_log' AND NOT t.tgisinternal;
--
-- SELECT column_name FROM information_schema.columns
-- WHERE table_schema = 'public' AND table_name = 'cap_audit_log'
-- ORDER BY ordinal_position;
--
-- 3.3 grants restored to the Phase 1 state
-- SELECT grantee, table_name, column_name, privilege_type
-- FROM information_schema.column_privileges
-- WHERE table_schema = 'public'
--   AND table_name IN ('cap_settings', 'module_settings')
-- ORDER BY table_name, column_name, grantee, privilege_type;
--
-- ============================================================================
-- SECTION 4 — OPERATOR NOTES
-- ============================================================================
--   * Run the whole file in one transaction with stop-on-error enabled (L-5).
--   * Revert the CapManagementPanel admin_save_cap_cycle RPC call and matching
--     tests in the same change window as this rollback.
--   * If the Phase 1 rollback (202612220001) is also needed, run this
--     remediation rollback first, then the Phase 1 rollback.
--   * Do not run this rollback on production without explicit approval.
-- ============================================================================
