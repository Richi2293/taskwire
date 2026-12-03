import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { FetchFn } from '../src/client.ts';
import { EXIT, TaskwireError } from '../src/errors.ts';
import { agentLabel, createSpoolwireClient } from '../src/spoolwire-client.ts';
import { SPOOLWIRE_KEY, SPOOLWIRE_TASKS_PATH, SPOOLWIRE_URL, fakeSpoolwire, sequence } from './helpers.ts';
import type { Route } from './helpers.ts';

function testSpoolwireClient(routes: Record<string, Route>, agent?: string) {
  const { fetch, calls } = fakeSpoolwire(routes);
  return withFetch(fetch, agent, calls);
}

function withFetch<Calls>(fetch: FetchFn, agent: string | undefined, calls: Calls) {
  const sleeps: number[] = [];
  const warnings: string[] = [];
  const client = createSpoolwireClient({
    url: SPOOLWIRE_URL,
    key: SPOOLWIRE_KEY,
    fetch,
    sleep: async (ms) => {
      sleeps.push(ms);
    },
    warn: (message) => {
      warnings.push(message);
    },
    agent,
  });
  return { client, calls, sleeps, warnings };
}

async function rejection(promise: Promise<unknown>): Promise<TaskwireError> {
  try {
    await promise;
  } catch (error) {
    assert.ok(error instanceof TaskwireError);
    return error;
  }
  assert.fail('expected the request to fail');
}

test('builds the URL under /api/v1, repeats array keys without [] and skips undefined', async () => {
  const { client, calls } = testSpoolwireClient({ [`GET ${SPOOLWIRE_TASKS_PATH}`]: { body: { tasks: [], nextCursor: null } } });
  await client.request('GET', SPOOLWIRE_TASKS_PATH, { query: { tag: ['bug', 'web'], limit: 200, cursor: undefined, topLevel: true } });
  assert.equal(
    calls[0].url.toString(),
    `${SPOOLWIRE_URL}/api/v1${SPOOLWIRE_TASKS_PATH}?tag=bug&tag=web&limit=200&topLevel=true`,
  );
});

test('sends the key as a Bearer token and the agent label when given', async () => {
  const { client, calls } = testSpoolwireClient({ 'POST /tasks/t1/comments': { body: { id: 'c1' } } }, 'jane-agent');
  const result = await client.request<{ id: string }>('POST', '/tasks/t1/comments', { body: { text: 'Done' } });
  assert.deepEqual(result, { id: 'c1' });
  assert.equal(calls[0].token, `Bearer ${SPOOLWIRE_KEY}`);
  assert.equal(calls[0].headers.get('X-Spoolwire-Agent'), 'jane-agent');
  assert.deepEqual(calls[0].body, { text: 'Done' });
});

test('refuses redirects, so the key never follows the request to another server', async () => {
  const inits: RequestInit[] = [];
  const fetch: FetchFn = async (_url, init) => {
    inits.push(init);
    return new Response('{}', { status: 200 });
  };
  const { client } = withFetch(fetch, undefined, []);
  await client.request('GET', '/me');
  await client.request('POST', '/tasks/t1/comments', { body: { text: 'Done' } });
  assert.deepEqual(inits.map((init) => init.redirect), ['error', 'error']);
});

test('sends no agent header without a label', async () => {
  const { client, calls } = testSpoolwireClient({ 'GET /me': { body: {} } });
  await client.request('GET', '/me');
  assert.equal(calls[0].headers.has('X-Spoolwire-Agent'), false);
});

test('agentLabel reads TASKWIRE_AGENT when it is 1 to 64 printable characters', () => {
  assert.equal(agentLabel({ TASKWIRE_AGENT: 'jane agent' }), 'jane agent');
  assert.equal(agentLabel({ TASKWIRE_AGENT: 'x'.repeat(64) }), 'x'.repeat(64));
  assert.equal(agentLabel({}), undefined);
  assert.equal(agentLabel({ TASKWIRE_AGENT: '' }), undefined);
  assert.equal(agentLabel({ TASKWIRE_AGENT: 'x'.repeat(65) }), undefined);
  assert.equal(agentLabel({ TASKWIRE_AGENT: 'line\nbreak' }), undefined);
  assert.equal(agentLabel({ TASKWIRE_AGENT: 'agentè' }), undefined);
});

const ERROR_CASES: { code: string; status: number; exitCode: number; message: string; hint?: string }[] = [
  { code: 'invalid_request', status: 400, exitCode: EXIT.usage, message: 'Bad field "name"' },
  { code: 'conflict', status: 409, exitCode: EXIT.usage, message: 'Bad field "name"' },
  {
    code: 'unauthorized',
    status: 401,
    exitCode: EXIT.config,
    message: 'Bad field "name"',
    hint: 'The agent key was rejected: create a new one in spoolwire settings and save it in the Keychain',
  },
  {
    code: 'forbidden',
    status: 403,
    exitCode: EXIT.api,
    message: 'spoolwire API 403: Bad field "name"',
    hint: 'This agent key belongs to a viewer: ask a workspace owner for a member key',
  },
  {
    code: 'not_found',
    status: 404,
    exitCode: EXIT.api,
    message: 'spoolwire API 404: Bad field "name"',
    hint: 'Check the id: it may be wrong, deleted, or in another workspace',
  },
  { code: 'too_large', status: 413, exitCode: EXIT.api, message: 'spoolwire API 413: Bad field "name"', hint: 'spoolwire accepts files up to 25 MB, and 5 GB per workspace' },
  { code: 'internal', status: 500, exitCode: EXIT.api, message: 'spoolwire API 500: Bad field "name"' },
];

for (const { code, status, exitCode, message, hint } of ERROR_CASES) {
  test(`maps the ${code} error`, async () => {
    const { client } = testSpoolwireClient({
      'GET /tasks/t1': { status, body: { error: { code, message: 'Bad field "name"' } } },
    });
    const error = await rejection(client.request('GET', '/tasks/t1'));
    assert.equal(error.exitCode, exitCode);
    assert.equal(error.message, message);
    assert.equal(error.hint, hint);
  });
}

test('a non JSON error body reads as request failed', async () => {
  const fetch: FetchFn = async () => new Response('<html>Bad gateway</html>', { status: 502 });
  const { client } = withFetch(fetch, undefined, []);
  const error = await rejection(client.request('GET', '/me'));
  assert.equal(error.exitCode, EXIT.api);
  assert.equal(error.message, 'spoolwire API 502: request failed');
});

test('a successful answer that is not JSON is an API error', async () => {
  const fetch: FetchFn = async () => new Response('<html>Login</html>', { status: 200 });
  const { client } = withFetch(fetch, undefined, []);
  const error = await rejection(client.request('GET', '/me'));
  assert.equal(error.exitCode, EXIT.api);
  assert.equal(error.message, 'spoolwire API 200: the answer is not JSON');
  assert.equal(error.hint, 'Check the server address registered for the account (taskwire accounts): it must be the spoolwire server');
});

test('a network failure is an API error', async () => {
  const fetch: FetchFn = async () => {
    throw new Error('connection refused');
  };
  const { client } = withFetch(fetch, undefined, []);
  const error = await rejection(client.request('GET', '/me'));
  assert.equal(error.exitCode, EXIT.api);
  assert.equal(error.message, 'Network error calling spoolwire: connection refused');
  assert.equal(error.hint, 'Check the connection and the server address registered for the account (taskwire accounts), then retry');
});

// An answer whose body breaks halfway, as a dropped connection does.
const brokenBody = (status: number): FetchFn => async () =>
  new Response(new ReadableStream({ start: (controller) => controller.error(new Error('connection reset')) }), { status });

test('a body that fails while it is read is a network error, for JSON and for downloads', async () => {
  for (const status of [200, 500]) {
    const { client } = withFetch(brokenBody(status), undefined, []);
    for (const read of [client.request('GET', '/me'), client.download('/attachments/a1/content')]) {
      const error = await rejection(read);
      assert.equal(error.exitCode, EXIT.api);
      assert.equal(error.message, 'Network error calling spoolwire: connection reset');
      assert.equal(error.hint, 'Check the connection and retry');
    }
  }
});

test('a 429 waits Retry-After seconds once, then retries', async () => {
  const { client, calls, sleeps, warnings } = testSpoolwireClient({
    'GET /me': sequence(
      { status: 429, body: { error: { code: 'rate_limited', message: 'Slow down' } }, headers: { 'Retry-After': '3' } },
      { body: { ok: true } },
    ),
  });
  assert.deepEqual(await client.request('GET', '/me'), { ok: true });
  assert.equal(calls.length, 2);
  assert.deepEqual(sleeps, [3000]);
  assert.deepEqual(warnings, ['spoolwire rate limit reached, waiting 3 seconds']);
});

test('a 429 asking to wait more than 60 seconds fails without waiting', async () => {
  const { client, sleeps } = testSpoolwireClient({
    'GET /me': { status: 429, body: { error: { code: 'rate_limited', message: 'Slow down' } }, headers: { 'Retry-After': '120' } },
  });
  const error = await rejection(client.request('GET', '/me'));
  assert.equal(error.message, 'spoolwire rate limit reached');
  assert.equal(error.hint, 'Retry in 120 seconds');
  assert.deepEqual(sleeps, []);
});

test('a second 429 after waiting fails', async () => {
  const { client, calls, sleeps } = testSpoolwireClient({
    'GET /me': { status: 429, body: { error: { code: 'rate_limited', message: 'Slow down' } } },
  });
  const error = await rejection(client.request('GET', '/me'));
  assert.equal(error.message, 'spoolwire rate limit reached again after waiting');
  assert.equal(calls.length, 2);
  // Without Retry-After, taskwire waits the longest time it accepts.
  assert.deepEqual(sleeps, [60_000]);
});
