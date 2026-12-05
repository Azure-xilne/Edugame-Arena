# EduGame Arena — Production Deployment & Rollback Runbook

> **Target Production Project**: `edugame-arena` (`ref: scpuprqspcvwwzokdypk`, region `ap-southeast-2`, PostgreSQL `17.12`)
> **Staging Reference (Do Not Confuse With Production)**: `EduGame-Arena-Staging` (`ref: kpdkjmauvcvjqvhthtcf`, region `ap-southeast-1`)
> **Status**: Preflight documented in Sprint 3C.8–3C.9A. **Do NOT execute any command in this runbook without explicit Production deployment authorization.**

---

## 1. Production Project Identity Verification

Before modifying or inspecting anything against Production, confirm every tool points exclusively to `scpuprqspcvwwzokdypk`:

1. Check Supabase CLI version (`>= 3.5.0`) and Deno version (`>= 2.9.8`):
   ```powershell
   supabase --version
   deno --version
   ```
2. Verify project inventory without relying on unverified shell aliases:
   ```powershell
   supabase projects list -o json
   ```
   - Confirm **`scpuprqspcvwwzokdypk`** shows `"name": "edugame-arena"`, `"region": "ap-southeast-2"`, and `"status": "ACTIVE_HEALTHY"`.
   - Confirm **`kpdkjmauvcvjqvhthtcf`** is `EduGame-Arena-Staging` (never use Staging credentials or `.env.local` values against Production).
3. Verify `.env.production` / CI build variables (`VITE_SUPABASE_URL`, `VITE_SUPABASE_ANON_KEY`):
   - `VITE_SUPABASE_URL` **must** match `https://scpuprqspcvwwzokdypk.supabase.co`.
   - **NEVER** define `SUPABASE_SERVICE_ROLE_KEY`, `VITE_SUPABASE_SERVICE_ROLE*`, `sb_secret_*`, or database connection strings in any frontend build environment.
4. Keep `supabase/.temp/` excluded from Git via `.gitignore`, and pass `--remote=scpuprqspcvwwzokdypk` explicitly to every CLI deployment or secrets command so target ambiguity is impossible.

---

## 2. Database Migration Compatibility Checks (Migrations `01–11`)

Production must match the repository database contract before any Edge Function goes live:

1. **Read-Only Preflight Audit (Before Any Schema Write)**:
   - Connect using a read-only check targeting **only** `db.scpuprqspcvwwzokdypk.supabase.co` and confirm `current_database()`, server host, and PostgreSQL `17.12`.
   - Inspect `supabase_migrations.schema_migrations` (if present) and compare live `pg_catalog` state against repository Migrations `01–10`:
     - Tables, columns, nullability, defaults, and `CHECK` constraints
     - Enums (`assignment_status`, `engine_phase`, `quiz_status`, etc.)
     - Functions, `SECURITY DEFINER`, `search_path = public`, and `EXECUTE` grants/revokes (`PUBLIC`, `anon`, `authenticated`, `service_role`)
     - RLS policies and triggers (`trg_profiles_prepare_deletion`, `trg_quiz_assignments_set_updated_at`, etc.)
   - Confirm whether Migration `11` (`supabase/migrations/20261127211011_assignments_and_solo_play.sql`) objects (`assignment_status`, `quiz_assignments`, `quiz_assignment_attempts`, and the 9 Migration 11 RPCs) are absent or already applied cleanly.
2. **Atomic Migration Application (Only If Preflight Passes & Explicitly Authorized)**:
   - Execute `20261127211011_assignments_and_solo_play.sql` **once inside a single atomic PostgreSQL transaction** (`BEGIN; ... COMMIT;`).
   - Do **not** alter SQL during execution and do **not** fabricate migration history records.
   - Run read-only SQL verification (`assignments_and_solo_play_verification.sql` inside a rolled-back verification transaction or isolated check) and verify:
     - All 6 service-only mutation RPCs (`create_quiz_assignment`, `update_assignment_status`, `start_assignment_attempt`, `submit_solo_answer`, `advance_solo_question`, `complete_solo_attempt`) grant `EXECUTE` **exclusively** to `service_role`.
     - `open_quiz_assignment`, `get_solo_attempt_state`, and `get_assignment_results` grant `EXECUTE` strictly to `authenticated`.

---

## 3. Required Secrets & Exact Frontend Origin Setup

Inspect existing secret names without echoing values:

```powershell
supabase secrets list --remote=scpuprqspcvwwzokdypk
```

1. **Platform-Managed Secrets (Do Not Overwrite)**:
   Supabase Edge Runtime automatically injects:
   - `SUPABASE_URL`
   - `SUPABASE_ANON_KEY`
   - `SUPABASE_SERVICE_ROLE_KEY`
   - `SUPABASE_DB_URL`
   - `SUPABASE_JWKS`, `SUPABASE_PUBLISHABLE_KEYS`, `SUPABASE_SECRET_KEYS`
2. **Explicit Origin Allowlist (`EDUGAME_ALLOWED_ORIGINS`)**:
   - Production **must never** rely on wildcard `*` CORS fallback and **must never** allow `http://localhost:5173`.
   - Set `EDUGAME_ALLOWED_ORIGINS` strictly to the exact hosted Production HTTPS frontend origin(s) (comma-separated if multiple, no trailing slashes):
     ```powershell
     supabase secrets set --remote=scpuprqspcvwwzokdypk "EDUGAME_ALLOWED_ORIGINS=https://<verified-production-frontend-domain>"
     ```
   - Re-run `supabase secrets list --remote=scpuprqspcvwwzokdypk` to confirm `EDUGAME_ALLOWED_ORIGINS` is present (names only).

---

## 4. Edge Function Deployment Order & Verification

1. **Pre-Deploy Static Runtime Check**:

   ```powershell
   deno check supabase/functions/_shared/*.ts supabase/functions/*/index.ts
   npm.cmd run test
   npm.cmd run typecheck
   npm.cmd run lint
   npm.cmd run build
   ```

   Verify built `dist/assets/*.js` contains zero embedded service-role keys, `Deno.env`, or DB URLs.

2. **Deploy Individually With Gateway JWT Verification Enabled (`verify_jwt: true`)**:
   Do **not** pass `--no-verify-jwt` and do **not** create `supabase/config.toml` unless a verified gateway incompatibility is formally reviewed. Deploy in dependency/lifecycle order:
   ```powershell
   supabase functions deploy create-quiz-assignment --remote=scpuprqspcvwwzokdypk --use-api
   supabase functions deploy update-assignment-status --remote=scpuprqspcvwwzokdypk --use-api
   supabase functions deploy start-assignment-attempt --remote=scpuprqspcvwwzokdypk --use-api
   supabase functions deploy submit-solo-answer --remote=scpuprqspcvwwzokdypk --use-api
   supabase functions deploy advance-solo-question --remote=scpuprqspcvwwzokdypk --use-api
   supabase functions deploy complete-solo-attempt --remote=scpuprqspcvwwzokdypk --use-api
   ```
3. **Confirm Live Status**:
   ```powershell
   supabase functions list --remote=scpuprqspcvwwzokdypk -o json
   ```
   Verify all 6 functions show `"status": "ACTIVE"` and `"verify_jwt": true`.

---

## 5. Anonymous Authentication Policy Decision Gate

Current frontend Teacher & Student guest flows (`bootstrapSupabaseProfile`, `ensureGuestTeacherAuth`, `ensureGuestPlayerAuth`) call `supabase.auth.signInAnonymously()` and synchronize profiles via `upsert_my_profile`.

Before Production launch, product & security stakeholders must explicitly choose **one** policy on `scpuprqspcvwwzokdypk`:

- **Option A — Enable Anonymous Sign-Ins in Production (`external.anonymous_users = true`)**:
  - Enable **Allow anonymous sign-ins** in Supabase Dashboard (`https://supabase.com/dashboard/project/scpuprqspcvwwzokdypk/auth/providers`) and verify `GET https://scpuprqspcvwwzokdypk.supabase.co/auth/v1/settings` returns `"anonymous_users": true`.
  - Pair with rate limits / CAPTCHA protection on Auth signups and scheduled retention cleanup of expired inactive anonymous `auth.users` (which fires `trg_profiles_prepare_deletion` / `fn_prepare_profile_deletion` cleanly).
- **Option B — Require Authenticated Non-Anonymous Accounts in Production (`external.anonymous_users = false`)**:
  - Keep Anonymous Sign-Ins disabled on `scpuprqspcvwwzokdypk`.
  - Requires updating frontend auth onboarding before Production launch so Teachers/Students sign in via Email/OAuth instead of anonymous guest sessions (otherwise guest cloud sync & assignments fail cleanly with the dashboard-disabled notice).

---

## 6. Post-Deployment Smoke Tests & Rollback Strategy

### Post-Deployment Smoke Checks (Authorized Run Only)

1. **CORS & Gateway Checks** against `https://scpuprqspcvwwzokdypk.supabase.co/functions/v1/*`:
   - `OPTIONS` from Production origin -> `200`, `Access-Control-Allow-Origin: https://<production-domain>`.
   - `OPTIONS` & `POST` from disallowed origin (`https://evil.example`) -> `403 origin_not_allowed`.
   - `OPTIONS` & `POST` from `http://localhost:5173` -> `403 origin_not_allowed` (confirms localhost is blocked on Production).
   - Unauthenticated `POST` & forged Bearer JWT -> `401`.
2. **Authenticated Edge Boundary Check**:
   - Valid user JWT with spoofed `actorAuthId` -> `403 actor_mismatch`.
   - Single controlled teacher -> student attempt -> teacher results -> close assignment smoke test using an isolated smoke quiz/assignment, followed by recording its exact UUIDs and executing the dependency-safe cleanup order (`game_sessions -> rooms -> quiz_assignments -> quizzes -> test auth.users`).

### Rollback Strategy

1. **Immediate Traffic Containment (Zero Schema Change)**:
   - Close active problematic assignments (`update-assignment-status` -> `'closed'`) or disable guest Auth entry if abuse occurs.
2. **Edge Function Rollback**:
   - Redeploy the last known-good Git commit of the affected function(s) via `supabase functions deploy <slug> --remote=scpuprqspcvwwzokdypk --use-api`, **or** take an endpoint completely offline with:
     ```powershell
     supabase functions delete <slug> --remote=scpuprqspcvwwzokdypk
     ```
   - Because Migration `11` revokes `EXECUTE` on mutation RPCs from `PUBLIC`, `anon`, and `authenticated`, taking an Edge Function offline fails closed safely with zero direct client DB bypass.
3. **Frontend Hosting Rollback**:
   - Revert/re-promote the previous verified frontend deployment on hosting (e.g. Vercel instant rollback) matching the database contract.
4. **Database Rollback (Last Resort Only)**:
   - Never drop Migration `11` tables destructively once real Production teacher/student data exists. Instead, halt Edge mutations and pause assignment creation while issuing a forward fix migration audited in Staging first.

---

## 7. Logical Backup & Isolated Restore Scope (`Sprint 3C.9D–3C.9F`)

Before performing any destructive Staging cleanup or Production schema change, operators must distinguish **logical application-data recovery** from **full Supabase platform disaster recovery**.

### 7.1 Backup Contents (Timestamped Snapshot Directory)

Each timestamped backup directory (`<project-ref>-<UTC-timestamp>/`) contains 6 immutable artifacts:

1. `backup-manifest.json` — Project ref, PostgreSQL version, snapshot timestamp, row counts for all 17 `public` tables plus `auth.users`/`auth.identities`, and SHA-256 digests + byte sizes for every data/catalog artifact.
2. `public-schema-catalog.json` — Read-only catalog metadata (`enums`, `columns`, `primaryKeys`, `constraints`, `indexes`, `functions`, `triggers`, `policies`, `tableGrants`, `routineGrants`). Not directly executable as DDL; used for schema parity verification.
3. `public-data-snapshot.json` — Exact `REPEATABLE READ READ ONLY` JSON snapshot across all 17 `public` tables.
4. `public-data-restore.sql` — Dependency-ordered `INSERT` script wrapped in `BEGIN; ... COMMIT;` with typed SQL literals (including properly JSON-encoded `jsonb` scalar strings via `JSON.stringify(...)` + `::jsonb` and `E'...'` control-char escaping), explicit primary-key conflict targets (`ON CONFLICT ("<pk>") DO NOTHING` to remain compatible with PostgreSQL `DEFERRABLE` unique constraints such as `quiz_questions_quiz_order_uk` and `question_options_question_order_uk`), and an atomic pre-`COMMIT` `DO $$` row-count verification guard.
5. `auth-metadata-snapshot.json` — Redacted `auth.users` and `auth.identities` metadata subset.
6. `auth-metadata-restore.sql` — Atomic `INSERT` script (`BEGIN; ... COMMIT;`) for `auth.users` and `auth.identities` with explicit `ON CONFLICT ("id") DO NOTHING` targets and pre-`COMMIT` row-count guard.

### 7.2 PostgreSQL Version & Required Platform Prerequisites

- **Target Engine Version**: `PostgreSQL 17.12` (matching Staging and Production `PostgreSQL 17.12`).
- **Required Platform Shims (on clean non-Supabase PostgreSQL 17.12 instances)**:
  1. Cluster roles: `anon`, `authenticated`, `service_role` (`BYPASSRLS`), `supabase_admin`, and `authenticator`.
  2. Extension placement: `CREATE SCHEMA IF NOT EXISTS extensions; CREATE EXTENSION IF NOT EXISTS pgcrypto WITH SCHEMA extensions;` (plus `USAGE`/`EXECUTE` grants), because Migrations `09` and `11` call `extensions.gen_random_bytes(...)` and `extensions.digest(...)` whereas Migration `01` runs `CREATE EXTENSION IF NOT EXISTS pgcrypto;` without an explicit schema.
  3. Auth schema subset: `auth` schema, minimal `auth.users` (18 exported columns) and `auth.identities` tables, and `auth.uid()`, `auth.role()`, `auth.jwt()` helpers backed by `request.jwt.*` settings.

### 7.3 Isolated Restore Procedure

1. Verify SHA-256 checksums of all 5 data/catalog artifacts against `backup-manifest.json`.
2. Provision a fresh isolated PostgreSQL 17.12 database (never point restore scripts at live Staging or Production).
3. Apply the platform prerequisites above (`roles`, `extensions.pgcrypto`, `auth` schema/helpers).
4. Execute repository migrations `supabase/migrations/20261127211001_*.sql` through `20261127211011_*.sql` in exact lexical order.
5. Execute `auth-metadata-restore.sql` inside a single atomic transaction (`ON_ERROR_STOP=1` when using `psql`).
6. Execute `public-data-restore.sql` in dependency order inside a single atomic transaction (firing `DEFERRABLE INITIALLY DEFERRED` constraint triggers and the built-in row-count guard cleanly at `COMMIT`).
7. Verify per-table row counts, exact primary-key UUID sets, foreign-key zero-orphan parity, catalog parity against `public-schema-catalog.json`, and read-only authenticated/RLS checks.

### 7.4 Known Omissions & Verified vs. Unverified Recovery Scope

- **Explicitly Excluded from Export**:
  - Secret/token columns in `auth.users` (`encrypted_password`, `confirmation_token`, `recovery_token`, `email_change_token_new`, `email_change_token_current`, `reauthentication_token`).
  - Ephemeral/auth state tables: `auth.sessions`, `auth.refresh_tokens`, `auth.mfa_factors`, `auth.one_time_tokens`.
  - Managed platform schemas & cluster globals: `storage`, `realtime`, `vault`, `pgsodium`, `cron`, `graphql`, `extensions` internal data, cluster role passwords, and Supabase platform event-trigger function `rls_auto_enable()` (+ its 5 `EXECUTE` grants).
  - Edge Functions deployments/secrets and live GoTrue JWT issuance.
- **Verified Capability (`Logical Data & Public Schema Recovery — VERIFIED` on hardened Sprint 3C.9F export)**:
  - Atomic restoration of `30/30` `auth.users` metadata rows and `323/323` `public` rows across all 17 tables (`0` skipped on clean database; `0` orphan FK rows; exact PK UUID set parity; `175` columns, `125` constraints, `67` indexes, `12` triggers, `26` RLS policies, and `200` table grants matched, with only Supabase platform `rls_auto_enable()` omitted).
- **Unverified Capability (`Full Supabase Disaster Recovery — NOT VERIFIED`)**:
  - Live Supabase Auth user logins/token refreshes, Realtime broadcasts, Storage objects, Vault/pgsodium state, and hosted Edge Function runtime failover cannot be restored from this logical export alone and remain **NOT VERIFIED**. Full disaster recovery requires Supabase managed PITR / full cluster backup (`pg_dumpall`/platform snapshots) plus secret and Edge Function redeployment.
