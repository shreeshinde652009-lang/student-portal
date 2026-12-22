-- ============================================================================
-- PHASE 1 READ-ONLY BASELINE / POST-APPLY VERIFICATION (SELECT ONLY)
-- ============================================================================
-- Operator-run, read-only verification for the CAP Phase 1 release train:
--   202612220001_cap_phase1_settings.sql
--   202612220002_cap_phase1_security_remediation.sql
--   202612220003_module_settings_admin_rpc.sql
--
-- RULES
--   * This file contains SELECT statements only. It must never contain DML or
--     DDL and must never be placed in supabase/migrations/.
--   * It is NOT executed by application code, tests, CI, or deploys. The
--     operator runs it with approved read-only tooling against the captured
--     baseline (staging first, then production) before applying migrations and
--     again after applying them.
--   * Do NOT run it against production without explicit approval.
--   * Save the output with the change record and compare pre-apply vs
--     post-apply results.
--
-- REQUIRED BASELINE ITEMS (all queried below)
--   1. Applied migration state
--   2. Complete module_settings key/value inventory and value JSON types
--   3. Confirmation that CAP Registration and the Option Form are OFF
--   4. RLS policies on module_settings / cap_settings / cap_audit_log
--   5. Table and column privileges on those tables (no student writes)
--   6. Function definitions, SECURITY DEFINER flag, search_path and EXECUTE ACLs
--   7. Triggers on module_settings / cap_settings / cap_audit_log
--   8. Rollback ordering preconditions (R3 / R2 / R1 detection objects)
-- ============================================================================

-- 1. Applied migration state
SELECT version, name
FROM supabase_migrations.schema_migrations
WHERE version IN ('202612220001', '202612220002', '202612220003')
ORDER BY version;

-- 2. Complete module_settings inventory (all keys, including admin-only keys)
SELECT key, value, jsonb_typeof(value) AS value_type, updated_at, updated_by
FROM public.module_settings
ORDER BY key;

-- 3. CAP switches must be OFF before apply and after apply
SELECT key, value
FROM public.module_settings
WHERE key IN ('cap_registration_enabled', 'cap_option_form_enabled')
ORDER BY key;

-- 4. RLS policies on the Phase 1 write/read targets
SELECT schemaname, tablename, policyname, roles, cmd, qual, with_check
FROM pg_policies
WHERE schemaname = 'public'
  AND tablename IN ('module_settings', 'cap_settings', 'cap_audit_log')
ORDER BY tablename, policyname;

-- 5a. Table-level privileges (students must have no INSERT/UPDATE/DELETE/TRUNCATE)
SELECT grantee, table_name, privilege_type
FROM information_schema.table_privileges
WHERE table_schema = 'public'
  AND table_name IN ('module_settings', 'cap_settings', 'cap_audit_log')
ORDER BY table_name, grantee, privilege_type;

-- 5b. Column-level privileges (direct writes on module_settings/cap_settings
--     must be absent after 202612220002)
SELECT grantee, table_name, column_name, privilege_type
FROM information_schema.column_privileges
WHERE table_schema = 'public'
  AND table_name IN ('module_settings', 'cap_settings', 'cap_audit_log')
ORDER BY table_name, column_name, grantee, privilege_type;

-- 6a. Function definitions, SECURITY DEFINER flag and search_path config
SELECT p.oid::regprocedure AS signature,
       p.prosecdef,
       p.proconfig,
       pg_get_functiondef(p.oid) AS definition
FROM pg_proc p
JOIN pg_namespace n ON n.oid = p.pronamespace
WHERE n.nspname = 'public'
  AND p.proname IN (
    'write_cap_audit_log',
    'set_cap_settings_updated_at',
    'set_module_setting_actor',
    'prevent_cap_audit_log_mutation',
    'submit_cap_registration',
    'save_cap_options',
    'admin_set_cap_module_enabled',
    'admin_save_cap_cycle',
    'admin_emergency_close_cap_module',
    'admin_lift_cap_emergency_close',
    'admin_set_module_setting'
  )
ORDER BY signature;

-- 6b. Function EXECUTE ACLs (admin_set_module_setting must be authenticated only;
--     PUBLIC/anon must not have EXECUTE on the CAP admin RPCs)
SELECT p.oid::regprocedure AS signature,
       a.grantee::regrole AS grantee,
       a.privilege_type
FROM pg_proc p
JOIN pg_namespace n ON n.oid = p.pronamespace
CROSS JOIN LATERAL aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) AS a
WHERE n.nspname = 'public'
  AND p.proname IN (
    'write_cap_audit_log',
    'set_cap_settings_updated_at',
    'set_module_setting_actor',
    'prevent_cap_audit_log_mutation',
    'submit_cap_registration',
    'save_cap_options',
    'admin_set_cap_module_enabled',
    'admin_save_cap_cycle',
    'admin_emergency_close_cap_module',
    'admin_lift_cap_emergency_close',
    'admin_set_module_setting'
  )
ORDER BY signature, grantee, privilege_type;

-- 7. Triggers attached to the Phase 1 targets
SELECT c.relname AS table_name, t.tgname, pg_get_triggerdef(t.oid) AS definition
FROM pg_trigger t
JOIN pg_class c ON c.oid = t.tgrelid
JOIN pg_namespace n ON n.oid = c.relnamespace
WHERE n.nspname = 'public'
  AND NOT t.tgisinternal
  AND c.relname IN ('module_settings', 'cap_settings', 'cap_audit_log')
ORDER BY c.relname, t.tgname;

-- 8. Rollback ordering preconditions: which R3/R2 objects are currently applied
SELECT to_regprocedure('public.admin_set_module_setting(text, jsonb)') AS r3_admin_set_module_setting,
       to_regprocedure('public.admin_save_cap_cycle(uuid, text, timestamptz, timestamptz, timestamptz, timestamptz, timestamptz)') AS r2_admin_save_cap_cycle,
       to_regprocedure('public.prevent_cap_audit_log_mutation()') AS r2_prevent_cap_audit_log_mutation;
