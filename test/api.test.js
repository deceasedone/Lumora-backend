// End-to-end API tests against a real Postgres. They wipe the database they
// run on, so they refuse anything whose name doesn't contain "test".
//
//   TEST_DATABASE_URL=postgres://user@localhost:5432/lumora_test npm test

const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');

process.env.NODE_ENV = 'test';
process.env.DATABASE_URL = process.env.TEST_DATABASE_URL || process.env.DATABASE_URL || '';
process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-only-secret-that-is-long-enough-123';
// Any replay of a rotated refresh token counts as theft, so it can be tested.
process.env.REFRESH_REUSE_GRACE_SECONDS = '0';

const dbName = process.env.DATABASE_URL.split('?')[0].split('/').pop();
if (!/test/i.test(dbName || '')) {
  throw new Error(`Refusing to run: database "${dbName}" doesn't look like a test database.`);
}

const jwt = require('jsonwebtoken');
const db = require('../src/config/db');
const { migrate } = require('../src/migrations/run');
const app = require('../src/app');

let server;
let base;

async function call(method, path, { token, body, cookie } = {}) {
  const res = await fetch(base + path, {
    method,
    headers: {
      'content-type': 'application/json',
      ...(token ? { authorization: `Bearer ${token}` } : {}),
      ...(cookie ? { cookie } : {}),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  let json;
  try {
    json = JSON.parse(text);
  } catch {
    json = text;
  }
  const refresh = res.headers.getSetCookie().find((c) => c.startsWith('lumora_rt='));
  return { status: res.status, body: json, cookie: refresh?.split(';')[0] };
}

const signUp = (name) =>
  call('POST', '/api/auth/register', {
    body: { name, email: `${name}@example.test`, password: 'correct-horse-1' },
  });

before(async () => {
  await db.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public;');
  await migrate({ log: () => {} });
  server = app.listen(0);
  await new Promise((resolve) => server.once('listening', resolve));
  base = `http://127.0.0.1:${server.address().port}`;
});

after(async () => {
  await new Promise((resolve) => server.close(resolve));
  await db.close();
});

describe('health', () => {
  it('reports the database as up', async () => {
    const res = await call('GET', '/api/health');
    assert.equal(res.status, 200);
    assert.equal(res.body.database, 'up');
  });
});

describe('accounts', () => {
  it('registers, rejects duplicates and short passwords', async () => {
    const created = await signUp('ada');
    assert.equal(created.status, 201);
    assert.ok(created.body.token);
    assert.ok(created.cookie, 'sets a refresh cookie');

    const duplicate = await signUp('ada');
    assert.equal(duplicate.status, 409);

    const weak = await call('POST', '/api/auth/register', {
      body: { name: 'x', email: 'weak@example.test', password: 'short' },
    });
    assert.equal(weak.status, 400);
  });

  it('logs in with the right password only', async () => {
    const wrong = await call('POST', '/api/auth/login', {
      body: { email: 'ada@example.test', password: 'nope-nope-nope' },
    });
    assert.equal(wrong.status, 401);

    const right = await call('POST', '/api/auth/login', {
      body: { email: 'ADA@example.test', password: 'correct-horse-1' },
    });
    assert.equal(right.status, 200);
    assert.ok(right.body.token);
  });

  it('answers 401 for missing, expired and forged access tokens', async () => {
    const missing = await call('GET', '/api/todos');
    assert.equal(missing.status, 401);
    assert.equal(missing.body.code, 'no_token');

    const expired = jwt.sign({ id: 1 }, process.env.JWT_SECRET, { expiresIn: -10 });
    const late = await call('GET', '/api/todos', { token: expired });
    assert.equal(late.status, 401, 'expired must be 401 so the client refreshes instead of signing out');
    assert.equal(late.body.code, 'token_expired');

    const forged = jwt.sign({ id: 1 }, 'some-other-secret-entirely-1234567890');
    const bad = await call('GET', '/api/todos', { token: forged });
    assert.equal(bad.status, 401);
    assert.equal(bad.body.code, 'token_invalid');
  });

  it('keeps the session when the current password is wrong', async () => {
    const { body } = await signUp('grace');
    const attempt = await call('POST', '/api/auth/change-password', {
      token: body.token,
      body: { currentPassword: 'not-my-password', newPassword: 'another-horse-2' },
    });
    assert.equal(attempt.status, 400);
    const still = await call('GET', '/api/todos', { token: body.token });
    assert.equal(still.status, 200);
  });
});

describe('refresh tokens', () => {
  it('rotate on use and treat a replayed token as theft', async () => {
    const { cookie: first } = await signUp('linus');

    const rotated = await call('POST', '/api/auth/refresh', { cookie: first });
    assert.equal(rotated.status, 200);
    assert.ok(rotated.cookie && rotated.cookie !== first, 'issues a new refresh token');

    // Presenting the old one again ends every session for the user...
    const replay = await call('POST', '/api/auth/refresh', { cookie: first });
    assert.equal(replay.status, 401);
    // ...including the one the real client was just given.
    const victim = await call('POST', '/api/auth/refresh', { cookie: rotated.cookie });
    assert.equal(victim.status, 401);
  });

  it('stop working after logout', async () => {
    const { cookie } = await signUp('margaret');
    await call('POST', '/api/auth/logout', { cookie });
    const after = await call('POST', '/api/auth/refresh', { cookie });
    assert.equal(after.status, 401);
  });
});

describe('todos', () => {
  let alice;
  let bob;
  before(async () => {
    alice = (await signUp('alice')).body.token;
    bob = (await signUp('bob')).body.token;
  });

  it('create, complete and delete', async () => {
    const created = await call('POST', '/api/todos', {
      token: alice,
      body: { task: 'Write tests', date: '2026-12-10', tags: ['dev'], priority: 2 },
    });
    assert.equal(created.status, 201);
    const id = created.body.id;

    const done = await call('PUT', `/api/todos/${id}`, { token: alice, body: { completed: true } });
    assert.equal(done.body.completed, true);
    assert.ok(done.body.completed_at, 'completion is timestamped');

    const undone = await call('PUT', `/api/todos/${id}`, { token: alice, body: { completed: false } });
    assert.equal(undone.body.completed_at, null);

    const removed = await call('DELETE', `/api/todos/${id}`, { token: alice });
    assert.equal(removed.status, 200);
  });

  it("are invisible and untouchable to other users", async () => {
    const { body } = await call('POST', '/api/todos', { token: alice, body: { task: 'Private' } });

    const list = await call('GET', '/api/todos', { token: bob });
    assert.ok(!list.body.some((t) => t.id === body.id));

    const edit = await call('PUT', `/api/todos/${body.id}`, { token: bob, body: { task: 'Mine now' } });
    assert.equal(edit.status, 404);
    const del = await call('DELETE', `/api/todos/${body.id}`, { token: bob });
    assert.equal(del.status, 404);
  });

  it('roll unfinished tasks forward', async () => {
    await call('POST', '/api/todos', { token: bob, body: { task: 'Old', date: '2026-12-01' } });
    const count = await call('GET', '/api/todos/rollover?before=2026-12-10', { token: bob });
    assert.equal(count.body.count, 1);
    const moved = await call('POST', '/api/todos/rollover', { token: bob, body: { to: '2026-12-10' } });
    assert.equal(moved.body.length, 1);
    assert.equal(moved.body[0].date, '2026-12-10');
  });
});

describe('guest import', () => {
  it('keeps dates, completion and journal timestamps', async () => {
    const { body } = await signUp('hopper');
    const res = await call('POST', '/api/import', {
      token: body.token,
      body: {
        todos: [
          { task: 'Done as a guest', date: '2026-12-09', completed: true, completedAt: '2026-12-09T10:00:00.000Z' },
          { task: 'Still open', date: '2026-12-10' },
        ],
        journal: [{ title: 'First entry', content: '<p>hi</p>', createdAt: '2026-12-01T08:00:00.000Z' }],
      },
    });
    assert.equal(res.status, 201);
    assert.deepEqual(res.body, { todos: 2, journal: 1 });

    const todos = (await call('GET', '/api/todos', { token: body.token })).body;
    const done = todos.find((t) => t.task === 'Done as a guest');
    const open = todos.find((t) => t.task === 'Still open');
    assert.equal(done.date, '2026-12-09');
    assert.equal(new Date(done.completed_at).toISOString(), '2026-12-09T10:00:00.000Z');
    assert.equal(open.completed_at, null, 'open tasks get no completion time');

    const journal = (await call('GET', '/api/journal', { token: body.token })).body;
    assert.equal(new Date(journal[0].created_at).toISOString(), '2026-12-01T08:00:00.000Z');
  });

  it('rejects an empty import', async () => {
    const { body } = await signUp('turing');
    const res = await call('POST', '/api/import', { token: body.token, body: {} });
    assert.equal(res.status, 400);
  });
});

describe('focus sessions', () => {
  const session = (overrides = {}) => ({
    id: 'session-1',
    mode: 'pomodoro',
    date: '2026-12-10',
    startTime: 1_765_000_000_000,
    endTime: 1_765_000_000_000 + 25 * 60_000,
    actualFocusTime: 25 * 60_000,
    completedFocusSession: 1,
    ...overrides,
  });

  it('save idempotently and feed the daily summary', async () => {
    const { body } = await signUp('karen');
    assert.equal((await call('POST', '/api/sessions', { token: body.token, body: session() })).status, 201);
    assert.equal((await call('POST', '/api/sessions', { token: body.token, body: session() })).status, 201);
    const rows = (await call('GET', '/api/sessions?since=2026-12-01', { token: body.token })).body;
    assert.equal(rows.length, 1, 'a retried upload must not double-count');
  });

  it('reject focus time longer than the session itself', async () => {
    const { body } = await signUp('barbara');
    const res = await call('POST', '/api/sessions', {
      token: body.token,
      body: session({ id: 'session-2', actualFocusTime: 60 * 60_000 }),
    });
    assert.equal(res.status, 400);
  });
});

describe('settings', () => {
  it('merge partial updates instead of replacing them', async () => {
    const { body } = await signUp('edsger');
    await call('PUT', '/api/settings', { token: body.token, body: { theme: 'nord' } });
    await call('PUT', '/api/settings', { token: body.token, body: { dailyGoalMs: 3_600_000 } });
    const res = await call('GET', '/api/settings', { token: body.token });
    assert.equal(res.body.data.theme, 'nord');
    assert.equal(res.body.data.dailyGoalMs, 3_600_000);
  });

  it('keep sticky notes and reject ones placed off-screen', async () => {
    const { body } = await signUp('ada-notes');
    const note = { id: 'n1', text: 'Ship it', x: 0.2, y: 0.3, color: 'yellow' };
    const saved = await call('PUT', '/api/settings', { token: body.token, body: { stickyNotes: [note] } });
    assert.equal(saved.status, 200);
    const res = await call('GET', '/api/settings', { token: body.token });
    assert.deepEqual(res.body.data.stickyNotes, [note]);

    const bad = await call('PUT', '/api/settings', {
      token: body.token,
      body: { stickyNotes: [{ ...note, x: 3 }] },
    });
    assert.equal(bad.status, 400);
  });
});
