# EduGame Arena — Sprint 3B.2C-3: Realtime Authorization Design

> **Status**: DESIGN DRAFT (**Tahap Desain Saja — Strict Documentation Only**)
> **Target**: Supabase Realtime Private Channels (Broadcast & Presence) — **EduGame Arena Stagging**
> **Baseline Database**: Migration `01–10` telah diterapkan dan diverifikasi di **EduGame Arena Stagging** (`PostgreSQL 17.12`); `supabase/migrations/20261127211010_rls_policies.sql` (Migration `10`) dan `supabase/tests/rls_policy_verification.sql` telah berhasil dijalankan dan terverifikasi. **Migration `11` belum dibuat** (database Main/Production belum disentuh).
>
> **Batas Implementasi Wajib (Implementation Boundary):**
>
> - Dokumen ini adalah rancangan arsitektur & keamanan **tahap desain** untuk Migration `11` dan integrasi Edge Function mendatang.
> - **Belum boleh** membuat atau menjalankan Migration `11`.
> - **Belum boleh** mengubah privilege tabel `realtime.messages`, mengubah fungsi internal bawaan Supabase (`realtime.topic()`, dll.), maupun menghapus/mengganti policy bawaan Supabase yang bukan milik proyek ini.
> - **Belum boleh** mengaktifkan publikasi `supabase_realtime` untuk seluruh tabel (`FOR ALL TABLES`).
> - **Belum boleh** mengubah Migration `01–10`, kode aplikasi runtime, Edge Functions, maupun konfigurasi Supabase lewat SQL atau Dashboard tambahan.

---

## 1. Tujuan Keamanan Realtime

Membangun kanal komunikasi multiplayer latensi rendah antara Guru (Host) dan Murid (Player) di atas **Supabase Realtime Private Channels** tanpa mengorbankan isolasi tenant, integritas state permainan, maupun kerahasiaan kunci jawaban:

1. **Isolasi Host:** Guru (`auth.uid()`) hanya dapat mendengar (`SELECT` / subscribe) dan berpartisipasi pada Presence untuk room aktif miliknya sendiri (`rooms.host_auth_id = auth.uid()`).
2. **Isolasi Peserta Aktif:** Murid (`auth.uid()`) hanya dapat mengakses channel room tempat ia memiliki baris keanggotaan aktif pada `public.room_players` (`connection_status <> 'kicked'` dan `left_at IS NULL`).
3. **Pencabutan Akses `left` / `kicked`:** Pemain yang sudah keluar (`leave_room`) atau ditendang (`kick_room_player`) kehilangan hak akses `realtime.messages` untuk resubscribe/reconnect maupun Presence.
4. **`room_code` Bukan Bukti Otorisasi:** Mengetahui 6 karakter `room_code` tidak pernah memberikan izin subscribe channel `room:<ROOM_CODE>`; akses hanya terbuka setelah diterima secara transaksional melalui `join_room_by_code` RPC (Edge Function -> `service_role`).
5. **Nol Kebocoran Data Sensitif:** `correct_answer`, `is_correct` individu sebelum review, jawaban yang dipilih murid (`submitted_answer`), `auth_user_id`, dan metadata internal (`deletion_pending_at`, `legacy_guest_teacher_id`) dilarang keras mengalir melalui Broadcast maupun Presence.
6. **Broadcast Authoritative Server-Only:** Klien browser **tidak pernah** diizinkan mengirim Broadcast event siklus permainan (`extension = 'broadcast'`); seluruh Broadcast authoritative dikirim dari server tervalidasi (`service_role` Edge Function).

---

## 2. Channel Architecture & Event Payload Contracts

### 2.1 Topology & Mode Channel

- **Format Topik:** `room:<ROOM_CODE>` (dibangun konsisten dengan [`buildRoomChannelTopic()`](file:///c:/Users/Amir/Downloads/edugame%20Arena/src/services/realtime/index.ts#L21-L23))
  - `<ROOM_CODE>` wajib 6 karakter uppercase dari alfabet `ABCDEFGHJKLMNPQRSTUVWXYZ23456789` (sesuai `CHECK (room_code ~ '^[ABCDEFGHJKLMNPQRSTUVWXYZ23456789]{6}$')` di [Migration 03](file:///c:/Users/Amir/Downloads/edugame%20Arena/supabase/migrations/20261127211003_rooms_and_teams.sql#L25)).
- **Konfigurasi Subscribe Klien:**
  ```ts
  supabase.channel(`room:${roomCode}`, {
    config: {
      private: true,
      presence: { key: roomPlayerIdOrHostKey },
    },
  });
  ```
  - Parameter `private: true` memaksa Supabase Realtime mengevaluasi RLS `realtime.messages` menggunakan JWT `authenticated` pemanggil sebelum mengizinkan subscribe Broadcast/Presence.

### 2.2 Kontrak Broadcast Events Final (8 Event Kanonik `domain:action`, Server-Emitted Only)

Seluruh event Broadcast hanya boleh dikirim oleh **Edge Functions** (`service_role`), bukan browser klien. Kontrak di bawah selaras langsung dengan union `RoomBroadcastEvent` pada [`src/services/realtime/index.ts`](file:///c:/Users/Amir/Downloads/edugame%20Arena/src/services/realtime/index.ts) (`question:closed` dihapus dan `session:completed` disertakan penuh; seluruh mekanisme Edge Function dan Broadcast di bawah masih berstatus **PLANNED / NOT YET IMPLEMENTED**):

| Event Kanonik (`domain:action`) | Sumber Emisi (`service_role`)                                                                                 | Payload Wajib & Opsional (Seluruhnya Wajib Memiliki `type` & `emittedAt: string`)                                                                                                                                                                                                                                                                                                                                               | Data yang **Dilarang** dalam Payload                                                                                             |
| ------------------------------- | ------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| `player:roster_updated`         | Edge Function (`join_room_by_code`, `kick_room_player`, serta wrapper terencana `leave_room` & `assign_team`) | **Wajib:** `type`, `roomId`, `action` (`'joined' \| 'reconnected' \| 'rejoined' \| 'left' \| 'kicked' \| 'team_assigned'`), `roomPlayerId`, `emittedAt`<br>**Opsional:** `nickname?`, `avatarEmoji?`, `connectionStatus?` (`PlayerConnectionStatus`), `teamId?: string \| null`, `joinKind?` (`'fresh' \| 'reconnect' \| 'rejoin'`), `requiresRosterResync?` _(untuk V1, `activePlayerCount` dihilangkan dari payload kanonik)_ | `auth_user_id`, `auth.uid()`, `email`, `legacy_guest_teacher_id`, `deletion_pending_at`                                          |
| `room:status_changed`           | Edge Function (`start_game_session`, `close_room`, host lobby lock toggle)                                    | **Wajib:** `type`, `roomId`, `roomStatus` (`RoomStatus`), `emittedAt`<br>**Opsional:** `phase?` (`EnginePhase`), `sessionId?`, `isLocked?`, `totalQuestions?`                                                                                                                                                                                                                                                                   | `host_auth_id`, `quiz_questions.correct_answer`                                                                                  |
| `question:started`              | Edge Function (`advance_question`)                                                                            | **Wajib:** `type`, `sessionId`, `sessionQuestionId`, `questionIndex`, `totalQuestions`, `questionType` (`QuestionType`), `prompt`, `publicOptions` (`{ id, label, optionMetadata?: PublicOptionMetadata }`), `points`, `timeLimitSeconds`, `startedAt`, `closesAt`, `emittedAt`<br>**Opsional:** `mediaUrl?: string \| null`                                                                                                    | `correct_answer`, `correctAnswer`, `is_correct`, `isCorrect`, `explanation`, raw `option_metadata` (V1 hanya `{}` / dihilangkan) |
| `answer:progress`               | Edge Function (`submit_answer`)                                                                               | **Wajib:** `type`, `sessionId`, `sessionQuestionId`, `answeredCount`, `activePlayerCount`, `emittedAt`                                                                                                                                                                                                                                                                                                                          | `submitted_answer`, pilihan per murid, `is_correct`, poin individu                                                               |
| `question:reviewed`             | Edge Function (`reveal_question_review`)                                                                      | **Wajib:** `type`, `sessionId`, `sessionQuestionId`, `phase: 'question_review'`, `questionType` (`QuestionType`), `correctAnswer: unknown` _(validasi runtime per `questionType` wajib di Edge Function sebelum Broadcast — **belum diimplementasikan**)_, `explanation: string \| null`, `optionDistribution` (`{ optionId, count }`), `emittedAt` _— dikirim hanya setelah DB commit `phase = 'question_review'`_             | `submitted_answer` / `is_correct` individu murid lain, `auth_user_id`                                                            |
| `leaderboard:updated`           | Edge Function (`reveal_question_review`, `show_leaderboard`)                                                  | **Wajib:** `type`, `sessionId`, `phase` (`'question_review' \| 'leaderboard'`), `individualStandings` (`rank`, `roomPlayerId`, `nickname`, `avatarEmoji`, `totalScore`, `teamId?`, `teamColor?`), `teamStandings` (`teamId`, `teamName`, `color`, `totalScore`, `memberCount`, `averageScore`), `emittedAt`                                                                                                                     | `auth_user_id`, `submitted_answer`                                                                                               |
| `session:completed`             | Edge Function (`complete_game_session`)                                                                       | **Wajib:** `type`, `roomId`, `sessionId`, `competitionMode` (`CompetitionMode`), `phase: 'finished'`, `endedAt`, `emittedAt`                                                                                                                                                                                                                                                                                                    | `auth_user_id`, detail jawaban mentah                                                                                            |
| `room:rematch_started`          | Edge Function (`prepare_rematch_lobby` / direct rematch `start_game_session`)                                 | **Wajib:** `type`, `roomId`, `previousRoomCode`, `newRoomCode`, `roomStatus` (`'waiting' \| 'starting'`), `emittedAt`<br>**Opsional:** `phase?: 'countdown'`, `sessionId?` _(dikirim pada `room:<OLD_CODE>` agar klien bermigrasi ke `room:<NEW_CODE>`)_                                                                                                                                                                        | `auth_user_id`, kunci jawaban                                                                                                    |

#### Kebijakan Konsistensi State, Retry Recovery, & Event Ordering

- **PostgreSQL sebagai Source of Truth vs Broadcast sebagai Notification Transport:** Realtime Broadcast digunakan sebagai jalur notifikasi/invalidasi latensi rendah (`notification/invalidation transport`), **bukan** sumber kebenaran status akhir. Klien wajib melakukan **reconciliation** dengan mengambil ulang snapshot roster (`room_players`, `teams`, `team_members`) atau state room/sesi dari PostgreSQL saat mount, reconnect, atau mendeteksi inkonsistensi dengan Presence.
- **Tidak Mengandalkan `activePlayerCount` Pasca-Commit pada `player:roster_updated`:** Untuk V1, `activePlayerCount` dihilangkan dari payload kanonik `player:roster_updated` agar hitungan hasil query terpisah pasca-commit tidak memicu UI drift saat mutasi bersamaan.
- **Pemulihan Retry Idempoten (`alreadyLeft: true` / `alreadyKicked: true`):** Jika mutasi DB (`leave_room` atau `kick_room_player`) berhasil lalu pengiriman HTTP Broadcast pertama gagal, panggilan retry yang mengembalikan `alreadyLeft: true` (atau `alreadyKicked: true`) pada room yang masih aktif **tidak boleh membungkam pemulihan Broadcast** — Edge Function tetap memancarkan `player:roster_updated` (dengan `requiresRosterResync: true` bila perlu) agar klien lain pulih dan melakukan resync roster dari PostgreSQL.
- **Observability `emittedAt` Tanpa Klaim Strict Ordering:** Field `emittedAt: string` digunakan untuk _observability_ dan logging, **bukan** jaminan urutan transaksi lintas worker. Desain ini **tidak** menambahkan `roomVersion` atau sequence number buatan karena tabel `rooms`/`game_sessions` Migration `01–10` tidak memiliki kolom sequence; klien memakai guard fase/indeks monotonik dan PostgreSQL reconciliation bila event tiba di luar urutan.
- **Keamanan `optionMetadata` & `question:reviewed`:** Untuk V1 (`multiple_choice`, `true_false`), `question:started` tidak meneruskan `option_metadata` mentah (`optionMetadata?: PublicOptionMetadata` hanya `{}` atau dihilangkan; jangan mengarang allowlist untuk mode game yang belum dikembangkan). Pada `question:reviewed`, `correctAnswer` sementara bertipe `unknown`, dan Edge Function **wajib** menjalankan validasi runtime per `questionType` sebelum Broadcast (**belum diimplementasikan**).

### 2.3 Kontrak Presence (`PresenceMemberState`)

Presence pada `room:<ROOM_CODE>` hanya boleh membawa metadata tampilan lobby/status koneksi yang aman (selaras dengan [`PresenceMemberState`](file:///c:/Users/Amir/Downloads/edugame%20Arena/src/services/realtime/index.ts)):

```ts
interface PresenceMemberState {
  playerId: string; // public.room_players.id untuk pemain; identifier aman (mis. 'host') untuk guru
  nickname: string; // display_name host atau room_players.nickname
  teamId?: string;
  role: 'host' | 'player';
  connectionStatus: Extract<PlayerConnectionStatus, 'active' | 'reconnecting'>;
  onlineAt: string; // ISO-8601 timestamp
}
```

- **Aturan Ketat Presence:**
  - **Dilarang keras** mengirim `auth.uid()`, `rooms.host_auth_id`, `room_players.auth_user_id`, `legacy_guest_teacher_id`, `deletion_pending_at`, `email`, atau status jawaban soal dalam payload `channel.track(...)`.
  - Untuk `player`, `playerId` **wajib** menggunakan `public.room_players.id`.
  - Untuk `host`, `playerId` **wajib** menggunakan identifier aman non-auth seperti literal `'host'` (bukan `auth.uid()` atau `host_auth_id`).
  - `connectionStatus` bertipe `Extract<PlayerConnectionStatus, 'active' | 'reconnecting'>` yang diturunkan dari enum database `public.player_connection_status` (`active | reconnecting | disconnected | kicked`).
  - Status `role` di Presence hanya dipakai sebagai metadata UI, **tidak pernah** dipakai untuk keputusan otorisasi di backend atau RLS.

### 2.4 Batas `postgres_changes` / Publikasi Tabel

- **Dilarang keras** mengaktifkan publikasi `FOR ALL TABLES` pada `supabase_realtime`.
- Jika `postgres_changes` dipakai secara terbatas di masa depan (mis. rekonsiliasi state), hanya boleh terbatas pada tabel non-kunci (`rooms`, `room_players`, `teams`, `team_members`, `game_sessions`) dan tetap tunduk pada RLS Migration `10` (termasuk column-level `SELECT` pada `room_players`).
- **Tidak pernah** mempublikasikan `quizzes`, `quiz_questions`, `question_options`, `session_question_keys`, atau `room_creation_idempotency` ke `supabase_realtime`.

---

## 3. Authorization Rules (Aturan Otorisasi per Aktor)

| Aktor / Status                                      | Syarat Identitas & DB                                                                                                                                                                               | `SELECT` `realtime.messages` (Listen Broadcast & Presence) | `INSERT` `extension = 'broadcast'`                          | `INSERT` `extension = 'presence'` (Track Status) | Keterangan Keamanan                                         |
| --------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------- | ----------------------------------------------------------- | ------------------------------------------------ | ----------------------------------------------------------- |
| **Guru (Host Room A)**                              | Authenticated JWT (`auth.uid() IS NOT NULL`), `profiles.deletion_pending_at IS NULL`, `rooms.host_auth_id = auth.uid()` untuk `room_code` aktif                                                     | **ALLOW** pada `room:<CODE_A>` saja                        | **DENY** (kirim aksi via Edge Function -> server broadcast) | **ALLOW** pada `room:<CODE_A>` saja              | Guru B ditolak pada `room:<CODE_A>` (`0` match)             |
| **Murid Aktif (Room A)**                            | Authenticated JWT (`auth.uid() IS NOT NULL`), `profiles.deletion_pending_at IS NULL`, row `room_players` cocok `(room_id, auth.uid())` dengan `connection_status <> 'kicked'` dan `left_at IS NULL` | **ALLOW** pada `room:<CODE_A>` saja                        | **DENY** (submit jawaban & aksi lewat RPC/Edge Function)    | **ALLOW** pada `room:<CODE_A>` saja              | Tidak dapat mengakses `room:<CODE_B>` walaupun tahu kodenya |
| **Murid `left` (`left_at IS NOT NULL`)**            | Masih punya baris historis di `room_players`, tetapi `left_at IS NOT NULL`                                                                                                                          | **DENY**                                                   | **DENY**                                                    | **DENY**                                         | Harus rejoin resmi via `join_room_by_code` (jika `waiting`) |
| **Murid `kicked` (`connection_status = 'kicked'`)** | Baris `room_players` bertanda `'kicked'`                                                                                                                                                            | **DENY**                                                   | **DENY**                                                    | **DENY**                                         | `join_room_by_code` juga memblokir `42501`                  |
| **Authenticated Outsider (tahu `room_code`)**       | Punya JWT `authenticated`, tetapi bukan `host_auth_id` dan tidak punya row aktif di `room_players`                                                                                                  | **DENY**                                                   | **DENY**                                                    | **DENY**                                         | `room_code` bukan kredensial                                |
| **Anonymous Unauthenticated (`anon` / no JWT)**     | `auth.uid() IS NULL` / role `anon`                                                                                                                                                                  | **DENY**                                                   | **DENY**                                                    | **DENY**                                         | Wajib anonymous auth JWT (`signInAnonymously()`)            |
| **Channel Lama Pasca-Rematch (`room:<OLD_CODE>`)**  | Room sudah mengganti `rooms.room_code` ke `<NEW_CODE>` (atau status `completed`/`closed`)                                                                                                           | **DENY** subscribe baru ke `room:<OLD_CODE>`               | **DENY**                                                    | **DENY**                                         | Lihat Analisis Rematch & Code-Reuse pada Bagian 3.1         |

### 3.1 Analisis Kritis: Status Room (`completed` / `closed`), Rematch Migration, dan Code Reuse

1. **Mengapa `rooms.status NOT IN ('completed', 'closed')` krusial:**
   - Pada [Migration 03](file:///c:/Users/Amir/Downloads/edugame%20Arena/supabase/migrations/20261127211003_rooms_and_teams.sql#L34-L36), indeks unik parsial adalah:
     ```sql
     CREATE UNIQUE INDEX rooms_active_code_uidx
       ON public.rooms (room_code)
       WHERE status NOT IN ('completed', 'closed');
     ```
   - Karena `completed` dan `closed` melepas `room_code` agar bisa dipakai room baru, memeriksa `r.room_code = v_room_code` **tanpa** memfilter `r.status NOT IN ('completed', 'closed')` membuka risiko **hijack kode lama**: peserta dari _Room 1 yang sudah `completed`/`closed`_ bisa lolos otorisasi untuk kode yang sama apabila kode tersebut dipakai oleh _Room 2 yang aktif_.
   - Dengan mewajibkan `r.status NOT IN ('completed', 'closed')`, lookup `public.rooms` bersifat **1-to-1 deterministik (`0` atau `1` baris)** dan menutup total hijack kode daur ulang.
2. **Konsekuensi pada Rematch (`room:rematch_started`):**
   - Klien yang sudah tersambung ke `room:<OLD_CODE>` sebelum game selesai tetap menerima `room:rematch_started` (dikirim server via `service_role` ke `room:<OLD_CODE>` sesaat saat transisi rematch), lalu klien langsung `unsubscribe` dari `room:<OLD_CODE>` dan `subscribe` ke `room:<NEW_CODE>`.
   - Setelah `prepare_rematch_lobby` / `start_game_session` memperbarui `rooms.room_code = <NEW_CODE>` dan `status = 'waiting' | 'starting'`, tidak ada baris aktif yang memegang `<OLD_CODE>`, sehingga percobaan subscribe baru ke `room:<OLD_CODE>` (oleh siapa pun, termasuk peserta/host lama atau pihak ketiga) otomatis ditolak (`false`).
   - Jika peserta melakukan reload halaman setelah game selesai (`completed`) atau setelah rematch dimulai, recovery UI mengambil state/hasil langsung dari PostgreSQL (`get_session_leaderboard`, `rooms`, `game_sessions`) menggunakan RLS Migration `10` dan jika `room_code` sudah berganti ke `<NEW_CODE>` (`status = 'waiting'`), klien langsung subscribe ke `room:<NEW_CODE>`.
3. **Catatan Pencabutan Sesi WebSocket Berjalan (`kick` / `leave`):**
   - Pada Supabase Realtime, evaluasi RLS `SELECT` umumnya berlangsung saat proses otorisasi join channel (`subscribe`) / pemrosesan pesan; jika pemain sudah memegang WebSocket aktif lalu ditendang (`kick_room_player`), Edge Function & klien harus memberlakukan _defense-in-depth_ (host/server mengeluarkan event kick atau status perubahan, klien memaksa `channel.unsubscribe()`, tidak ada data sensitif di Broadcast, dan setiap reconnect/resubscribe berikutnya ditolak oleh RLS). Perilaku Realtime Staging terkait eviksi socket aktif saat token refresh/kick wajib diverifikasi pada uji Staging Section 7.

---

## 4. Helper Function Design (`private.rls_can_access_room_topic`)

Helper ditempatkan pada schema non-exposed `private` (konsisten dengan arsitektur `private.rls_*` pada Migration `10`).

### 4.1 Spesifikasi & Blueprint SQL (Design Draft Only — Belum Dibuat Sebagai Migration)

```sql
CREATE OR REPLACE FUNCTION private.rls_can_access_room_topic(topic_name text)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT auth.uid() IS NOT NULL
     AND topic_name IS NOT NULL
     -- Strict format: must match buildRoomChannelTopic() and rooms_room_code_format_chk exactly
     AND topic_name ~ '^room:[ABCDEFGHJKLMNPQRSTUVWXYZ23456789]{6}$'
     -- Reject accounts frozen for pending deletion
     AND EXISTS (
       SELECT 1
         FROM public.profiles p
        WHERE p.id = auth.uid()
          AND p.deletion_pending_at IS NULL
     )
     AND EXISTS (
       SELECT 1
         FROM public.rooms r
        WHERE r.room_code = pg_catalog.substring(topic_name FROM 6 FOR 6)
          AND r.status NOT IN (
            'completed'::public.room_status,
            'closed'::public.room_status
          )
          AND (
            r.host_auth_id = auth.uid()
            OR EXISTS (
              SELECT 1
                FROM public.room_players rp
               WHERE rp.room_id = r.id
                 AND rp.auth_user_id = auth.uid()
                 AND rp.connection_status <> 'kicked'::public.player_connection_status
                 AND rp.left_at IS NULL
            )
          )
     );
$$;

REVOKE ALL ON FUNCTION private.rls_can_access_room_topic(text)
  FROM PUBLIC, anon, authenticated, service_role;

GRANT EXECUTE ON FUNCTION private.rls_can_access_room_topic(text)
  TO authenticated;
```

### 4.2 Verifikasi Poin Tanggung Jawab Helper

| Kriteria Desain                         | Cara Pemenuhan                                                                                                                                                                                                                                      |
| --------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Validasi `auth.uid()`                   | `auth.uid() IS NOT NULL` + cek `public.profiles` `deletion_pending_at IS NULL`; tidak menerima user ID dari parameter.                                                                                                                              |
| Validasi format `topic_name`            | Regex ketat `^room:[ABCDEFGHJKLMNPQRSTUVWXYZ23456789]{6}$` (menolak prefix lain, lowercase tidak kanonik, suffix tambahan, karakter ambigu `0/1/I/O`, atau panjang bukan 6).                                                                        |
| Resolusi `room` dari `room_code`        | `pg_catalog.substring(topic_name FROM 6 FOR 6)` dicocokkan pada `public.rooms` aktif (`status NOT IN ('completed', 'closed')` sesuai `rooms_active_code_uidx`).                                                                                     |
| Host atau peserta aktif                 | `r.host_auth_id = auth.uid()` ATAU `room_players` dengan `auth_user_id = auth.uid()`.                                                                                                                                                               |
| Penolakan `left` / `kicked`             | `rp.connection_status <> 'kicked'::public.player_connection_status AND rp.left_at IS NULL`.                                                                                                                                                         |
| `room_code` bukan kredensial            | Mengetahui `room:<ROOM_CODE>` saja gagal jika `auth.uid()` tidak cocok `host_auth_id` atau `room_players` aktif.                                                                                                                                    |
| Keamanan `SECURITY DEFINER` & privilege | `SET search_path = ''`, seluruh referensi schema-qualified (`auth.*`, `pg_catalog.*`, `public.*`), `REVOKE ALL` dari `PUBLIC`/`anon`/`service_role`, `GRANT EXECUTE` hanya ke `authenticated`. Schema `private` tidak masuk `db_schemas` PostgREST. |

---

## 5. Hasil Pemeriksaan Staging, Status `extension`, & RLS Policy `realtime.messages`

> [!IMPORTANT]
> **Migration `11` tetap DIBLOKIR.** Jangan membuat atau menjalankan Migration `11` sebelum nilai kolom `extension` dibuktikan melalui koneksi WebSocket/Realtime Staging nyata, mekanisme Presence `INSERT` (`channel.track()`) terverifikasi, dan Server Broadcast HTTP (`service_role`) berhasil diuji tanpa mengizinkan Broadcast dari klien `authenticated`.

### 5.1 Hasil Pemeriksaan Aktual Konfigurasi Realtime Staging

Hasil observasi aktual pada environment **EduGame Arena Stagging** (`PostgreSQL 17.12`, pasca-Migration `01–10`):

- **Realtime service:** `Enabled`.
- **Allow public access to channels:** `Disabled` _(catatan: pengaturan `Allow public access to channels = Disabled` merupakan **perubahan konfigurasi Dashboard yang sudah dilakukan**, bukan perubahan SQL)_.
- **Status RLS `realtime.messages`:** `RLS enabled`, `FORCE RLS disabled`.
- **Table owner `realtime.messages`:** `supabase_realtime_admin`.
- **Fungsi `realtime.topic()`:** Tersedia di schema `realtime` dan mengembalikan tipe `text`.
- **Policy eksisting pada `realtime.messages`:** Belum ditemukan policy pada `realtime.messages` (`0` policy pada `pg_policies`).
- **Publication `supabase_realtime`:** Belum memiliki tabel (`0` tabel terdaftar).
- **Integritas objek bawaan:** Tidak ada perubahan pada table owner, privilege, fungsi internal bawaan Supabase, maupun publication bawaan Supabase.

### 5.2 Status Inspeksi Kolom `extension` (Belum Terbukti Runtime)

Walaupun rancangan awal merujuk nilai konseptual `'broadcast'` dan `'presence'`, **status nilai `extension` belum dapat dianggap terverifikasi** hanya berdasarkan dokumentasi maupun struktur kolom tabel:

- Query `SELECT extension, COUNT(*)` pada `realtime.messages` di Staging menghasilkan **tabel kosong** (`0` baris), sehingga nilai runtime aktual untuk traffic Broadcast maupun Presence belum pernah teramati.
- **Nilai kolom `extension` belum dibuktikan melalui koneksi Realtime nyata.**
- Nilai pasti `extension` untuk Presence dan Broadcast **wajib diverifikasi pada pengujian integrasi WebSocket/Realtime Staging nyata** sebelum Migration `11` ditulis atau dikunci.

### 5.3 Rancangan Policy Target (`Migration 11` — Diblokir Sampai Prasyarat Terbukti Nyata)

Seluruh policy bersifat **aditif** dengan penamaan unik milik proyek (`edugame_realtime_*` / tidak mengubah objek atau privilege bawaan):

1. **`SELECT` Policy — Mendengar Broadcast & Presence untuk Host / Peserta Aktif**

   ```sql
   -- Draft Blueprint Only (extension values remain UNVERIFIED against live Realtime traffic)
   CREATE POLICY edugame_realtime_select_room_member
     ON realtime.messages
     FOR SELECT
     TO authenticated
     USING (
       extension IN ('broadcast', 'presence')
       AND private.rls_can_access_room_topic(realtime.topic())
     );
   ```
   - Membatasi `SELECT` hanya kepada `authenticated`, hanya untuk `extension` yang tervalidasi pada pengujian Staging nyata (`'broadcast'`, `'presence'` — tentatif sampai terverifikasi), dan hanya jika `private.rls_can_access_room_topic(realtime.topic())` bernilai `true`.
   - `anon` tanpa JWT otomatis tertolak (`auth.uid() IS NULL` / tidak termasuk `TO authenticated`).

2. **`INSERT` Policy — Tolak Broadcast Klien, Izinkan Presence Terotorisasi Saja**

   ```sql
   -- Draft Blueprint Only (Status: NOT VERIFIED — do NOT deploy before Staging WebSocket verification)
   CREATE POLICY edugame_realtime_insert_room_presence_only
     ON realtime.messages
     FOR INSERT
     TO authenticated
     WITH CHECK (
       extension = 'presence'
       AND private.rls_can_access_room_topic(realtime.topic())
     );
   ```
   - **Mengapa tidak ada `INSERT` untuk `extension = 'broadcast'`?**
     - Dengan tidak adanya policy `INSERT` untuk Broadcast bagi `authenticated` (dan RLS aktif pada `realtime.messages`), klien browser **tidak dapat mengirim Broadcast event apa pun** (`question:started`, `question:reviewed`, `leaderboard:updated`, `room:status_changed`, `session:completed`, `room:rematch_started`, dll.) secara langsung ke channel private.
   - **Mengapa `INSERT` dirancang khusus `presence` (`NOT VERIFIED`)?**
     - Ditujukan agar `channel.track(presenceState)` dari host dan murid aktif yang lolos `rls_can_access_room_topic(realtime.topic())` dapat bekerja di Private Channel tanpa membuka Broadcast klien; namun keberfungsiannya **belum terbukti** dan wajib diuji langsung terhadap Realtime Staging (lihat Bagian 6.2).

3. **`UPDATE` & `DELETE` Policies:**
   - **ZERO policy `UPDATE` maupun `DELETE`** untuk klien (`anon` / `authenticated`) pada `realtime.messages`.

---

## 6. Mekanisme Pengiriman Server, Arsitektur Edge Function, & Status Verifikasi (`NOT VERIFIED`)

### 6.1 Jalur Pengiriman Broadcast Authoritative & Wrapper `leave_room` / `assign_team` _(Planned / Not Yet Implemented)_

Sesuai keputusan arsitektur **Sprint 3B.2C-3D & 3B.2C-3E**, seluruh aksi mutasi yang memancarkan Broadcast — termasuk wrapper untuk `leave_room` dan `assign_team` — diarahkan melalui jalur terotorisasi berikut _(catatan: `supabase/functions/` belum dibuat dan belum diimplementasikan)_:

```text
Client JWT -> Edge Function -> auth.getUser() -> verified actor ID -> restricted service-role RPC -> database mutation -> server-side Broadcast
```

1. **Verifikasi Identitas di Edge Function:** Klien memanggil Edge Function dengan header `Authorization: Bearer <user_jwt>` (tanpa secret di frontend). Edge Function memverifikasi JWT secara independen melalui `supabaseUserClient.auth.getUser()` untuk memperoleh `user.id` terverifikasi (**tidak pernah** mempercayai `actorId` dari request body).
2. **Eksekusi RPC `service_role` & Rencana Pencabutan Direct RPC `authenticated`:**
   - **Baseline Aktual (Migration `09`):** Saat ini `public.leave_room(uuid)` dan `public.assign_team(uuid, uuid, uuid)` hanya memberi `GRANT EXECUTE ... TO authenticated` (memakai `auth.uid()` internal) dan mencabut `service_role`.
   - **Kendala Teknis PostgreSQL:** Jika `EXECUTE` dicabut dari `authenticated` untuk menutup akses PostgREST langsung, panggilan Edge Function yang menggunakan client JWT `authenticated` juga akan gagal `42501` (karena PostgREST mengeksekusi keduanya sebagai role `authenticated`).
   - **Solusi Terencana (Migration Terpisah Pasca-Migration `11`):**
     - **Migration `01–10` tidak diubah** dan **Migration `11` tetap khusus untuk RLS `realtime.messages`**.
     - Pada **migration terpisah** setelah implementasi wrapper Edge Function _(planned / not yet created)_: siapkan RPC khusus `service_role` yang menerima `p_actor_auth_id` tervalidasi (selaras pola `create_room`, `join_room_by_code`, `kick_room_player` pada Migration `09`), lalu cabut `GRANT EXECUTE` dari `authenticated` pada `leave_room(uuid)` dan `assign_team(uuid, uuid, uuid)` sambil menjaga fungsi lain (`heartbeat_room_player`, `upsert_my_profile`, `save_quiz`, dll.) tetap utuh.
3. **Konstruksi Payload & Pemulihan Broadcast:**
   - Payload Broadcast dibangun dari hasil RPC atau pembacaan database tervalidasi setelah transaksi sukses — bukan dari klaim request body klien.
   - Jika Broadcast gagal setelah commit DB, bounded HTTP retry tidak menjamin delivery; pada retry idempoten (`alreadyLeft: true` / `alreadyKicked: true` di room aktif), Edge Function tetap memancarkan `player:roster_updated` (`requiresRosterResync: true`), sementara klien melakukan resync roster dari PostgreSQL.

### 6.2 Status Verifikasi Server Broadcast dan Presence (`NOT VERIFIED`)

Kedua mekanisme inti berikut berstatus **`NOT VERIFIED`** dan **tidak boleh dianggap `PASS`** sebelum dibuktikan oleh pengujian WebSocket / HTTP Realtime nyata pada EduGame Arena Stagging:

| #   | Mekanisme yang Harus Dibuktikan                                                                                                                                     | Status Saat Ini  | Uji Nyata yang Wajib Dilakukan Sebelum Migration 11                                                                                                                                                                                                                                                              |
| --- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | `channel.track()` bekerja penuh menggunakan policy `INSERT` Presence yang dirancang (`extension = 'presence'`)                                                      | **NOT VERIFIED** | Uji WebSocket nyata di Staging memakai JWT `authenticated` Host A & Player A (lulus `rls_can_access_room_topic`), catat nilai aktual `extension`, dan pastikan `channel.track()` + `presenceState()` sukses sementara Player `left`/`kicked`/Outsider gagal.                                                     |
| 2   | Edge Function dengan `service_role` dapat mengirim Broadcast via HTTP API ke Private Channel ketika client `authenticated` tidak memiliki policy `INSERT` Broadcast | **NOT VERIFIED** | Uji di Staging dengan `SUPABASE_SERVICE_ROLE_KEY` mengirim Broadcast (`httpSend` / `/realtime/v1/api/broadcast`) ke `room:<CODE_A>` (`private: true`) dan diterima subscriber `authenticated` sah, **sekaligus** membuktikan pengiriman `channel.send({ type: 'broadcast', ... })` oleh `authenticated` ditolak. |

Selain itu, karena owner `realtime.messages` di Staging adalah `supabase_realtime_admin`, mekanisme kepemilikan / privilege saat eksekusi `CREATE POLICY` di Staging serta dampak terhadap `supabase_realtime_admin` / `service_role` harus diverifikasi secara eksplisit pada tahap pre-flight Migration `11` tanpa mengubah owner, privilege, fungsi internal, maupun publication bawaan Supabase.

---

## 7. Matriks Pemenuhan Batasan Keamanan (Security Constraints)

| Batasan Keamanan                                                         | Mekanisme Penegakan                                                                                                                                                                                                                                                                                  | Status dalam Desain |
| ------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------- |
| Tidak mempercayai `room_code` sebagai autentikasi                        | `rls_can_access_room_topic` wajib mencocokkan `auth.uid()` terhadap `rooms.host_auth_id` atau active `room_players`; outsider yang tahu kode tetap ditolak.                                                                                                                                          | Dipenuhi            |
| Tidak menerima `actorId` dari request body                               | Edge Function wajib mengambil identitas dari `auth.getUser()` JWT; RPC klien/server memakai `auth.uid()` atau `p_actor_auth_id` terverifikasi JWT.                                                                                                                                                   | Dipenuhi            |
| Tidak mengirim `correct_answer` atau raw `optionMetadata` sebelum review | `question:started` hanya mengirim `publicOptions` (`is_correct` dibuang, V1 `optionMetadata` `{}` / dihilangkan); kunci hanya di `session_question_keys` (0 grant klien); `question:reviewed` baru dikirim setelah `phase = 'question_review'` dengan validasi runtime terencana per `questionType`. | Dipenuhi            |
| Tidak mengirim `auth_user_id` via Presence                               | `PresenceMemberState` memakai `room_players.id` untuk pemain dan `'host'` (non-auth ID) untuk guru, dilengkapi `connectionStatus`.                                                                                                                                                                   | Dipenuhi            |
| Tidak mengirim data sensitif dalam payload                               | `answer:progress` hanya mengirim agregat (`answeredCount`, `activePlayerCount`), tanpa pilihan individu atau `is_correct` murid; `player:roster_updated` tanpa `auth_user_id` dan tanpa `activePlayerCount` V1 pasca-commit.                                                                         | Dipenuhi            |
| Tidak mengubah fungsi internal bawaan Supabase                           | `realtime.topic()` dan fungsi schema `realtime.*` hanya dibaca/dipanggil, tidak di-`CREATE OR REPLACE` atau diubah.                                                                                                                                                                                  | Dipenuhi            |
| Tidak menghapus/mengganti policy bawaan Supabase                         | Hanya menggunakan nama policy baru (`edugame_realtime_*`) setelah inspeksi `pg_policies` Staging; policy non-proyek tidak disentuh.                                                                                                                                                                  | Dipenuhi            |

---

## 8. Rencana Pengujian End-to-End (SQL + Koneksi Realtime Sungguhan)

Pengujian Migration `11` nantinya wajib menggabungkan **uji SQL transaksional** (audit katalog & `private.rls_can_access_room_topic`) **DAN uji koneksi WebSocket/Realtime sungguhan** terhadap EduGame Arena Staging (tidak boleh hanya simulasi SQL):

| #   | Skenario Uji                             | Aktor & Konteks Koneksi Nyata                                                                                                                                                                                                                                                                                                       | Hasil yang Diharapkan                                                                                                                                                                                                                   |
| --- | ---------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | Host A mengakses Room A                  | Koneksi Realtime `authenticated` JWT Host A ke `room:<CODE_A>` (`private: true`)                                                                                                                                                                                                                                                    | Subscribe `SUBSCRIBED`, menerima server Broadcast, Presence `track()` sukses.                                                                                                                                                           |
| 2   | Player A mengakses Room A                | Koneksi Realtime `authenticated` JWT Player A (peserta aktif Room A) ke `room:<CODE_A>`                                                                                                                                                                                                                                             | Subscribe `SUBSCRIBED`, menerima server Broadcast, Presence `track()` sukses.                                                                                                                                                           |
| 3   | Host B mencoba Room A                    | Koneksi Realtime `authenticated` JWT Host B (host Room B) ke `room:<CODE_A>`                                                                                                                                                                                                                                                        | Subscribe ditolak (channel error / unauthorized), `0` Broadcast & Presence diterima.                                                                                                                                                    |
| 4   | Player B mencoba Room A                  | Koneksi Realtime `authenticated` JWT Player B (peserta aktif Room B) ke `room:<CODE_A>`                                                                                                                                                                                                                                             | Subscribe ditolak, `0` pesan diterima; tidak bisa `track()` Presence.                                                                                                                                                                   |
| 5   | Outsider ditolak                         | Koneksi Realtime JWT Outsider (tanpa room) dan koneksi `anon` tanpa JWT ke `room:<CODE_A>`                                                                                                                                                                                                                                          | Keduanya ditolak subscribe (`0` akses baca/tulis).                                                                                                                                                                                      |
| 6   | Player yang `leave` ditolak              | Player A memanggil `leave_room(roomA)`, lalu membuka koneksi/subscribe ke `room:<CODE_A>`                                                                                                                                                                                                                                           | Subscribe ditolak (`left_at IS NOT NULL`), `track()` Presence ditolak.                                                                                                                                                                  |
| 7   | Player yang `kicked` ditolak             | Host A memanggil `kick_room_player` untuk Player A, lalu Player A mencoba subscribe/reconnect ke `room:<CODE_A>`                                                                                                                                                                                                                    | Subscribe ditolak (`connection_status = 'kicked'`), tidak bisa `track()` Presence maupun `join_room_by_code` ulang (`42501`).                                                                                                           |
| 8   | Mengetahui `room_code` tanpa keanggotaan | Outsider / Player B mengetahui `<CODE_A>` valid (`waiting`) dan memanggil `supabase.channel('room:' + CODE_A, { config: { private: true } }).subscribe()` langsung tanpa `join_room_by_code`                                                                                                                                        | Subscribe ditolak oleh RLS `realtime.messages`.                                                                                                                                                                                         |
| 9   | Klien mengirim Broadcast terlarang       | Host A dan Player A yang **sudah `SUBSCRIBED`** memanggil `channel.send({ type: 'broadcast', event: 'question:started', ... })` langsung dari klien                                                                                                                                                                                 | Pengiriman Broadcast klien ditolak (`error` / tidak terkirim ke subscriber lain), sementara server Broadcast via `service_role` Edge Function berhasil diterima Host A & Player A.                                                      |
| 10  | Payload Presence bebas data sensitif     | Inspeksi frame/state Presence (`channel.presenceState()`) di klien Host A dan Player A                                                                                                                                                                                                                                              | Payload hanya berisi `playerId` (`room_players.id` / `'host'`), `nickname`, `teamId`, `role`, `connectionStatus`, `onlineAt`; **nihil** `auth_user_id`, `host_auth_id`, `auth.uid()`, email, `legacy_guest_teacher_id`, maupun jawaban. |
| 11  | Rematch & isolasi channel lama           | Room A selesai (`completed`) lalu rematch (`prepare_rematch_lobby` / `start_game_session`) menghasilkan `<NEW_CODE>`: <br>a) Klien lama mencoba subscribe baru ke `room:<OLD_CODE>`. <br>b) Peserta aktif Room A subscribe ke `room:<NEW_CODE>`. <br>c) Pihak luar mencoba subscribe ke `room:<OLD_CODE>` maupun `room:<NEW_CODE>`. | a) Subscribe baru ke `room:<OLD_CODE>` **ditolak**. <br>b) Peserta/host sah berhasil subscribe ke `room:<NEW_CODE>`. <br>c) Pihak luar ditolak pada kedua topik.                                                                        |
| 12  | Verifikasi koneksi Realtime sungguhan    | Runner uji Node/Deno memakai `@supabase/supabase-js` sungguhan terhadap project Staging + verifikasi payload wire & ack WebSocket                                                                                                                                                                                                   | Seluruh skenario 1–11 dibuktikan end-to-end lewat WebSocket & HTTP Broadcast nyata (bukan hanya `SELECT private.rls_can_access_room_topic(...)` di SQL) dan seluruh fixture dibersihkan penuh pasca-uji.                                |

---

## 9. Acceptance Criteria (Gerbang Blocking Sebelum Migration 11)

**Migration `11` tetap DIBLOKIR** dan belum boleh dibuat maupun diterapkan sampai **seluruh** kriteria di bawah ini terpenuhi dan terverifikasi nyata:

1. **Kontrak event Broadcast dan Presence final:** 8 event kanonik `domain:action` (termasuk `session:completed`, tanpa `question:closed`, dengan `emittedAt: string` seragam dan V1 `optionMetadata` tersaring) serta kontrak [`PresenceMemberState`](file:///c:/Users/Amir/Downloads/edugame%20Arena/src/services/realtime/index.ts) (dengan `connectionStatus` dan non-auth `playerId` host) telah disepakati di dokumen dan TypeScript.
2. **Mekanisme Presence `INSERT` terverifikasi (`NOT VERIFIED` -> `PASS`):** `channel.track()` terbukti bekerja menggunakan policy `INSERT` Presence pada Private Channel di Staging nyata dan nilai aktual kolom `extension` pada `realtime.messages` (yang sebelumnya kosong `0` baris) telah teramati langsung.
3. **Server Broadcast HTTP berhasil diuji (`NOT VERIFIED` -> `PASS`):** Edge Function / server runner dengan `service_role` terbukti dapat mengirim Broadcast melalui HTTP API (`httpSend` / `/realtime/v1/api/broadcast`) ke Private Channel saat klien `authenticated` tidak memiliki policy `INSERT` Broadcast.
4. **Client Broadcast ditolak melalui pengujian nyata:** Koneksi klien `authenticated` (termasuk Host A & Player A yang berhak subscribe) terbukti **ditolak** saat mencoba mengirim Broadcast langsung ke `room:<ROOM_CODE>` melalui SDK WebSocket/HTTP.
5. **Rencana pengujian dan cleanup Staging disetujui:** Seluruh 12 skenario pengujian nyata pada Bagian 8 serta mekanisme pembersihan fixture Staging pasca-uji telah disetujui, tanpa menyentuh Migration `01–10`, fungsi bawaan Supabase, owner/privilege `realtime.messages`, maupun publication bawaan `supabase_realtime` (dan pencabutan direct RPC `leave_room` / `assign_team` dipisahkan ke migration tersendiri di luar Migration `11`).

---

_Dokumen ini adalah artefak tahap desain murni (**Strict Documentation Only**): tidak ada Migration `11` yang dibuat, tidak ada SQL yang dijalankan, dan tidak ada perubahan pada Migration `01–10`, kode runtime, Edge Functions, maupun konfigurasi Supabase._
