import { test } from 'node:test';
import assert from 'node:assert/strict';
import { SPOOLWIRE_KEYCHAINS, SPOOLWIRE_LIST_ID, rawTask, runCli, spoolwireConfig, spoolwireEnv } from './helpers.ts';

const TASK_ID = 'tabcdefabcdef';

function runSpoolwire(argv: string[]) {
  return runCli(argv, { routes: {}, config: spoolwireConfig(), keychains: SPOOLWIRE_KEYCHAINS, env: spoolwireEnv() });
}

const refused: [string, string[]][] = [
  ['tasks --tag', ['tasks', '--tag', 'needs-decision']],
  ['task create --tag', ['task', 'create', '--name', 'Fix login', '--list', SPOOLWIRE_LIST_ID, '--tag', 'Needs-Test']],
  ['task update --add-tag', ['task', 'update', TASK_ID, '--add-tag', 'needs-review']],
  ['task update --remove-tag', ['task', 'update', TASK_ID, '--remove-tag', 'needs-decision']],
];

for (const [name, argv] of refused) {
  test(`spoolwire refuses a needs tag on ${name} before any call`, async () => {
    const run = await runSpoolwire(argv);
    assert.equal(run.code, 2, run.stderr);
    assert.equal(run.calls.length, 0);
    const error = JSON.parse(run.stderr) as { error: string; hint: string };
    assert.match(error.error, /^"needs-[a-z]+" is a needs mark on ClickUp: spoolwire keeps needs as a field$/);
    assert.equal(error.hint, 'Use --needs <kind> (or --needs none to clear it)');
  });
}

test('ClickUp still accepts a needs tag on tasks', async () => {
  const run = await runCli(['tasks', '--tag', 'needs-test'], {
    routes: { 'GET /team/1/task': { body: { tasks: [rawTask({ tags: [{ name: 'needs-test' }] })], last_page: true } } },
  });
  assert.equal(run.code, 0, run.stderr);
  assert.ok(run.calls.length > 0);
});
