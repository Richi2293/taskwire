import { test } from 'node:test';
import assert from 'node:assert/strict';
import { localMidnightMs } from '../src/dates.ts';
import type { RawTask } from '../src/clickup-types.ts';
import type { SpoolwireTask, SpoolwireTaskDetail } from '../src/spoolwire-types.ts';
import {
  FOLDER_ID,
  SPOOLWIRE_KEYCHAINS,
  SPOOLWIRE_LIST_ID,
  SPOOLWIRE_PROJECT_ID,
  SPOOLWIRE_TASKS_PATH,
  rawList,
  rawTask,
  runCli,
  spoolwireConfig,
  spoolwireEnv,
  spoolwireList,
  spoolwireTask,
} from './helpers.ts';
import type { CliRun, FakeCall, Route } from './helpers.ts';

// The same project on both providers: one list, two tasks and a subtask with tags, a needs, a due day,
// a dependency, a comment and a checklist. Ids are shared, so only what a provider generates differs.
const ONE = 'tonexxxxxxxxx';
const TWO = 'ttwoxxxxxxxxx';
const SUB = 'tsubxxxxxxxxx';
const DUE_DAY = '2026-12-10';
const COMMENT_DATE = '2026-12-02T10:15:00.000Z';
const LIST = { id: SPOOLWIRE_LIST_ID, name: 'Backlog' };

const clickupTasks: RawTask[] = [
  rawTask({
    id: ONE,
    name: 'Task one',
    url: `https://app.clickup.com/t/${ONE}`,
    list: LIST,
    priority: { priority: 'high' },
    tags: [{ name: 'needs-test' }, { name: 'web' }],
    assignees: [{ id: 7, username: 'jane' }],
    due_date: String(localMidnightMs(DUE_DAY)),
    date_updated: '1796205300000',
    dependencies: [{ task_id: TWO, depends_on: ONE }],
  }),
  rawTask({
    id: TWO,
    name: 'Task two',
    url: `https://app.clickup.com/t/${TWO}`,
    list: LIST,
    tags: [{ name: 'web' }],
    dependencies: [{ task_id: TWO, depends_on: ONE }],
  }),
  rawTask({ id: SUB, name: 'Subtask', url: `https://app.clickup.com/t/${SUB}`, list: LIST, parent: ONE, tags: [{ name: 'bug' }] }),
];

const spoolwireTasks: SpoolwireTask[] = [
  spoolwireTask({
    id: ONE,
    name: 'Task one',
    list: LIST,
    priority: 'high',
    tags: ['web'],
    needs: 'test',
    assignees: [{ id: 'uabcdefabcdef', username: 'jane' }],
    due: DUE_DAY,
  }),
  spoolwireTask({ id: TWO, name: 'Task two', list: LIST, tags: ['web'], blockedBy: [ONE] }),
  spoolwireTask({ id: SUB, name: 'Subtask', list: LIST, parent: ONE, tags: ['bug'] }),
];

const CHECKLIST = { id: 'kabcdefabcdef', name: 'Steps', items: [{ id: 'iabcdefabcdef', name: 'One', resolved: false }] };

// ClickUp has no needs filter: taskwire reads every task and filters after. The spoolwire server filters, so its fake does.
function spoolwirePage(call: FakeCall): { body: { tasks: SpoolwireTask[]; nextCursor: null } } {
  const needsOnly = call.url.searchParams.get('needs') === 'any';
  return { body: { tasks: spoolwireTasks.filter((task) => !needsOnly || task.needs !== null), nextCursor: null } };
}

const clickupRoutes: Record<string, Route> = {
  'GET /team/1/task': { body: { tasks: clickupTasks, last_page: true } },
  [`GET /task/${ONE}`]: {
    body: {
      ...clickupTasks[0],
      markdown_description: 'The **description**',
      subtasks: [clickupTasks[2]],
      checklists: [CHECKLIST],
    },
  },
  [`GET /task/${ONE}/comment`]: {
    body: {
      comments: [
        { id: 'cabcdefabcdef', comment_text: 'Looks good', user: { id: 7, username: 'jane' }, date: String(Date.parse(COMMENT_DATE)), resolved: false },
      ],
    },
  },
  [`GET /folder/${FOLDER_ID}/list`]: { body: { lists: [LIST] } },
  [`GET /list/${SPOOLWIRE_LIST_ID}`]: {
    body: rawList({
      id: SPOOLWIRE_LIST_ID,
      statuses: [
        { status: 'backlog', type: 'open' },
        { status: 'to do', type: 'custom' },
        { status: 'in progress', type: 'custom' },
        { status: 'in review', type: 'done' },
        { status: 'done', type: 'closed' },
      ],
    }),
  },
};

const spoolwireDetail: SpoolwireTaskDetail = {
  ...spoolwireTasks[0],
  description: 'The **description**',
  subtasks: [spoolwireTasks[2]],
  checklists: [CHECKLIST],
  dependencies: { blockedBy: [], blocking: [TWO] },
  comments: [
    { id: 'cabcdefabcdef', author: 'jane', agent: null, date: COMMENT_DATE, text: 'Looks good', resolved: false, assignee: null },
  ],
  attachments: [],
};

const spoolwireRoutes: Record<string, Route> = {
  [`GET ${SPOOLWIRE_TASKS_PATH}`]: spoolwirePage,
  [`GET /tasks/${ONE}`]: { body: spoolwireDetail },
  [`GET /projects/${SPOOLWIRE_PROJECT_ID}/lists`]: { body: { lists: [spoolwireList()] } },
  [`GET /projects/${SPOOLWIRE_PROJECT_ID}/tags`]: { body: { tags: [{ name: 'web', tasks: 2 }, { name: 'bug', tasks: 1 }] } },
};

// What a provider generates differs by design: urls, update times and user ids (numbers or strings).
function normalize(value: unknown, key = ''): unknown {
  if (Array.isArray(value)) return value.map((item) => normalize(item, key));
  if (typeof value !== 'object' || value === null) return key === 'url' || key === 'updatedAt' ? '*' : value;
  const isUser = key === 'assignees' || key === 'assignee';
  return Object.fromEntries(
    Object.entries(value).map(([name, item]) => [name, isUser && name === 'id' ? '*' : normalize(item, name)]),
  );
}

// ClickUp keeps needs as a tag, spoolwire as a field: tags are compared without the needs tags.
const NEEDS_TAGS = ['needs-decision', 'needs-test', 'needs-review'];

function withoutNeedsTags(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(withoutNeedsTags);
  if (typeof value !== 'object' || value === null) return value;
  return Object.fromEntries(
    Object.entries(value).map(([name, item]) => [
      name,
      name === 'tags' && Array.isArray(item) ? item.filter((tag) => !NEEDS_TAGS.includes(tag)) : withoutNeedsTags(item),
    ]),
  );
}

// Runs the command on both providers and checks they print the same JSON apart from what differs by design.
async function assertSameOutput(
  argv: string[],
  clickupView: (value: unknown) => unknown = withoutNeedsTags,
  spoolwireView: (value: unknown) => unknown = (value) => value,
): Promise<unknown> {
  const clickup = await runCli(argv, { routes: clickupRoutes });
  const spoolwire = await runCli(argv, {
    routes: spoolwireRoutes,
    config: spoolwireConfig(),
    keychains: SPOOLWIRE_KEYCHAINS,
    env: spoolwireEnv(),
  });
  assertSucceeded(clickup, 'ClickUp');
  assertSucceeded(spoolwire, 'spoolwire');
  assert.deepEqual(normalize(spoolwireView(spoolwire.json())), normalize(clickupView(clickup.json())));
  return normalize(spoolwireView(spoolwire.json()));
}

function assertSucceeded(run: CliRun, provider: string): void {
  assert.equal(run.code, 0, `${provider}: ${run.stderr}`);
  assert.equal(run.stderr, '', `${provider} wrote to stderr`);
}

test('tasks prints the same on ClickUp and spoolwire', async () => {
  const output = (await assertSameOutput(['tasks'])) as { id: string; needs: string | null; due: string | null; blockedBy: string[] }[];
  assert.deepEqual(output.map((task) => task.id), [ONE, TWO, SUB]);
  const clickup = (await runCli(['tasks'], { routes: clickupRoutes })).json() as { tags: string[] }[];
  assert.deepEqual(clickup[0].tags, ['needs-test', 'web']);
  const spoolwire = (await runCli(['tasks'], { routes: spoolwireRoutes, config: spoolwireConfig(), keychains: SPOOLWIRE_KEYCHAINS, env: spoolwireEnv() })).json() as { tags: string[] }[];
  assert.deepEqual(spoolwire[0].tags, ['web']);
  assert.equal(output[0].needs, 'test');
  assert.match(output[0].due ?? '', /^2026-12-10T00:00:00[+-]\d\d:\d\d$/);
  assert.deepEqual(output[1].blockedBy, [ONE]);
});

test('tasks --needs any prints the same on ClickUp and spoolwire', async () => {
  const output = (await assertSameOutput(['tasks', '--needs', 'any'])) as { id: string }[];
  assert.deepEqual(output.map((task) => task.id), [ONE]);
});

test('tags prints the same on ClickUp and spoolwire', async () => {
  // The tags command lists tag rows: ClickUp shows its needs tag as a row, spoolwire has none.
  const withoutNeedsRows = (rows: unknown): unknown => (rows as { name: string }[]).filter((row) => !NEEDS_TAGS.includes(row.name));
  const output = await assertSameOutput(['tags'], withoutNeedsRows);
  const clickup = (await runCli(['tags'], { routes: clickupRoutes })).json() as { name: string }[];
  assert.ok(clickup.some((row) => row.name === 'needs-test'));
  assert.deepEqual(output, [
    { name: 'web', tasks: 2, area: false },
    { name: 'bug', tasks: 1, area: false },
  ]);
});

test('task get prints the same on ClickUp and spoolwire', async () => {
  // Attachments are exposed on spoolwire only.
  const withoutAttachments = (value: unknown): unknown => {
    const { attachments, ...rest } = value as { attachments: unknown };
    assert.deepEqual(attachments, []);
    return rest;
  };
  const output = (await assertSameOutput(['task', 'get', ONE], withoutNeedsTags, withoutAttachments)) as {
    subtasks: { id: string }[];
    checklists: unknown[];
    comments: { text: string }[];
    dependencies: unknown;
  };
  assert.deepEqual(output.subtasks.map((task) => task.id), [SUB]);
  assert.equal(output.checklists.length, 1);
  assert.deepEqual(output.comments.map((comment) => comment.text), ['Looks good']);
  assert.deepEqual(output.dependencies, { blockedBy: [], blocking: [TWO] });
});

test('lists prints the same on ClickUp and spoolwire', async () => {
  const output = (await assertSameOutput(['lists'])) as { flow: Record<string, string | null> }[];
  assert.deepEqual(output[0].flow, { backlog: 'backlog', todo: 'to do', inProgress: 'in progress', review: 'in review', closed: 'done' });
});
