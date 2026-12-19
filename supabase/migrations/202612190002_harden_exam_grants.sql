-- Exam access hardening (additive, review-only until applied).
--
-- Context: 202611150001_harden_profile_exam_authorization.sql is not present in
-- supabase_migrations.schema_migrations, so its exam-table and exam-RPC
-- hardening never reached the live database. Live state still has:
--   * exam_questions: anon=ALL, authenticated=arwd (correct_option readable)
--   * exam_attempts:  anon=ALL, authenticated=arwd (score/expiry updatable)
--   * exam_answers:   anon=ALL, authenticated=arwd
--   * exams / exam_days / applications: anon=ALL, authenticated=ALL
--   * exam RPCs: anon EXECUTE, search_path=public
--
-- This migration applies only the exam-related parts of that hardening. It
-- deliberately does NOT touch profiles or module_settings grants, which the
-- already-applied 202612180001 and 202612190001 migrations own.
--
-- After applying, verify:
--   * authenticated cannot SELECT exam_questions.correct_option
--   * authenticated cannot UPDATE exam_attempts directly
--   * anon has no table grants on exam tables and no EXECUTE on exam RPCs
--   * admin question bank and student exam flows still work

BEGIN;

-- 1. Remove broad table grants on exam tables and applications.
REVOKE ALL PRIVILEGES ON TABLE
  public.applications,
  public.exams,
  public.exam_days,
  public.exam_questions,
  public.exam_attempts,
  public.exam_answers
FROM PUBLIC, anon, authenticated;

REVOKE ALL (correct_option) ON TABLE public.exam_questions FROM PUBLIC, anon, authenticated;

-- 2. Re-grant least-privilege access for authenticated users.
-- applications: own/admin rows enforced by RLS.
GRANT SELECT, INSERT, UPDATE ON TABLE public.applications TO authenticated;

-- exams: students read published exams; admins manage (RLS).
GRANT SELECT, INSERT, UPDATE ON TABLE public.exams TO authenticated;

-- exam_days: students read published days; admins manage (RLS policy below).
GRANT SELECT, UPDATE ON TABLE public.exam_days TO authenticated;

-- exam_questions: students read question content WITHOUT the answer key.
-- Admin writes (including correct_option) are allowed by the admin-only RLS
-- policy; the answer key is never selectable by authenticated clients.
GRANT SELECT (id, exam_id, day_id, question_number, section, category, difficulty, prompt, options, marks)
  ON TABLE public.exam_questions TO authenticated;
GRANT INSERT, UPDATE ON TABLE public.exam_questions TO authenticated;

-- exam_attempts / exam_answers: read-only for authenticated; all writes go
-- through SECURITY DEFINER RPCs (start_exam_day_attempt, save_exam_answer,
-- submit_exam_attempt). This closes direct score/expiry tampering.
GRANT SELECT ON TABLE public.exam_attempts, public.exam_answers TO authenticated;

-- 3. Allow admins to manage exam days (fixes the previously blocked admin
--    update path; students still only see published days via the existing
--    exam_days_public_published_select policy).
DROP POLICY IF EXISTS exam_days_admin_manage ON public.exam_days;
CREATE POLICY exam_days_admin_manage ON public.exam_days
  FOR ALL TO authenticated
  USING (
    EXISTS (
      SELECT 1
      FROM public.profiles AS profile
      WHERE profile.id = (SELECT auth.uid())
        AND profile.role IN ('admin', 'super_admin')
    )
  )
  WITH CHECK (
    EXISTS (
      SELECT 1
      FROM public.profiles AS profile
      WHERE profile.id = (SELECT auth.uid())
        AND profile.role IN ('admin', 'super_admin')
    )
  );

-- 4. Harden SECURITY DEFINER exam RPCs: pin search_path and rewrite the
--    functions whose bodies used unqualified names.
CREATE OR REPLACE FUNCTION public.start_exam_day_attempt(p_exam_day_id uuid, p_application_id uuid)
RETURNS TABLE (attempt_id uuid, expires_at timestamp with time zone, status text)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
declare
  v_user_id uuid := auth.uid();
  v_attempt public.exam_attempts%rowtype;
  v_total_marks integer;
  v_exam_id uuid;
begin
  if v_user_id is null then raise exception 'Not authenticated'; end if;
  if not exists (
    select 1 from public.applications as a
    where a.id = p_application_id and a.user_id = v_user_id
  ) then raise exception 'Application does not belong to authenticated user'; end if;
  if not exists (
    select 1 from public.hall_ticket_details as htd
    where htd.application_id = p_application_id and htd.status = 'published'
  ) then raise exception 'Published hall ticket not found'; end if;

  select ed.exam_id, coalesce(sum(eq.marks), 0)::integer
    into v_exam_id, v_total_marks
  from public.exam_days as ed
  join public.exams as e on e.id = ed.exam_id
  left join public.exam_questions as eq on eq.day_id = ed.id
  where ed.id = p_exam_day_id
    and ed.is_published = true
    and e.is_published = true
    and ed.scheduled_date = current_date
    and (e.starts_at is null or now() >= e.starts_at)
    and (e.ends_at is null or now() <= e.ends_at)
  group by ed.exam_id;

  if v_exam_id is null then raise exception 'Exam day is not published or available today'; end if;

  select ea.*
    into v_attempt
  from public.exam_attempts as ea
  where ea.exam_day_id = p_exam_day_id
    and ea.application_id = p_application_id
    and ea.user_id = v_user_id
    and ea.status in ('active', 'submitted')
  order by ea.started_at desc
  limit 1;

  if found then
    return query select v_attempt.id, v_attempt.expires_at, v_attempt.status::text;
    return;
  end if;

  begin
    insert into public.exam_attempts (exam_id, exam_day_id, application_id, user_id, started_at, expires_at, status, total_marks)
    select ed.exam_id, ed.id, p_application_id, v_user_id, now(), now() + make_interval(mins => coalesce(ed.duration_minutes, 60)), 'active', v_total_marks
    from public.exam_days as ed
    where ed.id = p_exam_day_id
    returning * into v_attempt;
  exception when unique_violation then
    select ea.* into v_attempt
    from public.exam_attempts as ea
    where ea.exam_day_id = p_exam_day_id
      and ea.application_id = p_application_id
      and ea.user_id = v_user_id
    order by ea.started_at desc
    limit 1;
  end;

  if v_attempt.id is null then raise exception 'Exam day could not be started'; end if;
  return query select v_attempt.id, v_attempt.expires_at, v_attempt.status::text;
end;
$function$;

CREATE OR REPLACE FUNCTION public.save_exam_answer(
  p_attempt_id uuid,
  p_question_id uuid,
  p_selected_option text,
  p_marked_for_review boolean DEFAULT false,
  p_current_question integer DEFAULT 0
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
declare
  v_attempt public.exam_attempts%rowtype;
begin
  select ea.*
    into v_attempt
  from public.exam_attempts as ea
  where ea.id = p_attempt_id
    and ea.user_id = auth.uid()
  for update;
  if not found then raise exception 'Attempt not found'; end if;
  if v_attempt.status <> 'active' or now() > v_attempt.expires_at then
    raise exception 'Attempt is no longer active';
  end if;
  if not exists (
    select 1
    from public.exam_questions as eq
    where eq.id = p_question_id
      and eq.exam_id = v_attempt.exam_id
      and (v_attempt.exam_day_id is null or eq.day_id = v_attempt.exam_day_id)
  ) then raise exception 'Question does not belong to attempt'; end if;

  insert into public.exam_answers (attempt_id, question_id, selected_option, marked_for_review, updated_at)
  values (p_attempt_id, p_question_id, nullif(p_selected_option, ''), p_marked_for_review, now())
  on conflict (attempt_id, question_id) do update
    set selected_option = excluded.selected_option,
        marked_for_review = excluded.marked_for_review,
        updated_at = now();

  update public.exam_attempts as ea
    set current_question = greatest(0, p_current_question)
  where ea.id = p_attempt_id
    and ea.user_id = auth.uid();

  return jsonb_build_object('saved', true, 'updated_at', now(), 'expires_at', v_attempt.expires_at);
end;
$function$;

CREATE OR REPLACE FUNCTION public.admin_list_exam_questions(p_exam_id uuid DEFAULT NULL)
RETURNS SETOF public.exam_questions
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM public.profiles AS profile
    WHERE profile.id = auth.uid()
      AND profile.role IN ('admin', 'super_admin')
  ) THEN
    RAISE EXCEPTION 'Admin access required';
  END IF;

  RETURN QUERY
    SELECT question.*
    FROM public.exam_questions AS question
    WHERE p_exam_id IS NULL OR question.exam_id = p_exam_id
    ORDER BY question.section, question.question_number
    LIMIT 500;
END;
$function$;

ALTER FUNCTION public.start_exam_attempt(uuid, uuid) SET search_path = '';
ALTER FUNCTION public.start_exam_day_attempt(uuid, uuid) SET search_path = '';
ALTER FUNCTION public.save_exam_answer(uuid, uuid, text, boolean, integer) SET search_path = '';
ALTER FUNCTION public.submit_exam_attempt(uuid) SET search_path = '';
ALTER FUNCTION public.enforce_student_capacity() SET search_path = '';

-- 5. Restrict EXECUTE on exam RPCs to authenticated only.
REVOKE ALL PRIVILEGES ON FUNCTION public.start_exam_attempt(uuid, uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL PRIVILEGES ON FUNCTION public.start_exam_day(uuid, uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL PRIVILEGES ON FUNCTION public.start_exam_day_attempt(uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.start_exam_day_attempt(uuid, uuid) TO authenticated;

REVOKE ALL PRIVILEGES ON FUNCTION public.save_exam_answer(uuid, uuid, text, boolean, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.save_exam_answer(uuid, uuid, text, boolean, integer) TO authenticated;

REVOKE ALL PRIVILEGES ON FUNCTION public.submit_exam_attempt(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.submit_exam_attempt(uuid) TO authenticated;

REVOKE ALL PRIVILEGES ON FUNCTION public.save_exam_answer(uuid, uuid, text, boolean) FROM PUBLIC, anon, authenticated;
REVOKE ALL PRIVILEGES ON FUNCTION public.submit_exam_attempt(uuid, jsonb) FROM PUBLIC, anon, authenticated;
REVOKE ALL PRIVILEGES ON FUNCTION public.enforce_student_capacity() FROM PUBLIC, anon, authenticated;

REVOKE ALL PRIVILEGES ON FUNCTION public.admin_list_exam_questions(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.admin_list_exam_questions(uuid) TO authenticated;

-- 6. Remove anonymous EXECUTE from the remaining admin exam RPCs. Their exact
--    signatures are resolved from pg_proc so this stays correct regardless of
--    argument defaults. They already check admin role internally; this only
--    removes the unnecessary anon/PUBLIC grant.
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
    EXECUTE format('REVOKE ALL PRIVILEGES ON FUNCTION %s FROM PUBLIC, anon', v_fn.sig);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO authenticated', v_fn.sig);
  END LOOP;
END;
$block$;

COMMIT;
