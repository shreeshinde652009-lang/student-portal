-- ============================================================================
-- MANUAL-ONLY ROLLBACK PLAN
-- Migration: 202612190002_harden_exam_grants.sql
-- File:      supabase/rollbacks/202612190002_harden_exam_grants.rollback.sql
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
-- WHAT THIS ROLLBACK DOES
--   1. Restores the broad table grants on the six exam tables that the forward
--      migration revoked (documented pre-migration state).
--   2. Restores the explicit column-level grant on exam_questions.correct_option.
--   3. Removes the exam_days_admin_manage policy created by the forward migration
--      (and restores a pre-existing policy of the same name only if the baseline
--      captured one).
--   4. Restores the prior definitions and search_path of the exam RPCs that the
--      forward migration replaced or altered.
--   5. Restores the prior EXECUTE grants on the exam RPCs.
--
-- WHAT THIS ROLLBACK DOES NOT DO
--   * It does not drop any function.
--   * It does not touch profiles or module_settings grants/policies (owned by
--     202612180001 and 202612190001).
--   * It does not delete or modify any rows.
--   * It does not enable CAP registration.
--   * It does not change Student Registration, College Portal, or Exam Portal code.
--
-- SECURITY WARNING
--   A full rollback restores the documented pre-migration exposure:
--     * authenticated can read exam_questions.correct_option;
--     * authenticated can update exam_attempts.score and expiry columns directly;
--     * anon has table grants on the exam tables and EXECUTE on the exam RPCs.
--   Use a full rollback only if the forward migration caused a regression and
--   that exposure is temporarily accepted. Prefer a targeted rollback of only
--   the section that caused the regression.
--
-- BASELINE REQUIREMENT
--   The values below are the pre-migration state documented in the header of
--   202612190002_harden_exam_grants.sql. They are NOT a substitute for the
--   baseline captured from the live database before the forward migration ran.
--   If the captured baseline differs, use the baseline.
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
-- 0.2 Table privileges
-- SELECT grantee, table_name, privilege_type
-- FROM information_schema.role_table_grants
-- WHERE table_schema = 'public'
--   AND table_name IN ('applications','exams','exam_days','exam_questions','exam_attempts','exam_answers')
-- ORDER BY table_name, grantee, privilege_type;
--
-- 0.3 Column privileges (table-level grants do not appear here)
-- SELECT grantee, table_name, column_name, privilege_type
-- FROM information_schema.column_privileges
-- WHERE table_schema = 'public'
--   AND table_name IN ('applications','exams','exam_days','exam_questions','exam_attempts','exam_answers')
-- ORDER BY table_name, column_name, grantee, privilege_type;
--
-- 0.4 RLS status
-- SELECT c.relname, c.relrowsecurity, c.relforcerowsecurity
-- FROM pg_class c
-- JOIN pg_namespace n ON n.oid = c.relnamespace
-- WHERE n.nspname = 'public'
--   AND c.relname IN ('applications','exams','exam_days','exam_questions','exam_attempts','exam_answers')
-- ORDER BY c.relname;
--
-- 0.5 RLS policies
-- SELECT schemaname, tablename, policyname, permissive, roles, cmd, qual, with_check
-- FROM pg_policies
-- WHERE schemaname = 'public'
--   AND tablename IN ('applications','exams','exam_days','exam_questions','exam_attempts','exam_answers')
-- ORDER BY tablename, policyname;
--
-- 0.6 Function definitions, SECURITY DEFINER flag, and search_path
-- SELECT p.oid::regprocedure AS signature,
--        p.prosecdef,
--        p.proconfig,
--        pg_get_functiondef(p.oid) AS definition
-- FROM pg_proc p
-- JOIN pg_namespace n ON n.oid = p.pronamespace
-- WHERE n.nspname = 'public'
--   AND p.proname IN (
--     'start_exam_attempt','start_exam_day','start_exam_day_attempt',
--     'save_exam_answer','submit_exam_attempt','enforce_student_capacity',
--     'admin_list_exam_questions','admin_upsert_exam_question',
--     'admin_delete_exam_question','admin_list_exam_days','admin_upsert_exam_day',
--     'admin_list_exam_submissions','admin_publish_exam_results'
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
--     'start_exam_attempt','start_exam_day','start_exam_day_attempt',
--     'save_exam_answer','submit_exam_attempt','enforce_student_capacity',
--     'admin_list_exam_questions','admin_upsert_exam_question',
--     'admin_delete_exam_question','admin_list_exam_days','admin_upsert_exam_day',
--     'admin_list_exam_submissions','admin_publish_exam_results'
--   )
-- ORDER BY signature, grantee, privilege_type;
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

-- 2.1 Restore the broad table grants documented in the forward migration header.
--     Verify each grantee/privilege against the baseline captured in section 0.
--     If the baseline shows PUBLIC grants, restore them explicitly as well.
GRANT ALL PRIVILEGES ON TABLE public.applications, public.exams, public.exam_days TO anon, authenticated;
GRANT ALL PRIVILEGES ON TABLE public.exam_questions, public.exam_attempts, public.exam_answers TO anon;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.exam_questions, public.exam_attempts, public.exam_answers TO authenticated;

-- 2.2 Restore the explicit column-level grant on exam_questions.correct_option.
--     The table-level grants above already cover correct_option; this statement
--     mirrors the forward REVOKE ALL (correct_option) exactly. Keep it only if
--     the baseline captured an explicit column-level grant.
GRANT ALL (correct_option) ON TABLE public.exam_questions TO PUBLIC, anon, authenticated;

-- 2.3 Remove the exam_days_admin_manage policy created by the forward migration.
--     If the baseline captured a pre-existing policy with the same name, recreate
--     it from the captured definition after this DROP.
DROP POLICY IF EXISTS exam_days_admin_manage ON public.exam_days;
-- CREATE POLICY exam_days_admin_manage ON public.exam_days
--   FOR ALL TO authenticated
--   USING ( ... paste the exact baseline USING expression ... )
--   WITH CHECK ( ... paste the exact baseline WITH CHECK expression ... );

-- 2.4 Restore the prior definitions of the three functions replaced by the
--     forward migration. Paste the exact CREATE OR REPLACE FUNCTION statements
--     captured in section 0.6 (pg_get_functiondef) here. Do not guess the bodies:
--     the forward migration's bodies are not necessarily the prior live bodies.
--     Functions to restore:
--       * public.start_exam_day_attempt(uuid, uuid)
--       * public.save_exam_answer(uuid, uuid, text, boolean, integer)
--       * public.admin_list_exam_questions(uuid)
--     If the baseline confirms the prior bodies match
--     202611150001_harden_profile_exam_authorization.sql, that file's definitions
--     may be used as the source; the baseline remains authoritative.
-- CREATE OR REPLACE FUNCTION public.start_exam_day_attempt(...) ... ;
-- CREATE OR REPLACE FUNCTION public.save_exam_answer(...) ... ;
-- CREATE OR REPLACE FUNCTION public.admin_list_exam_questions(...) ... ;

-- 2.5 Restore search_path on the functions altered by the forward migration.
--     The forward migration header documents the prior setting as search_path=public.
--     If the baseline shows no explicit setting (proconfig is null), use
--     ALTER FUNCTION ... RESET search_path; instead of SET search_path = public.
ALTER FUNCTION public.start_exam_attempt(uuid, uuid) SET search_path = public;
ALTER FUNCTION public.start_exam_day_attempt(uuid, uuid) SET search_path = public;
ALTER FUNCTION public.save_exam_answer(uuid, uuid, text, boolean, integer) SET search_path = public;
ALTER FUNCTION public.submit_exam_attempt(uuid) SET search_path = public;
ALTER FUNCTION public.enforce_student_capacity() SET search_path = public;

-- 2.6 Restore EXECUTE grants on the exam RPCs revoked by the forward migration.
--     Verify each grantee against the baseline captured in section 0.7.
GRANT EXECUTE ON FUNCTION public.start_exam_attempt(uuid, uuid) TO PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.start_exam_day(uuid, uuid) TO PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.start_exam_day_attempt(uuid, uuid) TO PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.save_exam_answer(uuid, uuid, text, boolean, integer) TO PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.submit_exam_attempt(uuid) TO PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.save_exam_answer(uuid, uuid, text, boolean) TO PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.submit_exam_attempt(uuid, jsonb) TO PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.admin_list_exam_questions(uuid) TO PUBLIC, anon, authenticated;

-- 2.7 enforce_student_capacity() is a special case.
--     202612190001_module_settings_and_trigger_privileges.sql already revoked
--     PUBLIC and anon EXECUTE on this trigger function. Rolling back 202612190002
--     must not re-open what 202612190001 closed. Restore only the exact ACL
--     captured after 202612190001 (section 0.7). If the baseline shows no
--     PUBLIC/anon grant, leave it revoked.
-- GRANT EXECUTE ON FUNCTION public.enforce_student_capacity() TO authenticated; -- only if baseline shows it

-- 2.8 Restore EXECUTE grants on the six admin exam RPCs whose signatures the
--     forward migration resolved from pg_proc. This mirrors the forward DO block.
--     If the baseline shows only anon (not PUBLIC), adjust the grantee list.
DO $block$
DECLARE
  v_fn record;
BEGIN
  FOR v_fn IN
    SELECT p.oid::regprocedure AS sig
    FROM pg_proc p
    JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public'
      AND p.proname IN (
        'admin_upsert_exam_question',
        'admin_delete_exam_question',
        'admin_list_exam_days',
        'admin_upsert_exam_day',
        'admin_list_exam_submissions',
        'admin_publish_exam_results'
      )
  LOOP
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO PUBLIC, anon, authenticated', v_fn.sig);
  END LOOP;
END;
$block$;

COMMIT;

-- ============================================================================
-- SECTION 3 — POST-ROLLBACK VERIFICATION (READ-ONLY)
-- ============================================================================
-- Run these after COMMIT and compare with the baseline captured in section 0.
--
-- 3.1 Table privileges
-- SELECT grantee, table_name, privilege_type
-- FROM information_schema.role_table_grants
-- WHERE table_schema = 'public'
--   AND table_name IN ('applications','exams','exam_days','exam_questions','exam_attempts','exam_answers')
-- ORDER BY table_name, grantee, privilege_type;
--
-- 3.2 Column privileges
-- SELECT grantee, table_name, column_name, privilege_type
-- FROM information_schema.column_privileges
-- WHERE table_schema = 'public'
--   AND table_name = 'exam_questions'
-- ORDER BY column_name, grantee, privilege_type;
--
-- 3.3 Policies
-- SELECT schemaname, tablename, policyname, permissive, roles, cmd, qual, with_check
-- FROM pg_policies
-- WHERE schemaname = 'public'
--   AND tablename IN ('applications','exams','exam_days','exam_questions','exam_attempts','exam_answers')
-- ORDER BY tablename, policyname;
--
-- 3.4 Function search_path and EXECUTE ACLs
-- SELECT p.oid::regprocedure AS signature, p.proconfig
-- FROM pg_proc p
-- JOIN pg_namespace n ON n.oid = p.pronamespace
-- WHERE n.nspname = 'public'
--   AND p.proname IN (
--     'start_exam_attempt','start_exam_day','start_exam_day_attempt',
--     'save_exam_answer','submit_exam_attempt','enforce_student_capacity',
--     'admin_list_exam_questions'
--   )
-- ORDER BY signature;
--
-- SELECT p.oid::regprocedure AS signature, a.grantee::regrole AS grantee, a.privilege_type
-- FROM pg_proc p
-- JOIN pg_namespace n ON n.oid = p.pronamespace
-- CROSS JOIN LATERAL aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) AS a
-- WHERE n.nspname = 'public'
--   AND p.proname IN (
--     'start_exam_attempt','start_exam_day','start_exam_day_attempt',
--     'save_exam_answer','submit_exam_attempt','enforce_student_capacity',
--     'admin_list_exam_questions'
--   )
-- ORDER BY signature, grantee, privilege_type;
--
-- 3.5 Application smoke checks (manual, after rollback)
--   * Admin question bank loads through admin_list_exam_questions.
--   * Admin exam-days panel can update a day.
--   * Student exam flow: start_exam_day_attempt, save_exam_answer,
--     submit_exam_attempt still work.
--   * Student results page still respects result_published.
--
-- 3.6 PostgREST schema cache (optional, only if grants appear stale)
-- NOTIFY pgrst, 'reload schema';
--
-- ============================================================================
-- SECTION 4 — OPERATOR NOTES
-- ============================================================================
--   * Run the whole file in one transaction. If any statement fails, the
--     transaction aborts and nothing is changed.
--   * Test on staging first. Do not run on production without explicit approval.
--   * Record the rollback execution, the operator, the timestamp, and the
--     baseline output in the change record.
--   * After rollback, re-run the static compatibility tests and the manual
--     smoke checks above.
--   * This rollback does not drop any function and does not modify rows.
-- ============================================================================
