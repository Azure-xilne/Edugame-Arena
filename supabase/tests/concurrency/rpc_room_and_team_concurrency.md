# Sprint 3B.2B-3 — Two-Connection Concurrency Audit & Test Harness Specification

Dokumen ini mendokumentasikan arsitektur, matriks skenario, mekanik locking PostgreSQL, cleanup lifecycle fail-closed, dan hasil verifikasi untuk harness konkurensi **dua koneksi PostgreSQL pekerja independen (`clientA`, `clientB`) + satu koneksi `observer`** di [concurrent_room_and_team_harness.mjs](file:///c:/Users/Amir/Downloads/edugame%20Arena/supabase/tests/concurrent_room_and_team_harness.mjs) terhadap **Migration 09 (`20261127211009_room_and_team_rpcs.sql`)**.

> [!IMPORTANT]
>
> - **Status Verifikasi Staging**: Migration `01–09` telah diterapkan dan diverifikasi pada **EduGame Arena Staging** (`PostgreSQL 17.12`, Supabase Session Pooler port `5432`). Seluruh **16 skenario** pada harness `.mjs` **berhasil dijalankan pada live Staging** dengan 3 sesi PostgreSQL independen (eksekusi terakhir: Client A PID `56498`, Client B PID `56497`, Observer PID `56499`; output: `All multi-connection concurrent Sprint 3B.2B-3 scenarios (1-16) passed!`).
> - **Verifikasi Unit Cleanup**: 25 unit test lifecycle cleanup lulus di [concurrentHarnessCleanup.test.ts](file:///c:/Users/Amir/Downloads/edugame%20Arena/src/services/supabase/concurrentHarnessCleanup.test.ts).
> - **Verifikasi Kebersihan Fixture & Keterbatasan**: Pemeriksaan read-only ([concurrent_room_and_team_cleanup_verification.sql](file:///c:/Users/Amir/Downloads/edugame%20Arena/supabase/tests/concurrent_room_and_team_cleanup_verification.sql)) di Staging menghasilkan `remaining_count = 0` pada seluruh **11 kategori `EXACT_HARNESS_MATCH`**, serta menemukan **2 baris `auth.users (orphaned anon without profile)`** yang **belum dapat diidentifikasi pasti** sebagai fixture harness (lihat Bagian 5).
> - **Lingkungan Produksi**: Database **Main/Production** tidak pernah disentuh, dihubungkan, maupun dimodifikasi.

---

## 1. Peta Skenario di `concurrent_room_and_team_harness.mjs`

| Skenario                    | Subjek Uji                                                                                              | Assertion SQLSTATE & Pesan                                                                                                                                                  | Lock Barrier                                                                                                                    |
| --------------------------- | ------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| **Pre-check**               | Verifikasi 3 koneksi PostgreSQL independen (`pidA vs pidB`, `pidA vs pidObs`, `pidB vs pidObs`)         | Tiga `assert.notEqual` berpasangan                                                                                                                                          | `pg_catalog.pg_backend_pid()`                                                                                                   |
| **Scenario 1**              | `create_room` paralel: actor, key, & payload sama (Urutan key JSONB berbeda)                            | Kedua sukses (`idempotentHit`: `false` lalu `true`), room sama                                                                                                              | `waitForLockWait(pidB, pidA)` pada PK `room_creation_idempotency`                                                               |
| **Scenario 2**              | `create_room` paralel: key sama, `p_max_players` berbeda (`10` vs `20`)                                 | `22023` (`idempotency_key_payload_mismatch`), tepat 1 room                                                                                                                  | `waitForLockWait(pidB, pidA)` pada PK `room_creation_idempotency`                                                               |
| **Scenario 3**              | Kompetitor mengklaim key lalu `ROLLBACK`; Session B menang (`v_actual_claim_at`, 24h TTL, 7d retention) | Sukses (`idempotentHit: false`), `expires_at = created_at + 24h`, `retention_until = created_at + 7d`                                                                       | `waitForLockWait(pidB, pidA)` + delay 1.2s sebelum `ROLLBACK`                                                                   |
| **Scenario 4**              | Lock-wait melampaui `expires_at` (`v_decision_now > expires_at`)                                        | `P0001` (`idempotency_key_expired`)                                                                                                                                         | `waitForLockWait(pidB, pidA)` pada `room_creation_idempotency`                                                                  |
| **Scenario 5 & 6**          | Room dihapus sebelum TTL & cleanup tombstone sebelum vs sesudah `retention_until`                       | `P0001` (`idempotency_result_unavailable`), cleanup awal `0` baris, pasca-retention `1` baris                                                                               | Observasi state deterministik (single `clock_timestamp()` ref `clk.ref_now` memenuhi CHECK constraint)                          |
| **Scenario 7**              | `join_room_by_code` paralel memperebutkan slot terakhir (`max_players = 2`)                             | `P0001` (`room_full`), kapasitas aktif tetap `2`                                                                                                                            | `waitForLockWait(pidB, pidA)` pada `rooms FOR UPDATE`                                                                           |
| **Scenario 8**              | `join_room_by_code` paralel dengan nickname case-insensitive identik (`Orion` vs `orion`)               | `23505` (`nickname_taken`)                                                                                                                                                  | `waitForLockWait(pidB, pidA)` pada `rooms FOR UPDATE`                                                                           |
| **Scenario 9**              | `assign_team` paralel untuk player yang sama ke dua tim berbeda (`purple` vs `blue`)                    | Sukses upsert atomik; tepat `1` row di `public.team_members`                                                                                                                | `waitForLockWait(pidB, pidA)` pada `team_members_room_player_uk`                                                                |
| **Scenario 10**             | `rejoin` pasca-`leave_room` bersamaan dengan `join_room_by_code`                                        | A: `joinKind = 'rejoin'`, B: `joinKind = 'reconnect'`, `roomPlayerId` identik                                                                                               | `waitForLockWait(pidB, pidA)` pada `rooms FOR UPDATE`                                                                           |
| **Scenario 11**             | `kick_room_player` paralel vs `reconnect`                                                               | `42501` (`player_kicked`)                                                                                                                                                   | `waitForLockWait(pidB, pidA)` pada `rooms FOR UPDATE`                                                                           |
| **Scenario 12**             | `prepare_rematch_lobby` paralel                                                                         | A: `codeRegenerated: true`, B: `alreadyPrepared: true`, kode sama                                                                                                           | `waitForLockWait(pidB, pidA)` pada `rooms FOR UPDATE`                                                                           |
| **Scenario 13**             | Cross-room `assign_team` rejection & race `leave_room` (`player1`) vs `assign_team` (`hostA`)           | Lintas room `P0002` (`team_not_in_room`); race pasca-leave `42501` (`player_inactive_or_kicked`), `0` orphan row `team_members`                                             | `waitForLockWait(pidB, pidA)` pada `room_players FOR SHARE` vs `FOR UPDATE`                                                     |
| **Scenario 14 (14A & 14B)** | `anonymize_and_prepare_account_deletion` vs `create_room` pada kedua arah lock                          | 14A: `42501` (`account_deletion_pending`), `0` room & `0` idem row; 14B: anonymize menunggu tanpa `40P01`, menutup `R_new` (`closed`, `host_auth_id = NULL`), retry `42501` | 14A: `waitForLockWait(pidB, pidA)` pada `profiles FOR KEY SHARE`; 14B: `waitForLockWait(pidA, pidB)` pada `profiles FOR UPDATE` |
| **Scenario 15 (15A & 15B)** | `anonymize_and_prepare_account_deletion` vs `join_room_by_code` pada kedua arah lock                    | 15A: `42501` (`account_deletion_pending`), `0` row `room_players`; 15B: anonymize menunggu, menyetel `auth_user_id = NULL`, `is_connected = false`, retry `42501`           | 15A: `waitForLockWait(pidB, pidA)` pada `profiles FOR KEY SHARE`; 15B: `waitForLockWait(pidA, pidB)` pada `profiles FOR UPDATE` |
| **Scenario 16 (16A & 16B)** | `DELETE FROM public.profiles` (`fn_prepare_profile_deletion`) vs `create_room` & `join_room_by_code`    | 16A: `P0002` (`profile_required`), `0` idem row; 16B: delete menunggu `FOR KEY SHARE`, trigger men-scrub `room_players`, retry `P0002`                                      | 16A: `waitForLockWait(pidB, pidA)`; 16B: `waitForLockWait(pidA, pidB)` pada `profiles(id)`                                      |
| **Final Invariants**        | Validasi global di DB atas semua room & idempotency key uji                                             | `0` room melebihi `max_players`, `0` keanggotaan tim ganda, `0` relasi `team_members` lintas room, `0` duplikasi mapping `room_id`                                          | Query inspeksi pasca-eksekusi via `observer`                                                                                    |

---

## 2. Arsitektur Harness & Barrier Lock

1. **Koneksi PostgreSQL Session (`port 5432`) & Larangan Fallback**: Memakai hanya `STAGING_DATABASE_URL` (tanpa fallback ke `DATABASE_URL`) dengan tiga `pg.Client` terpisah (`clientA`, `clientB`, `observer`) pada mode transaksi default PostgreSQL `READ COMMITTED`. Jangan jalankan melalui PgBouncer transaction pooler (`6543`).
2. **Identitas & Bukti Independensi Koneksi (`queryBackendIdentity` + `createBackendTracker`)**:
   - `main(tracker)` memverifikasi ketiga client (`clientA`, `clientB`, `observer`) tersedia sebelum `connect()` dan sebelum seeding fixture apa pun.
   - `queryBackendIdentity()` mengambil pasangan ketat `{ pid, backendStart }` via `pg_catalog.pg_backend_pid()` dan `pg_stat_activity.backend_start::text`. `createBackendTracker()` menolak PID tidak valid (`!Number.isInteger(pid) || pid <= 0`), `backend_start` kosong/null, atau kolisi PID dengan `observer`.
   - Meng-assert tiga pasangan PID berbeda: `assert.notEqual(pidA, pidB)`, `assert.notEqual(pidA, pidObs)`, dan `assert.notEqual(pidB, pidObs)`.
3. **Barrier Lock Deterministik (`waitForLockWait`)**:
   - Setelah koneksi pemegang lock membuka transaksi `BEGIN ... COMMIT` (atau `ROLLBACK`), koneksi lawan mengirim query-nya secara non-blocking (`observePending`).
   - `observer` mem-polling `pg_stat_activity` hingga melihat `wait_event_type = 'Lock'` dan PID pemegang lock tercatat di `pg_blocking_pids(pidWaiter)` sebelum melepas transaksi pertama.
4. **Cleanup Lifecycle Fail-Closed (`finalizeHarnessRun` & `cleanupHarnessClient`)**:
   - **Wajib Client & Identitas Valid**: `cleanupHarnessClient()` **menolak secara eksplisit** jika `client` tidak ada (`null`/`undefined`), atau `identity` / `pid` / `backendStart` tidak valid (bahkan mencoba menutup socket terlebih dahulu lalu tetap melempar error cleanup).
   - **Cleanup Paralel Independen**: `clientA` dan `clientB` dibersihkan paralel via `Promise.allSettled`. Setiap error/rejection dikumpulkan ke `cleanupErrors` tanpa menelan `mainError` (`combined.mainError` dan `combined.cleanupErrors` tetap terpisah).
   - **Bounded `ROLLBACK` + Eskalasi Terarah (`pid` + `backend_start`)**:
     - `ROLLBACK` dibatasi `rollbackTimeoutMs` (`1500ms`). Jika timeout, `observer` memeriksa `inspectHarnessBackend(observer, identity)` lalu memanggil `pg_catalog.pg_cancel_backend(pid)` dengan filter ketat `pid = $1 AND pid = ANY($2::int[]) AND pid <> pg_catalog.pg_backend_pid() AND backend_start::text = $3`, memeriksa `cancelled === true`, dan menunggu `cancelGraceMs` (`1000ms`).
     - Socket client ditutup via `endClientGracefully()` (`WeakMap` memastikan `client.end()` dipanggil maksimal sekali, menyerap late rejection pasca-timeout, dan dibatasi `endTimeoutMs = 5000ms`), lalu polling `pg_stat_activity` (`gracefulExitGraceMs = 500ms`, `pollIntervalMs = 25ms`).
     - Jika backend masih ada (misalnya sesi `ClientRead` idle di belakang Session Pooler port `5432`) atau rollback/cancel gagal, `observer` melakukan eskalasi `pg_catalog.pg_terminate_backend(pid)` dengan syarat ketat `pid` terdaftar **dan** `backend_start::text` cocok (mencegah risiko PID reuse), memverifikasi `terminated === true`, dan menunggu `waitForBackendGone()` (`goneTimeoutMs = 3000ms`).
   - **Urutan Ketat Penutupan `observer` Sebelum Fixture Deletion**:
     - Blok `finally` terdalam **selalu** mencoba mencari `observer` (termasuk fallback `getObserver()` meski `getClients()` melempar error) dan menutupnya via `endClientGracefully(targetObserver, 5000, 'observer')` **sebelum** keputusan penghapusan fixture.
     - `deleteFixturesFn()` (`deleteSeededFixturesWithConfig()`) **hanya** dijalankan jika `cleanupErrors.length === 0` — artinya `clientA` terbukti berhenti (`pid` + `backend_start`), `clientB` terbukti berhenti (`pid` + `backend_start`), **dan** `observer` berhasil ditutup tanpa error atau timeout.
     - Penghapusan fixture membuka koneksi `PgClient` singkat tersendiri (`endClientGracefully(..., 5000, 'fixture-cleanup')` di `finally`) dan membatasi `DELETE` pada array ID/key yang di-seed oleh run tersebut (`seededIdemKeys`, `seededRoomIds`, `seededQuizIds`, `seededUserIds`). Jika `cleanupErrors` tidak kosong atau `mainError` terjadi, proses tetap gagal secara eksplisit.
5. **Verifikasi Error Ketat (`assertPgError`)**: Memeriksa kode `SQLSTATE` numerik (`err.code`, misalnya `'22023'`, `'23505'`, `'42501'`, `'P0001'`, `'P0002'`) dan pola pesan error secara bersamaan agar kegagalan karena alasan lain tidak lolos.
6. **Seeding Transaksional**: `seedIsolatedUser()` dan `seedReadyQuiz()` membungkus `INSERT` + `COMMIT` dalam transaksi eksplisit (dengan `ROLLBACK` pada error) karena constraint trigger `trg_quiz_questions_consistency` dan `trg_question_options_consistency` bersifat `DEFERRABLE INITIALLY DEFERRED`.

---

## 3. Rincian Urutan Operasi & Lock Wait (Skenario Inti)

### A. `create_room` Idempotency & Payload Mismatch (Scenarios 1–2)

- `clientA` masuk `BEGIN` dan memanggil `create_room` (mengklaim `idempotency_key` di `public.room_creation_idempotency`).
- `clientB` mengirim `create_room` dengan key sama -> tertahan di indeks unik PK `room_creation_idempotency` (`wait_event = 'transactionid'`).
- Setelah `clientA` melakukan `COMMIT`, `clientB` bangun dan mengevaluasi `v_decision_now` serta `request_fingerprint`:
  - Payload ekuivalen (`{"b":2,"a":1}`): mengembalikan room yang sama (`idempotentHit = true`).
  - Payload berbeda (`max_players = 20` vs `10`): menolak dengan `22023 idempotency_key_payload_mismatch`, menyisakan tepat 1 room di DB.

### B. Perebutan Slot Terakhir `join_room_by_code` (Scenario 7)

- `player1` mengisi slot `1/2`. `clientA` (`player2`) membuka `BEGIN`, mengunci `rooms FOR UPDATE`, menyisipkan slot `2/2`.
- `clientB` (`player3`, nickname unik) memanggil `join_room_by_code` dan tertahan pada row lock `rooms FOR UPDATE`.
- Setelah `clientA` `COMMIT`, `clientB` menghitung `v_active_count = 2 >= max_players (2)` dan ditolak `P0001 room_full`. Query akhir memastikan `active_cnt = 2`.

### C. Konkurensi `assign_team` & `leave_room` vs `assign_team` (Scenarios 9 & 13)

- **Scenario 9**: Kedua koneksi sebagai `player1` memanggil `assign_team` (`purple` vs `blue`), dengan blok `try/catch` lokal pada `clientB` (`assignB`) yang melakukan `ROLLBACK` jika gagal lalu melempar ulang error asli (`throw err`). `clientB` lolos `FOR SHARE` lalu mengantre pada constraint `team_members_room_player_uk` sampai `clientA` `COMMIT`, lalu `DO UPDATE` menghasilkan tepat 1 baris `team_members`.
- **Scenario 13**:
  - Uji lintas room langsung ditolak `P0002 team_not_in_room`.
  - Race `leave_room` (`clientA`, `player1`) vs `assign_team` (`clientB`, `hostA`): `clientA` mengunci `rooms FOR SHARE` lalu `room_players FOR UPDATE`; `clientB` lolos `rooms FOR SHARE` lalu menunggu di `room_players FOR SHARE`. Saat `clientA` `COMMIT` (`left_at` terisi), `clientB` bangun via `EvalPlanQual` dan menolak dengan `42501 player_inactive_or_kicked` tanpa membuat orphan row di `team_members`.

### D. Interaksi Account Deletion vs `create_room` & `join_room_by_code` (Scenarios 14–16)

- **Arah 1 — Penghapusan akun menang lock lebih dulu (`14A`, `15A`, `16A`)**:
  - `clientA` menjalankan `anonymize_and_prepare_account_deletion` atau `DELETE FROM public.profiles` dalam `BEGIN`, memegang **`FOR UPDATE`** pada `public.profiles(id)`.
  - `clientB` memanggil `create_room` atau `join_room_by_code`, yang memulai langkah 1 (`fn_assert_active_profile`) dengan **`FOR KEY SHARE`** -> **terblokir** menunggu transaksi `clientA`.
  - Setelah `clientA` `COMMIT`, `EvalPlanQual` membaca `deletion_pending_at IS NOT NULL` (`42501 account_deletion_pending`) atau baris hilang (`P0002 profile_required`), dan `0` room / `0` idempotency claim / `0` `room_players` sempat dibuat.
- **Arah 2 — Operasi room menang lock lebih dulu (`14B`, `15B`, `16B`)**:
  - `clientB` membuka `BEGIN`, menjalankan `create_room` atau `join_room_by_code` (memegang **`profiles FOR KEY SHARE`**) dan belum `COMMIT`.
  - `clientA` menjalankan `anonymize_and_prepare_account_deletion` atau `DELETE FROM public.profiles` -> **terblokir** pada `profiles FOR UPDATE`.
  - `clientB` `COMMIT` -> `clientA` bangun tanpa deadlock `40P01`, lalu langsung menutup room yang baru lahir (`status = 'closed'`, `host_auth_id = NULL`) atau menyetel `auth_user_id = NULL, is_connected = false, connection_status = 'disconnected'` pada `room_players` baru, dan panggilan ulang berikutnya ditolak (`42501` / `P0002`).

---

## 4. Dependensi & Cara Menjalankan pada Database Disposable

1. **Prasyarat & Dependensi**:
   - Node.js `>= 20`.
   - Driver PostgreSQL `pg` (instal sementara pada runner staging tanpa memodifikasi `package.json`: `npm i --no-save pg`).
   - Database PostgreSQL 17+ **disposable / staging** yang sudah menerapkan Migration `01–09`, diakses lewat direct/session connection (`port 5432`) dengan hak akses `observer` ke `pg_stat_activity`, `pg_cancel_backend`, `pg_terminate_backend`, `auth.users`, dan cleanup di `finalizeHarnessRun`.
   - **Verifikasi Sertifikat TLS (CA Certificate)**: Harness mem-parse `STAGING_DATABASE_URL` lewat `new URL(...)`, menghapus parameter `sslmode` agar tidak menimpa opsi `ssl`, dan mewajibkan `ssl: { ca: ..., rejectUnauthorized: true }`. **Catatan implementasi**: saat ini [concurrent_room_and_team_harness.mjs#L1510](file:///c:/Users/Amir/Downloads/edugame%20Arena/supabase/tests/concurrent_room_and_team_harness.mjs#L1510) membaca berkas sertifikat CA Supabase root dari path lokal `C:/Users/Amir/Downloads/prod-ca-2021.crt`. Apabila dijalankan dari mesin atau runner CI yang berbeda, sediakan berkas CA root Supabase Staging sesuai lingkungan runner (jangan menonaktifkan `rejectUnauthorized: true`).
2. **Perintah Eksekusi (Staging / Disposable Postgres Saja)**:
   ```bash
   STAGING_DATABASE_URL="postgres://postgres.<project-ref>:<password>@<staging-host>:5432/postgres" \
     node supabase/tests/concurrent_room_and_team_harness.mjs
   ```

---

## 5. Verifikasi Cleanup & Keterbatasan Identifikasi Orphaned Users

- **Output Run & Log Cleanup**: `deleteSeededFixturesWithConfig()` saat ini tidak mencetak jumlah baris terhapus (`rowCount`) ke stdout, sehingga keberhasilan cleanup diverifikasi terpisah secara read-only melalui [concurrent_room_and_team_cleanup_verification.sql](file:///c:/Users/Amir/Downloads/edugame%20Arena/supabase/tests/concurrent_room_and_team_cleanup_verification.sql).
- **Hasil Verifikasi Staging**: Seluruh **11 kategori `EXACT_HARNESS_MATCH`** (`room_creation_idempotency`, `rooms`, `game_sessions`, `room_players`, `teams`, `team_members`, `quizzes`, `quiz_questions`, `question_options`, `profiles`, dan `auth.users` yang tertaut ke profil/idempotency harness) melaporkan **`remaining_count = 0`**.
- **Keterbatasan 2 Baris `auth.users (orphaned anon without profile)`**:
  - Query review pada Staging melaporkan **2** baris `auth.users` dengan `is_anonymous = true`, `email IS NULL`, dan tanpa pasangan `public.profiles`.
  - Meskipun Scenario 16 (`userHardDelA` & `userHardDelB`) menghapus `public.profiles` selama pengujian sebelum cleanup akhir `DELETE FROM auth.users`, fungsi `seedIsolatedUser()` tidak menyertakan penanda `runId` pada tabel `auth.users`.
  - Oleh karena itu, kedua akun orphan tersebut **belum dapat diidentifikasi secara pasti sebagai fixture harness** maupun dibedakan dari akun anonim lain tanpa profil. Keduanya **tidak dianggap milik harness** dan **tidak boleh dihapus secara otomatis** tanpa verifikasi manual lanjut menggunakan [orphaned_anonymous_users_inspection.sql](file:///c:/Users/Amir/Downloads/edugame%20Arena/supabase/tests/orphaned_anonymous_users_inspection.sql) (yang hanya membaca kolom non-sensitif tanpa token/password).
