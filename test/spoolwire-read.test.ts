import { test } from 'node:test';
import assert from 'node:assert/strict';
import { localMidnightMs, msToLocalIso } from '../src/dates.ts';
import type { SpoolwireConfig } from '../src/config.ts';
import type { SpoolwireTaskDetail } from '../src/spoolwire-types.ts';
import {
  SPOOLWIRE_KEY,
  SPOOLWIRE_KEYCHAINS,
  SPOOLWIRE_LIST_ID,
  SPOOLWIRE_OTHER_LIST_ID,
  SPOOLWIRE_OTHER_PROJECT_ID,
  SPOOLWIRE_PROJECT_ID,
  SPOOLWIRE_TASKS_PATH,
  SPOOLWIRE_URL,
  SPOOLWIRE_WORKSPACE_ID,
  fakeSpoolwire,
  rawTask,
  runCli,
  spoolwireConfig,
  spoolwireEnv,
  spoolwireList,
  spoolwireTask,
} from './helpers.ts';
import type { Route } from './helpers.ts';
import { toTask } from '../src/shape.ts';
import { createSpoolwireBackend } from '../src/spoolwire-backend.ts';
import { createSpoolwireClient } from '../src/spoolwire-client.ts';

const TASK_ID = 'tabcdefabcdef';

function runSpoolwire(
  argv: string[],
  routes: Record<string, Route>,
  options: { config?: Partial<SpoolwireConfig>; env?: Record<string, string> } = {},
) {
  return runCli(argv, { routes, config: spoolwireConfig(options.config), keychains: SPOOLWIRE_KEYCHAINS, env: spoolwireEnv(options.env) });
}

function detail(overrides: Partial<SpoolwireTaskDetail> = {}): SpoolwireTaskDetail {
  return {
    ...spoolwireTask(),
    description: 'The **description**',
    subtasks: [spoolwireTask({ id: 'tsubtaskabcde', name: 'Sub', parent: TASK_ID })],
    checklists: [{ id: 'kabcdefabcdef', name: 'Steps', items: [{ id: 'iabcdefabcdef', name: 'One', resolved: false }] }],
    dependencies: { blockedBy: [], blocking: ['tblockedabcde'] },
    comments: [
      {
        id: 'cabcdefabcdef',
        author: 'jane',
        agent: 'jane-agent',
        date: '2026-12-02T10:15:00.000Z',
        text: 'Looks good',
        resolved: false,
        assignee: { id: 'uabcdefabcdef', username: 'jane' },
      },
    ],
    attachments: [
      {
        id: 'aabcdefabcdef',
        taskId: TASK_ID,
        commentId: null,
        name: 'notes.txt',
        contentType: 'text/plain',
        size: 12,
        author: 'jane',
        createdAt: '2026-12-02T10:15:00.000Z',
      },
    ],
    ...overrides,
  };
}

test('tasks sends the filters as the spoolwire query', async () => {
  const run = await runSpoolwire(
    ['tasks', '--search', 'Login  Redirect', '--tag', 'Bug', '--needs', 'any', '--due-before', '2026-12-10',
      '--due-after', '2026-12-01', '--top-level', '--include-closed', '--status', 'to do', '--assignee', 'me'],
    { [`GET ${SPOOLWIRE_TASKS_PATH}`]: { body: { tasks: [], nextCursor: null } } },
  );
  assert.equal(run.code, 0, run.stderr);
  const params = run.calls[0].url.searchParams;
  assert.equal(params.get('search'), 'login redirect');
  assert.deepEqual(params.getAll('tag'), ['bug']);
  assert.equal(params.get('needs'), 'any');
  assert.equal(params.get('dueBefore'), '2026-12-10');
  assert.equal(params.get('dueAfter'), '2026-12-01');
  assert.equal(params.get('topLevel'), 'true');
  assert.equal(params.get('includeClosed'), 'true');
  assert.equal(params.get('status'), 'to do');
  assert.equal(params.get('assignee'), 'me');
  assert.equal(params.get('limit'), '200');
  assert.equal(params.has('cursor'), false);
  assert.equal(params.has('list'), false);
  assert.deepEqual(run.json(), []);
});

test('tasks leaves out the boolean filters that are off', async () => {
  const run = await runSpoolwire(['tasks'], { [`GET ${SPOOLWIRE_TASKS_PATH}`]: { body: { tasks: [], nextCursor: null } } });
  assert.equal(run.code, 0, run.stderr);
  const params = run.calls[0].url.searchParams;
  assert.equal(params.has('includeClosed'), false);
  assert.equal(params.has('topLevel'), false);
  assert.deepEqual(params.getAll('tag'), []);
});

test('tasks prints the same shape as ClickUp, with the due day at local midnight', async () => {
  const run = await runSpoolwire(['tasks'], {
    [`GET ${SPOOLWIRE_TASKS_PATH}`]: {
      body: { tasks: [spoolwireTask({ due: '2026-12-10', needs: 'test', tags: ['needs-test'] })], nextCursor: null },
    },
  });
  assert.equal(run.code, 0, run.stderr);
  const [task] = run.json() as Record<string, unknown>[];
  assert.deepEqual(Object.keys(task), Object.keys(toTask(rawTask())));
  assert.equal(task.due, msToLocalIso(localMidnightMs('2026-12-10')));
  assert.equal(task.needs, 'test');
  assert.equal(task.updatedAt, '2026-12-02T10:15:00.000Z');
});

test('tasks --area web --limit 2 reads a second page when the first has only one web task', async () => {
  const pages: Route = (call) =>
    call.url.searchParams.get('cursor') === null
      ? { body: { tasks: [spoolwireTask({ id: 'tweboneabcdef', tags: ['web'] }), spoolwireTask({ id: 'tapponeabcdef', tags: ['app'] })], nextCursor: 'next1' } }
      : { body: { tasks: [spoolwireTask({ id: 'twebtwoabcdef', tags: ['web'] }), spoolwireTask({ id: 'twebthrabcdef', tags: ['web'] })], nextCursor: 'next2' } };
  const run = await runSpoolwire(['tasks', '--area', 'web', '--limit', '2'], { [`GET ${SPOOLWIRE_TASKS_PATH}`]: pages }, {
    config: { area: 'web' },
  });
  assert.equal(run.code, 0, run.stderr);
  assert.deepEqual((run.json() as { id: string }[]).map((t) => t.id), ['tweboneabcdef', 'twebtwoabcdef']);
  assert.equal(run.calls.length, 2);
  assert.equal(run.calls[1].url.searchParams.get('cursor'), 'next1');
  assert.equal(run.stderr, '');
});

test('tasks keeps only the tasks of the lists in listIds', async () => {
  const run = await runSpoolwire(['tasks'], {
    [`GET ${SPOOLWIRE_TASKS_PATH}`]: {
      body: {
        tasks: [
          spoolwireTask({ id: 'townabcdefabc' }),
          spoolwireTask({ id: 'tforeignabcde', list: { id: SPOOLWIRE_OTHER_LIST_ID, name: 'Other' } }),
        ],
        nextCursor: null,
      },
    },
  }, { config: { listIds: [SPOOLWIRE_LIST_ID] } });
  assert.equal(run.code, 0, run.stderr);
  assert.deepEqual((run.json() as { id: string }[]).map((t) => t.id), ['townabcdefabc']);
});

test('tasks --list checks the list belongs to the project, then filters by it', async () => {
  const ok = await runSpoolwire(['tasks', '--list', SPOOLWIRE_LIST_ID], {
    [`GET /lists/${SPOOLWIRE_LIST_ID}`]: { body: spoolwireList() },
    [`GET ${SPOOLWIRE_TASKS_PATH}`]: { body: { tasks: [], nextCursor: null } },
  });
  assert.equal(ok.code, 0, ok.stderr);
  assert.equal(ok.calls[1].url.searchParams.get('list'), SPOOLWIRE_LIST_ID);

  const foreign = await runSpoolwire(['tasks', '--list', SPOOLWIRE_OTHER_LIST_ID], {
    [`GET /lists/${SPOOLWIRE_OTHER_LIST_ID}`]: { body: spoolwireList({ id: SPOOLWIRE_OTHER_LIST_ID, projectId: SPOOLWIRE_OTHER_PROJECT_ID }) },
  });
  assert.equal(foreign.code, 3);
  assert.match(foreign.stderr, new RegExp(`List ${SPOOLWIRE_OTHER_LIST_ID} is outside this project`));
  assert.equal(foreign.calls.length, 1);
});

test('tasks refuses an assignee that is not "me" or a spoolwire user id', async () => {
  const run = await runSpoolwire(['tasks', '--assignee', '42'], {});
  assert.equal(run.code, 2);
  assert.equal((JSON.parse(run.stderr) as { error: string }).error, 'Invalid assignee "42"');
  assert.equal(run.calls.length, 0);
});

test('tasks warns after 50 pages that there may be more', async () => {
  const run = await runSpoolwire(['tasks'], {
    [`GET ${SPOOLWIRE_TASKS_PATH}`]: { body: { tasks: [spoolwireTask()], nextCursor: 'more' } },
  });
  assert.equal(run.code, 0, run.stderr);
  assert.equal(run.calls.length, 50);
  const warning = JSON.parse(run.stderr.trim()) as { warning: string; hint: string };
  assert.equal(warning.warning, 'Stopped after 50 tasks, there may be more');
  assert.equal(warning.hint, 'Narrow the query with --list, --status or --tag');
});

test('tasks with an unknown status is a usage error from the API', async () => {
  const run = await runSpoolwire(['tasks', '--status', 'nope'], {
    [`GET ${SPOOLWIRE_TASKS_PATH}`]: { status: 400, body: { error: { code: 'invalid_request', message: 'Unknown status "nope"' } } },
  });
  assert.equal(run.code, 2);
  assert.match(run.stderr, /Unknown status \\"nope\\"/);
});

const TAGS_PATH = `/projects/${SPOOLWIRE_PROJECT_ID}/tags`;

test('tags reads the project tags with one call and marks the areas', async () => {
  const run = await runSpoolwire(['tags'], {
    [`GET ${TAGS_PATH}`]: { body: { tags: [{ name: 'web', tasks: 1 }, { name: 'bug', tasks: 2 }, { name: 'api', tasks: 1 }] } },
  }, { config: { area: 'web' } });
  assert.equal(run.code, 0, run.stderr);
  assert.deepEqual(run.calls.map((call) => `${call.method} ${call.url.pathname}`), [`GET /api/v1${TAGS_PATH}`]);
  assert.deepEqual(run.json(), [
    { name: 'bug', tasks: 2, area: false },
    { name: 'api', tasks: 1, area: false },
    { name: 'web', tasks: 1, area: true },
  ]);
});

test('tags counts the tags of every task, closed ones included, when the project has listIds', async () => {
  const run = await runSpoolwire(['tags'], {
    [`GET ${SPOOLWIRE_TASKS_PATH}`]: {
      body: {
        tasks: [
          spoolwireTask({ tags: ['bug', 'web'] }),
          spoolwireTask({ id: 'ttwoabcdefabc', tags: ['bug'] }),
          spoolwireTask({ id: 'tthreeabcdefa', tags: ['other'], list: { id: SPOOLWIRE_OTHER_LIST_ID, name: 'Other' } }),
        ],
        nextCursor: null,
      },
    },
  }, { config: { area: 'web', listIds: [SPOOLWIRE_LIST_ID] } });
  assert.equal(run.code, 0, run.stderr);
  assert.equal(run.calls.length, 1);
  assert.equal(run.calls[0].url.searchParams.get('includeClosed'), 'true');
  assert.deepEqual(run.json(), [
    { name: 'bug', tasks: 2, area: false },
    { name: 'web', tasks: 1, area: true },
  ]);
});

test('task get prints the ClickUp detail shape plus the attachments, without the other spoolwire-only fields', async () => {
  const run = await runSpoolwire(['task', 'get', TASK_ID, '--comments', '5'], {
    [`GET /tasks/${TASK_ID}`]: { body: detail({ due: '2026-12-10' }) },
  });
  assert.equal(run.code, 0, run.stderr);
  assert.equal(run.calls[0].url.searchParams.get('comments'), '5');
  const task = run.json() as Record<string, unknown>;
  assert.deepEqual(Object.keys(task), [
    ...Object.keys(toTask(rawTask())),
    'description',
    'subtasks',
    'checklists',
    'dependencies',
    'comments',
    'attachments',
  ]);
  assert.equal(task.due, msToLocalIso(localMidnightMs('2026-12-10')));
  assert.equal(task.description, 'The **description**');
  assert.deepEqual(Object.keys((task.subtasks as Record<string, unknown>[])[0]), Object.keys(toTask(rawTask())));
  assert.deepEqual(task.comments, [
    {
      id: 'cabcdefabcdef',
      author: 'jane',
      agent: 'jane-agent',
      date: '2026-12-02T10:15:00.000Z',
      text: 'Looks good',
      resolved: false,
      assignee: { id: 'uabcdefabcdef', username: 'jane' },
    },
  ]);
  assert.deepEqual(task.dependencies, { blockedBy: [], blocking: ['tblockedabcde'] });
  assert.deepEqual(task.attachments, [
    {
      id: 'aabcdefabcdef',
      taskId: TASK_ID,
      commentId: null,
      name: 'notes.txt',
      contentType: 'text/plain',
      size: 12,
      author: 'jane',
      createdAt: '2026-12-02T10:15:00.000Z',
    },
  ]);
});

test('task get lists the attachments of the comments too, and an empty list when there are none', async () => {
  const [attachment] = detail().attachments;
  const run = await runSpoolwire(['task', 'get', TASK_ID], {
    [`GET /tasks/${TASK_ID}`]: { body: detail({ attachments: [attachment, { ...attachment, id: 'bcommentabcde', commentId: 'cabcdefabcdef' }] }) },
  });
  const attachments = (run.json() as { attachments: { id: string; commentId: string | null }[] }).attachments;
  assert.deepEqual(attachments.map((item) => [item.id, item.commentId]), [['aabcdefabcdef', null], ['bcommentabcde', 'cabcdefabcdef']]);
  const empty = await runSpoolwire(['task', 'get', TASK_ID], { [`GET /tasks/${TASK_ID}`]: { body: detail({ attachments: [] }) } });
  assert.deepEqual((empty.json() as { attachments: unknown[] }).attachments, []);
});

test('task get tells the comments of a person (agent null) from the ones of an agent', async () => {
  const [agentComment] = detail().comments;
  const personComment = { ...agentComment, id: 'cpersonabcdef', agent: null };
  const run = await runSpoolwire(['task', 'get', TASK_ID], {
    [`GET /tasks/${TASK_ID}`]: { body: detail({ comments: [agentComment, personComment] }) },
  });
  assert.equal(run.code, 0, run.stderr);
  const comments = (run.json() as { comments: { id: string; agent: string | null }[] }).comments;
  assert.deepEqual(comments.map((comment) => [comment.id, comment.agent]), [['cabcdefabcdef', 'jane-agent'], ['cpersonabcdef', null]]);
});

test('task get reads every comment without --comments', async () => {
  const run = await runSpoolwire(['task', 'get', `#${TASK_ID}`], { [`GET /tasks/${TASK_ID}`]: { body: detail() } });
  assert.equal(run.code, 0, run.stderr);
  assert.equal(run.calls[0].url.searchParams.has('comments'), false);
});

test('task get of a task of another project is a config error', async () => {
  const run = await runSpoolwire(['task', 'get', TASK_ID], {
    [`GET /tasks/${TASK_ID}`]: { body: detail({ projectId: SPOOLWIRE_OTHER_PROJECT_ID }) },
  });
  assert.equal(run.code, 3);
  assert.equal((JSON.parse(run.stderr) as { error: string }).error, `Task ${TASK_ID} is outside this project`);
});

test('task get of a task outside listIds is a config error', async () => {
  const run = await runSpoolwire(['task', 'get', TASK_ID], {
    [`GET /tasks/${TASK_ID}`]: { body: detail({ list: { id: SPOOLWIRE_OTHER_LIST_ID, name: 'Other' } }) },
  }, { config: { listIds: [SPOOLWIRE_LIST_ID] } });
  assert.equal(run.code, 3);
  assert.match(run.stderr, /outside this project's lists/);
});

test('task get of an unknown id explains the not found error', async () => {
  const run = await runSpoolwire(['task', 'get', TASK_ID], {
    [`GET /tasks/${TASK_ID}`]: { status: 404, body: { error: { code: 'not_found', message: `Task ${TASK_ID} not found` } } },
  });
  assert.equal(run.code, 1);
  assert.deepEqual(JSON.parse(run.stderr), {
    error: `spoolwire API 404: Task ${TASK_ID} not found`,
    hint: 'Check the id: it may be wrong, deleted, or in another workspace',
  });
});

test('lists prints the project lists in the ClickUp shape, limited to listIds', async () => {
  const run = await runSpoolwire(['lists'], {
    [`GET /projects/${SPOOLWIRE_PROJECT_ID}/lists`]: {
      body: { lists: [spoolwireList(), spoolwireList({ id: SPOOLWIRE_OTHER_LIST_ID, name: 'Other' })] },
    },
  }, { config: { listIds: [SPOOLWIRE_LIST_ID] } });
  assert.equal(run.code, 0, run.stderr);
  assert.deepEqual(run.json(), [
    {
      id: SPOOLWIRE_LIST_ID,
      name: 'Backlog',
      statuses: ['backlog', 'to do', 'in progress', 'in review', 'done'],
      flow: { backlog: 'backlog', todo: 'to do', inProgress: 'in progress', review: 'in review', closed: 'done' },
    },
  ]);
});

test('the backend whoami is the user of the agent key', async () => {
  // The whoami command reads no config, so it reaches spoolwire only once setup knows the provider.
  const { fetch, calls } = fakeSpoolwire({
    'GET /me': {
      body: {
        user: { id: 'uabcdefabcdef', name: 'jane', email: 'jane@example.com' },
        workspace: { id: SPOOLWIRE_WORKSPACE_ID, name: 'Acme' },
        role: 'member',
        key: { id: 'yabcdefabcdef', name: 'laptop' },
      },
    },
  });
  const client = createSpoolwireClient({ url: SPOOLWIRE_URL, key: SPOOLWIRE_KEY, fetch, sleep: async () => {}, warn: () => {} });
  const backend = createSpoolwireBackend(client, spoolwireConfig(), () => {});
  assert.equal(backend.provider, 'spoolwire');
  assert.deepEqual(await backend.whoami(), { id: 'uabcdefabcdef', username: 'jane', email: 'jane@example.com' });
  assert.equal(calls[0].path, '/me');
});

test('the agent label comes from TASKWIRE_AGENT, and no header is sent without it', async () => {
  const routes = { [`GET ${SPOOLWIRE_TASKS_PATH}`]: { body: { tasks: [], nextCursor: null } } };
  const labelled = await runSpoolwire(['tasks'], routes, { env: { TASKWIRE_AGENT: 'jane-agent' } });
  assert.equal(labelled.calls[0].headers.get('X-Spoolwire-Agent'), 'jane-agent');
  assert.equal(labelled.calls[0].token, `Bearer ${SPOOLWIRE_KEY}`);
  assert.equal(labelled.calls[0].url.origin, 'https://tasks.example.com');

  const plain = await runSpoolwire(['tasks'], routes);
  assert.equal(plain.calls[0].headers.has('X-Spoolwire-Agent'), false);
});

test('the key never appears in stderr when the API echoes it', async () => {
  const run = await runSpoolwire(['tasks'], {
    [`GET ${SPOOLWIRE_TASKS_PATH}`]: { status: 401, body: { error: { code: 'unauthorized', message: `Key ${SPOOLWIRE_KEY} is revoked` } } },
  });
  assert.equal(run.code, 3);
  assert.equal(run.stderr.includes(SPOOLWIRE_KEY), false);
  assert.match(run.stderr, /Key \*\*\* is revoked/);
});
