BEGIN;

-- Cap DDL lock wait so a busy production table fails cleanly instead of queuing
-- behind a long transaction (consistent with migrations 202612220001 / 002).
SET LOCAL lock_timeout = '5s';

-- ============================================================================
-- CAP Phase 1 — BLK-1 remediation: admin-verified RPC for the seven non-CAP
-- module switches and announcement_text.
--
-- Additive follow-up to 202612220001_cap_phase1_settings.sql and
-- 202612220002_cap_phase1_security_remediation.sql.
--
-- Why this exists:
--   202612220002 revoked every direct client write privilege on
--   public.module_settings. That left the System Settings controls in
--   AdminPortal.tsx (hall_ticket_enabled, score_card_enabled,
--   score_card_published, exam_enabled, documents_enabled, notices_enabled,
--   results_enabled and announcement_text) without a working, safe write path.
--   This migration adds that write path as a SECURITY DEFINER RPC with a
--   server-side admin role check and a strict non-CAP key allowlist.
--
-- Safety:
--   * Does NOT change any module_settings / cap_settings / cap_audit_log row.
--   * Does NOT enable CAP Registration or the Option Form.
--   * Does NOT grant any table or column privilege on module_settings to
--     students or any client role.
--   * Does NOT modify the CAP-specific RPCs (admin_set_cap_module_enabled,
--     admin_save_cap_cycle, admin_emergency_close_cap_module,
--     admin_lift_cap_emergency_close), the CAP switches
--     (cap_registration_enabled, cap_option_form_enabled), the student RPCs
--     (submit_cap_registration, save_cap_options), or the permanent Option
--     Form lock.
--   * Key allowlist excludes the CAP switches so the existing CAP-specific
--     RPC remains their only write path.
-- ============================================================================

CREATE OR REPLACE FUNCTION public.admin_set_module_setting(p_key text, p_value jsonb)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_text text;
  v_value jsonb;
  v_updated integer;
BEGIN
  -- Server-side admin verification; a missing session (auth.uid() IS NULL)
  -- fails the EXISTS check and is rejected.
  IF NOT EXISTS (
    SELECT 1
    FROM public.profiles p
    WHERE p.id = (SELECT auth.uid())
      AND p.role IN ('admin', 'super_admin')
  ) THEN
    RAISE EXCEPTION 'Admin access required';
  END IF;

  -- Only the seven non-CAP module switches and announcement_text may be
  -- written through this RPC. CAP switches stay on admin_set_cap_module_enabled.
  IF p_key IS NULL OR p_key NOT IN (
    'hall_ticket_enabled',
    'score_card_enabled',
    'score_card_published',
    'exam_enabled',
    'documents_enabled',
    'notices_enabled',
    'results_enabled',
    'announcement_text'
  ) THEN
    RAISE EXCEPTION 'Unsupported module setting';
  END IF;

  IF p_value IS NULL THEN
    RAISE EXCEPTION 'A module setting value is required';
  END IF;

  IF p_key = 'announcement_text' THEN
    IF jsonb_typeof(p_value) <> 'string' THEN
      RAISE EXCEPTION 'Announcement text must be a string';
    END IF;
    v_text := p_value #>> '{}';
    IF char_length(v_text) > 2000 THEN
      RAISE EXCEPTION 'Announcement text must be 2000 characters or fewer';
    END IF;
    v_value := to_jsonb(v_text);
  ELSE
    IF jsonb_typeof(p_value) <> 'boolean' THEN
      RAISE EXCEPTION 'Module switches must be true or false';
    END IF;
    v_value := p_value;
  END IF;

  UPDATE public.module_settings
  SET value = v_value,
      updated_at = now()
  WHERE key = p_key;
  GET DIAGNOSTICS v_updated = ROW_COUNT;
  IF v_updated = 0 THEN
    RAISE EXCEPTION 'Module setting not found';
  END IF;

  -- updated_by is set by set_module_setting_actor_trigger and the change is
  -- recorded in cap_audit_log by cap_audit_log_trigger, unchanged from
  -- migrations 202612180001 / 202612220001 / 202612220002.
  RETURN v_value;
END;
$function$;

REVOKE ALL ON FUNCTION public.admin_set_module_setting(text, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.admin_set_module_setting(text, jsonb) TO authenticated;

COMMIT;
