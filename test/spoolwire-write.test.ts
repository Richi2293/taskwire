import { test } from 'node:test';
import assert from 'node:assert/strict';
import { localMidnightMs, msToLocalIso } from '../src/dates.ts';
import type { SpoolwireConfig } from '../src/config.ts';
import type { SpoolwireTaskDetail } from '../src/spoolwire-types.ts';
import {
  SPOOLWIRE_KEYCHAINS,
  SPOOLWIRE_LIST_ID,
  SPOOLWIRE_OTHER_LIST_ID,
  SPOOLWIRE_OTHER_PROJECT_ID,
  SPOOLWIRE_PROJECT_ID,
  runCli,
  spoolwireConfig,
  spoolwireEnv,
  spoolwireList,
  spoolwireTask,
} from './helpers.ts';
import type { Route } from './helpers.ts';

const TASK_ID = 'tabcdefabcdef';
const OTHER_TASK_ID = 'tbcdefabcdefa';
const CHECKLIST_ID = 'kabcdefabcdef';
const ITEM_ID = 'iabcdefabcdef';
const COMMENT_ID = 'cabcdefabcdef';
const USER_ID = 'uabcdefabcdef';

function runSpoolwire(argv: string[], routes: Record<string, Route>, config: Partial<SpoolwireConfig> = {}) {
  return runCli(argv, { routes, config: spoolwireConfig(config), keychains: SPOOLWIRE_KEYCHAINS, env: spoolwireEnv() });
}

function detail(overrides: Partial<SpoolwireTaskDetail> = {}): SpoolwireTaskDetail {
  return {
    ...spoolwireTask(),
    description: '',
    subtasks: [],
    checklists: [{ id: CHECKLIST_ID, name: 'Steps', items: [{ id: ITEM_ID, name: 'One', resolved: false }] }],
    dependencies: { blockedBy: [], blocking: [] },
    comments: [],
    attachments: [],
    ...overrides,
  };
}

const taskRoute = (overrides: Partial<SpoolwireTaskDetail> = {}, id = TASK_ID): Record<string, Route> => ({
  [`GET /tasks/${id}`]: { body: detail({ id, ...overrides }) },
});

// The requests of a run as "METHOD /path", in order.
const requests = (run: { calls: { method: string; path: string }[] }): string[] => run.calls.map((call) => `${call.method} ${call.path}`);

const checklist = { id: CHECKLIST_ID, name: 'Steps', items: [{ id: ITEM_ID, name: 'One', resolved: true }] };

test('task create posts the contract body to the list', async () => {
  const run = await runSpoolwire(
    ['task', 'create', '--name', 'Fix login', '--list', SPOOLWIRE_LIST_ID, '--description', 'Details', '--status', 'to do',
      '--priority', 'high', '--due', '2026-12-10', '--tag', 'Bug', '--assignee', 'me', '--assignee', USER_ID, '--needs', 'review'],
    {
      [`GET /lists/${SPOOLWIRE_LIST_ID}`]: { body: spoolwireList() },
      [`POST /lists/${SPOOLWIRE_LIST_ID}/tasks`]: { body: spoolwireTask({ name: 'Fix login', due: '2026-12-10', needs: 'review' }) },
    },
  );
  assert.equal(run.code, 0, run.stderr);
  assert.deepEqual(run.calls[1].body, {
    name: 'Fix login',
    description: 'Details',
    status: 'to do',
    priority: 'high',
    due: '2026-12-10',
    tags: ['bug'],
    assignees: ['me', USER_ID],
    needs: 'review',
  });
  const task = run.json() as Record<string, unknown>;
  assert.equal(task.due, msToLocalIso(localMidnightMs('2026-12-10')));
  assert.equal('projectId' in task, false);
});

test('task create uses defaultListId and sends only the given fields', async () => {
  const run = await runSpoolwire(['task', 'create', '--name', 'Plain'], {
    [`GET /lists/${SPOOLWIRE_LIST_ID}`]: { body: spoolwireList() },
    [`POST /lists/${SPOOLWIRE_LIST_ID}/tasks`]: { body: spoolwireTask() },
  }, { defaultListId: SPOOLWIRE_LIST_ID });
  assert.equal(run.code, 0, run.stderr);
  assert.deepEqual(run.calls[1].body, { name: 'Plain' });
});

test('task create with --parent goes into the list of the parent', async () => {
  const run = await runSpoolwire(['task', 'create', '--name', 'Sub', '--parent', `#${TASK_ID}`], {
    ...taskRoute(),
    [`GET /lists/${SPOOLWIRE_LIST_ID}`]: { body: spoolwireList() },
    [`POST /lists/${SPOOLWIRE_LIST_ID}/tasks`]: { body: spoolwireTask({ parent: TASK_ID }) },
  });
  assert.equal(run.code, 0, run.stderr);
  assert.deepEqual(run.calls.at(-1)?.body, { name: 'Sub', parent: TASK_ID });
});

test('task create in a list of another project is refused before the write', async () => {
  const run = await runSpoolwire(['task', 'create', '--name', 'Nope', '--list', SPOOLWIRE_OTHER_LIST_ID], {
    [`GET /lists/${SPOOLWIRE_OTHER_LIST_ID}`]: { body: spoolwireList({ id: SPOOLWIRE_OTHER_LIST_ID, projectId: SPOOLWIRE_OTHER_PROJECT_ID }) },
  });
  assert.equal(run.code, 3);
  assert.match(run.stderr, /is outside this project/);
  assert.equal(run.calls.length, 1);
});

test('task create refuses an assignee that is not "me" or a spoolwire user id', async () => {
  const run = await runSpoolwire(['task', 'create', '--name', 'X', '--list', SPOOLWIRE_LIST_ID, '--assignee', '42'], {
    [`GET /lists/${SPOOLWIRE_LIST_ID}`]: { body: spoolwireList() },
  });
  assert.equal(run.code, 2);
  assert.equal((JSON.parse(run.stderr) as { error: string }).error, 'Invalid assignee "42"');
  assert.equal(run.calls.some((call) => call.method === 'POST'), false);
});

test('task update sends one PATCH with every change', async () => {
  const run = await runSpoolwire(
    ['task', 'update', TASK_ID, '--name', 'New', '--description', 'Text', '--status', 'in progress', '--priority', 'low',
      '--due', '2026-12-11', '--add-tag', 'Web', '--remove-tag', 'Old', '--add-assignee', 'me', '--remove-assignee', USER_ID,
      '--needs', 'test'],
    { ...taskRoute(), [`PATCH /tasks/${TASK_ID}`]: { body: spoolwireTask({ name: 'New' }) } },
  );
  assert.equal(run.code, 0, run.stderr);
  assert.equal(run.calls.length, 2);
  assert.deepEqual(run.calls[1].body, {
    name: 'New',
    description: 'Text',
    status: 'in progress',
    priority: 'low',
    due: '2026-12-11',
    needs: 'test',
    addTags: ['web'],
    removeTags: ['old'],
    addAssignees: ['me'],
    removeAssignees: [USER_ID],
  });
  assert.equal((run.json() as { name: string }).name, 'New');
});

test('task update --needs none, --due none and --priority none send null', async () => {
  const run = await runSpoolwire(['task', 'update', TASK_ID, '--needs', 'none', '--due', 'none', '--priority', 'none'], {
    ...taskRoute(),
    [`PATCH /tasks/${TASK_ID}`]: { body: spoolwireTask() },
  });
  assert.equal(run.code, 0, run.stderr);
  assert.deepEqual(run.calls[1].body, { needs: null, due: null, priority: null });
});

test('task update --parent none sends parentId null', async () => {
  const run = await runSpoolwire(['task', 'update', TASK_ID, '--parent', 'none'], {
    ...taskRoute({ parent: OTHER_TASK_ID }),
    [`PATCH /tasks/${TASK_ID}`]: { body: spoolwireTask() },
  });
  assert.equal(run.code, 0, run.stderr);
  assert.deepEqual(run.calls[1].body, { parentId: null });
});

test('task update --parent checks the new parent and sends its id', async () => {
  const run = await runSpoolwire(['task', 'update', TASK_ID, '--parent', OTHER_TASK_ID], {
    ...taskRoute(),
    ...taskRoute({}, OTHER_TASK_ID),
    [`PATCH /tasks/${TASK_ID}`]: { body: spoolwireTask({ parent: OTHER_TASK_ID }) },
  });
  assert.equal(run.code, 0, run.stderr);
  assert.deepEqual(run.calls[2].body, { parentId: OTHER_TASK_ID });
});

test('task update --list to a list of another project is refused before the write', async () => {
  const run = await runSpoolwire(['task', 'update', TASK_ID, '--list', SPOOLWIRE_OTHER_LIST_ID], {
    ...taskRoute(),
    [`GET /lists/${SPOOLWIRE_OTHER_LIST_ID}`]: { body: spoolwireList({ id: SPOOLWIRE_OTHER_LIST_ID, projectId: SPOOLWIRE_OTHER_PROJECT_ID }) },
  });
  assert.equal(run.code, 3);
  assert.equal(run.calls.some((call) => call.method === 'PATCH'), false);
});

test('task update --list on a subtask is refused before the PATCH', async () => {
  const run = await runSpoolwire(['task', 'update', TASK_ID, '--list', SPOOLWIRE_LIST_ID], {
    ...taskRoute({ parent: OTHER_TASK_ID }),
    [`GET /lists/${SPOOLWIRE_LIST_ID}`]: { body: spoolwireList() },
  });
  assert.equal(run.code, 2);
  const error = JSON.parse(run.stderr) as { error: string; hint: string };
  assert.equal(error.error, `Task ${TASK_ID} is a subtask and cannot be moved to another list on its own`);
  assert.equal(error.hint, 'Move its parent with --list, or give it another parent with --parent');
  assert.equal(run.calls.some((call) => call.method === 'PATCH'), false);
});

test('task update --list sends listId', async () => {
  const run = await runSpoolwire(['task', 'update', TASK_ID, '--list', SPOOLWIRE_LIST_ID], {
    ...taskRoute(),
    [`GET /lists/${SPOOLWIRE_LIST_ID}`]: { body: spoolwireList() },
    [`PATCH /tasks/${TASK_ID}`]: { body: spoolwireTask() },
  });
  assert.equal(run.code, 0, run.stderr);
  assert.deepEqual(run.calls.at(-1)?.body, { listId: SPOOLWIRE_LIST_ID });
});

test('task update of a task of another project is refused before the write', async () => {
  const run = await runSpoolwire(['task', 'update', TASK_ID, '--name', 'X'], taskRoute({ projectId: SPOOLWIRE_OTHER_PROJECT_ID }));
  assert.equal(run.code, 3);
  assert.equal(run.calls.length, 1);
});

test('an API conflict exits 2 with its message', async () => {
  const run = await runSpoolwire(['task', 'update', TASK_ID, '--status', 'nope'], {
    ...taskRoute(),
    [`PATCH /tasks/${TASK_ID}`]: { status: 409, body: { error: { code: 'conflict', message: 'Status "nope" does not exist in the list' } } },
  });
  assert.equal(run.code, 2);
  assert.equal((JSON.parse(run.stderr) as { error: string }).error, 'Status "nope" does not exist in the list');
});

test('task delete needs --yes, then deletes', async () => {
  const refused = await runSpoolwire(['task', 'delete', TASK_ID], {});
  assert.equal(refused.code, 2);
  assert.equal(refused.calls.length, 0);

  const run = await runSpoolwire(['task', 'delete', TASK_ID, '--yes'], {
    ...taskRoute({ name: 'Task one' }),
    [`DELETE /tasks/${TASK_ID}`]: { body: { deleted: TASK_ID, name: 'Task one' } },
  });
  assert.equal(run.code, 0, run.stderr);
  assert.deepEqual(requests(run), [`GET /tasks/${TASK_ID}`, `DELETE /tasks/${TASK_ID}`]);
  assert.equal(run.calls[0].url.searchParams.get('comments'), '0');
  assert.deepEqual(run.json(), { deleted: TASK_ID, name: 'Task one' });
});

test('list create posts the name and prints the list', async () => {
  const run = await runSpoolwire(['list', 'create', '--name', 'Ideas'], {
    [`POST /projects/${SPOOLWIRE_PROJECT_ID}/lists`]: { body: spoolwireList({ name: 'Ideas' }) },
  });
  assert.equal(run.code, 0, run.stderr);
  assert.deepEqual(run.calls[0].body, { name: 'Ideas' });
  assert.equal((run.json() as { name: string }).name, 'Ideas');
});

test('list create is refused with listIds and names spoolwire in the hint', async () => {
  const run = await runSpoolwire(['list', 'create', '--name', 'Ideas'], {}, { listIds: [SPOOLWIRE_LIST_ID] });
  assert.equal(run.code, 2);
  assert.match((JSON.parse(run.stderr) as { hint: string }).hint, /^Create the list in spoolwire, then add its id to "listIds"/);
  assert.equal(run.calls.length, 0);
});

test('comment add posts the text and prints id and task', async () => {
  const run = await runSpoolwire(['comment', 'add', TASK_ID, '--text', 'Done **now**'], {
    ...taskRoute(),
    [`POST /tasks/${TASK_ID}/comments`]: { body: { id: COMMENT_ID, text: 'Done **now**' } },
  });
  assert.equal(run.code, 0, run.stderr);
  assert.deepEqual(run.calls[1].body, { text: 'Done **now**' });
  assert.deepEqual(run.json(), { id: COMMENT_ID, taskId: TASK_ID });
});

test('comment update checks the comment is in the task, then patches the text', async () => {
  const routes: Record<string, Route> = {
    ...taskRoute(),
    [`GET /tasks/${TASK_ID}/comments`]: { body: { comments: [{ id: COMMENT_ID }] } },
    [`PATCH /comments/${COMMENT_ID}`]: { body: { id: COMMENT_ID } },
  };
  const run = await runSpoolwire(['comment', 'update', COMMENT_ID, '--task', TASK_ID, '--text', 'Edited'], routes);
  assert.equal(run.code, 0, run.stderr);
  assert.deepEqual(requests(run), [`GET /tasks/${TASK_ID}`, `GET /tasks/${TASK_ID}/comments`, `PATCH /comments/${COMMENT_ID}`]);
  assert.deepEqual(run.calls[2].body, { text: 'Edited' });
  assert.deepEqual(run.json(), { id: COMMENT_ID, taskId: TASK_ID });

  const foreign = await runSpoolwire(['comment', 'update', 'cbcdefabcdefa', '--task', TASK_ID, '--text', 'Edited'], routes);
  assert.equal(foreign.code, 2);
  assert.match(foreign.stderr, /Comment cbcdefabcdefa is not in task/);
  assert.equal(foreign.calls.some((call) => call.method === 'PATCH'), false);
});

test('comment add with --assignee sends it, and refuses an invalid one before the write', async () => {
  const routes: Record<string, Route> = { ...taskRoute(), [`POST /tasks/${TASK_ID}/comments`]: { body: { id: COMMENT_ID } } };
  const me = await runSpoolwire(['comment', 'add', TASK_ID, '--text', 'Look', '--assignee', 'me'], routes);
  assert.equal(me.code, 0, me.stderr);
  assert.deepEqual(me.calls[1].body, { text: 'Look', assignee: 'me' });
  const user = await runSpoolwire(['comment', 'add', TASK_ID, '--text', 'Look', '--assignee', 'uabcdefabcdef'], routes);
  assert.deepEqual(user.calls[1].body, { text: 'Look', assignee: 'uabcdefabcdef' });
  for (const invalid of ['none', 'jane']) {
    const run = await runSpoolwire(['comment', 'add', TASK_ID, '--text', 'Look', '--assignee', invalid], routes);
    assert.equal(run.code, 2);
    assert.equal(run.calls.length, 0);
  }
});

const COMMENT_ROUTES: Record<string, Route> = {
  ...taskRoute(),
  [`GET /tasks/${TASK_ID}/comments`]: { body: { comments: [{ id: COMMENT_ID }] } },
  [`PATCH /comments/${COMMENT_ID}`]: { body: { id: COMMENT_ID } },
};

test('comment update sends only the given changes', async () => {
  const cases: [string[], Record<string, unknown>][] = [
    [['--resolved'], { resolved: true }],
    [['--unresolved'], { resolved: false }],
    [['--assignee', 'me'], { assignee: 'me' }],
    [['--assignee', 'uabcdefabcdef'], { assignee: 'uabcdefabcdef' }],
    [['--assignee', 'none'], { assignee: null }],
    [['--text', 'Edited', '--resolved', '--assignee', 'none'], { text: 'Edited', resolved: true, assignee: null }],
  ];
  for (const [flags, body] of cases) {
    const run = await runSpoolwire(['comment', 'update', COMMENT_ID, '--task', TASK_ID, ...flags], COMMENT_ROUTES);
    assert.equal(run.code, 0, `${flags.join(' ')}: ${run.stderr}`);
    assert.deepEqual(run.calls[2].body, body);
    assert.deepEqual(run.json(), { id: COMMENT_ID, taskId: TASK_ID });
  }
});

test('comment update refuses no change, a conflict, and an invalid assignee before any request', async () => {
  const cases: string[][] = [
    [],
    ['--resolved', '--unresolved'],
    ['--assignee', 'jane'],
    ['--text', 'a', '--file', 'b'],
  ];
  for (const flags of cases) {
    const run = await runSpoolwire(['comment', 'update', COMMENT_ID, '--task', TASK_ID, ...flags], COMMENT_ROUTES);
    assert.equal(run.code, 2, flags.join(' '));
    assert.equal(run.calls.length, 0, flags.join(' '));
  }
});

test('checklist add posts the name and items', async () => {
  const run = await runSpoolwire(['checklist', 'add', TASK_ID, '--name', 'Steps', '--item', 'One', '--item', 'Two'], {
    ...taskRoute(),
    [`POST /tasks/${TASK_ID}/checklists`]: { body: checklist },
  });
  assert.equal(run.code, 0, run.stderr);
  assert.deepEqual(run.calls[1].body, { name: 'Steps', items: ['One', 'Two'] });
  assert.deepEqual(run.json(), checklist);
});

test('checklist add-item needs the checklist to be in the task', async () => {
  const routes: Record<string, Route> = {
    ...taskRoute(),
    [`POST /checklists/${CHECKLIST_ID}/items`]: { body: checklist },
  };
  const run = await runSpoolwire(['checklist', 'add-item', CHECKLIST_ID, '--task', TASK_ID, '--item', 'Two'], routes);
  assert.equal(run.code, 0, run.stderr);
  assert.deepEqual(run.calls[1].body, { names: ['Two'] });

  const foreign = await runSpoolwire(['checklist', 'add-item', 'kbcdefabcdefa', '--task', TASK_ID, '--item', 'Two'], routes);
  assert.equal(foreign.code, 2);
  assert.match(foreign.stderr, /Checklist kbcdefabcdefa is not in task/);
  assert.equal(foreign.calls.length, 1);
});

test('checklist check, uncheck and rename-item patch the item of the task', async () => {
  const routes: Record<string, Route> = { ...taskRoute(), [`PATCH /checklist-items/${ITEM_ID}`]: { body: checklist } };
  const check = await runSpoolwire(['checklist', 'check', ITEM_ID, '--task', TASK_ID], routes);
  assert.equal(check.code, 0, check.stderr);
  assert.deepEqual(check.calls[1].body, { resolved: true });
  const uncheck = await runSpoolwire(['checklist', 'check', ITEM_ID, '--task', TASK_ID, '--uncheck'], routes);
  assert.deepEqual(uncheck.calls[1].body, { resolved: false });
  const rename = await runSpoolwire(['checklist', 'rename-item', ITEM_ID, '--task', TASK_ID, '--name', 'Uno'], routes);
  assert.deepEqual(rename.calls[1].body, { name: 'Uno' });

  const foreign = await runSpoolwire(['checklist', 'check', 'ibcdefabcdefa', '--task', TASK_ID], routes);
  assert.equal(foreign.code, 2);
  assert.match(foreign.stderr, /Checklist item ibcdefabcdefa is not in task/);
  assert.equal(foreign.calls.some((call) => call.method === 'PATCH'), false);
});

test('checklist remove-item deletes the item and prints the ClickUp shape', async () => {
  const routes: Record<string, Route> = { ...taskRoute(), [`DELETE /checklist-items/${ITEM_ID}`]: { body: { id: CHECKLIST_ID, name: 'Steps', items: [] } } };
  const run = await runSpoolwire(['checklist', 'remove-item', ITEM_ID, '--task', TASK_ID, '--yes'], routes);
  assert.equal(run.code, 0, run.stderr);
  assert.deepEqual(requests(run), [`GET /tasks/${TASK_ID}`, `DELETE /checklist-items/${ITEM_ID}`]);
  assert.deepEqual(run.json(), { removed: ITEM_ID, name: 'One', checklist: CHECKLIST_ID });
});

test('dependency add and remove load both tasks, then call the dependency routes', async () => {
  const routes: Record<string, Route> = {
    ...taskRoute(),
    ...taskRoute({}, OTHER_TASK_ID),
    [`POST /tasks/${TASK_ID}/dependencies`]: { body: { taskId: TASK_ID, blockedBy: OTHER_TASK_ID } },
    [`DELETE /tasks/${TASK_ID}/dependencies/${OTHER_TASK_ID}`]: { body: { taskId: TASK_ID, blockedBy: OTHER_TASK_ID } },
  };
  const add = await runSpoolwire(['dependency', 'add', TASK_ID, '--blocked-by', OTHER_TASK_ID], routes);
  assert.equal(add.code, 0, add.stderr);
  assert.deepEqual(requests(add), [`GET /tasks/${TASK_ID}`, `GET /tasks/${OTHER_TASK_ID}`, `POST /tasks/${TASK_ID}/dependencies`]);
  assert.deepEqual(add.calls[2].body, { blockedBy: OTHER_TASK_ID });
  assert.deepEqual(add.json(), { taskId: TASK_ID, blockedBy: OTHER_TASK_ID, action: 'add' });

  const remove = await runSpoolwire(['dependency', 'remove', TASK_ID, '--blocked-by', OTHER_TASK_ID], routes);
  assert.equal(remove.code, 0, remove.stderr);
  assert.deepEqual(requests(remove), [
    `GET /tasks/${TASK_ID}`,
    `GET /tasks/${OTHER_TASK_ID}`,
    `DELETE /tasks/${TASK_ID}/dependencies/${OTHER_TASK_ID}`,
  ]);
  assert.deepEqual(remove.json(), { taskId: TASK_ID, blockedBy: OTHER_TASK_ID, action: 'remove' });
});

test('dependency on a task of another project is refused before the write', async () => {
  const run = await runSpoolwire(['dependency', 'add', TASK_ID, '--blocked-by', OTHER_TASK_ID], {
    ...taskRoute(),
    ...taskRoute({ projectId: SPOOLWIRE_OTHER_PROJECT_ID }, OTHER_TASK_ID),
  });
  assert.equal(run.code, 3);
  assert.equal(run.calls.some((call) => call.method === 'POST'), false);
});
