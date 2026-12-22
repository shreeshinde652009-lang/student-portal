# Migration release note — 202612220002_cap_phase1_security_remediation

**Status:** repository-only, not applied by this change. Apply only after review
and explicit approval. Additive follow-up to
`202612220001_cap_phase1_settings.sql`.

## What changes

- **H-1 — direct `cap_settings` writes removed.** Direct `INSERT`/`UPDATE`
  privileges (table and column level, including `final_submission_deadline`)
  are revoked from `PUBLIC`, `anon`, and `authenticated`. The admin panel now
  creates/updates cycles only through the SECURITY DEFINER RPC
  `admin_save_cap_cycle()` (re-checks `profiles.role IN ('admin','super_admin')`
  server-side). `admin_set_active_cap_cycle` continues to manage the active
  cycle. `SELECT` grants and existing read policies are unchanged.
- **H-2 — direct `module_settings.value` writes removed.** Table-level
  `INSERT`/`UPDATE`/`DELETE`/`TRUNCATE` plus the `UPDATE (value, updated_at)`
  column grant are revoked from `PUBLIC`, `anon`, and `authenticated`. CAP
  module switches are written only by the admin-verified
  `admin_set_cap_module_enabled()` RPC. Student `SELECT` access to the
  allowlisted flags is unchanged.
- **M-3 — default note.** `cap_option_form_enabled` defaults to `false` (OFF)
  from migration `202612220001`; this remediation does not change or seed any
  module value and leaves both CAP modules OFF.
- **M-4 — audit attribution and immutability.**
  - `cap_audit_log.actor_email` and `actor_role` capture an immutable snapshot
    of the acting user at write time. Existing audit rows are not modified.
  - The `actor_id -> auth.users` foreign key with `ON DELETE SET NULL` is
    dropped so deleting a user no longer nulls historical `actor_id` values.
  - `module_settings` audit payloads now also record `updated_by` and
    `updated_at`.
  - Append-only triggers reject `UPDATE`/`DELETE` (row) and `TRUNCATE`
    (statement) on `cap_audit_log` in normal sessions.
- **L-1 — repeated emergency close rejected** instead of overwriting the reason
  while keeping the original timestamp. Lift the closure first.
- **L-2 — emergency close/lift require the target cycle to be active**
  (`is_active = true`), matching the admin UI invariant server-side.
- **L-3 — server-side validation** in `admin_save_cap_cycle()` for cycle name
  length, registration/option window ordering, and the final submission
  deadline not being before either opening time.
- **L-6 — `SET LOCAL lock_timeout = '5s'`** at the start of the migration.

## Audit immutability limitations (documented)

The append-only trigger is defense in depth, **not** tamper-proof WORM:

- Database owners, superusers, and anyone who can run DDL can disable or drop
  the triggers, `ALTER TABLE public.cap_audit_log`, or set
  `session_replication_role = replica` to bypass triggers.
- RLS and privilege revokes do not restrict the table owner or `service_role`.
- Historical rows created before this migration have `actor_email`/`actor_role`
  as `NULL`, and older rows may already have `actor_id = NULL` from prior auth
  user deletions.
- If regulatory-grade immutability is required, ship audit rows to an external
  append-only/WORM store and restrict database owner access.

## Non-CAP module settings write path (migration 003)

This migration revokes direct writes on `module_settings`, which is why the
System Settings controls in `AdminPortal.tsx` move to the admin-verified
`admin_set_module_setting(text, jsonb)` RPC added by
`202612220003_module_settings_admin_rpc.sql` (BLK-1). Apply 001 → 002 → 003
before deploying the application.

## Safe operational sequence (MED-3)

See `supabase/release-notes/phase-1-operational-sequence.md` for the complete
staging and production runbook. Requirements in brief:

- **Forward:** apply migrations `001` then `002` then `003` **before** deploying
  the app.
- **Rollback:** revert the application to the pre-Phase-1 deployment **before**
  executing any rollback SQL, then run **R3 → R2 → R1** — execute rollback R2
  before R1. The R2 rollback aborts while 003's `admin_set_module_setting()`
  still exists; the R1 rollback aborts while 002's `admin_save_cap_cycle()` /
  `prevent_cap_audit_log_mutation()` or 003's RPC still exist.
- Staging and production prerequisites (baseline capture, approval, backup,
  maintenance window, revert-ready deployment) are listed in that document.

## Rollback

Use the manual-only file
`supabase/rollbacks/202612220002_cap_phase1_security_remediation.rollback.sql`
**after** R3 (`202612220003_module_settings_admin_rpc.rollback.sql`) and
**before** R1 (`202612220001_cap_phase1_settings.rollback.sql`). It removes the
remediation triggers/RPC and restores the Phase 1 functions and direct column
grants (which intentionally re-opens H-1/H-2). It keeps the
`actor_email`/`actor_role` columns, audit rows, and the dropped actor FK as an
intentional data/integrity retention choice. Revert the
`CapManagementPanel` `admin_save_cap_cycle` usage in the same change window.

## Pre-apply read-only verification (not executed by this change)

No SQL was executed and Live Supabase was not contacted. The reusable
SELECT-only baseline/post-apply script is
`supabase/verification/phase1_read_only_verification.sql` (it must not be
executed by tests, CI, or deploys). Before applying, verify the live baseline
read-only with the operator's approved tooling:

```sql
-- Confirm exact live policies on the two write targets.
SELECT schemaname, tablename, policyname, roles, cmd, qual, with_check
FROM pg_policies
WHERE schemaname = 'public'
  AND tablename IN ('cap_settings', 'module_settings')
ORDER BY tablename, policyname;

-- Confirm live column privileges that this migration revokes.
SELECT grantee, table_name, column_name, privilege_type
FROM information_schema.column_privileges
WHERE table_schema = 'public'
  AND table_name IN ('cap_settings', 'module_settings')
ORDER BY table_name, column_name, grantee, privilege_type;

-- Confirm the cap_audit_log actor FK and current module switch values.
SELECT conname, pg_get_constraintdef(oid)
FROM pg_constraint
WHERE conrelid = 'public.cap_audit_log'::regclass;

SELECT key, value, updated_at, updated_by
FROM public.module_settings
WHERE key IN ('cap_registration_enabled', 'cap_option_form_enabled')
ORDER BY key;
```

The remediation revokes every client write privilege on `cap_settings` and
`module_settings`, so H-1/H-2 no longer depend on live write-policy contents;
any pre-existing broad INSERT/UPDATE policy becomes unreachable for `PUBLIC`,
`anon`, and `authenticated` after the grant revocations. `SELECT` grants and
read policies are untouched.

## UI / code changes

- `src/components/admin/CapManagementPanel.tsx`: cycle create/update calls
  `admin_save_cap_cycle` instead of direct `cap_settings` writes; audit table
  displays `actor_email`/`actor_role` snapshots when present.
