BEGIN;

-- Finding 2: replace the broad authenticated read policies on module_settings
-- with an explicit admin read policy plus a least-privilege allowlist of the
-- feature/publication flags consumed by student pages.
DROP POLICY IF EXISTS "Authenticated users can read module settings" ON public.module_settings;
DROP POLICY IF EXISTS "Authenticated users can read CAP registration flag" ON public.module_settings;
DROP POLICY IF EXISTS "Admins can read module settings" ON public.module_settings;
DROP POLICY IF EXISTS "Authenticated users can read published module flags" ON public.module_settings;

CREATE POLICY "Admins can read module settings"
  ON public.module_settings
  FOR SELECT TO authenticated
  USING (
    EXISTS (
      SELECT 1 FROM public.profiles p
      WHERE p.id = (SELECT auth.uid())
        AND p.role IN ('admin', 'super_admin')
    )
  );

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

-- Trigger-only functions: remove unnecessary PUBLIC/anon EXECUTE grants.
-- Trigger firing does not depend on the invoking role's EXECUTE privilege.
REVOKE EXECUTE ON FUNCTION public.write_cap_audit_log() FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION public.enforce_course_seat_capacity() FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION public.enforce_student_capacity() FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION public.prevent_profile_role_change() FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION public.set_module_setting_actor() FROM PUBLIC, anon;

COMMIT;

-- Rollback (run only to revert this migration):
-- BEGIN;
-- DROP POLICY IF EXISTS "Admins can read module settings" ON public.module_settings;
-- DROP POLICY IF EXISTS "Authenticated users can read published module flags" ON public.module_settings;
-- CREATE POLICY "Authenticated users can read module settings"
--   ON public.module_settings FOR SELECT TO authenticated USING (true);
-- CREATE POLICY "Authenticated users can read CAP registration flag"
--   ON public.module_settings FOR SELECT TO authenticated USING (key = 'cap_registration_enabled');
-- GRANT EXECUTE ON FUNCTION public.write_cap_audit_log() TO PUBLIC, anon;
-- GRANT EXECUTE ON FUNCTION public.enforce_course_seat_capacity() TO PUBLIC, anon;
-- GRANT EXECUTE ON FUNCTION public.enforce_student_capacity() TO PUBLIC, anon;
-- GRANT EXECUTE ON FUNCTION public.prevent_profile_role_change() TO PUBLIC, anon;
-- GRANT EXECUTE ON FUNCTION public.set_module_setting_actor() TO PUBLIC, anon;
-- COMMIT;
