# EduGame Arena — Row Level Security (RLS) Policy Design & Final Column-Level Security Audit (Sprint 3B.2C-1)

> **Status**: DESIGN ONLY (**Final Security Review Revision — Opsi A Strict Phase Gate Applied, Ready for Migration 10 Blueprint**)
>
> - Tidak ada file migration `.sql` yang dibuat atau diubah.
> - Tidak ada perubahan pada Migration `01–09`, aplikasi frontend, TypeScript services, Edge Functions, maupun database Staging/Main.
> - Tidak ada koneksi database, eksekusi SQL, atau operasi Git (`commit`/`push`).
> - Desain ini belum dieksekusi atau diuji di runtime PostgreSQL untuk Migration 10/11.

---

## 0. Baseline Keamanan & Audit Migration 07–09

### 0.1 Status Lingkungan & Tabel

- **Lingkungan Target Referensi**: EduGame Arena Staging (`PostgreSQL 17.12`), **Migration `01–09`** diterapkan dan terverifikasi. Database **Main/Production** belum disentuh.
- **Total Tabel RLS-Enabled (`15` Tabel, `0` Policy Saat Ini)**:
  - **14 Tabel Domain Inti** (Migrations `02–06`): `profiles`, `quizzes`, `quiz_questions`, `question_options`, `rooms`, `room_players`, `teams`, `team_members`, `game_sessions`, `session_questions`, `session_question_keys`, `player_answers`, `player_scores`, `score_events`.
  - **1 Tabel Infrastruktur Tambahan** (Migration `09`): `room_creation_idempotency`.

### 0.2 Audit Privilege Eksisting (Migration 07 & Migration 09) vs Revisi Terjadwal (Sprint 3B.2C)

1. **`ENABLE ROW LEVEL SECURITY` vs `FORCE ROW LEVEL SECURITY`:**
   - Migration `06` (`L287-300`) dan Migration `09` (`L49`) mengaktifkan `ENABLE ROW LEVEL SECURITY` di seluruh 15 tabel tanpa `FORCE ROW LEVEL SECURITY`.
   - **Audit:** `FORCE ROW LEVEL SECURITY` **tidak dianjurkan** pada arsitektur `SECURITY DEFINER` ini. Pada PostgreSQL, `FORCE ROW LEVEL SECURITY` memaksa evaluasi RLS terhadap pemilik tabel (kecuali pemilik memegang `BYPASSRLS`); pada environment di mana fungsi/trigger `SECURITY DEFINER` (`fn_prepare_profile_deletion`, `anonymize_and_prepare_account_deletion`, `create_room`, `join_room_by_code`, `private.rls_*`) tidak dijalankan oleh peran ber-`BYPASSRLS`, `FORCE ROW LEVEL SECURITY` berisiko memblokir fungsi internal tersebut.
2. **Audit `GRANT SELECT` & `GRANT UPDATE` Saat Ini (Migration 07 & 09):**
   - `PUBLIC` & `anon`: **nol** privilege pada seluruh 15 tabel dan seluruh fungsi `SECURITY DEFINER` (Migration 07 `L304-319`; Migration 09 `L51-52`, `L1242-1250`).
   - `authenticated`:
     - Migration 07 `L323-337` memberikan `GRANT SELECT` tingkat tabel penuh pada 13 tabel (sehingga kolom internal `profiles.legacy_guest_teacher_id`, `profiles.deletion_pending_at`, dan `room_players.auth_user_id` ikut terbuka bagi query `SELECT *`).
     - Migration 07 `L341-343` memberikan `GRANT UPDATE (display_name, avatar_emoji, last_role_hint)` pada `public.profiles`.
     - **Keputusan Revisi Sprint 3B.2C:**
       - Mencabut `UPDATE` langsung dari `authenticated` pada `public.profiles` (`REVOKE UPDATE ON TABLE public.profiles FROM authenticated;`) sehingga seluruh mutasi profil **100% via `public.upsert_my_profile()` RPC**.
       - Mencabut `SELECT` tingkat tabel pada `public.profiles` dan menggantinya dengan **column-level `GRANT SELECT`** yang mengecualikan `legacy_guest_teacher_id` dan `deletion_pending_at`.
       - Mencabut `SELECT` tingkat tabel pada `public.room_players` dan menggantinya dengan **column-level `GRANT SELECT`** yang mengecualikan `auth_user_id`.
   - `session_question_keys` & `room_creation_idempotency`:
     - Sudah `REVOKE ALL ... FROM PUBLIC, anon, authenticated, service_role` dan `GRANT SELECT, INSERT, UPDATE, DELETE ... TO service_role` (Migration 07 `L304-362`; Migration 09 `L49-55`). Nol privilege dan nol policy untuk klien.
3. **Audit Fungsi `SECURITY DEFINER` & `EXECUTE` Privileges:**
   - **Migration 07 (Trigger Functions, `SET search_path = ''`):** `fn_set_updated_at`, `fn_clear_score_event_team_ref`, `fn_validate_quiz_question_options`, `fn_validate_quiz_question_on_change`, `fn_prepare_profile_deletion` -> seluruhnya `REVOKE ALL ... FROM PUBLIC, anon, authenticated, service_role`.
   - **Migration 08 (`SECURITY DEFINER`, `SET search_path = ''`):**
     - Internal helpers (`REVOKE ALL`): `fn_anonymize_profile_data(uuid)`, `fn_prepare_profile_deletion()`, `fn_upsert_quiz_contents(...)`.
     - `service_role` ONLY: `anonymize_and_prepare_account_deletion(uuid)`.
     - `authenticated` ONLY: `upsert_my_profile(...)`, `save_quiz(jsonb)`, `import_local_quizzes(jsonb)`, `soft_delete_quiz(uuid)`.
     - **Verifikasi `upsert_my_profile()` pasca-revokasi `profiles`:** Fungsi `upsert_my_profile()` (`Migration 08 L233-363`) berstatus `SECURITY DEFINER`, membaca `auth.users` dan `public.profiles` (termasuk `deletion_pending_at` dan `legacy_guest_teacher_id`), menulis kolom yang diizinkan, serta mengembalikan proyeksi `jsonb` dengan hak pemilik fungsi. Oleh karena itu, pencabutan direct `UPDATE` dan column-level `SELECT` dari `authenticated` pada `public.profiles` **tidak memengaruhi maupun merusak `upsert_my_profile()`**.
   - **Migration 09 (`SECURITY DEFINER`, `SET search_path = ''`):**
     - Internal helpers (`REVOKE ALL`): `fn_generate_room_code()`, `fn_assert_active_profile(uuid)`.
     - `service_role` ONLY: `create_room(...)`, `prepare_rematch_lobby(uuid, uuid)`, `join_room_by_code(...)`, `kick_room_player(uuid, uuid, uuid)`.
     - `authenticated` ONLY: `leave_room(uuid)`, `heartbeat_room_player(uuid)`, `assign_team(uuid, uuid, uuid)`.
   - **Audit Khusus Helper RLS Anti-Rekursi (`private.rls_*`):**
     - Di PostgreSQL, ekspresi RLS `USING (...)` selalu memeriksa hak `EXECUTE` atas fungsi yang dipanggil menggunakan peran pemanggil (`authenticated`).
     - Untuk memutus self-recursion `room_players` & mutual-cycle `rooms <-> room_players` (`42P17`) **tanpa** mengekspos helper `SECURITY DEFINER` ke HTTP/PostgREST `/rpc/`, seluruh helper `rls_*` ditempatkan pada **skema non-exposed `private`** (bukan `public`, tidak masuk `db_schemas` PostgREST), dikunci `STABLE SECURITY DEFINER`, `SET search_path = ''`, `auth.uid()` internal, mengembalikan `boolean` murni, `REVOKE ALL FROM PUBLIC, anon, service_role`, serta `GRANT USAGE/EXECUTE TO authenticated` khusus evaluasi RLS PostgreSQL.
4. **Batas Kepercayaan `browser` / `service_role` / `Edge Functions`:**
   - `src/services/supabase/client.ts` (`L45-67`, `L125-134`) memblokir `sb_secret_` dan JWT `service_role` di frontend.
   - `Edge Functions` wajib memverifikasi JWT via `supabase.auth.getUser()` sebelum meneruskan `user.id` ke RPC `service_role`; tidak boleh mempercayai actor ID dari request body.
   - `profiles.last_role_hint` dan `rooms.room_code` **tidak pernah** dipakai sebagai dasar otorisasi RLS.

---

## 1. Matriks Privilege Tingkat Tabel (Target Pasca-Migration 10)

| #   | Tabel                              | `PUBLIC` / `anon` | `authenticated` (`SELECT`)                                                                                                                                                        | `authenticated` (`INSERT` / `UPDATE` / `DELETE`)                                              | `service_role`                   |
| --- | ---------------------------------- | ----------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------- | -------------------------------- |
| 1   | `public.profiles`                  | **NONE**          | **Column-level `SELECT` ONLY:** `(id, is_anonymous, last_role_hint, display_name, avatar_emoji, created_at, updated_at)` — baris sendiri (`id = auth.uid()`)                      | **NONE** (`REVOKE UPDATE` dari Migration 07; wajib `upsert_my_profile()` RPC)                 | `SELECT, INSERT, UPDATE, DELETE` |
| 2   | `public.quizzes`                   | **NONE**          | **Table-level `SELECT`** (`owner_auth_id = auth.uid() AND deleted_at IS NULL`)                                                                                                    | **NONE** (via `save_quiz` / `import_local_quizzes` / `soft_delete_quiz`)                      | `SELECT, INSERT, UPDATE, DELETE` |
| 3   | `public.quiz_questions`            | **NONE**          | **Table-level `SELECT`** (hanya pemilik kuis aktif)                                                                                                                               | **NONE** (via `save_quiz` / `import_local_quizzes`)                                           | `SELECT, INSERT, UPDATE, DELETE` |
| 4   | `public.question_options`          | **NONE**          | **Table-level `SELECT`** (hanya pemilik kuis aktif)                                                                                                                               | **NONE** (via `save_quiz` / `import_local_quizzes`)                                           | `SELECT, INSERT, UPDATE, DELETE` |
| 5   | `public.rooms`                     | **NONE**          | **Table-level `SELECT`** (host atau peserta sah; jika `closed`, hanya bila ada sesi `'finished'`)                                                                                 | **NONE** (via `create_room` / `prepare_rematch_lobby` / lifecycle RPCs)                       | `SELECT, INSERT, UPDATE, DELETE` |
| 6   | `public.room_players`              | **NONE**          | **Column-level `SELECT` ONLY:** `(id, room_id, nickname, avatar_emoji, is_connected, connection_status, last_seen_at, joined_at, left_at)`                                        | **NONE** (via `join_room_by_code`, `leave_room`, `heartbeat_room_player`, `kick_room_player`) | `SELECT, INSERT, UPDATE, DELETE` |
| 7   | `public.teams`                     | **NONE**          | **Table-level `SELECT`** (host atau peserta sah room tersebut)                                                                                                                    | **NONE** (via `create_room`)                                                                  | `SELECT, INSERT, UPDATE, DELETE` |
| 8   | `public.team_members`              | **NONE**          | **Table-level `SELECT`** (host atau peserta sah room tersebut)                                                                                                                    | **NONE** (via `assign_team`, `leave_room`, `kick_room_player`)                                | `SELECT, INSERT, UPDATE, DELETE` |
| 9   | `public.game_sessions`             | **NONE**          | **Table-level `SELECT`** (host atau peserta sah; jika room `closed`, hanya `phase = 'finished'`)                                                                                  | **NONE** (via lifecycle RPCs _Sprint 3B.2B-4_)                                                | `SELECT, INSERT, UPDATE, DELETE` |
| 10  | `public.session_questions`         | **NONE**          | **Table-level `SELECT`** (host seluruh soal; peserta hanya `started_at IS NOT NULL AND order_index <= current_question_index`)                                                    | **NONE** (via _Sprint 3B.2B-4_)                                                               | `SELECT, INSERT, UPDATE, DELETE` |
| 11  | `public.session_question_keys`     | **NONE**          | **NONE (`0` GRANT, `0` POLICY)**                                                                                                                                                  | **NONE**                                                                                      | `SELECT, INSERT, UPDATE, DELETE` |
| 12  | `public.player_answers`            | **NONE**          | **Table-level `SELECT`** (pemain baris sendiri **dan** host room, **keduanya hanya** saat `phase IN ('question_review', 'leaderboard', 'finished')`; room `closed` -> `finished`) | **NONE** (via `submit_answer_tx` _Sprint 3B.2B-4_)                                            | `SELECT, INSERT, UPDATE, DELETE` |
| 13  | `public.player_scores`             | **NONE**          | **Table-level `SELECT`** (host room **dan** peserta sah, **keduanya hanya** saat `phase IN ('question_review', 'leaderboard', 'finished')`; room `closed` -> `finished`)          | **NONE** (via _Sprint 3B.2B-4_)                                                               | `SELECT, INSERT, UPDATE, DELETE` |
| 14  | `public.score_events`              | **NONE**          | **Table-level `SELECT`** (pemain event sendiri **dan** host room, **keduanya hanya** saat `phase IN ('question_review', 'leaderboard', 'finished')`; room `closed` -> `finished`) | **NONE** (via `submit_answer_tx` _Sprint 3B.2B-4_)                                            | `SELECT, INSERT, UPDATE, DELETE` |
| 15  | `public.room_creation_idempotency` | **NONE**          | **NONE (`0` GRANT, `0` POLICY)**                                                                                                                                                  | **NONE**                                                                                      | `SELECT, INSERT, UPDATE, DELETE` |

---

## 2. Matriks Final Privilege Per Kolom (Seluruh 15 Tabel — `152` Kolom Aktual)

### 2.1 `public.profiles` (9 kolom — Migration 02 + Migration 08)

| Kolom                     | Sensitif?    | `authenticated` Boleh Baca? | Siapa Boleh Baca (Role / Kondisi) | Perlu Column-Level Privilege? | Cukup Row-Level Policy?                                                   |
| ------------------------- | ------------ | --------------------------- | --------------------------------- | ----------------------------- | ------------------------------------------------------------------------- |
| `id`                      | Tidak (UUID) | Ya                          | Pemilik (`id = auth.uid()`)       | Ya (daftar explicit `SELECT`) | Tidak cukup sendiri (karena kolom lain di tabel ini dicabut)              |
| `is_anonymous`            | Rendah       | Ya                          | Pemilik (`id = auth.uid()`)       | Ya (daftar explicit `SELECT`) | Row-level mengisolasi baris sendiri                                       |
| `last_role_hint`          | Tidak (UI)   | Ya                          | Pemilik (`id = auth.uid()`)       | Ya (daftar explicit `SELECT`) | Row-level; **tidak pernah** dipakai untuk otorisasi                       |
| `display_name`            | Tidak        | Ya                          | Pemilik (`id = auth.uid()`)       | Ya (daftar explicit `SELECT`) | Row-level mengisolasi baris sendiri                                       |
| `avatar_emoji`            | Tidak        | Ya                          | Pemilik (`id = auth.uid()`)       | Ya (daftar explicit `SELECT`) | Row-level mengisolasi baris sendiri                                       |
| `legacy_guest_teacher_id` | **Ya**       | **Tidak (REVOKED)**         | Server / `upsert_my_profile` RPC  | **Ya (CABUT `SELECT`)**       | Tidak; hindari ekspos token migrasi Sprint 2 via PostgREST                |
| `deletion_pending_at`     | **Ya**       | **Tidak (REVOKED)**         | Server / `upsert_my_profile` RPC  | **Ya (CABUT `SELECT`)**       | Tidak; status internal freeze hapus akun hanya lewat RPC / `service_role` |
| `created_at`              | Tidak        | Ya                          | Pemilik (`id = auth.uid()`)       | Ya (daftar explicit `SELECT`) | Row-level mengisolasi baris sendiri                                       |
| `updated_at`              | Tidak        | Ya                          | Pemilik (`id = auth.uid()`)       | Ya (daftar explicit `SELECT`) | Row-level mengisolasi baris sendiri                                       |

### 2.2 `public.quizzes` (14 kolom — Migration 02)

| Kolom                                                                                                                                                                 | Sensitif?            | `authenticated` Boleh Baca? | Siapa Boleh Baca                     | Perlu Column-Level Privilege? | Cukup Row-Level Policy?                                      |
| --------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------- | --------------------------- | ------------------------------------ | ----------------------------- | ------------------------------------------------------------ |
| `id`, `owner_auth_id`, `title`, `description`, `subject`, `grade_level`, `game_mode`, `default_competition_mode`, `status`, `mode_config`, `created_at`, `updated_at` | Rendah (milik guru)  | Ya (hanya pemilik)          | Pemilik aktif (`deleted_at IS NULL`) | Tidak                         | **Ya** — pemain nol akses (`0` baris), non-pemilik `0` baris |
| `legacy_local_id`                                                                                                                                                     | Rendah (ref lokal)   | Ya (hanya pemilik)          | Pemilik aktif (`deleted_at IS NULL`) | Tidak                         | **Ya** — hanya terlihat oleh pemiliknya sendiri              |
| `deleted_at`                                                                                                                                                          | Tidak (`NULL` aktif) | Ya (hanya pemilik)          | Pemilik aktif (`deleted_at IS NULL`) | Tidak                         | **Ya** — kuis `deleted_at IS NOT NULL` disembunyikan total   |

### 2.3 `public.quiz_questions` (13 kolom — Migration 02)

| Kolom                                                                                                                                          | Sensitif?                   | `authenticated` Boleh Baca? | Siapa Boleh Baca                    | Perlu Column-Level Privilege? | Cukup Row-Level Policy?                                                                             |
| ---------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------- | --------------------------- | ----------------------------------- | ----------------------------- | --------------------------------------------------------------------------------------------------- |
| `id`, `quiz_id`, `order_index`, `question_type`, `prompt`, `points`, `time_limit_seconds`, `media_url`, `metadata`, `created_at`, `updated_at` | Rendah (konten author)      | Ya (hanya pemilik kuis)     | Pemilik kuis (`deleted_at IS NULL`) | Tidak                         | **Ya** — siswa tidak memiliki policy akses ke `quiz_questions`                                      |
| `correct_answer`, `explanation`                                                                                                                | **Sangat Sensitif (Kunci)** | Ya (**hanya pemilik kuis**) | Pemilik kuis (`deleted_at IS NULL`) | Tidak (author butuh edit)     | **Ya** — pemain wajib `0` baris mutlak; runtime memakai `session_questions`/`session_question_keys` |

### 2.4 `public.question_options` (8 kolom — Migration 02)

| Kolom                                                                                      | Sensitif?                   | `authenticated` Boleh Baca? | Siapa Boleh Baca                    | Perlu Column-Level Privilege? | Cukup Row-Level Policy?                                            |
| ------------------------------------------------------------------------------------------ | --------------------------- | --------------------------- | ----------------------------------- | ----------------------------- | ------------------------------------------------------------------ |
| `id`, `question_id`, `order_index`, `label`, `option_metadata`, `created_at`, `updated_at` | Rendah (konten author)      | Ya (hanya pemilik kuis)     | Pemilik kuis (`deleted_at IS NULL`) | Tidak                         | **Ya** — pemain nol akses                                          |
| `is_correct`                                                                               | **Sangat Sensitif (Kunci)** | Ya (**hanya pemilik kuis**) | Pemilik kuis (`deleted_at IS NULL`) | Tidak (author butuh edit)     | **Ya** — pemain nol akses; runtime memakai `public_options` steril |

### 2.5 `public.rooms` (13 kolom — Migration 03)

| Kolom                                                                                                                                                    | Sensitif?                     | `authenticated` Boleh Baca? | Siapa Boleh Baca                                             | Perlu Column-Level Privilege? | Cukup Row-Level Policy?                                                           |
| -------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------- | --------------------------- | ------------------------------------------------------------ | ----------------------------- | --------------------------------------------------------------------------------- |
| `id`, `room_code`, `quiz_id`, `game_mode`, `competition_mode`, `status`, `settings`, `is_locked`, `max_players`, `created_at`, `updated_at`, `closed_at` | Rendah (`room_code` privat)   | Ya                          | Host room atau peserta sah (`rls_can_participant_read_room`) | Tidak                         | **Ya** — non-anggota (`SELECT WHERE room_code = ...`) mendapat `0` baris          |
| `host_auth_id`                                                                                                                                           | **Rendah–Sedang** (Auth UUID) | Ya                          | Host room atau peserta sah room tersebut                     | Tidak (dipakai host ident)    | **Ya** _(Catatan: jika UUID host ingin disembunyikan dari siswa, butuh RPC role)_ |

### 2.6 `public.room_players` (10 kolom — Migration 03)

| Kolom                                                                                                                    | Sensitif?              | `authenticated` Boleh Baca? | Siapa Boleh Baca                               | Perlu Column-Level Privilege? | Cukup Row-Level Policy?                                                             |
| ------------------------------------------------------------------------------------------------------------------------ | ---------------------- | --------------------------- | ---------------------------------------------- | ----------------------------- | ----------------------------------------------------------------------------------- |
| `id`, `room_id`, `nickname`, `avatar_emoji`, `is_connected`, `connection_status`, `last_seen_at`, `joined_at`, `left_at` | Tidak (roster lobby)   | Ya                          | Host atau peserta sah di room yang sama        | Ya (daftar explicit `SELECT`) | Tidak cukup sendiri karena rekan seroom dapat melihat kolom lain pada baris sejawat |
| `auth_user_id`                                                                                                           | **Ya (Identity UUID)** | **Tidak (REVOKED)**         | Server / `join_room_by_code` / `private.rls_*` | **Ya (CABUT `SELECT`)**       | **Tidak** — row-level tidak bisa menyembunyikan `auth_user_id` dari sesama peserta  |

### 2.7 `public.teams` (6 kolom — Migration 03) & `public.team_members` (5 kolom — Migration 03)

| Tabel          | Kolom                                                        | Sensitif? | `authenticated` Boleh Baca? | Siapa Boleh Baca                        | Perlu Column-Level Privilege? | Cukup Row-Level Policy?             |
| -------------- | ------------------------------------------------------------ | --------- | --------------------------- | --------------------------------------- | ----------------------------- | ----------------------------------- |
| `teams`        | `id`, `room_id`, `name`, `color`, `slot_index`, `created_at` | Tidak     | Ya                          | Host atau peserta sah room bersangkutan | Tidak                         | **Ya** — dibatasi lingkup `room_id` |
| `team_members` | `id`, `team_id`, `room_id`, `room_player_id`, `assigned_at`  | Tidak     | Ya                          | Host atau peserta sah room bersangkutan | Tidak                         | **Ya** — dibatasi lingkup `room_id` |

### 2.8 `public.game_sessions` (16 kolom — Migration 04)

| Kolom                                                                                                                                                                                                                                   | Sensitif?                     | `authenticated` Boleh Baca? | Siapa Boleh Baca                                                       | Perlu Column-Level Privilege? | Cukup Row-Level Policy?                                                |
| --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------- | --------------------------- | ---------------------------------------------------------------------- | ----------------------------- | ---------------------------------------------------------------------- |
| `id`, `room_id`, `quiz_id`, `game_mode`, `competition_mode`, `phase`, `current_question_index`, `total_questions`, `question_started_at`, `question_closes_at`, `config_snapshot`, `started_at`, `ended_at`, `created_at`, `updated_at` | Tidak (tanpa kunci jawaban)   | Ya                          | Host sesi/room, atau peserta sah (`closed` wajib `phase = 'finished'`) | Tidak                         | **Ya** — pengguna luar yang hanya tahu `session_id` mendapat `0` baris |
| `host_auth_id`                                                                                                                                                                                                                          | **Rendah–Sedang** (Auth UUID) | Ya                          | Host sesi/room atau peserta sah                                        | Tidak                         | **Ya** _(set `NULL` otomatis saat account deletion)_                   |

### 2.9 `public.session_questions` (14 kolom — Migration 04)

| Kolom                                                                                                                                                                                                   | Sensitif?                                 | `authenticated` Boleh Baca? | Siapa Boleh Baca                                                                                        | Perlu Column-Level Privilege? | Cukup Row-Level Policy?                                               |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------- | --------------------------- | ------------------------------------------------------------------------------------------------------- | ----------------------------- | --------------------------------------------------------------------- |
| `id`, `session_id`, `source_question_id`, `order_index`, `question_type`, `prompt`, `public_options`, `points`, `time_limit_seconds`, `media_url`, `metadata`, `started_at`, `closes_at`, `revealed_at` | **Ya sebelum ronde dibuka** (tanpa kunci) | Ya                          | Host: semua soal sesi; Pemain: hanya `started_at IS NOT NULL AND order_index <= current_question_index` | Tidak                         | **Ya** — kunci jawaban tidak ada di sini; soal depan ditahan barisnya |

### 2.10 `public.session_question_keys` (3 kolom — Migration 04)

| Kolom                                                  | Sensitif?               | `authenticated` Boleh Baca? | Siapa Boleh Baca        | Perlu Column-Level Privilege? | Cukup Row-Level Policy?                     |
| ------------------------------------------------------ | ----------------------- | --------------------------- | ----------------------- | ----------------------------- | ------------------------------------------- |
| `session_question_id`, `correct_answer`, `explanation` | **Kritis (Answer Key)** | **Tidak (0 GRANT)**         | `service_role` / Server | Sudah dicabut di level tabel  | `0` grant + `0` policy (default-deny penuh) |

### 2.11 `public.player_answers` (9 kolom — Migration 05)

| Kolom                                                                                                                                        | Sensitif?                      | `authenticated` Boleh Baca? | Siapa Boleh Baca                                                                                                                                              | Perlu Column-Level Privilege? | Cukup Row-Level Policy?                                                                  |
| -------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------ | --------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------- | ---------------------------------------------------------------------------------------- |
| `id`, `session_id`, `room_id`, `session_question_id`, `room_player_id`, `submitted_answer`, `is_correct`, `response_time_ms`, `submitted_at` | **Ya** (jawaban & benar/salah) | Ya                          | Pemain (baris sendiri saja) dan Host: **keduanya hanya** saat `phase IN ('question_review', 'leaderboard', 'finished')` (`closed` wajib `phase = 'finished'`) | Tidak                         | **Ya** — tertutup penuh bagi host maupun pemain selama `question_active` (strict Opsi A) |

### 2.12 `public.player_scores` (11 kolom — Migration 05)

| Kolom                                                                                                                                                                     | Sensitif?                     | `authenticated` Boleh Baca? | Siapa Boleh Baca                                                                                                                                   | Perlu Column-Level Privilege? | Cukup Row-Level Policy?                                                                      |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------- | --------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------- | -------------------------------------------------------------------------------------------- |
| `id`, `session_id`, `room_id`, `room_player_id`, `total_score`, `current_streak`, `max_streak`, `correct_count`, `answered_count`, `total_response_time_ms`, `updated_at` | **Ya saat `question_active`** | Ya                          | Host room dan peserta sah: **keduanya hanya** saat `phase IN ('question_review', 'leaderboard', 'finished')` (`closed` wajib `phase = 'finished'`) | Tidak                         | **Ya** — menutup akses hasil/skor bagi host maupun peserta selama `question_active` (Opsi A) |

### 2.13 `public.score_events` (14 kolom — Migration 05)

| Kolom                                                                                                                                                                                                                       | Sensitif?                  | `authenticated` Boleh Baca? | Siapa Boleh Baca                                                                                                                                              | Perlu Column-Level Privilege? | Cukup Row-Level Policy?                                                                  |
| --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------- | --------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------- | ---------------------------------------------------------------------------------------- |
| `id`, `session_id`, `room_id`, `player_answer_id`, `room_player_id`, `team_id`, `session_question_id`, `is_correct`, `base_points`, `speed_bonus`, `streak_bonus`, `total_points_awarded`, `response_time_ms`, `created_at` | **Ya** (per-soal & status) | Ya                          | Pemain (event sendiri saja) dan Host: **keduanya hanya** saat `phase IN ('question_review', 'leaderboard', 'finished')` (`closed` wajib `phase = 'finished'`) | Tidak                         | **Ya** — tertutup penuh bagi host maupun pemain selama `question_active` (strict Opsi A) |

### 2.14 `public.room_creation_idempotency` (7 kolom — Migration 09)

| Kolom                                                                                                               | Sensitif?                 | `authenticated` Boleh Baca? | Siapa Boleh Baca | Perlu Column-Level Privilege? | Cukup Row-Level Policy?                     |
| ------------------------------------------------------------------------------------------------------------------- | ------------------------- | --------------------------- | ---------------- | ----------------------------- | ------------------------------------------- |
| `idempotency_key`, `actor_auth_id`, `request_fingerprint`, `room_id`, `created_at`, `expires_at`, `retention_until` | **Kritis (Server Infra)** | **Tidak (0 GRANT)**         | `service_role`   | Sudah dicabut di level tabel  | `0` grant + `0` policy (default-deny penuh) |

---

## 3. Ringkasan Daftar Kolom Terproteksi vs Aman untuk Frontend

### 3.1 Daftar Kolom yang Wajib Dicabut (`REVOKE`) dari `SELECT authenticated`

1. **`public.profiles`:** `legacy_guest_teacher_id`, `deletion_pending_at` _(plus seluruh `UPDATE` pada `profiles` dicabut)_.
2. **`public.room_players`:** `auth_user_id`.
3. **`public.session_question_keys`:** Seluruh kolom (`session_question_id`, `correct_answer`, `explanation`) — tetap `0` grant.
4. **`public.room_creation_idempotency`:** Seluruh kolom (`idempotency_key`, `actor_auth_id`, `request_fingerprint`, `room_id`, `created_at`, `expires_at`, `retention_until`) — tetap `0` grant.

### 3.2 Daftar Kolom yang Aman untuk Frontend (`SELECT authenticated`)

- **`profiles` (hanya baris `id = auth.uid()`):** `id, is_anonymous, last_role_hint, display_name, avatar_emoji, created_at, updated_at`.
- **`room_players` (hanya host / peserta sah satu room):** `id, room_id, nickname, avatar_emoji, is_connected, connection_status, last_seen_at, joined_at, left_at`.
- **`quizzes` / `quiz_questions` / `question_options` (khusus author/pemilik aktif):** Seluruh kolom tabel authoring untuk kebutuhan Quiz Editor.
- **`rooms` / `teams` / `team_members` / `game_sessions` / `session_questions`:** Seluruh kolom dalam lingkup room/sesi sah (dengan proteksi baris soal mendatang `started_at IS NOT NULL AND order_index <= current_question_index` untuk pemain pada `session_questions`).
- **`player_scores`:** Seluruh kolom untuk host room dan peserta sah, **keduanya hanya** saat `phase IN ('question_review', 'leaderboard', 'finished')` (jika room `closed`, wajib sesi `'finished'`).
- **`player_answers` / `score_events`:** Seluruh kolom untuk baris milik pemain sendiri dan untuk host room, **keduanya hanya** saat `phase IN ('question_review', 'leaderboard', 'finished')` (jika room `closed`, wajib sesi `'finished'`).

---

## 4. Audit Kompatibilitas PostgREST & Integrasi Frontend Mendatang

1. **Klasifikasi Perilaku `.select('*')` Berdasarkan Jenis Privilege:**
   - **2 Tabel Column-Level `SELECT` (`public.profiles`, `public.room_players`):** Memanggil `.select()` / `.select('*')` **pasti gagal dengan `42501 permission denied for table ...`** karena terdapat kolom tanpa hak `SELECT` (`profiles.legacy_guest_teacher_id`, `profiles.deletion_pending_at`, `room_players.auth_user_id`).
   - **11 Tabel Table-Level `SELECT` Penuh (`quizzes`, `quiz_questions`, `question_options`, `rooms`, `teams`, `team_members`, `game_sessions`, `session_questions`, `player_answers`, `player_scores`, `score_events`):** `.select('*')` **tidak otomatis gagal** karena `authenticated` masih memegang `GRANT SELECT` penuh pada tabel tersebut; selama baris lolos RLS, seluruh kolom dapat dikembalikan (meski daftar kolom eksplisit tetap disarankan untuk efisiensi payload).
   - **2 Tabel Zero `SELECT` Privilege (`public.session_question_keys`, `public.room_creation_idempotency`):** Tidak dapat dibaca dengan bentuk query apa pun oleh `anon` / `authenticated` (`42501`).
2. **Kewajiban Explicit Column Selection:**
   - Query PostgREST langsung pada **`public.profiles`** dan **`public.room_players`** **wajib** mencantumkan daftar kolom yang aman secara eksplisit (mis. `.from('room_players').select('id, room_id, nickname, avatar_emoji, is_connected, connection_status, last_seen_at, joined_at, left_at')`).
3. **Foreign-Key Embedding (`PostgREST Resource Embedding`):**
   - Setiap embedded relation yang menyentuh `profiles(...)` atau `room_players(...)` **wajib** memakai daftar kolom eksplisit (mis. `.select('id, room_code, room_players(id, nickname, avatar_emoji, is_connected, connection_status)')`); `room_players(*)` atau `profiles(*)` akan gagal `42501`.
   - Join FK antar `rooms <-> room_players` (lewat `room_id`) dan `room_players <-> team_members / player_scores / player_answers / score_events` (lewat `(id, room_id)`) tetap berfungsi normal karena `id` dan `room_id` tetap diberi `GRANT SELECT`.
   - Join embedding `room_players -> profiles` tidak boleh dipakai di UI klien (`auth_user_id` dicabut dan baris `profiles` pihak lain diblokir RLS).
4. **Generated TypeScript Types (`supabase gen types typescript`):**
   - Generator tipe TypeScript Supabase membaca skema tabel penuh (`pg_attribute`), **bukan** column-level `GRANT`. Oleh karena itu, `Database['public']['Tables']['profiles']['Row']` dan `['room_players']['Row']` hasil codegen tetap mencantumkan `legacy_guest_teacher_id`, `deletion_pending_at`, dan `auth_user_id`.
   - Konsekuensinya, kesalahan memanggil `.select('*')` atau `.select('auth_user_id')` pada dua tabel ini **tidak akan tertangkap saat compile TypeScript**, melainkan gagal saat runtime (`42501`). Integrasi frontend mendatang wajib memakai explicit projection types (`ProfilePublicRow`, `RoomPlayerPublicRow`) serta konstanta kolom aman.
5. **RPC `SECURITY DEFINER` & Realtime `postgres_changes`:**
   - RPC `SECURITY DEFINER` (`upsert_my_profile()`, `create_room()`, `join_room_by_code()`, dll.) tetap berjalan penuh dengan hak owner fungsi dan mengembalikan proyeksi `jsonb` eksplisit tanpa terdampak column-level `REVOKE`.
   - Karena `room_players` memakai column-level `GRANT SELECT`, kompatibilitas `postgres_changes` pada tabel ber-column-privilege wajib diuji terlebih dahulu di Staging pada fase Realtime; sinkronisasi roster lobby disarankan memakai Server Broadcast (`player:roster_updated`).
   - Placeholder [src/services/supabase/types.ts](file:///c:/Users/Amir/Downloads/edugame%20Arena/src/services/supabase/types.ts) wajib disinkronkan sebelum klien frontend mulai memanggil `.from(...)`.

---

## 5. Daftar Policy Final, Reconnect `question_active`, & Pemisahan Migration

### 5.1 Private Helper Functions (`schema private`, Non-Exposed di PostgREST)

Seluruh fungsi dibuat pada skema `private` (tidak masuk `Exposed schemas` PostgREST) dengan `STABLE SECURITY DEFINER`, `SET search_path = ''`, identitas internal `auth.uid()`, boolean-only, `REVOKE ALL FROM PUBLIC, anon, service_role`, `GRANT USAGE ON SCHEMA private TO authenticated`, dan `GRANT EXECUTE ... TO authenticated`:

- `private.rls_is_room_host(p_room_id uuid) RETURNS boolean`: memeriksa `rooms.host_auth_id = auth.uid()`.
- `private.rls_is_eligible_room_participant(p_room_id uuid) RETURNS boolean`: memeriksa `room_players` (`auth_user_id = auth.uid()`, `connection_status <> 'kicked'`, `left_at IS NULL`).
- `private.rls_can_participant_read_room(p_room_id uuid) RETURNS boolean`: `rls_is_eligible_room_participant(p_room_id)` dan `(r.status <> 'closed' OR EXISTS sesi dengan phase = 'finished')` — digunakan oleh `rooms`, `room_players`, `teams`, `team_members`.
- `private.rls_can_participant_read_session_results(p_room_id uuid, p_session_id uuid) RETURNS boolean`: `rls_is_eligible_room_participant(p_room_id)` dan sesi pada room tersebut memenuhi `(r.status <> 'closed' OR gs.phase = 'finished')` — digunakan **hanya** oleh `game_sessions_select_participant` agar state/fase sesi tetap terbaca selama game berlangsung.
- **`private.rls_can_participant_read_round_results(p_room_id uuid, p_session_id uuid) RETURNS boolean` _(Baru — Opsi A Strict Phase Gate)_:**
  - Memastikan seluruh kondisi berikut terpenuhi sekaligus:
    1. Pemanggil adalah peserta room yang sah (`private.rls_is_eligible_room_participant(p_room_id)`).
    2. `game_sessions.id = p_session_id`.
    3. `game_sessions.room_id = p_room_id`.
    4. `game_sessions.phase IN ('question_review'::public.engine_phase, 'leaderboard'::public.engine_phase, 'finished'::public.engine_phase)`.
    5. Room tidak berstatus `'closed'`, kecuali `game_sessions.phase = 'finished'::public.engine_phase`.
  - Digunakan oleh:
    - **`player_answers_select_own`**: `private.rls_is_own_eligible_room_player(room_id, room_player_id) AND private.rls_can_participant_read_round_results(room_id, session_id)`
    - **`score_events_select_own`**: `private.rls_is_own_eligible_room_player(room_id, room_player_id) AND private.rls_can_participant_read_round_results(room_id, session_id)`
    - **`player_scores_select_participant`**: `private.rls_can_participant_read_round_results(room_id, session_id)`
- `private.rls_is_own_eligible_room_player(p_room_id uuid, p_room_player_id uuid) RETURNS boolean`: mengikat `room_players.id = p_room_player_id` milik `auth.uid()` di `p_room_id` (bukan `kicked`, `left_at IS NULL`).
- `private.rls_is_session_host(p_session_id uuid) RETURNS boolean`: memeriksa `gs.host_auth_id = auth.uid() OR r.host_auth_id = auth.uid()`.
- `private.rls_can_player_read_session_question(p_session_id uuid, p_order_index integer, p_started_at timestamptz) RETURNS boolean`: hanya bila `started_at IS NOT NULL`, `gs.phase NOT IN ('idle', 'lobby')`, `p_order_index <= gs.current_question_index`, dan `private.rls_can_participant_read_room(gs.room_id)`.
- **`private.rls_can_host_read_round_submissions(p_room_id uuid, p_session_id uuid) RETURNS boolean` _(Strict Opsi A — Konsisten untuk Host pada 3 Tabel Hasil)_:**
  - Memastikan seluruh kondisi berikut terpenuhi sekaligus:
    1. Pemanggil adalah host pemilik room yang sah (`private.rls_is_room_host(p_room_id)` — i.e., `rooms.host_auth_id = auth.uid()`).
    2. `game_sessions.id = p_session_id`.
    3. `game_sessions.room_id = p_room_id`.
    4. `game_sessions.phase IN ('question_review'::public.engine_phase, 'leaderboard'::public.engine_phase, 'finished'::public.engine_phase)`.
    5. Jika `rooms.status = 'closed'::public.room_status`, maka `game_sessions.phase` wajib `'finished'::public.engine_phase` (`r.status <> 'closed'::public.room_status OR gs.phase = 'finished'::public.engine_phase`).
  - Digunakan secara seragam oleh **ketiga policy host**:
    - **`player_answers_select_host_review`**: `private.rls_can_host_read_round_submissions(room_id, session_id)`
    - **`score_events_select_host_review`**: `private.rls_can_host_read_round_submissions(room_id, session_id)`
    - **`player_scores_select_host_review`**: `private.rls_can_host_read_round_submissions(room_id, session_id)`

### 5.2 Perilaku Reconnect Saat `question_active` & Konsekuensi Opsi A

1. **Jalur Reconnect Saat `question_active` (Tanpa Kebocoran Penilaian):**
   - Selama `game_sessions.phase = 'question_active'`, pemain **tidak dapat membaca** baris pada `player_answers`, `score_events`, maupun `player_scores` melalui PostgREST. Host juga tidak dapat membaca ketiga tabel tersebut selama `question_active`.
   - Jika pemain mengalami reload/reconnect di tengah `question_active`, status apakah pemain sudah menjawab pertanyaan aktif diperoleh secara aman melalui **RPC / Edge Function khusus** (cakupan kontrak Sprint 3B.2B-4, mis. `get_my_submission_receipt` atau respons idempoten `submit_answer`) yang **hanya mengembalikan `{ alreadySubmitted: true | false }` (opsional `submittedAt`)**.
   - RPC/Edge Function tersebut **dilarang keras** mengembalikan `is_correct`, poin (`basePoints`, `speedBonus`, `streakBonus`, `totalPointsAwarded`), maupun `correctAnswer` selama fase bukan `'question_review' | 'leaderboard' | 'finished'`.
2. **Konsekuensi Ketat Opsi A (`Strict Phase Gate`):**
   - Karena gate `gs.phase IN ('question_review', 'leaderboard', 'finished')` mengevaluasi fase sesi berjalan saat ini secara ketat, ketika permainan berlanjut memasuki **`question_active` untuk soal berikutnya**, hasil soal sebelumnya pada `player_answers`, `score_events`, dan `player_scores` (baik untuk peserta **maupun untuk host**) juga **sementara tidak terlihat via PostgREST** sampai sesi kembali masuk ke fase `'question_review'`, `'leaderboard'`, atau `'finished'`.

### 5.3 Pemisahan Migration 10 (Inti) dan Migration 11 (Realtime)

- **Migration 10 (`public` & `private` RLS):** Membentuk skema non-exposed `private` beserta 9 fungsi helper `private.rls_*`, menerapkan pencabutan `UPDATE` & column-level `GRANT SELECT` (`profiles`, `room_players`), serta membuat seluruh RLS policies untuk **15 tabel** inti di `public` (termasuk `0` policy untuk `session_question_keys` dan `room_creation_idempotency`).
- **Migration 11 (`realtime.messages` — Terpisah):** Policy `SELECT` dan `INSERT` Presence pada `realtime.messages` (sambil menolak Broadcast klien `service_role`-only) **dipisahkan ke Migration 11** dan baru ditulis setelah **Checklist Inspeksi Read-Only Staging** selesai dijalankan terhadap `realtime.messages` (`pg_namespace`, `pg_class` owner/RLS, `information_schema.columns`, `pg_proc` `realtime.topic()`, `pg_policies`, serta `grants`).

---

## 6. Skenario Negative Security Tests (Terbaru pasca-Review)

Seluruh skenario dieksekusi dalam transaksi uji (`BEGIN ... ROLLBACK`) pada Staging pasca-Migration 10:

1. **`profiles` Column & Direct Update Test:**
   - `SELECT * FROM public.profiles`, `SELECT deletion_pending_at FROM public.profiles`, `SELECT legacy_guest_teacher_id FROM public.profiles`, dan `UPDATE public.profiles SET display_name = ...` oleh `authenticated` -> wajib gagal `42501`.
   - Explicit `SELECT id, is_anonymous, last_role_hint, display_name, avatar_emoji, created_at, updated_at FROM public.profiles` -> hanya mengembalikan baris `auth.uid()`; `upsert_my_profile()` tetap sukses bekerja.
2. **`room_players` Column & Explicit Select Test:**
   - `SELECT * FROM public.room_players`, `SELECT auth_user_id FROM public.room_players`, serta `rooms(..., room_players(*))` -> wajib gagal `42501`.
   - Explicit `SELECT id, room_id, nickname, avatar_emoji, is_connected, connection_status, last_seen_at, joined_at, left_at FROM public.room_players` (dan embedded explicit) -> berhasil untuk host / peserta sah.
3. **Table-Level `SELECT *` Compatibility Test (11 Tabel Penuh):** `SELECT *` pada `rooms`, `teams`, `team_members`, `game_sessions`, dll. oleh peserta/host sah berjalan tanpa error `42501` dan tanpa `42P17` (dibatasi row-level RLS), sedangkan `session_question_keys` dan `room_creation_idempotency` gagal `42501`.
4. **Zero Answer/Score Leak Saat `question_active` (Host & Pemain — Kritis):**
   - Pada `phase = 'question_active'` (setelah pemain mengirim jawaban dan row sudah tercatat di DB):
     - **Pemain sendiri** menjalankan `SELECT * FROM public.player_answers`, `public.score_events`, dan `public.player_scores` -> seluruhnya wajib mengembalikan **`0` baris** (nol kebocoran `is_correct`, poin, maupun `correct_count`/`total_score`).
     - **Host** menjalankan `SELECT * FROM public.player_answers`, `public.score_events`, dan `public.player_scores` -> seluruhnya wajib mengembalikan **`0` baris**.
   - Setelah sesi transisi ke `'question_review'`, `'leaderboard'`, atau `'finished'`:
     - Pemain kembali dapat membaca `player_answers` & `score_events` **miliknya sendiri** (baris pemain lain tetap `0`) serta `player_scores` sesi tersebut.
     - Host dapat membaca `player_answers`, `score_events`, dan `player_scores` room miliknya.
   - Saat lanjut ke soal berikutnya (`phase` kembali ke `'question_active'`), bacaan ketiga tabel hasil tersebut via PostgREST kembali terkunci (`0` baris) bagi pemain dan host hingga fase review berikutnya (konsekuensi Opsi A).
   - Pada room berstatus `'closed'` dengan sesi non-`'finished'` (mis. batal saat `'question_review'`), `player_answers`, `score_events`, dan `player_scores` tetap mengembalikan **`0` baris** bagi peserta maupun host.
5. **Closed Room & Kicked/Left Isolation:** Room `'closed'` dengan sesi `'finished'` tetap terbaca peserta sah non-kicked/non-left, sementara pihak luar yang tahu `session_id` mendapat `0` baris; `anon`, `deleted_at IS NOT NULL`, `quiz_questions`/`question_options`, soal depan `session_questions`, serta `kicked`/`left` semuanya ditolak sesuai desain.

---

## 7. Risiko yang Tersisa & Status Kesiapan Migration 10

### Risiko yang Tersisa

1. **Inspeksi `realtime.messages` Staging (`Migration 11 Scope`):** Skema & ownership `realtime.messages` belum diverifikasi di Staging dan ditunda ke Migration 11 terpisah agar tidak memblokir Migration 10.
2. **Ketergantungan Reconnect `question_active` pada RPC Sprint 3B.2B-4 (`Medium — Kontrak Antar-Sprint`):** Karena `player_answers`, `score_events`, dan `player_scores` terkunci penuh bagi pemain saat `question_active`, Sprint 3B.2B-4 wajib menyediakan endpoint/RPC `alreadySubmitted` (tanpa `is_correct`/skor) untuk pemulihan UI reload di tengah ronde aktif.
3. **Konsekuensi UX Opsi A Antar-Soal (`Low`):** Hasil soal sebelumnya sementara tidak tersedia lewat direct PostgREST `SELECT` ketika soal baru sedang berstatus `question_active` (baik bagi peserta maupun host pada `player_answers`, `score_events`, dan `player_scores`); UI ringkasan ronde harus menyimpannya dari event `question:reviewed`/`leaderboard:updated` atau membaca ulang saat fase `question_review`/`leaderboard`/`finished`.
4. **Disiplin Projection TypeScript & `postgres_changes` (`Low–Medium`):** `supabase gen types typescript` tetap memasukkan kolom yang dicabut pada `profiles` & `room_players`; selain itu kompatibilitas `postgres_changes` pada `room_players` yang ber-column-level `SELECT` perlu diverifikasi di Staging (Server Broadcast tetap jalur utama).
5. **Snapshot `quizTitle` & Batas Kepercayaan `service_role` (`Low` / `Medium`):** `start_game_session` (3B.2B-4) dianjurkan menyimpan `quizTitle` ke `config_snapshot` untuk histori kuis soft-deleted; Edge Functions wajib memverifikasi JWT pengguna secara independen.

### Keputusan Akhir Kesiapan Migration 10

**SIAP SECARA DESAIN UNTUK MENJADI DASAR PENULISAN MIGRATION 10:**

- Design blocker Temuan 1 dan inkonsistensi policy host `player_scores` telah ditutup secara konsisten dengan Opsi A: peserta memakai `private.rls_can_participant_read_round_results` dan host memakai `private.rls_can_host_read_round_submissions` secara seragam di ketiga tabel hasil penilaian (`player_answers`, `score_events`, dan `player_scores`).
- Klasifikasi `.select('*')` PostgREST, dampak generated TypeScript types, perilaku reconnect `alreadySubmitted`-only, serta pemisahan **Migration 10** (`public` + `private`) dan **Migration 11** (`realtime.messages`) sudah selaras.
- _Catatan:_ Penilaian ini berbasis audit desain statis; Migration 10 belum ditulis menjadi file `.sql` dan belum diuji di runtime PostgreSQL.

---

_Dokumen ini adalah hasil audit & revisi desain murni (**Design-Only**): tidak ada file SQL migration dibuat, Migration `01–09` tidak berubah, dan tidak ada SQL maupun koneksi database yang dijalankan._
