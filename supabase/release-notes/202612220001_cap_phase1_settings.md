# Migration release note — 202612220001_cap_phase1_settings

**Status:** repository-only, not applied by this change. Apply only after review
and explicit approval.

## `cap_option_form_enabled` defaults to FALSE (M-3)

The migration inserts the new Option Form module switch as:

```sql
INSERT INTO public.module_settings (key, value)
VALUES ('cap_option_form_enabled', 'false'::jsonb)
ON CONFLICT (key) DO NOTHING;
```

- The key **defaults to OFF (`false`)**. CAP Registration and the Option Form
  remain disabled after migration until an admin explicitly enables them.
- If the key already existed in the database, `ON CONFLICT DO NOTHING` keeps
  the existing reviewed value; it is never overwritten.
- **Behavior change to communicate on release:** before this migration, option
  editing was gated by `cap_registration_enabled`. After this migration,
  `save_cap_options()` gates on `cap_option_form_enabled`. That is fail-closed,
  so existing students lose Option Form editing immediately after the migration
  commits until an admin turns the Option Form switch ON from CAP Management
  (which calls the audited `admin_set_cap_module_enabled` RPC).
- Do **not** silently seed `cap_option_form_enabled` from
  `cap_registration_enabled`. Enabling it is an explicit admin action.
- CAP Registration and the Option Form must remain OFF during the migration
  window unless separately authorized.

## Direct-write findings remediated separately

H-1 (direct `cap_settings` writes, including `final_submission_deadline`) and
H-2 (direct `module_settings.value` writes) are remediated by the additive
migration `202612220002_cap_phase1_security_remediation.sql`. Apply that
remediation in the same release train before enabling either CAP module.

## Operational notes

- **L-6 lock timeout:** Phase 1 DDL takes strong locks on `cap_settings` and
  swaps a policy on `module_settings`. Before applying it, run it with a
  session/maintenance `lock_timeout` (for example, add
  `SET LOCAL lock_timeout = '5s';` inside the transaction or in the migration
  runner) and in a maintenance window. The remediation migration includes this
  guard.
- **Rollback:** use the manual-only file
  `supabase/rollbacks/202612220001_cap_phase1_settings.rollback.sql`. It now
  archives Phase 1 deadline/emergency-close data before dropping columns (M-2)
  and deletes/restores `cap_option_form_enabled` based on the captured baseline
  (M-1). Populate its `cap_phase1_baseline` temp table from the captured
  baseline before running.
- The existing student registration window, emergency-close gate,
  final-deadline gate, permanent Option Form lock, and all examination/profile
  behavior are preserved.
