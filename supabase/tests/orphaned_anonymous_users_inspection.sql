-- ============================================================================
-- Sprint 3B.2B-3 — READ-ONLY Orphaned Anonymous Users Inspection (Staging)
-- Target: EduGame Arena Staging (PostgreSQL 17+ via Supabase SQL Editor)
--
-- Purpose:
--   Inspect the minimal, non-sensitive metadata of `auth.users` rows where
--   `is_anonymous = true`, `email IS NULL`, and no matching `public.profiles`
--   row exists — without reading tokens, passwords, or auth metadata.
--
-- Security & Privacy Notice:
--   - Pure READ-ONLY SELECT statement; zero mutations, zero locks.
--   - Omits encrypted_password, confirmation/recovery/change tokens,
--     raw_app_meta_data, raw_user_meta_data, phone, and email values.
--   - Returns `auth_user_id` ONLY for local operator correlation in Staging.
--     Do NOT copy, log publicly, or share returned UUIDs outside local review.
--   - Do NOT assume any returned row belongs to the concurrency harness without
--     corroborating evidence (see timestamp & structural caveats in docs/report).
-- ============================================================================

SELECT u.id AS auth_user_id,
       u.created_at,
       u.updated_at,
       u.last_sign_in_at,
       u.is_anonymous,
       (u.email IS NULL) AS email_is_null,
       (p.id IS NOT NULL) AS has_profile
  FROM auth.users u
  LEFT JOIN public.profiles p
    ON p.id = u.id
 WHERE p.id IS NULL
   AND u.is_anonymous = true
   AND u.email IS NULL
 ORDER BY u.created_at DESC NULLS LAST,
          u.id ASC;
