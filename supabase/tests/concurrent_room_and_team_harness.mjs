/**
 * Sprint 3B.2B-3 — True Multi-Connection Concurrent Verification Harness (PG 17.12)
 *
 * Usage (disposable staging DB ONLY — never run against production):
 *   STAGING_DATABASE_URL="postgres://postgres:<pass>@<host>:5432/postgres" \
 *     node supabase/tests/concurrent_room_and_team_harness.mjs
 *
 * Requirements:
 *   - Direct PostgreSQL session connection (port 5432 / Session mode, not transaction pooler).
 *   - `pg` package installed in execution environment.
 *   - Commits real overlapping transactions across independent TCP sessions (`pidA !== pidB`)
 *     and cleans up all seeded rows in `finally`.
 */

/* global process, console, setTimeout, clearTimeout */
import crypto from 'node:crypto';
import assert from 'node:assert/strict';
import { realpathSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL, URL } from 'node:url';

const runId = crypto.randomUUID().slice(0, 8);
const delay = (ms) => new Promise((resolveDelay) => setTimeout(resolveDelay, ms));

function raceWithTimeout(promise, timeoutMs, timeoutValue) {
  let timerId;
  const timerPromise = new Promise((resolveTimeout) => {
    timerId = setTimeout(() => resolveTimeout(timeoutValue), timeoutMs);
  });
  return Promise.race([promise, timerPromise]).finally(() => {
    clearTimeout(timerId);
  });
}

function observePending(promise) {
  promise.catch(() => undefined);
  return promise;
}

async function assertPgError(promise, expectedCode, messagePattern) {
  await assert.rejects(promise, (err) => {
    assert.equal(
      err?.code,
      expectedCode,
      `Expected SQLSTATE ${expectedCode}, got ${err?.code}: ${err?.message}`,
    );
    if (messagePattern) {
      assert.match(err.message, messagePattern);
    }
    return true;
  });
}

const clientEndStates = new WeakMap();

export function isValidBackendPid(pid) {
  return typeof pid === 'number' && Number.isInteger(pid) && pid > 0;
}

export function isValidBackendStart(backendStart) {
  return typeof backendStart === 'string' && backendStart.trim().length > 0;
}

export function assertValidBackendIdentity(identity, label = 'backend') {
  if (!identity || typeof identity !== 'object') {
    throw new Error(`Missing ${label} backend identity`);
  }
  if (!isValidBackendPid(identity.pid)) {
    throw new Error(`Invalid ${label} backend PID: ${identity.pid}`);
  }
  if (!isValidBackendStart(identity.backendStart)) {
    throw new Error(`Missing backend_start for ${label} pid ${identity.pid}; cannot match backend safely`);
  }
}

export function createBackendTracker() {
  let observerIdentity = null;
  const trackedBackends = new Map();

  return {
    get observerPid() {
      return observerIdentity?.pid ?? null;
    },
    get observerIdentity() {
      return observerIdentity;
    },
    setObserverIdentity(identity) {
      assertValidBackendIdentity(identity, 'observer');
      if (trackedBackends.has(identity.pid)) {
        throw new Error(`Observer PID ${identity.pid} collides with tracked harness client PID`);
      }
      observerIdentity = {
        pid: identity.pid,
        backendStart: identity.backendStart,
      };
    },
    register(identity, label) {
      assertValidBackendIdentity(identity, label);
      if (observerIdentity && identity.pid === observerIdentity.pid) {
        throw new Error(`Refusing to register observer PID ${identity.pid} as harness ${label}`);
      }
      trackedBackends.set(identity.pid, {
        pid: identity.pid,
        backendStart: identity.backendStart,
        label,
      });
    },
    isTrackedHarnessBackend(identity) {
      if (!identity || !isValidBackendPid(identity.pid) || !isValidBackendStart(identity.backendStart)) {
        return false;
      }
      if (observerIdentity && identity.pid === observerIdentity.pid) {
        return false;
      }
      const entry = trackedBackends.get(identity.pid);
      if (!entry) {
        return false;
      }
      return entry.backendStart === identity.backendStart;
    },
    getTrackedPids() {
      return Array.from(trackedBackends.keys());
    },
  };
}

export async function queryBackendIdentity(client) {
  const res = await client.query(
    `SELECT pg_catalog.pg_backend_pid() AS pid,
            (SELECT sa.backend_start::text
               FROM pg_catalog.pg_stat_activity sa
              WHERE sa.pid = pg_catalog.pg_backend_pid()) AS backend_start`,
  );
  const row = res?.rows?.[0];
  const identity = {
    pid: row?.pid ?? null,
    backendStart: row?.backend_start ?? null,
  };
  assertValidBackendIdentity(identity, 'PostgreSQL session');
  return identity;
}

export async function inspectHarnessBackend(observerClient, identity) {
  if (!observerClient) {
    throw new Error('Observer session is unavailable');
  }
  assertValidBackendIdentity(identity, 'inspected backend');
  const res = await observerClient.query(
    `SELECT pid, state, wait_event_type, backend_start::text AS backend_start
       FROM pg_catalog.pg_stat_activity
      WHERE pid = $1
        AND backend_start::text = $2`,
    [identity.pid, identity.backendStart],
  );
  return res.rows[0] ?? null;
}

export async function pollUntilBackendGone(
  observerClient,
  identity,
  timeoutMs = 3000,
  pollIntervalMs = 25,
) {
  const started = Date.now();
  while (true) {
    const row = await inspectHarnessBackend(observerClient, identity);
    if (!row) {
      return true;
    }
    if (Date.now() - started >= timeoutMs) {
      return false;
    }
    await delay(pollIntervalMs);
  }
}

export async function waitForBackendGone(
  observerClient,
  identity,
  timeoutMs = 3000,
  pollIntervalMs = 25,
) {
  const gone = await pollUntilBackendGone(observerClient, identity, timeoutMs, pollIntervalMs);
  if (!gone) {
    throw new Error(
      `Expected harness PostgreSQL backend pid ${identity.pid} to stop, but it is still present in pg_stat_activity`,
    );
  }
}

export async function terminateHarnessBackend({
  observer: observerClient,
  tracker,
  identity,
  label,
  goneTimeoutMs = 3000,
  pollIntervalMs = 25,
}) {
  if (!observerClient || !tracker?.observerPid) {
    throw new Error(`Cannot terminate ${label} pid ${identity?.pid}: observer session is unavailable`);
  }
  if (!tracker.isTrackedHarnessBackend(identity)) {
    throw new Error(`Refusing pg_terminate_backend on untracked or observer PID ${identity?.pid} (${label})`);
  }

  const termRes = await observerClient.query(
    `SELECT pg_catalog.pg_terminate_backend(pid) AS terminated
       FROM pg_catalog.pg_stat_activity
      WHERE pid = $1
        AND pid = ANY($2::int[])
        AND pid <> pg_catalog.pg_backend_pid()
        AND backend_start::text = $3`,
    [identity.pid, tracker.getTrackedPids(), identity.backendStart],
  );

  if (termRes.rows.length > 0 && termRes.rows[0].terminated !== true) {
    throw new Error(`pg_terminate_backend returned false for ${label} pid ${identity.pid}`);
  }

  await waitForBackendGone(observerClient, identity, goneTimeoutMs, pollIntervalMs);
}

export async function endClientGracefully(client, endTimeoutMs, label) {
  let state = clientEndStates.get(client);
  if (!state) {
    let settled = false;
    let settledError = null;
    const promise = Promise.resolve()
      .then(() => client.end())
      .then(
        () => {
          settled = true;
        },
        (err) => {
          settled = true;
          settledError = err;
          throw err;
        },
      );
    // Attach no-op handler so late rejections after timeout never trigger UnhandledPromiseRejection
    promise.catch(() => undefined);

    state = {
      promise,
      get settled() {
        return settled;
      },
      get error() {
        return settledError;
      },
    };
    clientEndStates.set(client, state);
  } else if (state.settled) {
    if (state.error) {
      throw state.error;
    }
    return;
  }

  let timerId;
  const timeoutPromise = new Promise((_, reject) => {
    timerId = setTimeout(() => {
      reject(new Error(`Timed out after ${endTimeoutMs}ms waiting for ${label} graceful disconnect`));
    }, endTimeoutMs);
  });

  try {
    await Promise.race([state.promise, timeoutPromise]);
  } finally {
    clearTimeout(timerId);
  }
}

export async function cleanupHarnessClient({
  client,
  identity,
  observer: observerClient,
  tracker,
  label,
  rollbackTimeoutMs = 1500,
  cancelGraceMs = 1000,
  gracefulExitGraceMs = 500,
  endTimeoutMs = 5000,
  goneTimeoutMs = 3000,
  pollIntervalMs = 25,
}) {
  if (!client) {
    throw new Error(`Missing ${label || 'harness'} client session; cannot verify PostgreSQL backend stopped`);
  }

  if (!identity || !isValidBackendPid(identity.pid) || !isValidBackendStart(identity.backendStart)) {
    let disconnectErr = null;
    try {
      await endClientGracefully(client, endTimeoutMs, label);
    } catch (err) {
      disconnectErr = err;
    }
    throw new Error(
      `Missing verified backend identity for ${label}; cannot verify PostgreSQL backend stopped` +
        (disconnectErr ? ` (disconnect error: ${disconnectErr instanceof Error ? disconnectErr.message : String(disconnectErr)})` : ''),
      disconnectErr ? { cause: disconnectErr } : undefined,
    );
  }

  if (!tracker || !tracker.isTrackedHarnessBackend(identity)) {
    throw new Error(`Refusing cleanup on untracked or observer PID ${identity.pid} (${label})`);
  }

  if (!observerClient || !tracker.observerPid) {
    throw new Error(`Cannot verify cleanup for ${label} pid ${identity.pid}: observer session is unavailable`);
  }

  const rollbackPromise = Promise.resolve()
    .then(() => client.query('ROLLBACK'))
    .then(() => ({ status: 'succeeded' }))
    .catch((err) => ({ status: 'failed', error: err }));

  let outcome = await raceWithTimeout(rollbackPromise, rollbackTimeoutMs, { status: 'timed_out' });
  let cancelError = null;

  if (outcome.status === 'timed_out') {
    const existing = await inspectHarnessBackend(observerClient, identity);
    if (existing) {
      const cancelRes = await observerClient.query(
        `SELECT pg_catalog.pg_cancel_backend(pid) AS cancelled
           FROM pg_catalog.pg_stat_activity
          WHERE pid = $1
            AND pid = ANY($2::int[])
            AND pid <> pg_catalog.pg_backend_pid()
            AND backend_start::text = $3`,
        [identity.pid, tracker.getTrackedPids(), identity.backendStart],
      );

      if (cancelRes.rows.length > 0 && cancelRes.rows[0].cancelled !== true) {
        cancelError = new Error(`pg_cancel_backend returned false for ${label} pid ${identity.pid}`);
      }

      outcome = await raceWithTimeout(rollbackPromise, cancelGraceMs, { status: 'timed_out' });
    }
  }

  // Case 1: Rollback succeeded cleanly without cancellation error -> disconnect gracefully, then verify backend stopped.
  // On pooled connections (e.g. Supabase Session Pooler port 5432), client.end() closes the pooler socket while the
  // underlying PG backend may remain idle (`ClientRead`); escalate to targeted pg_terminate_backend if still present.
  if (outcome.status === 'succeeded' && !cancelError) {
    let endError = null;
    try {
      await endClientGracefully(client, endTimeoutMs, label);
    } catch (err) {
      endError = err;
    }

    if (!endError) {
      const goneGracefully = await pollUntilBackendGone(
        observerClient,
        identity,
        gracefulExitGraceMs,
        pollIntervalMs,
      );
      if (goneGracefully) {
        return;
      }
    }

    const remaining = await inspectHarnessBackend(observerClient, identity);
    if (remaining) {
      await terminateHarnessBackend({
        observer: observerClient,
        tracker,
        identity,
        label,
        goneTimeoutMs,
        pollIntervalMs,
      });

      if (endError) {
        try {
          await endClientGracefully(client, endTimeoutMs, label);
        } catch (postTermErr) {
          if (await inspectHarnessBackend(observerClient, identity)) {
            throw postTermErr;
          }
        }
      }
    } else if (endError) {
      throw endError;
    }

    await waitForBackendGone(observerClient, identity, goneTimeoutMs, pollIntervalMs);
    return;
  }

  // Case 2: Rollback failed, remained timed out, or cancellation returned false -> escalate strictly to tracked PID.
  const backendStillPresent = await inspectHarnessBackend(observerClient, identity);
  if (backendStillPresent) {
    await terminateHarnessBackend({
      observer: observerClient,
      tracker,
      identity,
      label,
      goneTimeoutMs,
      pollIntervalMs,
    });
  }

  const settledRollback = await raceWithTimeout(rollbackPromise, endTimeoutMs, { status: 'timed_out' });
  if (settledRollback.status === 'timed_out') {
    throw new Error(`Rollback query on ${label} pid ${identity.pid} did not settle after backend termination`);
  }

  let postTerminateEndErr = null;
  try {
    await endClientGracefully(client, endTimeoutMs, label);
  } catch (err) {
    postTerminateEndErr = err;
  }

  await waitForBackendGone(observerClient, identity, goneTimeoutMs, pollIntervalMs);

  if (postTerminateEndErr) {
    const stillAlive = await inspectHarnessBackend(observerClient, identity);
    if (stillAlive) {
      throw postTerminateEndErr;
    }
  }

  if (cancelError && !backendStillPresent) {
    throw cancelError;
  }
}

export async function finalizeHarnessRun({
  mainFn,
  getClients,
  observer: fallbackObserver = null,
  getObserver = null,
  tracker,
  deleteFixturesFn,
  cleanupOptions = {},
  observerEndTimeoutMs = 5000,
}) {
  let mainError = null;
  const cleanupErrors = [];

  try {
    await mainFn();
  } catch (err) {
    mainError = err;
  } finally {
    let clientA = null;
    let clientB = null;
    let observerClient = null;
    let identityA = null;
    let identityB = null;
    let getClientsFailed = false;

    try {
      try {
        const resolved = getClients();
        clientA = resolved?.clientA ?? null;
        clientB = resolved?.clientB ?? null;
        observerClient = resolved?.observer ?? null;
        identityA = resolved?.identityA ?? null;
        identityB = resolved?.identityB ?? null;
      } catch (getClientsErr) {
        getClientsFailed = true;
        cleanupErrors.push(
          new Error(
            `Failed to retrieve harness clients: ${getClientsErr instanceof Error ? getClientsErr.message : String(getClientsErr)}`,
            { cause: getClientsErr },
          ),
        );
      }

      if (!getClientsFailed) {
        const clientCleanups = await Promise.allSettled([
          cleanupHarnessClient({
            client: clientA,
            identity: identityA,
            observer: observerClient,
            tracker,
            label: 'clientA',
            ...cleanupOptions,
          }),
          cleanupHarnessClient({
            client: clientB,
            identity: identityB,
            observer: observerClient,
            tracker,
            label: 'clientB',
            ...cleanupOptions,
          }),
        ]);

        for (const res of clientCleanups) {
          if (res.status === 'rejected') {
            cleanupErrors.push(res.reason);
          }
        }
      }
    } finally {
      let resolvedFallbackObserver = fallbackObserver;
      if (!observerClient && typeof getObserver === 'function') {
        try {
          resolvedFallbackObserver = getObserver() ?? resolvedFallbackObserver;
        } catch (obsLookupErr) {
          cleanupErrors.push(
            new Error(
              `Observer lookup failed: ${obsLookupErr instanceof Error ? obsLookupErr.message : String(obsLookupErr)}`,
              { cause: obsLookupErr },
            ),
          );
        }
      }

      const targetObserver = observerClient ?? resolvedFallbackObserver;
      if (!targetObserver) {
        cleanupErrors.push(new Error('Observer session is unavailable; cannot verify cleanup completion.'));
      } else {
        try {
          await endClientGracefully(targetObserver, observerEndTimeoutMs, 'observer');
        } catch (obsErr) {
          cleanupErrors.push(
            new Error(
              `Observer disconnect failed: ${obsErr instanceof Error ? obsErr.message : String(obsErr)}`,
              { cause: obsErr },
            ),
          );
        }
      }
    }

    // Only delete fixtures after clientA, clientB, AND observer are all cleanly verified/closed.
    if (cleanupErrors.length === 0) {
      if (deleteFixturesFn) {
        try {
          await deleteFixturesFn();
        } catch (fixtureErr) {
          cleanupErrors.push(
            new Error(
              `Fixture cleanup failed: ${fixtureErr instanceof Error ? fixtureErr.message : String(fixtureErr)}`,
              { cause: fixtureErr },
            ),
          );
        }
      }
    } else {
      cleanupErrors.push(
        new Error('Skipped fixture deletion because client/observer cleanup did not complete cleanly.'),
      );
    }

    if (cleanupErrors.length > 0) {
      console.error('Harness cleanup errors:', cleanupErrors);
    }
  }

  if (mainError && cleanupErrors.length > 0) {
    const details = cleanupErrors.map((e) => (e instanceof Error ? e.message : String(e))).join(' | ');
    const combined = new Error(
      `Main test failed (${mainError instanceof Error ? mainError.message : String(mainError)}) AND cleanup failed (${details})`,
      { cause: mainError },
    );
    combined.mainError = mainError;
    combined.cleanupErrors = cleanupErrors;
    throw combined;
  }

  if (mainError) {
    throw mainError;
  }

  if (cleanupErrors.length > 0) {
    const details = cleanupErrors.map((e) => (e instanceof Error ? e.message : String(e))).join(' | ');
    const cleanupErr = new Error(`Harness cleanup failed: ${details}`);
    cleanupErr.cleanupErrors = cleanupErrors;
    throw cleanupErr;
  }
}

let clientA = null;
let clientB = null;
let observer = null;
let identityA = null;
let identityB = null;
let identityObs = null;

const seededUserIds = [];
const seededQuizIds = [];
const seededRoomIds = [];
const seededIdemKeys = [];

async function waitForLockWait(pidWaiter, pidHolder, timeoutMs = 3000) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    const res = await observer.query(
      `SELECT pid, wait_event_type, wait_event
         FROM pg_stat_activity
        WHERE pid = $1
          AND wait_event_type = 'Lock'
          AND $2 = ANY(pg_blocking_pids($1))`,
      [pidWaiter, pidHolder],
    );
    if (res.rows.length > 0) {
      return res.rows[0];
    }
    await delay(25);
  }
  throw new Error(`Expected backend pid ${pidWaiter} to block on Lock held by pid ${pidHolder}`);
}

async function seedIsolatedUser(uid, roleHint = 'guest_teacher') {
  await observer.query('BEGIN');
  try {
    await observer.query(
      `INSERT INTO auth.users (id, instance_id, aud, role, email, is_anonymous)
       VALUES ($1, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', NULL, true)`,
      [uid],
    );
    await observer.query(
      `INSERT INTO public.profiles (id, last_role_hint, display_name)
       VALUES ($1, $2, $3)`,
      [uid, roleHint, `Conc_${runId}_${uid.slice(0, 4)}`],
    );
    await observer.query('COMMIT');
    seededUserIds.push(uid);
  } catch (err) {
    try {
      await observer.query('ROLLBACK');
    } catch {
      // Preserve original seeding error
    }
    throw err;
  }
}

async function seedReadyQuiz(ownerAuthId, title) {
  const quizId = crypto.randomUUID();
  const opt1 = crypto.randomUUID();
  const opt2 = crypto.randomUUID();
  const q1 = crypto.randomUUID();

  await observer.query('BEGIN');
  try {
    await observer.query(
      `INSERT INTO public.quizzes (id, owner_auth_id, title, subject, grade_level, game_mode, default_competition_mode, status)
       VALUES ($1, $2, $3, 'Science', 'junior_high', 'quick-quiz', 'team_battle', 'ready')`,
      [quizId, ownerAuthId, title],
    );
    await observer.query(
      `INSERT INTO public.quiz_questions (id, quiz_id, order_index, question_type, prompt, correct_answer)
       VALUES ($1, $2, 0, 'multiple_choice', '2 + 2 = ?', to_jsonb($3::text))`,
      [q1, quizId, opt1],
    );
    await observer.query(
      `INSERT INTO public.question_options (id, question_id, order_index, label, is_correct)
       VALUES ($1, $3, 0, '4', true), ($2, $3, 1, '5', false)`,
      [opt1, opt2, q1],
    );
    await observer.query('COMMIT');
    seededQuizIds.push(quizId);
    return quizId;
  } catch (err) {
    try {
      await observer.query('ROLLBACK');
    } catch {
      // Preserve original seeding error
    }
    throw err;
  }
}

async function main(tracker) {
  if (!clientA || !clientB || !observer) {
    throw new Error('All three PostgreSQL sessions (clientA, clientB, observer) are required before seeding fixtures.');
  }
  await Promise.all([clientA.connect(), clientB.connect(), observer.connect()]);

  identityObs = await queryBackendIdentity(observer);
  tracker.setObserverIdentity(identityObs);

  identityA = await queryBackendIdentity(clientA);
  tracker.register(identityA, 'clientA');

  identityB = await queryBackendIdentity(clientB);
  tracker.register(identityB, 'clientB');

  const pidA = identityA.pid;
  const pidB = identityB.pid;
  const pidObs = identityObs.pid;

  assert.notEqual(pidA, pidB, 'clientA and clientB must use distinct PostgreSQL backend PIDs');
  assert.notEqual(pidA, pidObs, 'clientA and observer must use distinct PostgreSQL backend PIDs');
  assert.notEqual(pidB, pidObs, 'clientB and observer must use distinct PostgreSQL backend PIDs');
  console.log(`Verified independent PG sessions: pidA=${pidA}, pidB=${pidB}, pidObserver=${pidObs}`);

  // Seed isolated users & quiz via observer
  const hostA = crypto.randomUUID();
  const hostB = crypto.randomUUID();
  const player1 = crypto.randomUUID();
  const player2 = crypto.randomUUID();
  const player3 = crypto.randomUUID();

  for (const uid of [hostA, hostB, player1, player2, player3]) {
    await seedIsolatedUser(uid, 'guest_teacher');
  }

  const quizId = await seedReadyQuiz(hostA, `Concurrent Test Quiz ${runId}`);

  // --------------------------------------------------------------------------
  // Scenario 1: Parallel create_room with SAME key + IDENTICAL payload
  // --------------------------------------------------------------------------
  const keyIdentical = `conc_idem_same_${runId}`;
  seededIdemKeys.push(keyIdentical);

  await clientA.query('BEGIN');
  const resA1 = await clientA.query(
    `SELECT public.create_room($1, $2, $3, 'team_battle', '{"a":1,"b":2}'::jsonb, 2, 2) AS payload`,
    [hostA, quizId, keyIdentical],
  );
  const room1Id = resA1.rows[0].payload.roomId;
  seededRoomIds.push(room1Id);

  const pendingB1 = observePending(
    clientB.query(
      `SELECT public.create_room($1, $2, $3, 'team_battle', '{"b":2,"a":1}'::jsonb, 2, 2) AS payload`,
      [hostA, quizId, keyIdentical],
    ),
  );
  await waitForLockWait(pidB, pidA);
  await clientA.query('COMMIT');
  const resB1 = await pendingB1;

  assert.equal(resA1.rows[0].payload.idempotentHit, false);
  assert.equal(resB1.rows[0].payload.idempotentHit, true);
  assert.equal(resB1.rows[0].payload.roomId, room1Id);
  assert.equal(resB1.rows[0].payload.roomCode, resA1.rows[0].payload.roomCode);

  // --------------------------------------------------------------------------
  // Scenario 2: Parallel create_room with SAME key + DIFFERENT payload
  // --------------------------------------------------------------------------
  const keyMismatch = `conc_idem_diff_${runId}`;
  seededIdemKeys.push(keyMismatch);

  await clientA.query('BEGIN');
  const resA2 = await clientA.query(
    `SELECT public.create_room($1, $2, $3, 'individual', '{}'::jsonb, 10, 2) AS payload`,
    [hostA, quizId, keyMismatch],
  );
  seededRoomIds.push(resA2.rows[0].payload.roomId);

  const pendingB2 = observePending(
    clientB.query(
      `SELECT public.create_room($1, $2, $3, 'individual', '{}'::jsonb, 20, 2) AS payload`,
      [hostA, quizId, keyMismatch],
    ),
  );
  await waitForLockWait(pidB, pidA);
  await clientA.query('COMMIT');

  await assertPgError(pendingB2, '22023', /idempotency_key_payload_mismatch/);

  const mismatchRoomsRes = await observer.query(
    `SELECT COUNT(*)::int AS cnt
       FROM public.room_creation_idempotency i
       JOIN public.rooms r ON r.id = i.room_id
      WHERE i.idempotency_key = ANY($1)`,
    [[keyIdentical, keyMismatch]],
  );
  assert.equal(mismatchRoomsRes.rows[0].cnt, 2);

  // --------------------------------------------------------------------------
  // Scenario 3: Competitor claims key, holds lock, ROLLBACK -> Session B
  // wins claim with actual_claim_time >= t_before_rollback and full 24h/7d TTL
  // --------------------------------------------------------------------------
  const keyRollback = `conc_idem_rb_${runId}`;
  seededIdemKeys.push(keyRollback);

  await clientA.query('BEGIN');
  await clientA.query(
    `SELECT public.create_room($1, $2, $3, 'individual', '{}'::jsonb, 10, 2)`,
    [hostA, quizId, keyRollback],
  );

  const tBStart = Date.now();
  const pendingB3 = observePending(
    clientB.query(
      `SELECT public.create_room($1, $2, $3, 'individual', '{}'::jsonb, 10, 2) AS payload`,
      [hostA, quizId, keyRollback],
    ),
  );
  await waitForLockWait(pidB, pidA);
  await delay(1200);
  const tBeforeRbRes = await observer.query('SELECT pg_catalog.clock_timestamp() AS ts');
  const tBeforeRollback = new Date(tBeforeRbRes.rows[0].ts).getTime();

  await clientA.query('ROLLBACK');
  const resB3 = await pendingB3;
  const rbRoomId = resB3.rows[0].payload.roomId;
  seededRoomIds.push(rbRoomId);
  assert.equal(resB3.rows[0].payload.idempotentHit, false);

  const idemRowRes = await observer.query(
    `SELECT created_at, expires_at, retention_until
       FROM public.room_creation_idempotency
      WHERE idempotency_key = $1`,
    [keyRollback],
  );
  const createdMs = new Date(idemRowRes.rows[0].created_at).getTime();
  const expiresMs = new Date(idemRowRes.rows[0].expires_at).getTime();
  const retentionMs = new Date(idemRowRes.rows[0].retention_until).getTime();

  assert.ok(createdMs >= tBeforeRollback - 50 && createdMs > tBStart);
  assert.equal(expiresMs - createdMs, 24 * 60 * 60 * 1000);
  assert.equal(retentionMs - createdMs, 7 * 24 * 60 * 60 * 1000);

  // --------------------------------------------------------------------------
  // Scenario 4: Lock-wait crossing expires_at (v_decision_now > expires_at)
  // --------------------------------------------------------------------------
  const keyCrossExpiry = `conc_idem_exp_${runId}`;
  seededIdemKeys.push(keyCrossExpiry);

  const seededRoomExp = await observer.query(
    `SELECT public.create_room($1, $2, $3, 'individual', '{}'::jsonb, 10, 2) AS payload`,
    [hostA, quizId, keyCrossExpiry],
  );
  seededRoomIds.push(seededRoomExp.rows[0].payload.roomId);

  // Session A holds update lock on room_creation_idempotency while expires_at is +1s away
  await clientA.query('BEGIN');
  await clientA.query(
    `UPDATE public.room_creation_idempotency
        SET expires_at = pg_catalog.clock_timestamp() + interval '1 second',
            retention_until = pg_catalog.clock_timestamp() + interval '7 days'
      WHERE idempotency_key = $1`,
    [keyCrossExpiry],
  );

  // Session B enters BEFORE expires_at, blocks waiting on Session A
  const pendingBExp = observePending(
    clientB.query(
      `SELECT public.create_room($1, $2, $3, 'individual', '{}'::jsonb, 10, 2) AS payload`,
      [hostA, quizId, keyCrossExpiry],
    ),
  );
  await waitForLockWait(pidB, pidA);
  // Hold Session A past expires_at (+1.6s), then commit
  await delay(1600);
  await clientA.query('COMMIT');
  await assertPgError(pendingBExp, 'P0001', /idempotency_key_expired/);

  // --------------------------------------------------------------------------
  // Scenario 5 & 6: Room deleted before TTL -> idempotency_result_unavailable;
  // cleanup before retention_until preserves tombstone; after retention_until removes it
  // --------------------------------------------------------------------------
  await observer.query('DELETE FROM public.rooms WHERE id = $1', [rbRoomId]);
  await assertPgError(
    clientB.query(
      `SELECT public.create_room($1, $2, $3, 'individual', '{}'::jsonb, 10, 2)`,
      [hostA, quizId, keyRollback],
    ),
    'P0001',
    /idempotency_result_unavailable/,
  );

  await observer.query(
    `UPDATE public.room_creation_idempotency
        SET created_at = clk.ref_now - interval '25 hours',
            expires_at = clk.ref_now - interval '1 hour',
            retention_until = clk.ref_now + interval '143 hours'
       FROM (SELECT pg_catalog.clock_timestamp() AS ref_now) AS clk
      WHERE idempotency_key = $1`,
    [keyRollback],
  );
  const earlyCleanup = await observer.query(
    `DELETE FROM public.room_creation_idempotency
      WHERE idempotency_key = $1
        AND retention_until < pg_catalog.clock_timestamp()`,
    [keyRollback],
  );
  assert.equal(earlyCleanup.rowCount, 0);

  await observer.query(
    `UPDATE public.room_creation_idempotency
        SET created_at = clk.ref_now - interval '7 days 1 minute',
            expires_at = clk.ref_now - interval '6 days 1 minute',
            retention_until = clk.ref_now - interval '1 minute'
       FROM (SELECT pg_catalog.clock_timestamp() AS ref_now) AS clk
      WHERE idempotency_key = $1`,
    [keyRollback],
  );
  const lateCleanup = await observer.query(
    `DELETE FROM public.room_creation_idempotency
      WHERE idempotency_key = $1
        AND retention_until < pg_catalog.clock_timestamp()`,
    [keyRollback],
  );
  assert.equal(lateCleanup.rowCount, 1);

  // --------------------------------------------------------------------------
  // Scenario 7: Concurrent join_room_by_code reaching max_players (room1Id max_players=2)
  // --------------------------------------------------------------------------
  const p1Join = await clientA.query(
    `SELECT public.join_room_by_code($1, $2, 'StarFox', '🦊') AS payload`,
    [player1, resA1.rows[0].payload.roomCode],
  );
  const p1RpId = p1Join.rows[0].payload.roomPlayerId;

  await clientA.query('BEGIN');
  await clientA.query(
    `SELECT public.join_room_by_code($1, $2, 'Phoenix', '🦉') AS payload`,
    [player2, resA1.rows[0].payload.roomCode],
  );
  const joinFullB = observePending(
    clientB.query(
      `SELECT public.join_room_by_code($1, $2, 'Griffin', '🐯') AS payload`,
      [player3, resA1.rows[0].payload.roomCode],
    ),
  );
  await waitForLockWait(pidB, pidA);
  await clientA.query('COMMIT');
  await assertPgError(joinFullB, 'P0001', /room_full/);

  const capCountRes = await observer.query(
    `SELECT COUNT(*)::int AS cnt
       FROM public.room_players
      WHERE room_id = $1
        AND left_at IS NULL
        AND connection_status <> 'kicked'`,
    [room1Id],
  );
  assert.equal(capCountRes.rows[0].cnt, 2);

  // --------------------------------------------------------------------------
  // Scenario 8: Concurrent duplicate case-insensitive nickname on non-full room
  // --------------------------------------------------------------------------
  const keyNickRoom = `conc_nick_room_${runId}`;
  seededIdemKeys.push(keyNickRoom);
  const nickRoomRes = await observer.query(
    `SELECT public.create_room($1, $2, $3, 'individual', '{}'::jsonb, 10, 2) AS payload`,
    [hostA, quizId, keyNickRoom],
  );
  const nickRoomCode = nickRoomRes.rows[0].payload.roomCode;
  seededRoomIds.push(nickRoomRes.rows[0].payload.roomId);

  await clientA.query('BEGIN');
  await clientA.query(
    `SELECT public.join_room_by_code($1, $2, 'Orion', '🦉') AS payload`,
    [player2, nickRoomCode],
  );
  const joinDupB = observePending(
    clientB.query(
      `SELECT public.join_room_by_code($1, $2, 'orion', '🐯') AS payload`,
      [player3, nickRoomCode],
    ),
  );
  await waitForLockWait(pidB, pidA);
  await clientA.query('COMMIT');
  await assertPgError(joinDupB, '23505', /nickname_taken/);

  // --------------------------------------------------------------------------
  // Scenario 9: Concurrent assign_team (purple vs blue) on Player 1
  // --------------------------------------------------------------------------
  const purpleId = resA1.rows[0].payload.teams[0].id;
  const blueId = resA1.rows[0].payload.teams[1].id;

  await clientA.query('BEGIN');
  await clientA.query(`SET LOCAL ROLE authenticated`);
  await clientA.query(`SELECT set_config('request.jwt.claim.sub', $1, true)`, [player1]);
  await clientA.query(
    `SELECT public.assign_team($1, $2, NULL)`,
    [room1Id, purpleId],
  );

  const assignB = observePending(
    (async () => {
      await clientB.query('BEGIN');
      try {
        await clientB.query(`SET LOCAL ROLE authenticated`);
        await clientB.query(`SELECT set_config('request.jwt.claim.sub', $1, true)`, [player1]);
        const r = await clientB.query(`SELECT public.assign_team($1, $2, NULL) AS payload`, [room1Id, blueId]);
        await clientB.query('COMMIT');
        return r;
      } catch (err) {
        try {
          await clientB.query('ROLLBACK');
        } catch {
          // Ignore rollback failure on aborted tx
        }
        throw err;
      }
    })(),
  );

  await waitForLockWait(pidB, pidA);
  await clientA.query('COMMIT');
  await assignB;

  const tmCountRes = await observer.query(
    `SELECT COUNT(*)::int AS cnt FROM public.team_members WHERE room_id = $1 AND room_player_id = $2`,
    [room1Id, p1RpId],
  );
  assert.equal(tmCountRes.rows[0].cnt, 1);

  // --------------------------------------------------------------------------
  // Scenario 10: Concurrent rejoin after leave_room (same room_player_id, left_at = NULL)
  // --------------------------------------------------------------------------
  await clientA.query('BEGIN');
  await clientA.query(`SET LOCAL ROLE authenticated`);
  await clientA.query(`SELECT set_config('request.jwt.claim.sub', $1, true)`, [player1]);
  await clientA.query(`SELECT public.leave_room($1)`, [room1Id]);
  await clientA.query('COMMIT');

  await clientA.query('BEGIN');
  const rjA = await clientA.query(
    `SELECT public.join_room_by_code($1, $2, 'StarFoxRejoin', '🦊') AS payload`,
    [player1, resA1.rows[0].payload.roomCode],
  );
  const rejoinB = observePending(
    clientB.query(
      `SELECT public.join_room_by_code($1, $2, 'StarFoxRejoin', '🦊') AS payload`,
      [player1, resA1.rows[0].payload.roomCode],
    ),
  );
  await waitForLockWait(pidB, pidA);
  await clientA.query('COMMIT');
  const rjB = await rejoinB;
  assert.equal(rjA.rows[0].payload.joinKind, 'rejoin');
  assert.equal(rjB.rows[0].payload.joinKind, 'reconnect');
  assert.equal(rjA.rows[0].payload.roomPlayerId, p1RpId);
  assert.equal(rjB.rows[0].payload.roomPlayerId, p1RpId);

  // --------------------------------------------------------------------------
  // Scenario 11: Concurrent kick_room_player vs reconnect
  // --------------------------------------------------------------------------
  await clientA.query('BEGIN');
  await clientA.query(
    `SELECT public.kick_room_player($1, $2, $3)`,
    [hostA, room1Id, p1RpId],
  );
  const reconnB = observePending(
    clientB.query(
      `SELECT public.join_room_by_code($1, $2, 'StarFoxRejoin', '🦊') AS payload`,
      [player1, resA1.rows[0].payload.roomCode],
    ),
  );
  await waitForLockWait(pidB, pidA);
  await clientA.query('COMMIT');
  await assertPgError(reconnB, '42501', /player_kicked/);

  // --------------------------------------------------------------------------
  // Scenario 12: Concurrent prepare_rematch_lobby -> single code regeneration
  // --------------------------------------------------------------------------
  await observer.query(
    `INSERT INTO public.game_sessions (room_id, quiz_id, host_auth_id, game_mode, competition_mode, phase, total_questions, config_snapshot)
     VALUES ($1, $2, $3, 'quick-quiz', 'team_battle', 'finished', 1, '{}'::jsonb)`,
    [room1Id, quizId, hostA],
  );
  await observer.query(`UPDATE public.rooms SET status = 'completed' WHERE id = $1`, [room1Id]);

  await clientA.query('BEGIN');
  const remA = await clientA.query(`SELECT public.prepare_rematch_lobby($1, $2) AS payload`, [hostA, room1Id]);
  const remB = observePending(
    clientB.query(`SELECT public.prepare_rematch_lobby($1, $2) AS payload`, [hostA, room1Id]),
  );
  await waitForLockWait(pidB, pidA);
  await clientA.query('COMMIT');
  const resRemB = await remB;

  assert.equal(remA.rows[0].payload.codeRegenerated, true);
  assert.equal(resRemB.rows[0].payload.codeRegenerated, false);
  assert.equal(resRemB.rows[0].payload.alreadyPrepared, true);
  assert.equal(resRemB.rows[0].payload.roomCode, remA.rows[0].payload.roomCode);

  // --------------------------------------------------------------------------
  // Scenario 13: Cross-room assign_team rejection + concurrent leave_room vs assign_team
  // --------------------------------------------------------------------------
  const keyTeamRace = `conc_team_race_${runId}`;
  seededIdemKeys.push(keyTeamRace);
  const teamRaceRoomRes = await observer.query(
    `SELECT public.create_room($1, $2, $3, 'team_battle', '{}'::jsonb, 10, 2) AS payload`,
    [hostA, quizId, keyTeamRace],
  );
  const teamRaceRoomId = teamRaceRoomRes.rows[0].payload.roomId;
  const teamRaceCode = teamRaceRoomRes.rows[0].payload.roomCode;
  const trPurpleId = teamRaceRoomRes.rows[0].payload.teams[0].id;
  seededRoomIds.push(teamRaceRoomId);

  const trP1Join = await observer.query(
    `SELECT public.join_room_by_code($1, $2, 'RacePilot', '🦊') AS payload`,
    [player1, teamRaceCode],
  );
  const trP1RpId = trP1Join.rows[0].payload.roomPlayerId;

  await assertPgError(
    (async () => {
      await clientA.query('BEGIN');
      await clientA.query('SET LOCAL ROLE authenticated');
      await clientA.query(`SELECT set_config('request.jwt.claim.sub', $1, true)`, [hostA]);
      try {
        return await clientA.query(
          `SELECT public.assign_team($1, $2, $3)`,
          [teamRaceRoomId, purpleId, trP1RpId],
        );
      } finally {
        await clientA.query('ROLLBACK');
      }
    })(),
    'P0002',
    /team_not_in_room/,
  );

  await clientA.query('BEGIN');
  await clientA.query('SET LOCAL ROLE authenticated');
  await clientA.query(`SELECT set_config('request.jwt.claim.sub', $1, true)`, [player1]);
  await clientA.query(`SELECT public.leave_room($1)`, [teamRaceRoomId]);

  const assignWhileLeaving = observePending(
    (async () => {
      await clientB.query('BEGIN');
      await clientB.query('SET LOCAL ROLE authenticated');
      await clientB.query(`SELECT set_config('request.jwt.claim.sub', $1, true)`, [hostA]);
      try {
        const res = await clientB.query(
          `SELECT public.assign_team($1, $2, $3) AS payload`,
          [teamRaceRoomId, trPurpleId, trP1RpId],
        );
        await clientB.query('COMMIT');
        return res;
      } catch (err) {
        try {
          await clientB.query('ROLLBACK');
        } catch {
          // Ignore rollback failure on aborted tx
        }
        throw err;
      }
    })(),
  );

  await waitForLockWait(pidB, pidA);
  await clientA.query('COMMIT');
  await assertPgError(assignWhileLeaving, '42501', /player_inactive_or_kicked/);

  const orphanTmRes = await observer.query(
    `SELECT COUNT(*)::int AS cnt
       FROM public.team_members
      WHERE room_id = $1 AND room_player_id = $2`,
    [teamRaceRoomId, trP1RpId],
  );
  assert.equal(orphanTmRes.rows[0].cnt, 0);

  // --------------------------------------------------------------------------
  // Scenario 14: anonymize_and_prepare_account_deletion vs create_room (both lock orders)
  // --------------------------------------------------------------------------
  const hostDelA = crypto.randomUUID();
  const hostDelB = crypto.randomUUID();
  await seedIsolatedUser(hostDelA, 'guest_teacher');
  await seedIsolatedUser(hostDelB, 'guest_teacher');
  const quizDelA = await seedReadyQuiz(hostDelA, `Concurrent DelA Quiz ${runId}`);
  const quizDelB = await seedReadyQuiz(hostDelB, `Concurrent DelB Quiz ${runId}`);

  // 14A: anonymize holds profiles FOR UPDATE first -> create_room blocks and rejects 42501
  const keyDelCreateA = `conc_del_cra_${runId}`;
  seededIdemKeys.push(keyDelCreateA);

  await clientA.query('BEGIN');
  await clientA.query(`SELECT public.anonymize_and_prepare_account_deletion($1)`, [hostDelA]);
  const blockedCreateA = observePending(
    clientB.query(
      `SELECT public.create_room($1, $2, $3, 'individual', '{}'::jsonb, 10, 2) AS payload`,
      [hostDelA, quizDelA, keyDelCreateA],
    ),
  );
  await waitForLockWait(pidB, pidA);
  await clientA.query('COMMIT');
  await assertPgError(blockedCreateA, '42501', /account_deletion_pending/);

  const noRoomDelARes = await observer.query(
    `SELECT COUNT(*)::int AS cnt FROM public.rooms WHERE host_auth_id = $1`,
    [hostDelA],
  );
  assert.equal(noRoomDelARes.rows[0].cnt, 0);

  const noIdemDelARes = await observer.query(
    `SELECT COUNT(*)::int AS cnt FROM public.room_creation_idempotency WHERE idempotency_key = $1`,
    [keyDelCreateA],
  );
  assert.equal(noIdemDelARes.rows[0].cnt, 0);

  // 14B: create_room holds profiles FOR KEY SHARE first -> anonymize waits, commits & closes room
  const keyDelCreateB1 = `conc_del_crb1_${runId}`;
  const keyDelCreateB2 = `conc_del_crb2_${runId}`;
  seededIdemKeys.push(keyDelCreateB1, keyDelCreateB2);

  await clientB.query('BEGIN');
  const inFlightCreateB = await clientB.query(
    `SELECT public.create_room($1, $2, $3, 'individual', '{}'::jsonb, 10, 2) AS payload`,
    [hostDelB, quizDelB, keyDelCreateB1],
  );
  const inFlightRoomId = inFlightCreateB.rows[0].payload.roomId;
  seededRoomIds.push(inFlightRoomId);

  const pendingAnonHostB = observePending(
    clientA.query(
      `SELECT public.anonymize_and_prepare_account_deletion($1) AS payload`,
      [hostDelB],
    ),
  );
  await waitForLockWait(pidA, pidB);
  await clientB.query('COMMIT');
  const anonHostBRes = await pendingAnonHostB;
  assert.equal(anonHostBRes.rows[0].payload.status, 'prepared');
  assert.equal(anonHostBRes.rows[0].payload.closedRoomsCount, 1);

  const closedRoomCheck = await observer.query(
    `SELECT status, host_auth_id FROM public.rooms WHERE id = $1`,
    [inFlightRoomId],
  );
  assert.equal(closedRoomCheck.rows[0].status, 'closed');
  assert.equal(closedRoomCheck.rows[0].host_auth_id, null);

  await assertPgError(
    clientB.query(
      `SELECT public.create_room($1, $2, $3, 'individual', '{}'::jsonb, 10, 2)`,
      [hostDelB, quizDelB, keyDelCreateB2],
    ),
    '42501',
    /account_deletion_pending/,
  );

  // --------------------------------------------------------------------------
  // Scenario 15: anonymize_and_prepare_account_deletion vs join_room_by_code (both lock orders)
  // --------------------------------------------------------------------------
  const keyJoinDelRoom = `conc_jdel_rm_${runId}`;
  seededIdemKeys.push(keyJoinDelRoom);
  const room15Res = await observer.query(
    `SELECT public.create_room($1, $2, $3, 'individual', '{}'::jsonb, 10, 2) AS payload`,
    [hostA, quizId, keyJoinDelRoom],
  );
  const room15Id = room15Res.rows[0].payload.roomId;
  const room15Code = room15Res.rows[0].payload.roomCode;
  seededRoomIds.push(room15Id);

  const playerDelA = crypto.randomUUID();
  const playerDelB = crypto.randomUUID();
  await seedIsolatedUser(playerDelA, 'guest_player');
  await seedIsolatedUser(playerDelB, 'guest_player');

  // 15A: anonymize holds profiles FOR UPDATE first -> join_room_by_code blocks & rejects 42501
  await clientA.query('BEGIN');
  await clientA.query(`SELECT public.anonymize_and_prepare_account_deletion($1)`, [playerDelA]);
  const blockedJoinA = observePending(
    clientB.query(
      `SELECT public.join_room_by_code($1, $2, 'PendingJoinA', '🚀')`,
      [playerDelA, room15Code],
    ),
  );
  await waitForLockWait(pidB, pidA);
  await clientA.query('COMMIT');
  await assertPgError(blockedJoinA, '42501', /account_deletion_pending/);

  const noJoinDelARes = await observer.query(
    `SELECT COUNT(*)::int AS cnt FROM public.room_players WHERE room_id = $1`,
    [room15Id],
  );
  assert.equal(noJoinDelARes.rows[0].cnt, 0);

  // 15B: join_room_by_code holds profiles FOR KEY SHARE first -> anonymize waits, commits & scrubs player
  await clientB.query('BEGIN');
  const inFlightJoinRes = await clientB.query(
    `SELECT public.join_room_by_code($1, $2, 'InFlightJoin', '🦊') AS payload`,
    [playerDelB, room15Code],
  );
  const inFlightRpId = inFlightJoinRes.rows[0].payload.roomPlayerId;

  const pendingAnonPlayerB = observePending(
    clientA.query(
      `SELECT public.anonymize_and_prepare_account_deletion($1) AS payload`,
      [playerDelB],
    ),
  );
  await waitForLockWait(pidA, pidB);
  await clientB.query('COMMIT');
  const anonPlayerBRes = await pendingAnonPlayerB;
  assert.equal(anonPlayerBRes.rows[0].payload.status, 'prepared');
  assert.equal(anonPlayerBRes.rows[0].payload.anonymizedPlayerRowsCount, 1);

  const scrubbedRpCheck = await observer.query(
    `SELECT auth_user_id, is_connected, connection_status
       FROM public.room_players
      WHERE id = $1`,
    [inFlightRpId],
  );
  assert.equal(scrubbedRpCheck.rows[0].auth_user_id, null);
  assert.equal(scrubbedRpCheck.rows[0].is_connected, false);
  assert.equal(scrubbedRpCheck.rows[0].connection_status, 'disconnected');

  await assertPgError(
    clientB.query(
      `SELECT public.join_room_by_code($1, $2, 'PostAnonRetry', '🦊')`,
      [playerDelB, room15Code],
    ),
    '42501',
    /account_deletion_pending/,
  );

  // --------------------------------------------------------------------------
  // Scenario 16: DELETE FROM public.profiles (BEFORE DELETE trigger) vs create_room & join_room_by_code
  // --------------------------------------------------------------------------
  const userHardDelA = crypto.randomUUID();
  const userHardDelB = crypto.randomUUID();
  await seedIsolatedUser(userHardDelA, 'guest_teacher');
  await seedIsolatedUser(userHardDelB, 'guest_player');
  const quizHardDelA = await seedReadyQuiz(userHardDelA, `Concurrent HardDelA Quiz ${runId}`);

  // 16A: DELETE FROM public.profiles locks FOR UPDATE first -> create_room blocks & rejects P0002 profile_required
  const keyHardDelCreate = `conc_hdel_cr_${runId}`;
  seededIdemKeys.push(keyHardDelCreate);

  await clientA.query('BEGIN');
  await clientA.query(`DELETE FROM public.profiles WHERE id = $1`, [userHardDelA]);
  const blockedHardCreate = observePending(
    clientB.query(
      `SELECT public.create_room($1, $2, $3, 'individual', '{}'::jsonb, 10, 2)`,
      [userHardDelA, quizHardDelA, keyHardDelCreate],
    ),
  );
  await waitForLockWait(pidB, pidA);
  await clientA.query('COMMIT');
  await assertPgError(blockedHardCreate, 'P0002', /profile_required/);

  const noHardIdemRes = await observer.query(
    `SELECT COUNT(*)::int AS cnt FROM public.room_creation_idempotency WHERE idempotency_key = $1`,
    [keyHardDelCreate],
  );
  assert.equal(noHardIdemRes.rows[0].cnt, 0);

  // 16B: join_room_by_code holds profiles FOR KEY SHARE first -> DELETE FROM public.profiles waits, trigger anonymizes, retry rejects P0002
  await clientB.query('BEGIN');
  const hardJoinRes = await clientB.query(
    `SELECT public.join_room_by_code($1, $2, 'HardDelInFlight', '🐼') AS payload`,
    [userHardDelB, room15Code],
  );
  const hardRpId = hardJoinRes.rows[0].payload.roomPlayerId;

  const pendingHardDeleteB = observePending(
    clientA.query(`DELETE FROM public.profiles WHERE id = $1`, [userHardDelB]),
  );
  await waitForLockWait(pidA, pidB);
  await clientB.query('COMMIT');
  await pendingHardDeleteB;

  const scrubbedHardRp = await observer.query(
    `SELECT auth_user_id, is_connected, connection_status
       FROM public.room_players
      WHERE id = $1`,
    [hardRpId],
  );
  assert.equal(scrubbedHardRp.rows[0].auth_user_id, null);
  assert.equal(scrubbedHardRp.rows[0].is_connected, false);
  assert.equal(scrubbedHardRp.rows[0].connection_status, 'disconnected');

  await assertPgError(
    clientB.query(
      `SELECT public.join_room_by_code($1, $2, 'HardDelRetry', '🐼')`,
      [userHardDelB, room15Code],
    ),
    'P0002',
    /profile_required/,
  );

  // --------------------------------------------------------------------------
  // Final Global Database Invariant Checks across all seeded rooms & keys
  // --------------------------------------------------------------------------
  const overCapRes = await observer.query(
    `SELECT r.id, r.max_players,
            COUNT(rp.id) FILTER (WHERE rp.left_at IS NULL AND rp.connection_status <> 'kicked')::int AS active_cnt
       FROM public.rooms r
       LEFT JOIN public.room_players rp ON rp.room_id = r.id
      WHERE r.id = ANY($1)
      GROUP BY r.id, r.max_players
     HAVING COUNT(rp.id) FILTER (WHERE rp.left_at IS NULL AND rp.connection_status <> 'kicked') > r.max_players`,
    [seededRoomIds],
  );
  assert.equal(overCapRes.rows.length, 0, 'No seeded room may exceed max_players');

  const dupTeamMemberRes = await observer.query(
    `SELECT room_id, room_player_id, COUNT(*)::int AS cnt
       FROM public.team_members
      WHERE room_id = ANY($1)
      GROUP BY room_id, room_player_id
     HAVING COUNT(*) > 1`,
    [seededRoomIds],
  );
  assert.equal(dupTeamMemberRes.rows.length, 0, 'No player may hold multiple team_members rows');

  const crossRoomTmRes = await observer.query(
    `SELECT COUNT(*)::int AS cnt
       FROM public.team_members tm
       JOIN public.teams t ON t.id = tm.team_id
       JOIN public.room_players rp ON rp.id = tm.room_player_id
      WHERE tm.room_id = ANY($1)
        AND (t.room_id <> tm.room_id OR rp.room_id <> tm.room_id)`,
    [seededRoomIds],
  );
  assert.equal(crossRoomTmRes.rows[0].cnt, 0, 'Zero cross-room team_members relations allowed');

  const dupIdemRoomRes = await observer.query(
    `SELECT room_id, COUNT(*)::int AS cnt
       FROM public.room_creation_idempotency
      WHERE idempotency_key = ANY($1)
        AND room_id IS NOT NULL
      GROUP BY room_id
     HAVING COUNT(*) > 1`,
    [seededIdemKeys],
  );
  assert.equal(dupIdemRoomRes.rows.length, 0);

  console.log('All multi-connection concurrent Sprint 3B.2B-3 scenarios (1-16) passed!');
}

async function deleteSeededFixturesWithConfig(PgClient, pgClientConfig) {
  if (
    seededIdemKeys.length === 0 &&
    seededRoomIds.length === 0 &&
    seededQuizIds.length === 0 &&
    seededUserIds.length === 0
  ) {
    return;
  }

  const cleanupClient = new PgClient(pgClientConfig);
  let deleteError = null;
  let disconnectError = null;

  try {
    await cleanupClient.connect();
    if (seededIdemKeys.length > 0) {
      await cleanupClient.query('DELETE FROM public.room_creation_idempotency WHERE idempotency_key = ANY($1)', [
        seededIdemKeys,
      ]);
    }
    if (seededRoomIds.length > 0) {
      await cleanupClient.query('DELETE FROM public.rooms WHERE id = ANY($1)', [seededRoomIds]);
    }
    if (seededQuizIds.length > 0) {
      await cleanupClient.query('DELETE FROM public.quizzes WHERE id = ANY($1)', [seededQuizIds]);
    }
    if (seededUserIds.length > 0) {
      await cleanupClient.query('DELETE FROM auth.users WHERE id = ANY($1)', [seededUserIds]);
    }
  } catch (err) {
    deleteError = err;
  } finally {
    try {
      await endClientGracefully(cleanupClient, 5000, 'fixture-cleanup');
    } catch (err) {
      disconnectError = err;
    }
  }

  if (deleteError && disconnectError) {
    const combined = new Error(
      `Fixture delete failed (${deleteError instanceof Error ? deleteError.message : String(deleteError)}) AND cleanup disconnect failed (${disconnectError instanceof Error ? disconnectError.message : String(disconnectError)})`,
      { cause: deleteError },
    );
    combined.deleteError = deleteError;
    combined.disconnectError = disconnectError;
    throw combined;
  }
  if (deleteError) {
    throw deleteError;
  }
  if (disconnectError) {
    throw disconnectError;
  }
}

async function runCliHarness() {
  const STAGING_DATABASE_URL = process.env.STAGING_DATABASE_URL;

  if (!STAGING_DATABASE_URL || !STAGING_DATABASE_URL.trim()) {
    console.error(
      'Refusing to run: STAGING_DATABASE_URL is required and must target a disposable staging PostgreSQL database only (no DATABASE_URL fallback).',
    );
    process.exit(1);
  }

  let PgClient;
  try {
    ({ Client: PgClient } = await import('pg'));
  } catch {
    console.error('Missing dependency `pg`. Install it in a test runner environment (`npm i --no-save pg`) before executing this staging harness.');
    process.exit(1);
  }

  let stagingUrl;
  try {
    stagingUrl = new URL(STAGING_DATABASE_URL.trim());
  } catch {
    console.error('Refusing to run: STAGING_DATABASE_URL must be a valid PostgreSQL connection URL.');
    process.exit(1);
  }
  stagingUrl.searchParams.delete('sslmode');

  const pgClientConfig = {
    connectionString: stagingUrl.toString(),
    ssl: {
      ca: readFileSync('C:/Users/Amir/Downloads/prod-ca-2021.crt', 'utf8'),
      rejectUnauthorized: true,
    },
  };

  clientA = new PgClient(pgClientConfig);
  clientB = new PgClient(pgClientConfig);
  observer = new PgClient(pgClientConfig);

  const tracker = createBackendTracker();

  await finalizeHarnessRun({
    mainFn: () => main(tracker),
    getClients: () => ({ clientA, clientB, observer, identityA, identityB }),
    getObserver: () => observer,
    tracker,
    deleteFixturesFn: () => deleteSeededFixturesWithConfig(PgClient, pgClientConfig),
  });
}

export function isExecutedAsMain(moduleUrl, entryArg = process.argv?.[1]) {
  if (!entryArg || typeof entryArg !== 'string') {
    return false;
  }
  try {
    return moduleUrl === pathToFileURL(realpathSync(resolve(entryArg))).href;
  } catch {
    return false;
  }
}

if (isExecutedAsMain(import.meta.url)) {
  await runCliHarness();
}
