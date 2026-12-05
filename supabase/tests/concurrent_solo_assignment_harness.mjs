/**
 * Sprint 3B.2I — True Multi-Connection Concurrent Verification Harness for Solo V1 (PG 17.12+)
 *
 * Usage (disposable staging DB ONLY — never run against production):
 *   STAGING_DATABASE_URL="postgres://postgres:<pass>@<host>:5432/postgres" \
 *     node supabase/tests/concurrent_solo_assignment_harness.mjs
 *
 * Covers multi-session overlapping transactions across independent TCP backends (pidA !== pidB):
 *   - Test #16: Concurrent `start_assignment_attempt` advisory-lock serialization (max 1 active attempt)
 *   - Test #9:  Concurrent `submit_solo_answer` + `advance_solo_question` lock serialization
 *   - Test #10: Concurrent `complete_solo_attempt` idempotent serialization
 *   - Test #12: Concurrent teacher hard deletion (`DELETE FROM public.profiles`) vs `submit_solo_answer`
 *   - Test #13: Concurrent student deletion (`anonymize_and_prepare_account_deletion`) vs `submit_solo_answer`
 */

/* global process, console */
import crypto from 'node:crypto';
import assert from 'node:assert/strict';
import { accessSync, constants, readFileSync } from 'node:fs';
import { URL } from 'node:url';
import {
  createBackendTracker,
  endClientGracefully,
  finalizeHarnessRun,
  isExecutedAsMain,
  queryBackendIdentity,
} from './concurrent_room_and_team_harness.mjs';

export function buildSslConfig(env = process.env) {
  const caPath = env.STAGING_SSL_CA_PATH?.trim();
  if (!caPath) {
    return { rejectUnauthorized: true };
  }

  try {
    accessSync(caPath, constants.R_OK);
    const ca = readFileSync(caPath, 'utf8');
    if (!ca.trim()) {
      throw new Error('CA certificate file is empty.');
    }
    return {
      ca,
      rejectUnauthorized: true,
    };
  } catch (err) {
    const reason = err instanceof Error ? err.message : String(err);
    throw new Error(`Invalid STAGING_SSL_CA_PATH (${caPath}): ${reason}`);
  }
}

async function runCliHarness() {
  const stagingUrlRaw = process.env.STAGING_DATABASE_URL;
  if (!stagingUrlRaw || !stagingUrlRaw.trim()) {
    console.error(
      'Refusing to run: STAGING_DATABASE_URL is required and must target a disposable staging PostgreSQL database only.',
    );
    process.exit(1);
  }

  let PgClient;
  try {
    ({ Client: PgClient } = await import('pg'));
  } catch {
    console.error(
      'Missing dependency `pg`. Install it in a test runner environment (`npm i --no-save pg`) before running this staging harness.',
    );
    process.exit(1);
  }

  let stagingUrl;
  try {
    stagingUrl = new URL(stagingUrlRaw.trim());
  } catch {
    console.error(
      'Refusing to run: STAGING_DATABASE_URL must be a valid PostgreSQL connection URL.',
    );
    process.exit(1);
  }
  stagingUrl.searchParams.delete('sslmode');

  const pgConfig = {
    connectionString: stagingUrl.toString(),
    ssl: buildSslConfig(),
  };

  const clientA = new PgClient(pgConfig);
  const clientB = new PgClient(pgConfig);
  const observer = new PgClient(pgConfig);
  const admin = new PgClient(pgConfig);

  let identityA = null;
  let identityB = null;
  const tracker = createBackendTracker();

  const teacherId = crypto.randomUUID();
  const teacherDelId = crypto.randomUUID();
  const student1Id = crypto.randomUUID();
  const student2Id = crypto.randomUUID();
  const student3Id = crypto.randomUUID();
  const seededUsers = [teacherId, teacherDelId, student1Id, student2Id, student3Id];

  const mainFn = async () => {
    let mainErr = null;
    let adminErr = null;

    try {
      await Promise.all([
        clientA.connect(),
        clientB.connect(),
        observer.connect(),
        admin.connect(),
      ]);

      const observerIdentity = await queryBackendIdentity(observer);
      tracker.setObserverIdentity(observerIdentity);

      identityA = await queryBackendIdentity(clientA);
      identityB = await queryBackendIdentity(clientB);
      tracker.register(identityA, 'clientA');
      tracker.register(identityB, 'clientB');
      assert.notEqual(identityA.pid, identityB.pid, 'Concurrent clients must use distinct PIDs');

      // Enforce bounded lock & statement timeouts to surface stalls cleanly
      for (const c of [clientA, clientB, admin]) {
        await c.query("SET lock_timeout = '5s'");
        await c.query("SET statement_timeout = '15s'");
      }

      // Seed auth.users + profiles + 2 Ready Quick Quizzes
      for (const [uid, name, roleHint] of [
        [teacherId, 'Concurrent Teacher', 'guest_teacher'],
        [teacherDelId, 'Deletable Teacher', 'guest_teacher'],
        [student1Id, 'Concurrent S1', 'guest_player'],
        [student2Id, 'Concurrent S2', 'guest_player'],
        [student3Id, 'Concurrent S3', 'guest_player'],
      ]) {
        await admin.query(
          `INSERT INTO auth.users (id, instance_id, aud, role, email, is_anonymous)
         VALUES ($1, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', NULL, true)`,
          [uid],
        );
        await admin.query(
          `INSERT INTO public.profiles (id, is_anonymous, last_role_hint, display_name)
         VALUES ($1, true, $2::public.user_role_hint, $3)`,
          [uid, roleHint, name],
        );
      }

      const createReadyQuiz = async (ownerUid, title) => {
        await admin.query('BEGIN');
        try {
          await admin.query("SELECT set_config('request.jwt.claim.sub', $1, true)", [ownerUid]);
          await admin.query(
            "SELECT set_config('request.jwt.claims', json_build_object('sub', $1::text, 'role', 'authenticated')::text, true)",
            [ownerUid],
          );
          await admin.query('SET LOCAL ROLE authenticated');
          const {
            rows: [{ quiz }],
          } = await admin.query(`SELECT public.save_quiz($1::jsonb) AS quiz`, [
            JSON.stringify({
              title,
              subject: 'CS',
              gradeLevel: 'senior_high',
              gameMode: 'quick-quiz',
              competitionMode: 'individual',
              status: 'ready',
              questions: [
                {
                  type: 'multiple_choice',
                  prompt: 'Q1 prompt?',
                  points: 1000,
                  timeLimitSeconds: 20,
                  options: [
                    { id: 'o1', label: 'Yes' },
                    { id: 'o2', label: 'No' },
                  ],
                  correctAnswer: 'o1',
                },
                {
                  type: 'true_false',
                  prompt: 'Q2 prompt?',
                  points: 1000,
                  timeLimitSeconds: 20,
                  options: [
                    { id: 't', label: 'True' },
                    { id: 'f', label: 'False' },
                  ],
                  correctAnswer: 't',
                },
              ],
            }),
          ]);
          await admin.query('COMMIT');
          return quiz;
        } catch (err) {
          await admin.query('ROLLBACK').catch(() => undefined);
          throw err;
        }
      };

      const quizMain = await createReadyQuiz(teacherId, 'Concurrency Solo Quiz');
      const q0Correct = quizMain.questions[0].options[0].id;
      const q1Correct = quizMain.questions[1].options[0].id;

      const {
        rows: [{ assign }],
      } = await admin.query(`SELECT public.create_quiz_assignment($1, $2) AS assign`, [
        teacherId,
        quizMain.id,
      ]);

      // 1. Test #16: Concurrent start_assignment_attempt for same student/assignment
      const [startA, startB] = await Promise.all([
        clientA.query(`SELECT public.start_assignment_attempt($1, $2, 'S1', '🦊') AS res`, [
          student1Id,
          assign.assignmentId,
        ]),
        clientB.query(`SELECT public.start_assignment_attempt($1, $2, 'S1', '🦊') AS res`, [
          student1Id,
          assign.assignmentId,
        ]),
      ]);
      const resA = startA.rows[0].res;
      const resB = startB.rows[0].res;
      assert.equal(
        resA.attemptId,
        resB.attemptId,
        'Concurrent starts must yield same active attempt',
      );
      assert.notEqual(
        Boolean(resA.resumed),
        Boolean(resB.resumed),
        'Exactly one request must start fresh and the other must resume',
      );

      // 2. Test #9: Concurrent submit_solo_answer + advance_solo_question (zero 40P01 deadlock)
      const attemptId = resA.attemptId;
      const q0SqId = resA.question.sessionQuestionId;
      const [subRes, advRes] = await Promise.allSettled([
        clientA.query(`SELECT public.submit_solo_answer($1, $2, $3, $4::jsonb) AS res`, [
          student1Id,
          attemptId,
          q0SqId,
          JSON.stringify(q0Correct),
        ]),
        clientB.query(`SELECT public.advance_solo_question($1, $2, 0) AS res`, [
          student1Id,
          attemptId,
        ]),
      ]);
      assert.equal(subRes.status, 'fulfilled');
      if (advRes.status === 'rejected') {
        assert.notEqual(advRes.reason.code, '40P01', 'submit + advance must never deadlock');
        assert.equal(advRes.reason.code, 'P0001');
        await clientB.query(`SELECT public.advance_solo_question($1, $2, 0)`, [
          student1Id,
          attemptId,
        ]);
      }

      const {
        rows: [q1Row],
      } = await admin.query(
        `SELECT id FROM public.session_questions WHERE session_id = $1 AND order_index = 1`,
        [resA.sessionId],
      );

      await admin.query(`SELECT public.submit_solo_answer($1, $2, $3, $4::jsonb)`, [
        student1Id,
        attemptId,
        q1Row.id,
        JSON.stringify(q1Correct),
      ]);

      // 3. Test #10: Concurrent complete_solo_attempt
      const [compA, compB] = await Promise.all([
        clientA.query(`SELECT public.complete_solo_attempt($1, $2) AS res`, [
          student1Id,
          attemptId,
        ]),
        clientB.query(`SELECT public.complete_solo_attempt($1, $2) AS res`, [
          student1Id,
          attemptId,
        ]),
      ]);
      assert.equal(compA.rows[0].res.totalScore, 2100);
      assert.equal(compB.rows[0].res.totalScore, 2100);
      assert.notEqual(
        Boolean(compA.rows[0].res.alreadyCompleted),
        Boolean(compB.rows[0].res.alreadyCompleted),
      );

      // 4. Test #12 (HIGH-01): Concurrent Teacher Hard Deletion (DELETE profiles) vs submit_solo_answer
      const quizDel = await createReadyQuiz(teacherDelId, 'Concurrent Teacher Delete Quiz');
      const delQ0Correct = quizDel.questions[0].options[0].id;
      const {
        rows: [{ assign: assignDel }],
      } = await admin.query(`SELECT public.create_quiz_assignment($1, $2) AS assign`, [
        teacherDelId,
        quizDel.id,
      ]);
      const {
        rows: [{ res: startDelTeacher }],
      } = await admin.query(`SELECT public.start_assignment_attempt($1, $2, 'S2', '🐼') AS res`, [
        student2Id,
        assignDel.assignmentId,
      ]);

      const [teacherDeleteRes, studentSubmitRes] = await Promise.allSettled([
        clientA.query(`DELETE FROM public.profiles WHERE id = $1`, [teacherDelId]),
        clientB.query(`SELECT public.submit_solo_answer($1, $2, $3, $4::jsonb) AS res`, [
          student2Id,
          startDelTeacher.attemptId,
          startDelTeacher.question.sessionQuestionId,
          JSON.stringify(delQ0Correct),
        ]),
      ]);
      assert.equal(
        teacherDeleteRes.status,
        'fulfilled',
        `Teacher deletion must not deadlock or fail: ${teacherDeleteRes.reason?.message}`,
      );
      if (studentSubmitRes.status === 'rejected') {
        assert.notEqual(
          studentSubmitRes.reason.code,
          '40P01',
          'Concurrent teacher deletion + submit_solo_answer must never raise 40P01',
        );
        throw studentSubmitRes.reason;
      }

      const submitPayload = studentSubmitRes.value.rows[0].res;
      if (submitPayload.terminated === true) {
        assert.equal(submitPayload.reason, 'attempt_terminated');
        assert.equal(submitPayload.status, 'expired');
      } else {
        // Student submit committed before teacher delete; next step must terminate & persist 'expired'
        const {
          rows: [{ res: advAfterDelete }],
        } = await admin.query(`SELECT public.advance_solo_question($1, $2, 0) AS res`, [
          student2Id,
          startDelTeacher.attemptId,
        ]);
        assert.equal(advAfterDelete.terminated, true);
        assert.equal(advAfterDelete.status, 'expired');
      }

      // Verify persisted attempt status & nullified teacher_auth_id in DB across BOTH race outcomes
      const {
        rows: [persistedAttempt],
      } = await admin.query(`SELECT status FROM public.quiz_assignment_attempts WHERE id = $1`, [
        startDelTeacher.attemptId,
      ]);
      assert.equal(persistedAttempt.status, 'expired', 'Terminated status must persist on disk');

      const {
        rows: [postDeleteAssign],
      } = await admin.query(`SELECT teacher_auth_id FROM public.quiz_assignments WHERE id = $1`, [
        assignDel.assignmentId,
      ]);
      assert.equal(postDeleteAssign.teacher_auth_id, null);

      // 5. Test #13: Concurrent Student Deletion (anonymize_and_prepare_account_deletion) vs submit_solo_answer
      const {
        rows: [{ res: startS3 }],
      } = await admin.query(`SELECT public.start_assignment_attempt($1, $2, 'S3', '🚀') AS res`, [
        student3Id,
        assign.assignmentId,
      ]);
      const [delS3, subS3] = await Promise.allSettled([
        clientA.query(`SELECT public.anonymize_and_prepare_account_deletion($1)`, [student3Id]),
        clientB.query(`SELECT public.submit_solo_answer($1, $2, $3, $4::jsonb)`, [
          student3Id,
          startS3.attemptId,
          startS3.question.sessionQuestionId,
          JSON.stringify(q0Correct),
        ]),
      ]);
      assert.equal(delS3.status, 'fulfilled');
      if (subS3.status === 'rejected') {
        assert.notEqual(subS3.reason.code, '40P01', 'Must never deadlock with student deletion');
        assert.equal(subS3.reason.code, '42501', 'Pending-deletion student must reject 42501');
      }

      console.log('Concurrent Solo V1 harness passed all 5 multi-session scenarios.');
    } catch (err) {
      mainErr = err;
    } finally {
      try {
        await admin.query('ROLLBACK').catch(() => undefined);
        await endClientGracefully(admin, 5000, 'admin');
      } catch (closeErr) {
        adminErr = closeErr;
      }
    }

    if (mainErr && adminErr) {
      const combined = new Error(
        `Main harness failed (${mainErr instanceof Error ? mainErr.message : String(mainErr)}) AND admin disconnect failed (${adminErr instanceof Error ? adminErr.message : String(adminErr)})`,
        { cause: mainErr },
      );
      combined.mainError = mainErr;
      combined.adminError = adminErr;
      throw combined;
    }
    if (mainErr) {
      throw mainErr;
    }
    if (adminErr) {
      throw adminErr;
    }
  };

  await finalizeHarnessRun({
    mainFn,
    getClients: () => ({ clientA, clientB, observer, identityA, identityB }),
    getObserver: () => observer,
    tracker,
    deleteFixturesFn: async () => {
      const cleanupClient = new PgClient(pgConfig);
      let deleteError = null;
      let disconnectError = null;

      try {
        await cleanupClient.connect();
        await cleanupClient.query('DELETE FROM auth.users WHERE id = ANY($1)', [seededUsers]);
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
    },
  });
}

if (isExecutedAsMain(import.meta.url)) {
  await runCliHarness();
}
