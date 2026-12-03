import { describe, expect, it, vi } from 'vitest';
// @ts-expect-error -- concurrency harness is an untracked Node ESM .mjs file outside tsconfig allowJs scope
import { cleanupHarnessClient, createBackendTracker, endClientGracefully, finalizeHarnessRun, inspectHarnessBackend, isExecutedAsMain, queryBackendIdentity, terminateHarnessBackend, waitForBackendGone } from '../../../supabase/tests/concurrent_room_and_team_harness.mjs';

interface FakeBackendRow {
  pid: number;
  state: string;
  wait_event_type: string | null;
  backend_start: string;
}

interface FakePgEnvOptions {
  observerPid?: number | null;
  observerBackendStart?: string;
  initialBackends?: FakeBackendRow[];
  onCancel?: (
    row: FakeBackendRow,
    backends: Map<number, FakeBackendRow>,
  ) => boolean | Promise<boolean>;
  onTerminate?: (
    row: FakeBackendRow,
    backends: Map<number, FakeBackendRow>,
  ) => boolean | Promise<boolean>;
  onInspect?: (
    params: unknown[],
    backends: Map<number, FakeBackendRow>,
  ) => void | Promise<void>;
  observerEndBehavior?: () => void | Promise<void>;
}

function createFakePgEnvironment({
  observerPid = 900,
  observerBackendStart = '2026-11-28T06:00:00.000000+00',
  initialBackends = [],
  onCancel,
  onTerminate,
  onInspect,
  observerEndBehavior = async () => {},
}: FakePgEnvOptions = {}) {
  const backends = new Map<number, FakeBackendRow>();
  for (const row of initialBackends) {
    backends.set(row.pid, { ...row });
  }
  if (observerPid != null) {
    backends.set(observerPid, {
      pid: observerPid,
      state: 'active',
      wait_event_type: null,
      backend_start: observerBackendStart,
    });
  }

  const cancelCalls: Array<{ pid: number; allowedPids: number[]; backendStart: string | null }> = [];
  const terminateCalls: Array<{ pid: number; allowedPids: number[]; backendStart: string | null }> = [];
  const deletedTables: string[] = [];
  let observerEnded = false;

  const observer = {
    get ended() {
      return observerEnded;
    },
    query: vi.fn(async (sql: string, params: unknown[] = []) => {
      if (sql.includes('FROM pg_catalog.pg_stat_activity') && sql.includes('SELECT pid, state')) {
        if (onInspect) {
          await onInspect(params, backends);
        }
        const pid = params[0] as number;
        const backendStart = params[1] as string;
        const row = backends.get(pid);
        if (!row || typeof backendStart !== 'string' || row.backend_start !== backendStart) {
          return { rows: [] };
        }
        return { rows: [{ ...row }] };
      }

      if (sql.includes('pg_catalog.pg_cancel_backend(pid)')) {
        const pid = params[0] as number;
        const allowedPids = params[1] as number[];
        const backendStart = params[2] as string;
        cancelCalls.push({ pid, allowedPids, backendStart });
        const row = backends.get(pid);
        if (
          !row ||
          !allowedPids.includes(pid) ||
          pid === observerPid ||
          typeof backendStart !== 'string' ||
          row.backend_start !== backendStart
        ) {
          return { rows: [] };
        }
        const cancelled = onCancel ? await onCancel(row, backends) : true;
        return { rows: [{ cancelled }] };
      }

      if (sql.includes('pg_catalog.pg_terminate_backend(pid)')) {
        const pid = params[0] as number;
        const allowedPids = params[1] as number[];
        const backendStart = params[2] as string;
        terminateCalls.push({ pid, allowedPids, backendStart });
        const row = backends.get(pid);
        if (
          !row ||
          !allowedPids.includes(pid) ||
          pid === observerPid ||
          typeof backendStart !== 'string' ||
          row.backend_start !== backendStart
        ) {
          return { rows: [] };
        }
        const terminated = onTerminate ? await onTerminate(row, backends) : true;
        if (terminated) {
          backends.delete(pid);
        }
        return { rows: [{ terminated }] };
      }

      if (sql.startsWith('DELETE FROM')) {
        deletedTables.push(sql);
        return { rowCount: 1, rows: [] };
      }

      throw new Error(`Unexpected SQL in fake observer: ${sql}`);
    }),
    end: vi.fn(async () => {
      observerEnded = true;
      await observerEndBehavior();
    }),
  };

  return {
    backends,
    cancelCalls,
    terminateCalls,
    deletedTables,
    observer,
  };
}

function createFakeClient({
  onRollback,
  onEnd,
}: {
  onRollback?: () => unknown;
  onEnd?: () => unknown;
} = {}) {
  return {
    query: vi.fn(async (sql: string) => {
      if (sql === 'ROLLBACK' && onRollback) {
        return await onRollback();
      }
      return { rows: [] };
    }),
    end: vi.fn(async () => {
      if (onEnd) {
        await onEnd();
      }
    }),
  };
}

const FAST_OPTIONS = {
  rollbackTimeoutMs: 25,
  cancelGraceMs: 25,
  gracefulExitGraceMs: 20,
  endTimeoutMs: 100,
  goneTimeoutMs: 60,
  pollIntervalMs: 5,
};

describe('concurrent_room_and_team_harness cleanup lifecycle', () => {
  it('succeeds on rollback and graceful disconnect without pg_terminate_backend', async () => {
    const identityA = { pid: 101, backendStart: '2026-11-28T06:00:01.000000+00' };
    const env = createFakePgEnvironment({
      initialBackends: [
        { pid: 101, state: 'idle in transaction', wait_event_type: null, backend_start: identityA.backendStart },
      ],
    });
    const tracker = createBackendTracker();
    tracker.setObserverIdentity({ pid: 900, backendStart: '2026-11-28T06:00:00.000000+00' });
    tracker.register(identityA, 'clientA');

    const clientA = createFakeClient({
      onRollback: () => {
        const row = env.backends.get(101);
        if (row) row.state = 'idle';
      },
      onEnd: () => {
        env.backends.delete(101);
      },
    });

    await cleanupHarnessClient({
      client: clientA,
      identity: identityA,
      observer: env.observer,
      tracker,
      label: 'clientA',
      ...FAST_OPTIONS,
    });

    expect(clientA.query).toHaveBeenCalledWith('ROLLBACK');
    expect(clientA.end).toHaveBeenCalledTimes(1);
    expect(env.cancelCalls).toHaveLength(0);
    expect(env.terminateCalls).toHaveLength(0);
  });

  it('escalates to targeted pg_terminate_backend when backend remains idle (ClientRead) after client.end() under Session Pooler', async () => {
    const identityA = { pid: 201, backendStart: '2026-11-28T06:00:01.000000+00' };
    const env = createFakePgEnvironment({
      initialBackends: [
        { pid: 201, state: 'idle in transaction', wait_event_type: null, backend_start: identityA.backendStart },
      ],
    });
    const tracker = createBackendTracker();
    tracker.setObserverIdentity({ pid: 900, backendStart: '2026-11-28T06:00:00.000000+00' });
    tracker.register(identityA, 'clientA');

    const clientA = createFakeClient({
      onRollback: () => {
        const row = env.backends.get(201);
        if (row) {
          row.state = 'idle';
          row.wait_event_type = 'Client';
        }
      },
      onEnd: () => {
        // Simulates Supavisor Session Pooler keeping upstream PG session idle after client disconnect
      },
    });

    await cleanupHarnessClient({
      client: clientA,
      identity: identityA,
      observer: env.observer,
      tracker,
      label: 'clientA',
      ...FAST_OPTIONS,
    });

    expect(clientA.end).toHaveBeenCalledTimes(1);
    expect(env.terminateCalls).toHaveLength(1);
    expect(env.terminateCalls[0]).toEqual({
      pid: 201,
      allowedPids: [201],
      backendStart: identityA.backendStart,
    });
    expect(env.backends.has(201)).toBe(false);
    expect(env.backends.has(900)).toBe(true);
  });

  it('cancels a timed-out rollback, completes rollback, and stops the backend cleanly', async () => {
    const identityA = { pid: 301, backendStart: '2026-11-28T06:00:01.000000+00' };
    let releaseRollback!: () => void;
    const env = createFakePgEnvironment({
      initialBackends: [
        { pid: 301, state: 'active', wait_event_type: 'Lock', backend_start: identityA.backendStart },
      ],
      onCancel: (row) => {
        row.state = 'idle';
        row.wait_event_type = null;
        releaseRollback();
        return true;
      },
    });
    const tracker = createBackendTracker();
    tracker.setObserverIdentity({ pid: 900, backendStart: '2026-11-28T06:00:00.000000+00' });
    tracker.register(identityA, 'clientA');

    const clientA = createFakeClient({
      onRollback: () =>
        new Promise<void>((resolve) => {
          releaseRollback = resolve;
        }),
      onEnd: () => {
        env.backends.delete(301);
      },
    });

    await cleanupHarnessClient({
      client: clientA,
      identity: identityA,
      observer: env.observer,
      tracker,
      label: 'clientA',
      ...FAST_OPTIONS,
    });

    expect(env.cancelCalls).toHaveLength(1);
    expect(env.terminateCalls).toHaveLength(0);
    expect(clientA.end).toHaveBeenCalledTimes(1);
    expect(env.backends.has(301)).toBe(false);
  });

  it('rejects and skips fixture deletion when rollback times out and cancellation + termination fail', async () => {
    const identityA = { pid: 401, backendStart: '2026-11-28T06:00:01.000000+00' };
    let rejectRollback!: (err: Error) => void;
    const env = createFakePgEnvironment({
      initialBackends: [
        { pid: 401, state: 'active', wait_event_type: 'Lock', backend_start: identityA.backendStart },
      ],
      onCancel: () => false,
      onTerminate: () => {
        rejectRollback(new Error('permission denied'));
        return false;
      },
    });
    const tracker = createBackendTracker();
    tracker.setObserverIdentity({ pid: 900, backendStart: '2026-11-28T06:00:00.000000+00' });
    tracker.register(identityA, 'clientA');

    const clientA = createFakeClient({
      onRollback: () =>
        new Promise<void>((_, reject) => {
          rejectRollback = reject;
        }),
    });

    await expect(
      finalizeHarnessRun({
        mainFn: async () => {},
        getClients: () => ({ clientA, clientB: null, observer: env.observer, identityA, identityB: null }),
        tracker,
        deleteFixturesFn: async () => {
          await env.observer.query('DELETE FROM public.rooms');
        },
        cleanupOptions: FAST_OPTIONS,
      }),
    ).rejects.toThrow(/pg_terminate_backend returned false/);

    expect(env.cancelCalls).toHaveLength(1);
    expect(env.terminateCalls).toHaveLength(1);
    expect(env.deletedTables).toHaveLength(0);
    expect(env.observer.ended).toBe(true);
  });

  it('does not treat cancelled=false as recovered rollback; escalates to pg_terminate_backend', async () => {
    const identityA = { pid: 403, backendStart: '2026-11-28T06:00:01.000000+00' };
    let resolveRollback!: () => void;
    const env = createFakePgEnvironment({
      initialBackends: [
        { pid: 403, state: 'active', wait_event_type: 'Lock', backend_start: identityA.backendStart },
      ],
      onCancel: () => {
        // Even if rollback resolves right after cancel returned false, cancelFailed must force escalation
        resolveRollback();
        return false;
      },
      onTerminate: () => {
        return true;
      },
    });
    const tracker = createBackendTracker();
    tracker.setObserverIdentity({ pid: 900, backendStart: '2026-11-28T06:00:00.000000+00' });
    tracker.register(identityA, 'clientA');

    const clientA = createFakeClient({
      onRollback: () =>
        new Promise<void>((resolve) => {
          resolveRollback = resolve;
        }),
    });

    await cleanupHarnessClient({
      client: clientA,
      identity: identityA,
      observer: env.observer,
      tracker,
      label: 'clientA',
      ...FAST_OPTIONS,
    });

    expect(env.cancelCalls).toHaveLength(1);
    expect(env.terminateCalls).toHaveLength(1);
    expect(env.backends.has(403)).toBe(false);
  });

  it('fails closed when pg_cancel_backend query throws and skips fixture deletion', async () => {
    const identityA = { pid: 402, backendStart: '2026-11-28T06:00:01.000000+00' };
    const env = createFakePgEnvironment({
      initialBackends: [
        { pid: 402, state: 'active', wait_event_type: 'Lock', backend_start: identityA.backendStart },
      ],
      onCancel: () => {
        throw new Error('cancel RPC denied');
      },
    });
    const tracker = createBackendTracker();
    tracker.setObserverIdentity({ pid: 900, backendStart: '2026-11-28T06:00:00.000000+00' });
    tracker.register(identityA, 'clientA');

    const clientA = createFakeClient({
      onRollback: () => new Promise<void>(() => {}),
    });

    await expect(
      finalizeHarnessRun({
        mainFn: async () => {},
        getClients: () => ({ clientA, clientB: null, observer: env.observer, identityA, identityB: null }),
        tracker,
        deleteFixturesFn: async () => {
          await env.observer.query('DELETE FROM public.rooms');
        },
        cleanupOptions: FAST_OPTIONS,
      }),
    ).rejects.toThrow(/cancel RPC denied/);

    expect(env.deletedTables).toHaveLength(0);
    expect(env.observer.ended).toBe(true);
  });

  it('succeeds cleanly if backend disappears before termination escalation runs', async () => {
    const identityA = { pid: 501, backendStart: '2026-11-28T06:00:01.000000+00' };
    let inspectCount = 0;
    const env = createFakePgEnvironment({
      initialBackends: [
        { pid: 501, state: 'idle', wait_event_type: 'Client', backend_start: identityA.backendStart },
      ],
      onInspect: (_params, backends) => {
        inspectCount += 1;
        if (inspectCount > 2) {
          backends.delete(501);
        }
      },
    });
    const tracker = createBackendTracker();
    tracker.setObserverIdentity({ pid: 900, backendStart: '2026-11-28T06:00:00.000000+00' });
    tracker.register(identityA, 'clientA');

    const clientA = createFakeClient();

    await cleanupHarnessClient({
      client: clientA,
      identity: identityA,
      observer: env.observer,
      tracker,
      label: 'clientA',
      ...FAST_OPTIONS,
    });

    expect(env.terminateCalls).toHaveLength(0);
    expect(env.backends.has(501)).toBe(false);
  });

  it('fails closed and preserves fixtures when observer is unavailable during cleanup', async () => {
    const identityA = { pid: 601, backendStart: '2026-11-28T06:00:01.000000+00' };
    const tracker = createBackendTracker();
    tracker.setObserverIdentity({ pid: 900, backendStart: '2026-11-28T06:00:00.000000+00' });
    tracker.register(identityA, 'clientA');

    const clientA = createFakeClient();
    const deleteSpy = vi.fn();

    await expect(
      finalizeHarnessRun({
        mainFn: async () => {},
        getClients: () => ({ clientA, clientB: null, observer: null, identityA, identityB: null }),
        tracker,
        deleteFixturesFn: deleteSpy,
        cleanupOptions: FAST_OPTIONS,
      }),
    ).rejects.toThrow(/observer session is unavailable/);

    expect(deleteSpy).not.toHaveBeenCalled();
  });

  it('throws and skips fixture deletion if backend still exists after termination timeout', async () => {
    const identityA = { pid: 701, backendStart: '2026-11-28T06:00:01.000000+00' };
    const env = createFakePgEnvironment({
      initialBackends: [
        { pid: 701, state: 'active', wait_event_type: 'LWLock', backend_start: identityA.backendStart },
      ],
    });
    const baseQuery = env.observer.query;
    env.observer.query = vi.fn(async (sql: string, params: unknown[] = []) => {
      if (sql.includes('pg_catalog.pg_terminate_backend')) {
        env.terminateCalls.push({
          pid: params[0] as number,
          allowedPids: params[1] as number[],
          backendStart: (params[2] as string | null) ?? null,
        });
        // Simulates backend still stuck in pg_stat_activity despite terminate returning true
        return { rows: [{ terminated: true }] };
      }
      return baseQuery(sql, params);
    });

    const tracker = createBackendTracker();
    tracker.setObserverIdentity({ pid: 900, backendStart: '2026-11-28T06:00:00.000000+00' });
    tracker.register(identityA, 'clientA');

    const clientA = createFakeClient({
      onRollback: () => {
        throw new Error('forced rollback error');
      },
    });

    await expect(
      finalizeHarnessRun({
        mainFn: async () => {},
        getClients: () => ({ clientA, clientB: null, observer: env.observer, identityA, identityB: null }),
        tracker,
        deleteFixturesFn: async () => {
          await env.observer.query('DELETE FROM public.rooms');
        },
        cleanupOptions: FAST_OPTIONS,
      }),
    ).rejects.toThrow(/still present in pg_stat_activity/);

    expect(env.deletedTables).toHaveLength(0);
    expect(env.observer.ended).toBe(true);
  });

  it('skips fixture deletion when clientA succeeds but clientB cannot be verified stopped, preserving mainError separately', async () => {
    const identityA = { pid: 801, backendStart: '2026-11-28T06:00:01.000000+00' };
    const identityB = { pid: 802, backendStart: '2026-11-28T06:00:02.000000+00' };
    const env = createFakePgEnvironment({
      initialBackends: [
        { pid: 801, state: 'idle', wait_event_type: 'Client', backend_start: identityA.backendStart },
        { pid: 802, state: 'idle', wait_event_type: 'Client', backend_start: identityB.backendStart },
      ],
      onTerminate: (row) => row.pid === 801,
    });
    const tracker = createBackendTracker();
    tracker.setObserverIdentity({ pid: 900, backendStart: '2026-11-28T06:00:00.000000+00' });
    tracker.register(identityA, 'clientA');
    tracker.register(identityB, 'clientB');

    const clientA = createFakeClient();
    const clientB = createFakeClient();
    const deleteSpy = vi.fn();
    const scenarioError = new Error('Scenario assertion failed');

    let caught: unknown;
    try {
      await finalizeHarnessRun({
        mainFn: async () => {
          throw scenarioError;
        },
        getClients: () => ({ clientA, clientB, observer: env.observer, identityA, identityB }),
        tracker,
        deleteFixturesFn: deleteSpy,
        cleanupOptions: FAST_OPTIONS,
      });
    } catch (err) {
      caught = err;
    }

    expect(caught).toBeInstanceOf(Error);
    const errWithDetails = caught as Error & { mainError?: unknown; cleanupErrors?: unknown[] };
    expect(errWithDetails.mainError).toBe(scenarioError);
    expect(errWithDetails.cleanupErrors?.length).toBeGreaterThanOrEqual(2);
    expect(deleteSpy).not.toHaveBeenCalled();
    expect(env.observer.ended).toBe(true);
  });

  it('always closes observer even when fixture deletion throws', async () => {
    const identityA = { pid: 851, backendStart: '2026-11-28T06:00:01.000000+00' };
    const identityB = { pid: 852, backendStart: '2026-11-28T06:00:02.000000+00' };
    const env = createFakePgEnvironment({
      initialBackends: [
        { pid: 851, state: 'idle', wait_event_type: null, backend_start: identityA.backendStart },
        { pid: 852, state: 'idle', wait_event_type: null, backend_start: identityB.backendStart },
      ],
    });
    const tracker = createBackendTracker();
    tracker.setObserverIdentity({ pid: 900, backendStart: '2026-11-28T06:00:00.000000+00' });
    tracker.register(identityA, 'clientA');
    tracker.register(identityB, 'clientB');

    const clientA = createFakeClient({
      onEnd: () => {
        env.backends.delete(851);
      },
    });
    const clientB = createFakeClient({
      onEnd: () => {
        env.backends.delete(852);
      },
    });

    await expect(
      finalizeHarnessRun({
        mainFn: async () => {},
        getClients: () => ({ clientA, clientB, observer: env.observer, identityA, identityB }),
        tracker,
        deleteFixturesFn: async () => {
          throw new Error('FK cleanup error');
        },
        cleanupOptions: FAST_OPTIONS,
      }),
    ).rejects.toThrow(/Fixture cleanup failed: FK cleanup error/);

    expect(env.observer.ended).toBe(true);
  });

  it('refuses to terminate untracked, observer, or reused unrelated PIDs', async () => {
    const trackedA = { pid: 910, backendStart: '2026-11-28T06:00:01.000000+00' };
    const reusedDifferentSession = { pid: 910, backendStart: '2026-11-28T06:09:99.000000+00' };
    const env = createFakePgEnvironment({
      observerPid: 900,
      initialBackends: [
        { pid: 910, state: 'idle', wait_event_type: 'Client', backend_start: reusedDifferentSession.backendStart },
        { pid: 999, state: 'active', wait_event_type: null, backend_start: '2026-11-28T05:00:00.000000+00' },
      ],
    });
    const tracker = createBackendTracker();
    tracker.setObserverIdentity({ pid: 900, backendStart: '2026-11-28T06:00:00.000000+00' });
    tracker.register(trackedA, 'clientA');

    await expect(
      terminateHarnessBackend({
        observer: env.observer,
        tracker,
        identity: { pid: 999, backendStart: '2026-11-28T05:00:00.000000+00' },
        label: 'unrelated',
      }),
    ).rejects.toThrow(/untracked or observer PID/);

    await expect(
      terminateHarnessBackend({
        observer: env.observer,
        tracker,
        identity: { pid: 900, backendStart: '2026-11-28T06:00:00.000000+00' },
        label: 'observer',
      }),
    ).rejects.toThrow(/untracked or observer PID/);

    expect(await inspectHarnessBackend(env.observer, trackedA)).toBeNull();
    await waitForBackendGone(env.observer, trackedA, FAST_OPTIONS.goneTimeoutMs, FAST_OPTIONS.pollIntervalMs);
    expect(env.terminateCalls).toHaveLength(0);
    expect(env.backends.has(910)).toBe(true);
    expect(env.backends.has(999)).toBe(true);
  });

  it('fails closed and skips fixture deletion when client exists with null identity', async () => {
    const env = createFakePgEnvironment();
    const tracker = createBackendTracker();
    tracker.setObserverIdentity({ pid: 900, backendStart: '2026-11-28T06:00:00.000000+00' });

    const clientA = createFakeClient();
    const deleteSpy = vi.fn();

    await expect(
      finalizeHarnessRun({
        mainFn: async () => {},
        getClients: () => ({ clientA, clientB: null, observer: env.observer, identityA: null, identityB: null }),
        tracker,
        deleteFixturesFn: deleteSpy,
        cleanupOptions: FAST_OPTIONS,
      }),
    ).rejects.toThrow(/Missing verified backend identity for clientA/);

    expect(clientA.end).toHaveBeenCalledTimes(1);
    expect(deleteSpy).not.toHaveBeenCalled();
    expect(env.observer.ended).toBe(true);
  });

  it('fails closed and skips fixture deletion when client exists with null PID', async () => {
    const identityA = { pid: 111, backendStart: '2026-11-28T06:00:01.000000+00' };
    const env = createFakePgEnvironment({
      initialBackends: [
        { pid: 111, state: 'idle', wait_event_type: null, backend_start: identityA.backendStart },
      ],
    });
    const tracker = createBackendTracker();
    tracker.setObserverIdentity({ pid: 900, backendStart: '2026-11-28T06:00:00.000000+00' });
    tracker.register(identityA, 'clientA');

    const clientA = createFakeClient({
      onEnd: () => {
        env.backends.delete(111);
      },
    });
    const clientB = createFakeClient();
    const deleteSpy = vi.fn();

    await expect(
      finalizeHarnessRun({
        mainFn: async () => {},
        getClients: () => ({
          clientA,
          clientB,
          observer: env.observer,
          identityA,
          identityB: { pid: null, backendStart: '2026-11-28T06:00:02.000000+00' },
        }),
        tracker,
        deleteFixturesFn: deleteSpy,
        cleanupOptions: FAST_OPTIONS,
      }),
    ).rejects.toThrow(/Missing verified backend identity for clientB/);

    expect(clientB.end).toHaveBeenCalledTimes(1);
    expect(deleteSpy).not.toHaveBeenCalled();
    expect(env.observer.ended).toBe(true);
  });

  it('enforces required valid PID and non-empty backend_start across tracker, queryBackendIdentity, and inspect', async () => {
    const tracker = createBackendTracker();

    expect(() => tracker.setObserverIdentity({ pid: 0, backendStart: '2026-11-28T06:00:00+00' })).toThrow(
      /Invalid observer backend PID/,
    );
    expect(() => tracker.setObserverIdentity({ pid: 900, backendStart: null })).toThrow(
      /Missing backend_start/,
    );
    expect(() => tracker.setObserverIdentity({ pid: 900, backendStart: '   ' })).toThrow(
      /Missing backend_start/,
    );

    tracker.setObserverIdentity({ pid: 900, backendStart: '2026-11-28T06:00:00+00' });

    expect(() => tracker.register({ pid: -1, backendStart: '2026-11-28T06:00:01+00' }, 'clientA')).toThrow(
      /Invalid clientA backend PID/,
    );
    expect(() => tracker.register({ pid: 101, backendStart: '' }, 'clientA')).toThrow(
      /Missing backend_start/,
    );
    expect(() => tracker.register({ pid: 101, backendStart: undefined }, 'clientA')).toThrow(
      /Missing backend_start/,
    );

    expect(tracker.isTrackedHarnessBackend({ pid: 101, backendStart: null })).toBe(false);
    expect(tracker.isTrackedHarnessBackend({ pid: 101, backendStart: '' })).toBe(false);

    const badPidClient = { query: vi.fn(async () => ({ rows: [{ pid: null, backend_start: 't' }] })) };
    await expect(queryBackendIdentity(badPidClient)).rejects.toThrow(/Invalid PostgreSQL session backend PID/);

    const missingStartClient = { query: vi.fn(async () => ({ rows: [{ pid: 123, backend_start: null }] })) };
    await expect(queryBackendIdentity(missingStartClient)).rejects.toThrow(/Missing backend_start/);

    const emptyStartClient = { query: vi.fn(async () => ({ rows: [{ pid: 123, backend_start: '  ' }] })) };
    await expect(queryBackendIdentity(emptyStartClient)).rejects.toThrow(/Missing backend_start/);

    const env = createFakePgEnvironment();
    await expect(inspectHarnessBackend(env.observer, { pid: 123, backendStart: null })).rejects.toThrow(
      /Missing backend_start/,
    );
  });

  it('bounds endClientGracefully timeout, absorbs late rejection safely, and calls client.end() at most once', async () => {
    let rejectLateEnd!: (err: Error) => void;
    const client = {
      query: vi.fn(async () => ({ rows: [] })),
      end: vi.fn(
        () =>
          new Promise<void>((_, reject) => {
            rejectLateEnd = reject;
          }),
      ),
    };

    const nodeProcess = (
      globalThis as unknown as {
        process: {
          once: (event: string, fn: (...args: unknown[]) => void) => void;
          removeListener: (event: string, fn: (...args: unknown[]) => void) => void;
        };
      }
    ).process;
    const unhandledListener = vi.fn();
    nodeProcess.once('unhandledRejection', unhandledListener);

    try {
      await expect(endClientGracefully(client, 15, 'clientA')).rejects.toThrow(/Timed out after 15ms/);
      expect(client.end).toHaveBeenCalledTimes(1);

      // Re-invoking while same client is ending must NOT call client.end() again
      const secondWait = endClientGracefully(client, 50, 'clientA');
      expect(client.end).toHaveBeenCalledTimes(1);

      rejectLateEnd(new Error('late socket reset'));
      await expect(secondWait).rejects.toThrow(/late socket reset/);

      // Calling again after settlement rethrows settled error without calling client.end() again
      await expect(endClientGracefully(client, 50, 'clientA')).rejects.toThrow(/late socket reset/);
      expect(client.end).toHaveBeenCalledTimes(1);

      await new Promise((r) => setTimeout(r, 10));
      expect(unhandledListener).not.toHaveBeenCalled();
    } finally {
      nodeProcess.removeListener('unhandledRejection', unhandledListener);
    }
  });

  it('prevents CLI auto-execution on Vitest import and handles invalid entrypoint paths safely', () => {
    const harnessFileUrl = new URL('../../../supabase/tests/concurrent_room_and_team_harness.mjs', import.meta.url);
    const harnessUrl = harnessFileUrl.href;
    const harnessPath = decodeURIComponent(harnessFileUrl.pathname.replace(/^\/([A-Za-z]:)/, '$1'));

    expect(isExecutedAsMain(harnessUrl, undefined)).toBe(false);
    expect(isExecutedAsMain(harnessUrl, '')).toBe(false);
    expect(isExecutedAsMain(harnessUrl)).toBe(false);
    expect(isExecutedAsMain(harnessUrl, 'Z:\\nonexistent\\invalid\\missing_harness_entry.mjs')).toBe(false);
    expect(isExecutedAsMain(harnessUrl, harnessPath)).toBe(true);
  });

  it('calls fixture deletion exactly once only after both clients stopped and observer closed in order', async () => {
    const events: string[] = [];
    const identityA = { pid: 1001, backendStart: '2026-11-28T06:00:01.000000+00' };
    const identityB = { pid: 1002, backendStart: '2026-11-28T06:00:02.000000+00' };
    const env = createFakePgEnvironment({
      initialBackends: [
        { pid: 1001, state: 'idle', wait_event_type: null, backend_start: identityA.backendStart },
        { pid: 1002, state: 'idle', wait_event_type: null, backend_start: identityB.backendStart },
      ],
      observerEndBehavior: () => {
        events.push('observer.end');
      },
    });
    const tracker = createBackendTracker();
    tracker.setObserverIdentity({ pid: 900, backendStart: '2026-11-28T06:00:00.000000+00' });
    tracker.register(identityA, 'clientA');
    tracker.register(identityB, 'clientB');

    const clientA = createFakeClient({
      onEnd: () => {
        events.push('clientA.end');
        env.backends.delete(1001);
      },
    });
    const clientB = createFakeClient({
      onEnd: () => {
        events.push('clientB.end');
        env.backends.delete(1002);
      },
    });
    const deleteSpy = vi.fn(async () => {
      events.push('deleteFixtures');
    });

    await finalizeHarnessRun({
      mainFn: async () => {},
      getClients: () => ({ clientA, clientB, observer: env.observer, identityA, identityB }),
      tracker,
      deleteFixturesFn: deleteSpy,
      cleanupOptions: FAST_OPTIONS,
    });

    expect(deleteSpy).toHaveBeenCalledTimes(1);
    expect(env.observer.ended).toBe(true);
    expect(events.indexOf('clientA.end')).toBeLessThan(events.indexOf('observer.end'));
    expect(events.indexOf('clientB.end')).toBeLessThan(events.indexOf('observer.end'));
    expect(events.indexOf('observer.end')).toBeLessThan(events.indexOf('deleteFixtures'));
  });

  it('skips fixture deletion when both clients stopped cleanly but observer.end() rejects', async () => {
    const identityA = { pid: 1011, backendStart: '2026-11-28T06:00:01.000000+00' };
    const identityB = { pid: 1012, backendStart: '2026-11-28T06:00:02.000000+00' };
    const env = createFakePgEnvironment({
      initialBackends: [
        { pid: 1011, state: 'idle', wait_event_type: null, backend_start: identityA.backendStart },
        { pid: 1012, state: 'idle', wait_event_type: null, backend_start: identityB.backendStart },
      ],
      observerEndBehavior: () => {
        throw new Error('observer socket error');
      },
    });
    const tracker = createBackendTracker();
    tracker.setObserverIdentity({ pid: 900, backendStart: '2026-11-28T06:00:00.000000+00' });
    tracker.register(identityA, 'clientA');
    tracker.register(identityB, 'clientB');

    const clientA = createFakeClient({ onEnd: () => env.backends.delete(1011) });
    const clientB = createFakeClient({ onEnd: () => env.backends.delete(1012) });
    const deleteSpy = vi.fn();

    await expect(
      finalizeHarnessRun({
        mainFn: async () => {},
        getClients: () => ({ clientA, clientB, observer: env.observer, identityA, identityB }),
        tracker,
        deleteFixturesFn: deleteSpy,
        cleanupOptions: FAST_OPTIONS,
      }),
    ).rejects.toThrow(/Observer disconnect failed: observer socket error/);

    expect(deleteSpy).not.toHaveBeenCalled();
  });

  it('skips fixture deletion when observer.end() times out', async () => {
    const identityA = { pid: 1021, backendStart: '2026-11-28T06:00:01.000000+00' };
    const identityB = { pid: 1022, backendStart: '2026-11-28T06:00:02.000000+00' };
    const env = createFakePgEnvironment({
      initialBackends: [
        { pid: 1021, state: 'idle', wait_event_type: null, backend_start: identityA.backendStart },
        { pid: 1022, state: 'idle', wait_event_type: null, backend_start: identityB.backendStart },
      ],
      observerEndBehavior: () => new Promise<void>(() => {}),
    });
    const tracker = createBackendTracker();
    tracker.setObserverIdentity({ pid: 900, backendStart: '2026-11-28T06:00:00.000000+00' });
    tracker.register(identityA, 'clientA');
    tracker.register(identityB, 'clientB');

    const clientA = createFakeClient({ onEnd: () => env.backends.delete(1021) });
    const clientB = createFakeClient({ onEnd: () => env.backends.delete(1022) });
    const deleteSpy = vi.fn();

    await expect(
      finalizeHarnessRun({
        mainFn: async () => {},
        getClients: () => ({ clientA, clientB, observer: env.observer, identityA, identityB }),
        tracker,
        deleteFixturesFn: deleteSpy,
        cleanupOptions: FAST_OPTIONS,
        observerEndTimeoutMs: 20,
      }),
    ).rejects.toThrow(/Timed out after 20ms waiting for observer graceful disconnect/);

    expect(deleteSpy).not.toHaveBeenCalled();
  });

  it('still attempts observer.end() and skips fixture deletion when getClients() throws', async () => {
    const env = createFakePgEnvironment();
    const tracker = createBackendTracker();
    tracker.setObserverIdentity({ pid: 900, backendStart: '2026-11-28T06:00:00.000000+00' });
    const deleteSpy = vi.fn();

    await expect(
      finalizeHarnessRun({
        mainFn: async () => {},
        getClients: () => {
          throw new Error('client lookup crashed');
        },
        getObserver: () => env.observer,
        tracker,
        deleteFixturesFn: deleteSpy,
        cleanupOptions: FAST_OPTIONS,
      }),
    ).rejects.toThrow(/Failed to retrieve harness clients: client lookup crashed/);

    expect(env.observer.ended).toBe(true);
    expect(deleteSpy).not.toHaveBeenCalled();
  });

  it('preserves mainError and all cleanupErrors when multiple failures occur simultaneously', async () => {
    const identityA = { pid: 1031, backendStart: '2026-11-28T06:00:01.000000+00' };
    const identityB = { pid: 1032, backendStart: '2026-11-28T06:00:02.000000+00' };
    const env = createFakePgEnvironment({
      initialBackends: [
        { pid: 1031, state: 'idle', wait_event_type: 'Client', backend_start: identityA.backendStart },
        { pid: 1032, state: 'idle', wait_event_type: 'Client', backend_start: identityB.backendStart },
      ],
      onTerminate: () => false,
      observerEndBehavior: () => {
        throw new Error('observer close failed too');
      },
    });
    const tracker = createBackendTracker();
    tracker.setObserverIdentity({ pid: 900, backendStart: '2026-11-28T06:00:00.000000+00' });
    tracker.register(identityA, 'clientA');
    tracker.register(identityB, 'clientB');

    const clientA = createFakeClient();
    const clientB = createFakeClient();
    const deleteSpy = vi.fn();
    const mainErr = new Error('Scenario 7 failed');

    let caught: unknown;
    try {
      await finalizeHarnessRun({
        mainFn: async () => {
          throw mainErr;
        },
        getClients: () => ({ clientA, clientB, observer: env.observer, identityA, identityB }),
        tracker,
        deleteFixturesFn: deleteSpy,
        cleanupOptions: FAST_OPTIONS,
      });
    } catch (err) {
      caught = err;
    }

    expect(caught).toBeInstanceOf(Error);
    const multiErr = caught as Error & { mainError?: unknown; cleanupErrors?: Error[] };
    expect(multiErr.mainError).toBe(mainErr);
    const messages = (multiErr.cleanupErrors ?? []).map((e) => e.message).join(' | ');
    expect(messages).toMatch(/clientA pid 1031/);
    expect(messages).toMatch(/clientB pid 1032/);
    expect(messages).toMatch(/Observer disconnect failed: observer close failed too/);
    expect(messages).toMatch(/Skipped fixture deletion/);
    expect(deleteSpy).not.toHaveBeenCalled();
    expect(env.observer.ended).toBe(true);
  });

  it('fails closed, closes observer, and skips fixture deletion when clientA is null', async () => {
    const identityB = { pid: 1042, backendStart: '2026-11-28T06:00:02.000000+00' };
    const env = createFakePgEnvironment({
      initialBackends: [
        { pid: 1042, state: 'idle', wait_event_type: null, backend_start: identityB.backendStart },
      ],
    });
    const tracker = createBackendTracker();
    tracker.setObserverIdentity({ pid: 900, backendStart: '2026-11-28T06:00:00.000000+00' });
    tracker.register(identityB, 'clientB');

    const clientB = createFakeClient({
      onEnd: () => {
        env.backends.delete(1042);
      },
    });
    const deleteSpy = vi.fn();

    await expect(
      finalizeHarnessRun({
        mainFn: async () => {},
        getClients: () => ({ clientA: null, clientB, observer: env.observer, identityA: null, identityB }),
        tracker,
        deleteFixturesFn: deleteSpy,
        cleanupOptions: FAST_OPTIONS,
      }),
    ).rejects.toThrow(/Missing clientA client session; cannot verify PostgreSQL backend stopped/);

    expect(clientB.end).toHaveBeenCalledTimes(1);
    expect(env.backends.has(1042)).toBe(false);
    expect(env.observer.ended).toBe(true);
    expect(deleteSpy).not.toHaveBeenCalled();
  });

  it('fails closed, closes observer, and skips fixture deletion when clientB is undefined', async () => {
    const identityA = { pid: 1051, backendStart: '2026-11-28T06:00:01.000000+00' };
    const env = createFakePgEnvironment({
      initialBackends: [
        { pid: 1051, state: 'idle', wait_event_type: null, backend_start: identityA.backendStart },
      ],
    });
    const tracker = createBackendTracker();
    tracker.setObserverIdentity({ pid: 900, backendStart: '2026-11-28T06:00:00.000000+00' });
    tracker.register(identityA, 'clientA');

    const clientA = createFakeClient({
      onEnd: () => {
        env.backends.delete(1051);
      },
    });
    const deleteSpy = vi.fn();

    await expect(
      finalizeHarnessRun({
        mainFn: async () => {},
        getClients: () => ({ clientA, clientB: undefined, observer: env.observer, identityA, identityB: undefined }),
        tracker,
        deleteFixturesFn: deleteSpy,
        cleanupOptions: FAST_OPTIONS,
      }),
    ).rejects.toThrow(/Missing clientB client session; cannot verify PostgreSQL backend stopped/);

    expect(clientA.end).toHaveBeenCalledTimes(1);
    expect(env.backends.has(1051)).toBe(false);
    expect(env.observer.ended).toBe(true);
    expect(deleteSpy).not.toHaveBeenCalled();
  });

  it('deletes fixtures after valid clientA, clientB, and observer are all cleanly cleaned up and closed', async () => {
    const identityA = { pid: 1061, backendStart: '2026-11-28T06:00:01.000000+00' };
    const identityB = { pid: 1062, backendStart: '2026-11-28T06:00:02.000000+00' };
    const env = createFakePgEnvironment({
      initialBackends: [
        { pid: 1061, state: 'idle', wait_event_type: null, backend_start: identityA.backendStart },
        { pid: 1062, state: 'idle', wait_event_type: null, backend_start: identityB.backendStart },
      ],
    });
    const tracker = createBackendTracker();
    tracker.setObserverIdentity({ pid: 900, backendStart: '2026-11-28T06:00:00.000000+00' });
    tracker.register(identityA, 'clientA');
    tracker.register(identityB, 'clientB');

    const clientA = createFakeClient({
      onEnd: () => {
        env.backends.delete(1061);
      },
    });
    const clientB = createFakeClient({
      onEnd: () => {
        env.backends.delete(1062);
      },
    });
    const deleteSpy = vi.fn(async () => {
      expect(env.backends.has(1061)).toBe(false);
      expect(env.backends.has(1062)).toBe(false);
      expect(env.observer.ended).toBe(true);
    });

    await finalizeHarnessRun({
      mainFn: async () => {},
      getClients: () => ({ clientA, clientB, observer: env.observer, identityA, identityB }),
      tracker,
      deleteFixturesFn: deleteSpy,
      cleanupOptions: FAST_OPTIONS,
    });

    expect(clientA.end).toHaveBeenCalledTimes(1);
    expect(clientB.end).toHaveBeenCalledTimes(1);
    expect(env.observer.ended).toBe(true);
    expect(deleteSpy).toHaveBeenCalledTimes(1);
  });
});
