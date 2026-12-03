# EduGame Arena — Supabase Realtime Architecture (Sprint 3B.2C-4 Contract Alignment)

> **Status**: Implementation Baseline (`Migration 01–10`) + Target Realtime Contract (`Sprint 3B.2C-4`).
>
> - **Sudah diterapkan & diverifikasi di Staging (`PostgreSQL 17.12`):** Migration `01–10` (`20261127211001` sampai `20261127211010`), dengan Realtime service `Enabled` dan `Allow public access to channels = Disabled` pada Dashboard Staging.
> - **Planned / Not Yet Implemented:** Migration `11` (`realtime.messages` RLS policies — masih diblokir hingga inspeksi live `extension`, Presence `INSERT`, & HTTP Broadcast `service_role` terverifikasi), folder `supabase/functions/`, seluruh Edge Functions & gameplay RPCs (`start_game_session`, `advance_question`, `submit_answer`, `reveal_question_review`, `show_leaderboard`, `complete_game_session`, `close_room`), serta migration terpisah untuk wrapper `service_role` & pencabutan direct RPC `authenticated` pada `leave_room` dan `assign_team`. Database **Main/Production** belum disentuh.

---

## 1. Chosen V1 Realtime Security Architecture

EduGame Arena V1 menggunakan **Private Realtime Channels (`private: true`) + Server-Side Broadcast via Edge Functions**:

1. **Private Channel Authorization:** Setiap room channel `room:<ROOM_CODE>` (via [`buildRoomChannelTopic()`](file:///c:/Users/Amir/Downloads/edugame%20Arena/src/services/realtime/index.ts)) dikonfigurasi sebagai private channel yang nantinya diatur oleh RLS pada `realtime.messages` (Migration `11`):
   - **Listen (`SELECT`):** Diizinkan hanya bila `auth.uid()` adalah `rooms.host_auth_id` atau baris aktif (`connection_status <> 'kicked'`, `left_at IS NULL`) di `room_players` untuk room aktif tersebut.
   - **Broadcast (`INSERT`):** **Ditolak untuk seluruh klien browser.** Siswa dan browser tidak dapat memalsukan 8 event siklus permainan (`player:roster_updated`, `room:status_changed`, `question:started`, `answer:progress`, `question:reviewed`, `leaderboard:updated`, `session:completed`, `room:rematch_started`).
   - **Presence:** Diizinkan pada `room:<ROOM_CODE>` untuk host & peserta aktif terotorisasi guna memantau status online/offline (`NOT VERIFIED` runtime sampai uji WebSocket Staging).
2. **Server-Side Broadcast via Edge Functions _(Planned / Not Yet Implemented)_:**
   - Seluruh Broadcast authoritative dikirim **eksklusif dari Edge Functions** melalui Realtime HTTP Broadcast API menggunakan `SUPABASE_SERVICE_ROLE_KEY`.
   - `service_role` secrets hanya berada di Edge Function secrets, **tidak pernah** dikirim ke bundle browser.
3. **PostgreSQL sebagai Source of Truth vs Broadcast sebagai Notification Transport:**
   - PostgreSQL (`rooms`, `room_players`, `teams`, `team_members`, `game_sessions`, `session_questions`, `player_answers`, `player_scores`, `score_events`) adalah satu-satunya _source of truth_.
   - Broadcast berfungsi sebagai _notification/invalidation transport_ berlatensi rendah. `emittedAt` pada setiap event Broadcast dipakai untuk _observability_ saja (**bukan** jaminan urutan transaksi ketat; tidak ada `roomVersion` / sequence number di database). Klien wajib melakukan **reconciliation** dengan query roster/state terbaru dari PostgreSQL saat mount, reconnect, retry recovery, atau saat terdeteksi selisih dengan Presence.

---

## 2. Channel Topology, 8 Canonical Broadcast Events & Rematch Migration

- **Room Channel:** `room:<ROOM_CODE>` (mis. `room:EDU42A`), `config: { private: true }`
  - **Presence:** Melacak status koneksi host dan `room_players` aktif (`PresenceMemberState`).
  - **Server Broadcast (8 Event Kanonik `domain:action`):**
    1. `player:roster_updated`
    2. `room:status_changed`
    3. `question:started`
    4. `answer:progress`
    5. `question:reviewed`
    6. `leaderboard:updated`
    7. `session:completed`
    8. `room:rematch_started`
       _(Seluruh 8 event menyertakan `type` dan `emittedAt: string`; `question:closed` telah dihapus karena `reveal_question_review` langsung mentransisikan `'question_active'` ke `'question_review'`.)_
- **Rematch Channel Migration:**
  - Ketika room `'completed'` memicu rematch (`prepare_rematch_lobby` atau direct `start_game_session`), PostgreSQL mengalokasikan `room_code` baru yang unik (`<NEW_CODE>`).
  - Edge Function memancarkan `room:rematch_started` (`{ type: 'room:rematch_started', roomId, previousRoomCode, newRoomCode, roomStatus, phase?, sessionId?, emittedAt }` — dengan `sessionId?` dan `phase?` opsional karena `prepare_rematch_lobby` belum membuat `game_sessions`) pada `room:<OLD_CODE>`, sehingga peserta aktif otomatis `unsubscribe` dari `room:<OLD_CODE>` dan `subscribe` ke `room:<NEW_CODE>`.
- **Database Reconciliation / Scoped Postgres Queries:**
  - Saat ini publication `supabase_realtime` di Staging belum memuat tabel (`0` tabel terdaftar). Rekonsiliasi klien memakai query explicit RLS-safe pada tabel aman (`rooms`, 9 kolom aman `room_players`, `teams`, `team_members`, `game_sessions`, serta tabel hasil pasca-review sesuai fase Opsi A Migration `10`).
  - **Jangan pernah** mengekspos atau mempublikasikan `quiz_questions`, `question_options`, `session_question_keys`, atau `room_creation_idempotency` ke klien peserta maupun publication `FOR ALL TABLES`.

---

## 3. Realtime Flows & Payloads (Zero Sensitive Leaks)

### 3.1 Room Player Presence, Joining, Leaving & Team Assignment

- **Presence State (`PresenceMemberState` — [`src/services/realtime/index.ts`](file:///c:/Users/Amir/Downloads/edugame%20Arena/src/services/realtime/index.ts)):**
  ```ts
  {
    playerId: string; // public.room_players.id untuk pemain; identifier aman (mis. 'host') untuk guru — NEVER auth.uid() / host_auth_id / auth_user_id
    nickname: string;
    teamId?: string;
    role: 'host' | 'player';
    connectionStatus: 'active' | 'reconnecting';
    onlineAt: string;
  }
  ```
- **Target Jalur Edge Function + RPC _(Planned / Not Yet Implemented)_:**
  ```text
  Client JWT -> Edge Function -> auth.getUser() -> verified actor ID -> restricted service-role RPC -> database mutation -> server-side Broadcast
  ```
- **Join / Reconnect:** Setelah Edge Function `join_room_by_code` memanggil `public.join_room_by_code(...)` (`service_role` RPC Migration `09`), Edge Function memancarkan `player:roster_updated` (`action: 'joined' | 'reconnected' | 'rejoined'`, **tanpa `activePlayerCount`** pada V1), dan klien memanggil `subscribe()` + `channel.track(presenceState)` lalu melakukan reconciliation roster jika diperlukan.
- **Leave & Assign Team (`leave_room` / `assign_team`):**
  - _Baseline Migration `09` saat ini:_ `leave_room(uuid)` dan `assign_team(uuid, uuid, uuid)` (serta `heartbeat_room_player(uuid)`) masih memiliki `GRANT EXECUTE TO authenticated` dan memakai `auth.uid()`.
  - _Target Arsitektur Disetujui (Planned):_ Dibungkus oleh Edge Function wrapper (`auth.getUser()` -> verified actor ID -> restricted `service_role` RPC -> server Broadcast `player:roster_updated` dengan `action: 'left' | 'team_assigned'`, tanpa `activePlayerCount` di V1). Karena pencabutan `EXECUTE` dari `authenticated` memblokir panggilan user-JWT ke RPC lama, RPC khusus `service_role` dengan `p_actor_auth_id` + pencabutan direct RPC `authenticated` untuk `leave_room` dan `assign_team` direncanakan pada **migration terpisah setelah Migration `11`** (tidak dicampur ke Migration `11` dan tidak mengubah Migration `09`).
- **Retry Idempoten (`alreadyLeft: true` / `alreadyKicked: true`):** Jika DB mutasi (`leave_room` atau `kick_room_player`) sukses namun HTTP Broadcast gagal lalu klien/host mengulang request, hasil `alreadyLeft: true` / `alreadyKicked: true` pada room aktif **tidak boleh membungkam pemulihan Broadcast** — Edge Function tetap memancarkan `player:roster_updated` (dengan `requiresRosterResync: true`) dan klien lain melakukan resync roster dari PostgreSQL.

### 3.2 Game Start & Room Status Changes _(Planned / Not Yet Implemented)_

- Host memanggil Edge Function `start_game_session(room_id)` (atau `close_room` / lobby lock toggle).
- Server menyalin `session_questions` + `session_question_keys` (membuang `is_correct` & mensterilkan `option_metadata` V1), mengubah `rooms.status = 'starting'` & `game_sessions.phase = 'countdown'`, dan memancarkan:
  ```json
  {
    "type": "room:status_changed",
    "roomId": "<uuid>",
    "roomStatus": "starting",
    "phase": "countdown",
    "sessionId": "<uuid>",
    "totalQuestions": 10,
    "emittedAt": "2026-11-30T05:20:00.000Z"
  }
  ```

### 3.3 Question Progression (`question:started` — Sanitized Payload, No Raw `optionMetadata`)

- Host memanggil Edge Function `advance_question(session_id)` _(planned)_.
- Server memperbarui `session_questions.started_at = clock_timestamp()` dan `closes_at = started_at + time_limit_seconds`, lalu memancarkan `question:started`:
  - `type: "question:started"`, `sessionId`, `sessionQuestionId`, `questionIndex`, `totalQuestions`
  - `questionType`, `prompt`, `publicOptions` (`id`, `label`; `optionMetadata` V1 hanya `{}` atau dihilangkan — **dilarang** meneruskan raw `option_metadata` maupun `is_correct`)
  - `points`, `timeLimitSeconds`, `mediaUrl?`, `startedAt`, `closesAt`, `emittedAt`
- Klien menghitung countdown secara lokal memakai `computeQuestionTimerState(startedAt, timeLimitSeconds)` ([`src/game-engine/timer/index.ts`](file:///c:/Users/Amir/Downloads/edugame%20Arena/src/game-engine/timer/index.ts)).

### 3.4 Answer Submission Status (`answer:progress` — No Choice Leakage)

- Murid memanggil Edge Function `submit_answer(session_question_id, submitted_answer)` _(planned)_.
- Edge Function mengembalikan receipt pribadi peserta (`accepted: true`, `alreadySubmitted`, `submittedAt`) hanya pada HTTP response pengirim, tanpa menyiarkan opsi yang dipilih atau `is_correct`.
- Server memancarkan counter agregat ke `room:<ROOM_CODE>`:
  ```json
  {
    "type": "answer:progress",
    "sessionId": "<uuid>",
    "sessionQuestionId": "<uuid>",
    "answeredCount": 18,
    "activePlayerCount": 24,
    "emittedAt": "2026-11-30T05:20:15.000Z"
  }
  ```

### 3.5 Question Review (`question:reviewed`) & Leaderboard (`leaderboard:updated`)

- Host memanggil Edge Function `reveal_question_review(session_question_id)` _(planned — mengunci `rooms` -> `game_sessions FOR UPDATE` hingga transaksi `submit_answer` aktif selesai)_.
- Setelah DB commit `phase = 'question_review'` dan `rooms.status = 'between_questions'`, Edge Function membaca `session_question_keys`, **menjalankan validasi runtime per `questionType` atas `correctAnswer` sebelum Broadcast _(planned / not yet implemented)_**, lalu memancarkan:
  - `question:reviewed`: `{ type: 'question:reviewed', sessionId, sessionQuestionId, phase: 'question_review', questionType, correctAnswer, explanation, optionDistribution, emittedAt }` (berisi ringkasan agregat `{ optionId, count }`, tanpa jawaban murid lain).
  - `leaderboard:updated`: `{ type: 'leaderboard:updated', sessionId, phase: 'question_review' | 'leaderboard', individualStandings, teamStandings, emittedAt }` (juga dipancarkan oleh `show_leaderboard`).
- Detail `player_answers`, `score_events`, dan `player_scores` pribadi diakses lewat PostgreSQL RLS Migration `10` saat fase `'question_review' | 'leaderboard' | 'finished'`.

### 3.6 Session Completion (`session:completed`) & Room Closure (`room:status_changed`)

- Host memanggil Edge Function `complete_game_session(session_id)` _(planned — `phase = 'finished'`, `rooms.status = 'completed'`, memancarkan `{ type: 'session:completed', roomId, sessionId, competitionMode, phase: 'finished', endedAt, emittedAt }`)_, atau `close_room(room_id)` _(planned — `rooms.status = 'closed'`, memancarkan `room:status_changed` dengan `roomStatus: 'closed'`)_.
- Klien menavigasi ke `/results/:sessionId` dan merekonsiliasi hasil akhir dari PostgreSQL.

---

## 4. Database as Source of Truth on Reconnect

Realtime Broadcast mengirim notifikasi/invalidasi latensi rendah (`emittedAt` hanya untuk observability), sementara PostgreSQL (`rooms`, `room_players`, `teams`, `team_members`, `game_sessions`, `session_questions`, `player_answers`, `player_scores`) tetap menjadi satu-satunya _source of truth_ untuk pemulihan penuh saat refresh, reconnect, atau ketidakcocokan state.
