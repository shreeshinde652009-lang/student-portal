BEGIN;

ALTER TABLE public.profiles ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.cap_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.cap_registrations ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.cap_options ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.documents ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.colleges ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.courses ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.seat_intake ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.module_settings ENABLE ROW LEVEL SECURITY;

ALTER TABLE public.cap_settings
  ADD CONSTRAINT cap_settings_registration_window_check
  CHECK (registration_opens_at IS NULL OR registration_closes_at IS NULL OR registration_opens_at <= registration_closes_at),
  ADD CONSTRAINT cap_settings_option_window_check
  CHECK (option_form_opens_at IS NULL OR option_form_closes_at IS NULL OR option_form_opens_at <= option_form_closes_at);

CREATE UNIQUE INDEX IF NOT EXISTS cap_settings_one_active_cycle_idx
  ON public.cap_settings (is_active)
  WHERE is_active = true;

ALTER TABLE public.courses
  ADD COLUMN IF NOT EXISTS seat_capacity integer NOT NULL DEFAULT 0;
ALTER TABLE public.courses
  ADD CONSTRAINT courses_seat_capacity_check CHECK (seat_capacity >= 0);
ALTER TABLE public.documents
  ADD COLUMN IF NOT EXISTS reviewed_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS reviewed_at timestamptz,
  ADD COLUMN IF NOT EXISTS reviewer_note text;
ALTER TABLE public.documents
  ADD CONSTRAINT documents_reviewer_note_length_check
  CHECK (reviewer_note IS NULL OR char_length(reviewer_note) <= 500);
ALTER TABLE public.seat_intake
  ADD CONSTRAINT seat_intake_category_length_check
  CHECK (char_length(btrim(category)) BETWEEN 1 AND 40);

CREATE INDEX IF NOT EXISTS cap_registrations_status_created_idx
  ON public.cap_registrations (status, created_at DESC);
CREATE INDEX IF NOT EXISTS cap_options_registration_rank_idx
  ON public.cap_options (registration_id, preference_rank);
CREATE INDEX IF NOT EXISTS documents_verification_created_idx
  ON public.documents (verification_status, created_at DESC);
CREATE INDEX IF NOT EXISTS seat_intake_course_cycle_idx
  ON public.seat_intake (course_id, cap_setting_id);

CREATE OR REPLACE FUNCTION public.prevent_profile_role_change()
RETURNS trigger
LANGUAGE plpgsql
SET search_path TO ''
AS $function$
BEGIN
  IF NEW.role IS DISTINCT FROM OLD.role
     AND coalesce((SELECT auth.role()), '') <> 'service_role' THEN
    RAISE EXCEPTION 'Profile roles can only be changed by a trusted service';
  END IF;
  RETURN NEW;
END;
$function$;
DROP TRIGGER IF EXISTS prevent_profile_role_change_trigger ON public.profiles;
CREATE TRIGGER prevent_profile_role_change_trigger
  BEFORE UPDATE OF role ON public.profiles
  FOR EACH ROW EXECUTE FUNCTION public.prevent_profile_role_change();

CREATE OR REPLACE FUNCTION public.set_module_setting_actor()
RETURNS trigger
LANGUAGE plpgsql
SET search_path TO ''
AS $function$
BEGIN
  NEW.updated_by := (SELECT auth.uid());
  RETURN NEW;
END;
$function$;
DROP TRIGGER IF EXISTS set_module_setting_actor_trigger ON public.module_settings;
CREATE TRIGGER set_module_setting_actor_trigger
  BEFORE UPDATE ON public.module_settings
  FOR EACH ROW EXECUTE FUNCTION public.set_module_setting_actor();

CREATE OR REPLACE FUNCTION public.enforce_course_seat_capacity()
RETURNS trigger
LANGUAGE plpgsql
SET search_path TO ''
AS $function$
DECLARE
  v_capacity integer;
  v_assigned integer;
BEGIN
  IF TG_TABLE_NAME = 'seat_intake' THEN
    SELECT c.seat_capacity INTO v_capacity
    FROM public.courses AS c
    WHERE c.id = NEW.course_id
    FOR UPDATE;

    SELECT coalesce(sum(si.seats), 0)::integer INTO v_assigned
    FROM public.seat_intake AS si
    WHERE si.course_id = NEW.course_id
      AND si.cap_setting_id = NEW.cap_setting_id
      AND (TG_OP = 'INSERT' OR si.id <> NEW.id);

    IF v_assigned + NEW.seats > v_capacity THEN
      RAISE EXCEPTION 'Category seat intake exceeds the course capacity of %', v_capacity;
    END IF;
    RETURN NEW;
  END IF;

  IF NEW.seat_capacity < 0 THEN
    RAISE EXCEPTION 'Course seat capacity cannot be negative';
  END IF;
  IF EXISTS (
    SELECT 1
    FROM public.seat_intake AS si
    WHERE si.course_id = NEW.id
    GROUP BY si.cap_setting_id
    HAVING sum(si.seats) > NEW.seat_capacity
  ) THEN
    RAISE EXCEPTION 'Course capacity cannot be lower than an existing cycle intake total';
  END IF;
  RETURN NEW;
END;
$function$;
DROP TRIGGER IF EXISTS enforce_seat_intake_capacity_trigger ON public.seat_intake;
CREATE TRIGGER enforce_seat_intake_capacity_trigger
  BEFORE INSERT OR UPDATE ON public.seat_intake
  FOR EACH ROW EXECUTE FUNCTION public.enforce_course_seat_capacity();
DROP TRIGGER IF EXISTS enforce_course_capacity_trigger ON public.courses;
CREATE TRIGGER enforce_course_capacity_trigger
  BEFORE UPDATE OF seat_capacity ON public.courses
  FOR EACH ROW EXECUTE FUNCTION public.enforce_course_seat_capacity();

CREATE TABLE IF NOT EXISTS public.cap_audit_log (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  actor_id uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  table_name text NOT NULL,
  record_id uuid NOT NULL,
  action text NOT NULL CHECK (action IN ('INSERT', 'UPDATE', 'DELETE')),
  before_state jsonb,
  after_state jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS cap_audit_log_created_idx
  ON public.cap_audit_log (created_at DESC);
ALTER TABLE public.cap_audit_log ENABLE ROW LEVEL SECURITY;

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

DO $block$
DECLARE
  v_table text;
BEGIN
  FOREACH v_table IN ARRAY ARRAY['cap_settings','cap_registrations','cap_options','documents','colleges','courses','seat_intake'] LOOP
    EXECUTE format('DROP TRIGGER IF EXISTS cap_audit_log_trigger ON public.%I', v_table);
    EXECUTE format('CREATE TRIGGER cap_audit_log_trigger AFTER INSERT OR UPDATE OR DELETE ON public.%I FOR EACH ROW EXECUTE FUNCTION public.write_cap_audit_log()', v_table);
  END LOOP;
END;
$block$;

DROP POLICY IF EXISTS cap_settings_admin_select ON public.cap_settings;
CREATE POLICY cap_settings_admin_select ON public.cap_settings
  FOR SELECT TO authenticated
  USING (EXISTS (SELECT 1 FROM public.profiles p WHERE p.id = (SELECT auth.uid()) AND p.role IN ('admin', 'super_admin')));
DROP POLICY IF EXISTS cap_registrations_student_select ON public.cap_registrations;
DROP POLICY IF EXISTS cap_registrations_student_insert ON public.cap_registrations;
DROP POLICY IF EXISTS cap_registrations_student_update ON public.cap_registrations;
DROP POLICY IF EXISTS cap_registrations_admin_select ON public.cap_registrations;
CREATE POLICY cap_registrations_student_select ON public.cap_registrations
  FOR SELECT TO authenticated
  USING (EXISTS (SELECT 1 FROM public.applications a WHERE a.id = application_id AND a.user_id = (SELECT auth.uid())));
CREATE POLICY cap_registrations_admin_select ON public.cap_registrations
  FOR SELECT TO authenticated
  USING (EXISTS (SELECT 1 FROM public.profiles p WHERE p.id = (SELECT auth.uid()) AND p.role IN ('admin', 'super_admin')));

DROP POLICY IF EXISTS cap_options_admin_select ON public.cap_options;
DROP POLICY IF EXISTS cap_options_student_select ON public.cap_options;
DROP POLICY IF EXISTS "Students own CAP options" ON public.cap_options;
DROP POLICY IF EXISTS "Students insert CAP options" ON public.cap_options;
DROP POLICY IF EXISTS "Students update CAP options" ON public.cap_options;
DROP POLICY IF EXISTS "Students delete CAP options" ON public.cap_options;
CREATE POLICY cap_options_student_select ON public.cap_options
  FOR SELECT TO authenticated
  USING (EXISTS (
    SELECT 1 FROM public.cap_registrations r
    JOIN public.applications a ON a.id = r.application_id
    WHERE r.id = registration_id AND a.user_id = (SELECT auth.uid())
  ));
CREATE POLICY cap_options_admin_select ON public.cap_options
  FOR SELECT TO authenticated
  USING (EXISTS (SELECT 1 FROM public.profiles p WHERE p.id = (SELECT auth.uid()) AND p.role IN ('admin', 'super_admin')));

DROP POLICY IF EXISTS documents_insert_own ON public.documents;
CREATE POLICY documents_insert_own ON public.documents
  FOR INSERT TO authenticated
  WITH CHECK (
    user_id = (SELECT auth.uid())
    AND verification_status = 'pending'
    AND reviewed_by IS NULL
    AND reviewed_at IS NULL
    AND EXISTS (SELECT 1 FROM public.applications a WHERE a.id = application_id AND a.user_id = (SELECT auth.uid()))
  );
DROP POLICY IF EXISTS documents_admin_update ON public.documents;
CREATE POLICY documents_admin_update ON public.documents
  FOR UPDATE TO authenticated
  USING (EXISTS (SELECT 1 FROM public.profiles p WHERE p.id = (SELECT auth.uid()) AND p.role IN ('admin', 'super_admin')))
  WITH CHECK (EXISTS (SELECT 1 FROM public.profiles p WHERE p.id = (SELECT auth.uid()) AND p.role IN ('admin', 'super_admin')));

DO $block$
DECLARE
  v_table text;
BEGIN
  FOREACH v_table IN ARRAY ARRAY['colleges','courses','seat_intake'] LOOP
    EXECUTE format('DROP POLICY IF EXISTS cap_admin_select ON public.%I', v_table);
    EXECUTE format('DROP POLICY IF EXISTS cap_admin_insert ON public.%I', v_table);
    EXECUTE format('DROP POLICY IF EXISTS cap_admin_update ON public.%I', v_table);
    EXECUTE format('CREATE POLICY cap_admin_select ON public.%I FOR SELECT TO authenticated USING (EXISTS (SELECT 1 FROM public.profiles p WHERE p.id = (SELECT auth.uid()) AND p.role IN (''admin'', ''super_admin'')))', v_table);
    EXECUTE format('CREATE POLICY cap_admin_insert ON public.%I FOR INSERT TO authenticated WITH CHECK (EXISTS (SELECT 1 FROM public.profiles p WHERE p.id = (SELECT auth.uid()) AND p.role IN (''admin'', ''super_admin'')))', v_table);
    EXECUTE format('CREATE POLICY cap_admin_update ON public.%I FOR UPDATE TO authenticated USING (EXISTS (SELECT 1 FROM public.profiles p WHERE p.id = (SELECT auth.uid()) AND p.role IN (''admin'', ''super_admin''))) WITH CHECK (EXISTS (SELECT 1 FROM public.profiles p WHERE p.id = (SELECT auth.uid()) AND p.role IN (''admin'', ''super_admin'')))', v_table);
  END LOOP;
END;
$block$;

DROP POLICY IF EXISTS cap_audit_admin_select ON public.cap_audit_log;
CREATE POLICY cap_audit_admin_select ON public.cap_audit_log
  FOR SELECT TO authenticated
  USING (EXISTS (SELECT 1 FROM public.profiles p WHERE p.id = (SELECT auth.uid()) AND p.role IN ('admin', 'super_admin')));

REVOKE ALL PRIVILEGES ON TABLE public.profiles, public.cap_settings, public.cap_registrations, public.cap_options,
  public.documents, public.colleges, public.courses, public.seat_intake, public.module_settings, public.cap_audit_log
FROM PUBLIC, anon, authenticated;
REVOKE ALL (role) ON TABLE public.profiles FROM PUBLIC, anon, authenticated;
GRANT SELECT ON TABLE public.profiles TO authenticated;
GRANT INSERT (id, full_name, mobile, date_of_birth, category, domicile_state) ON TABLE public.profiles TO authenticated;
GRANT UPDATE (id, full_name, mobile, date_of_birth, category, domicile_state) ON TABLE public.profiles TO authenticated;

GRANT SELECT ON TABLE public.cap_settings TO anon, authenticated;
GRANT INSERT (name, registration_opens_at, registration_closes_at, option_form_opens_at, option_form_closes_at, is_active) ON TABLE public.cap_settings TO authenticated;
GRANT UPDATE (name, registration_opens_at, registration_closes_at, option_form_opens_at, option_form_closes_at, is_active) ON TABLE public.cap_settings TO authenticated;
GRANT SELECT ON TABLE public.cap_registrations, public.cap_options TO authenticated;
GRANT SELECT (id, application_id, user_id, document_type, file_name, mime_type, file_size, storage_path, verification_status, reviewed_by, reviewed_at, reviewer_note, created_at) ON TABLE public.documents TO authenticated;
GRANT INSERT (application_id, user_id, document_type, file_name, mime_type, file_size, storage_path, verification_status) ON TABLE public.documents TO authenticated;
GRANT SELECT ON TABLE public.colleges, public.courses, public.seat_intake TO anon, authenticated;
GRANT INSERT (name, code, address, district, status) ON TABLE public.colleges TO authenticated;
GRANT UPDATE (name, code, address, district, status) ON TABLE public.colleges TO authenticated;
GRANT INSERT (college_id, name, code, duration_years, status, seat_capacity) ON TABLE public.courses TO authenticated;
GRANT UPDATE (college_id, name, code, duration_years, status, seat_capacity) ON TABLE public.courses TO authenticated;
GRANT INSERT (course_id, cap_setting_id, category, seats) ON TABLE public.seat_intake TO authenticated;
GRANT UPDATE (course_id, cap_setting_id, category, seats) ON TABLE public.seat_intake TO authenticated;
GRANT SELECT ON TABLE public.module_settings, public.cap_audit_log TO authenticated;
GRANT UPDATE (value, updated_at) ON TABLE public.module_settings TO authenticated;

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

CREATE OR REPLACE FUNCTION public.admin_set_active_cap_cycle(p_cap_setting_id uuid)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.profiles p WHERE p.id = (SELECT auth.uid()) AND p.role IN ('admin', 'super_admin')) THEN
    RAISE EXCEPTION 'Admin access required';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.cap_settings cs WHERE cs.id = p_cap_setting_id) THEN
    RAISE EXCEPTION 'CAP cycle not found';
  END IF;
  UPDATE public.cap_settings SET is_active = false, updated_at = now() WHERE is_active = true;
  UPDATE public.cap_settings SET is_active = true, updated_at = now() WHERE id = p_cap_setting_id;
END;
$function$;

CREATE OR REPLACE FUNCTION public.admin_review_cap_registration(p_registration_id uuid, p_status text)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.profiles p WHERE p.id = (SELECT auth.uid()) AND p.role IN ('admin', 'super_admin')) THEN
    RAISE EXCEPTION 'Admin access required';
  END IF;
  IF p_status NOT IN ('submitted', 'locked') THEN RAISE EXCEPTION 'Unsupported CAP registration status'; END IF;
  UPDATE public.cap_registrations SET status = p_status, updated_at = now()
  WHERE id = p_registration_id AND status IN ('submitted', 'locked');
  IF NOT FOUND THEN RAISE EXCEPTION 'CAP registration not found or cannot be changed'; END IF;
END;
$function$;

CREATE OR REPLACE FUNCTION public.admin_review_cap_document(p_document_id uuid, p_status text, p_note text DEFAULT NULL)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.profiles p WHERE p.id = (SELECT auth.uid()) AND p.role IN ('admin', 'super_admin')) THEN
    RAISE EXCEPTION 'Admin access required';
  END IF;
  IF p_status NOT IN ('pending', 'verified', 'rejected') THEN RAISE EXCEPTION 'Unsupported document status'; END IF;
  IF p_note IS NOT NULL AND char_length(p_note) > 500 THEN RAISE EXCEPTION 'Review note is too long'; END IF;
  UPDATE public.documents
  SET verification_status = p_status,
      reviewer_note = nullif(btrim(p_note), ''),
      reviewed_by = CASE WHEN p_status = 'pending' THEN NULL ELSE (SELECT auth.uid()) END,
      reviewed_at = CASE WHEN p_status = 'pending' THEN NULL ELSE now() END
  WHERE id = p_document_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'Document not found'; END IF;
END;
$function$;

REVOKE ALL ON FUNCTION public.submit_cap_registration(uuid, uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.save_cap_options(uuid, uuid[]) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.admin_set_active_cap_cycle(uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.admin_review_cap_registration(uuid, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.admin_review_cap_document(uuid, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.submit_cap_registration(uuid, uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION public.save_cap_options(uuid, uuid[]) TO authenticated;
GRANT EXECUTE ON FUNCTION public.admin_set_active_cap_cycle(uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION public.admin_review_cap_registration(uuid, text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.admin_review_cap_document(uuid, text, text) TO authenticated;

COMMIT;
