# CAP Phase 1 — safe operational sequence (staging and production)

**Status:** repository documentation only. No SQL in this change was executed, no
live Supabase project was contacted, no migration or rollback was applied, and
PR #3 was not merged or deployed.

This document defines the only approved order for applying and rolling back the
Phase 1 release train:

| Step | Migration | Rollback |
| --- | --- | --- |
| 1 (R1) | `supabase/migrations/202612220001_cap_phase1_settings.sql` | `supabase/rollbacks/202612220001_cap_phase1_settings.rollback.sql` |
| 2 (R2) | `supabase/migrations/202612220002_cap_phase1_security_remediation.sql` | `supabase/rollbacks/202612220002_cap_phase1_security_remediation.rollback.sql` |
| 3 (R3) | `supabase/migrations/202612220003_module_settings_admin_rpc.sql` | `supabase/rollbacks/202612220003_module_settings_admin_rpc.rollback.sql` |

The application change that depends on these migrations is the Phase 1 admin
panel (`CapManagementPanel.tsx` using `admin_save_cap_cycle` /
`admin_set_cap_module_enabled`, and `AdminPortal.tsx` / `SystemSettingsPanel.tsx`
using `admin_set_module_setting`).

## Rules that apply to every environment

1. **Do not execute anything in this document as part of a code change.** Every
   SQL file must be reviewed and run by the operator with explicit approval.
2. **Migrations 001, then 002, then 003 must be applied before deploying the
   application.** The new app calls RPCs created by 002 and 003; deploying it
   first fails with missing-function errors, and 002 revokes direct
   `module_settings` / `cap_settings` writes that the old app still uses.
3. **CAP Registration and the Option Form stay OFF** before, during, and after
   the migration window (`cap_registration_enabled` and
   `cap_option_form_enabled` must remain `false`). No migration may be used to
   enable them.
4. **Capture the read-only baseline first.** Run
   `supabase/verification/phase1_read_only_verification.sql` (SELECT-only, not
   executed by this change) with approved read-only tooling and archive the
   output with the change record. Run the same file after each migration and
   compare the results.
5. **Revert the application before executing any rollback.** Rollbacks restore
   the direct-write world and drop the new RPCs, so the new app must be reverted
   to the pre-Phase-1 deployment first.
6. **Execute rollback in strict order R3 → R2 → R1** — that is,
   **execute rollback R2 before R1**. The rollback files contain executable
   order guards: R2 aborts while 003's `admin_set_module_setting()` exists, and
   R1 aborts while 002's `admin_save_cap_cycle()` / `prevent_cap_audit_log_mutation()`
   or 003's `admin_set_module_setting()` still exist.
7. **Never change existing module setting values** during migration or
   rollback, and never grant students write access to `module_settings`.

## Staging prerequisites and sequence

### Staging prerequisites

- Separate staging Supabase project; confirm it is not the production project.
- Explicit approval to apply migrations to staging, with a named operator and
  reviewer.
- Read-only baseline captured from staging with
  `supabase/verification/phase1_read_only_verification.sql` and archived.
- Confirmed staging `module_settings` key inventory, including both CAP
  switches reading `false`.
- Confirmed staging `cap_audit_log` row count and newest timestamp (to compare
  after apply).
- Database backup/snapshot available for staging.
- No long-running transactions on the staging tables; maintenance window
  agreed. All three migrations set `SET LOCAL lock_timeout = '5s'` so a busy
  table fails cleanly instead of queuing.
- Previous staging deployment (pre-Phase-1 build) available for instant revert.

### Staging forward sequence

1. Apply `202612220001_cap_phase1_settings.sql` (single transaction, stop on
   error).
2. Apply `202612220002_cap_phase1_security_remediation.sql` (single
   transaction, stop on error).
3. Apply `202612220003_module_settings_admin_rpc.sql` (single transaction, stop
   on error).
4. Re-run `supabase/verification/phase1_read_only_verification.sql` and compare
   with the baseline: policies, privileges, function ACLs, triggers, and the
   `module_settings` values (CAP switches still `false`, all other values
   unchanged).
5. Only after all three migrations are applied, deploy the Phase 1 app build to
   staging.
6. Exercise the staging test matrix:
   - `AdminPortal` System Settings: each of the seven switches
     (`hall_ticket_enabled`, `score_card_enabled`, `score_card_published`,
     `exam_enabled`, `documents_enabled`, `notices_enabled`,
     `results_enabled`) and `announcement_text` saves through
     `admin_set_module_setting`; a non-admin authenticated user is rejected;
     unsupported keys are rejected; `cap_registration_enabled` /
     `cap_option_form_enabled` cannot be written through this RPC.
   - `CapManagementPanel`: CAP switches still use `admin_set_cap_module_enabled`
     independently; cycle edits use `admin_save_cap_cycle`; emergency close/lift
     work; audit trail records both CAP and non-CAP changes.
   - Student flows: registration window, exam, permanent Option Form lock, and
     the independent Option Form switch are unchanged; CAP remains OFF.
7. Rehearse rollback on staging before touching production: revert the staging
   app to the pre-Phase-1 build, then run R3, then R2, then R1 (each in a single
   transaction with stop on error), verify the staging schema and privileges
   match the captured baseline except for the four intentionally retained
   differences listed under "Rollback reconciliation criteria" below, and
   re-apply 001 → 002 → 003 if staging must stay current.

### Staging exit criteria

- All three migrations applied cleanly in order.
- Post-apply verification matches the approved delta and setting values are
  unchanged (CAP switches OFF).
- Staging app tests pass.
- Rollback rehearsal on staging completed successfully — judged by the
  rollback reconciliation criteria, not by an exact schema match with the
  original baseline — or a dated decision to skip it is recorded with
  compensating approval.

## Production prerequisites and sequence

### Production prerequisites

- Staging sign-off for the exact migration files and app commit being promoted.
- Explicit DBA/owner approval for production migrations, with a named operator
  and reviewer, scheduled maintenance window, and recorded change ticket.
- Read-only production baseline captured with
  `supabase/verification/phase1_read_only_verification.sql` and archived, plus
  a verified production database backup/snapshot and restore procedure.
- Confirmed production `module_settings` inventory with
  `cap_registration_enabled` and `cap_option_form_enabled` both `false`.
- Confirmed the production app can be reverted to the pre-Phase-1 deployment
  immediately (previous deployment/tag identified and tested).
- Confirmed no long-running transactions or background jobs hold locks on
  `module_settings`, `cap_settings`, or `cap_audit_log`.
- The rollback files reviewed against the captured production baseline;
  operator knows the required rollback order R3 → R2 → R1.

### Production forward sequence

1. **Apply migrations 001 then 002, then 003, before deploying the app.** Run
   each file as its own single transaction with stop-on-error enabled:
   `202612220001_cap_phase1_settings.sql` →
   `202612220002_cap_phase1_security_remediation.sql` →
   `202612220003_module_settings_admin_rpc.sql`.
2. Run the read-only verification script and confirm: RPCs present with
   `SECURITY DEFINER` and `SET search_path = ''`, `admin_set_module_setting`
   EXECUTE granted only to `authenticated`, no direct client write grants on
   `module_settings` / `cap_settings`, audit triggers intact, `module_settings`
   values unchanged with CAP switches `false`.
3. Only after successful verification, deploy the Phase 1 application build.
4. Smoke-test production: admin System Settings save for one non-CAP switch and
   `announcement_text`, confirm the audit row, confirm CAP switches unchanged,
   confirm student portal unaffected.
5. Record the execution log (operator, timestamps, baseline and post-apply
   output) in the change record.

### Production rollback sequence

If a rollback is required:

1. **Revert the application first** to the pre-Phase-1 deployment. Do not run
   any rollback SQL while the Phase 1 app is still serving traffic.
2. Execute rollback **R3**:
   `supabase/rollbacks/202612220003_module_settings_admin_rpc.rollback.sql`
   (review, confirm baseline, remove the manual guard block, run in one
   transaction with stop-on-error).
3. Execute rollback **R2**:
   `supabase/rollbacks/202612220002_cap_phase1_security_remediation.rollback.sql`.
   This must run **before R1**; it restores the Phase 1 direct grants and
   removes `admin_save_cap_cycle()` and the audit mutation triggers.
4. Execute rollback **R1**:
   `supabase/rollbacks/202612220001_cap_phase1_settings.rollback.sql`.
   Populate its `cap_phase1_baseline` temp table from the captured baseline
   first; it aborts if R2/003 objects are still present or the baseline is
   missing, and it archives populated Phase 1 `cap_settings` rows before
   dropping the Phase 1 columns.
5. Run the read-only verification script again and compare with the captured
   pre-Phase-1 baseline using the rollback reconciliation criteria below.
6. Record the execution log in the change record.

### Rollback reconciliation criteria

A completed full rollback (R3 → R2 → R1) is **not** expected to be an exact
schema match with the original pre-Phase-1 baseline. It intentionally retains
these four differences, and verification must not treat them as rollback
failures:

1. `cap_audit_log.actor_email` is retained (added by migration 002; R2 does not
   drop the column).
2. `cap_audit_log.actor_role` is retained (added by migration 002; R2 does not
   drop the column).
3. The `cap_audit_log.actor_id → auth.users` foreign key stays dropped (R2
   intentionally does not restore it, so future auth-user deletions cannot
   erase `actor_id` on historical audit rows).
4. `public.cap_phase1_rollback_archive` remains in the schema (created and
   populated by R1 to preserve archived `cap_settings` data; client roles have
   no privileges on it).

The rollback is considered successful when every other table, column, policy,
privilege, function, trigger, and `module_settings` value matches the captured
baseline, and `cap_registration_enabled` and `cap_option_form_enabled` remain
`false`. Record any other difference from the baseline as a rollback failure to
investigate.

### Emergency notes

- If only the non-CAP admin Settings path must be disabled, revert the
  application first; there is no partial SQL rollback for 003 alone unless the
  application has already been reverted.
- Rolling back R2 intentionally re-opens findings H-1 / H-2 (direct client
  writes on `cap_settings` / `module_settings`). Do not combine an R2/R1
  rollback with a production CAP enablement.
- Never run R1 while R2 is still applied; the R1 order guard aborts safely and
  leaves the database unchanged.
