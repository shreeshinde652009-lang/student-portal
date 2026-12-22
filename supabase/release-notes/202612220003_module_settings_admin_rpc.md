# Migration release note — 202612220003_module_settings_admin_rpc

**Status:** repository-only, not applied by this change. Apply only after review
and explicit approval. Additive follow-up to
`202612220001_cap_phase1_settings.sql` and
`202612220002_cap_phase1_security_remediation.sql`.

## What changes

- **BLK-1 — admin-verified RPC for non-CAP System Settings.**
  Adds `public.admin_set_module_setting(p_key text, p_value jsonb) returns jsonb`:
  - `SECURITY DEFINER`, `SET search_path = ''`, every table reference
    schema-qualified (`public.profiles`, `public.module_settings`).
  - Re-checks the caller's role server-side against `public.profiles`
    (`role IN ('admin', 'super_admin')`) using `(SELECT auth.uid())`; an
    unauthenticated or non-admin caller receives `Admin access required`.
  - Accepts only the eight non-CAP keys:
    `hall_ticket_enabled`, `score_card_enabled`, `score_card_published`,
    `exam_enabled`, `documents_enabled`, `notices_enabled`, `results_enabled`,
    `announcement_text`. Any other key (including
    `cap_registration_enabled` and `cap_option_form_enabled`) is rejected with
    `Unsupported module setting`.
  - Type-checks values: switches must be JSON booleans; `announcement_text`
    must be a JSON string of at most 2000 characters.
  - Updates `value` and `updated_at` only for the allowlisted key and raises
    `Module setting not found` if the row does not exist.
  - Returns the stored JSONB value.
  - `REVOKE ALL ... FROM PUBLIC, anon, authenticated` followed by
    `GRANT EXECUTE ... TO authenticated` (the role check inside the function
    rejects students and any other authenticated non-admin).
- **No table or column grant change.** `module_settings` direct writes stay
  revoked from every client role (from 202612220002). Students receive no write
  access to `module_settings`.
- **No row data change.** The migration does not insert, update or delete any
  `module_settings`, `cap_settings` or `cap_audit_log` row and never enables
  CAP Registration or the Option Form.
- **CAP-specific RPCs and independent switches preserved.**
  `admin_set_cap_module_enabled`, `admin_save_cap_cycle`,
  `admin_emergency_close_cap_module`, `admin_lift_cap_emergency_close`,
  `submit_cap_registration`, `save_cap_options` and the permanent Option Form
  lock are untouched.
- `SET LOCAL lock_timeout = '5s'` at the start of the migration transaction.

## Application changes

- `src/components/admin/SystemSettingsPanel.tsx` (new): renders the seven
  non-CAP module switches and `announcement_text`; every save calls
  `supabase.rpc('admin_set_module_setting', { p_key, p_value })` instead of
  updating `module_settings` directly, and shows the server error (for example
  `Admin access required` or `Unsupported module setting`) in an accessible
  alert.
- `src/components/admin/AdminPortal.tsx`: the inline System Settings block is
  replaced by `<SystemSettingsPanel settings={moduleSettings}
  onSettingsChange={setModuleSettings} />`. The admin-only read of
  `module_settings` stays unchanged.
- Audit attribution is automatic: `set_module_setting_actor_trigger` sets
  `updated_by` and `cap_audit_log_trigger` records the change in
  `cap_audit_log` (added by earlier migrations).

## Operational sequence (MED-3)

Use `supabase/release-notes/phase-1-operational-sequence.md` for the complete
staging and production runbook. In short:

**Forward:** apply migrations `001` then `002` then `003` **before** deploying
the application.

**Rollback:** revert the application to the pre-Phase-1 deployment **before**
executing any rollback SQL, then run **R3 → R2 → R1** (rollback
`202612220003_module_settings_admin_rpc.rollback.sql` first,
`202612220002_cap_phase1_security_remediation.rollback.sql` second, and
`202612220001_cap_phase1_settings.rollback.sql` last). Execute rollback R2
before R1 — the R1 file contains an executable guard that aborts if 002 or 003
objects are still applied.

## Read-only verification (MED-4)

`supabase/verification/phase1_read_only_verification.sql` contains SELECT-only
baseline/post-apply checks (applied migrations, full `module_settings`
inventory, CAP-off confirmation, RLS policies, table/column privileges, function
definitions and EXECUTE ACLs, triggers, and rollback-order detection). It is
**not executed by this change and must not be executed by tests or CI**. The
operator runs it with approved read-only tooling before applying migrations and
again after applying them, and archives the output with the change record.

## Rollback

Use the manual-only file
`supabase/rollbacks/202612220003_module_settings_admin_rpc.rollback.sql`. It
drops `public.admin_set_module_setting(text, jsonb)` only. It does not change
any row, does not restore direct `module_settings` write grants (that is R2's
job), and does not enable CAP. Revert the application that calls the RPC before
running it.
