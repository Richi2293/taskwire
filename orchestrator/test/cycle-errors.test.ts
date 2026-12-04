import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { closeInterruptedClaims, retryFailedClaims, runCycle } from '../src/cycle.ts';
import type { CycleDeps } from '../src/cycle.ts';
import type { RunCommand } from '../src/commands.ts';
import { readMerges } from '../src/merges.ts';
import { readClaims } from '../src/state.ts';
import type { RunTaskwire } from '../src/taskwire.ts';
import { claudeResult, fakeCommands, fakeTaskwire, projectDir, task, tempDir } from './helpers.ts';
import type { FakeReply } from './helpers.ts';

const NOW = Date.parse('2026-10-10T10:00:00.000Z');

function deps(home: string, runTaskwire: RunTaskwire, runCommand: RunCommand, events: Record<string, unknown>[] = []): CycleDeps {
  return { home, runTaskwire, runCommand, now: () => NOW, log: (event) => events.push(event) };
}

const unavailable = (): never => {
  throw new Error('provider unavailable');
};

// taskwire for one pass on task t1: the replies after the pick are the ones under test.
function taskwireFor(replies: { taskGet?: FakeReply; needs?: FakeReply } = {}) {
  return fakeTaskwire({
    tasks: [task({ id: 't1', name: 'Add a discount' })],
    'task update': (args: string[]) => (args.includes('--needs') && replies.needs !== undefined ? (replies.needs as (args: string[]) => unknown)(args) : {}),
    'task get': replies.taskGet ?? { ...task({ status: 'qa' }), needs: 'review' },
    'comment add': { id: 'c1' },
  });
}

function runs(home: string): Record<string, unknown>[] {
  const path = join(home, 'runs.jsonl');
  if (!existsSync(path)) return [];
  return readFileSync(path, 'utf8').trim().split('\n').map((line) => JSON.parse(line) as Record<string, unknown>);
}

const lines = (calls: { args: string[] }[]) => calls.map((call) => call.args.join(' '));

test('an error reading the task after the agent keeps the log and the run, and hands the task to a person', async () => {
  const home = tempDir('home');
  const taskwire = taskwireFor({ taskGet: unavailable });
  const commands = fakeCommands({ claude: () => claudeResult({ result: 'Discount added.' }) });
  const result = await runCycle(deps(home, taskwire.run, commands.run), { path: projectDir() });
  assert.equal(result.task?.needs, 'review');
  const [record] = runs(home);
  assert.match(String(record.summary), /the orchestrator stopped after the agent worked: provider unavailable/);
  assert.equal(record.verdict, null);
  const log = readFileSync(String(record.log), 'utf8');
  assert.match(log, /Discount added\./);
  assert.match(log, /\[failure\]\n.*provider unavailable/);
  assert.ok(lines(taskwire.calls).includes('task update t1 --needs review'));
  assert.ok(lines(taskwire.calls).some((line) => line.startsWith('comment add t1') && line.includes('provider unavailable')));
  assert.deepEqual(readClaims(home), {});
});

test('an error during the verification is not a verified run, and queues no merge', async () => {
  const home = tempDir('home');
  const taskwire = taskwireFor();
  const commands = fakeCommands({
    claude: () => claudeResult(),
    sh: () => {
      throw new Error('spawn sh ENOENT');
    },
  });
  await runCycle(deps(home, taskwire.run, commands.run), { path: projectDir(), merge: 'dev', testCommand: 'npm test' });
  const [record] = runs(home);
  assert.match(String(record.summary), /spawn sh ENOENT/);
  assert.equal(record.verdict, null);
  assert.deepEqual(readMerges(home), []);
  assert.ok(lines(taskwire.calls).includes('task update t1 --needs review'));
});

test('a provider unavailable when marking the task keeps the run, the log and a claim to retry, and says so', async () => {
  const home = tempDir('home');
  const taskwire = taskwireFor({ taskGet: unavailable, needs: unavailable });
  const commands = fakeCommands({ claude: () => claudeResult({ result: 'Discount added.' }) });
  await assert.rejects(runCycle(deps(home, taskwire.run, commands.run), { path: projectDir() }), /could not mark task t1 for a person: provider unavailable/);
  const [record] = runs(home);
  assert.match(String(record.summary), /provider unavailable/);
  assert.equal(record.needs, null);
  assert.match(readFileSync(String(record.log), 'utf8'), /Discount added\./);
  const claim = readClaims(home).t1;
  assert.match(claim?.failure ?? '', /the orchestrator stopped after the agent worked: provider unavailable/);
});

test('the failed claims are marked again later, and a claim still at work is left alone', async () => {
  const home = tempDir('home');
  const claim = { project: '/p/shop', name: 'Add a discount', worktree: '/wt/t1', startedAt: '2026-10-10T09:00:00.000Z' };
  writeFileSync(join(home, 'claims.json'), JSON.stringify({ t1: { ...claim, failure: 'the orchestrator stopped after the agent worked: provider unavailable' }, t2: { ...claim, name: 'Working' } }));
  const down = fakeTaskwire({ 'task update': unavailable, 'comment add': {} });
  const events: Record<string, unknown>[] = [];
  assert.deepEqual(await retryFailedClaims(deps(home, down.run, fakeCommands().run, events)), []);
  assert.deepEqual(Object.keys(readClaims(home)), ['t1', 't2']);
  assert.ok(events.some((event) => event.event === 'error' && event.task === 't1'));

  const up = fakeTaskwire({ 'task update': {}, 'comment add': {} });
  assert.deepEqual(await retryFailedClaims(deps(home, up.run, fakeCommands().run)), ['t1']);
  assert.deepEqual(Object.keys(readClaims(home)), ['t2']);
  assert.deepEqual(lines(up.calls).map((line) => line.split(' --text')[0]), ['task update t1 --needs review', 'comment add t1']);
  assert.match(lines(up.calls)[1], /provider unavailable/);
});

test('at start a failed claim keeps its reason, and a provider still unavailable leaves the claims to retry', async () => {
  const home = tempDir('home');
  const claim = { project: '/p/shop', name: 'Add a discount', worktree: '/wt/t1', startedAt: '2026-10-10T09:00:00.000Z' };
  writeFileSync(join(home, 'claims.json'), JSON.stringify({ t1: { ...claim, failure: 'the orchestrator stopped after the agent worked: provider unavailable' }, t2: claim }));
  const down = fakeTaskwire({ 'task update': unavailable, 'comment add': {} });
  assert.deepEqual(await closeInterruptedClaims(deps(home, down.run, fakeCommands().run)), []);
  assert.deepEqual(Object.keys(readClaims(home)), ['t1', 't2']);

  const up = fakeTaskwire({ 'task update': {}, 'comment add': {} });
  assert.deepEqual(await closeInterruptedClaims(deps(home, up.run, fakeCommands().run)), ['t1', 't2']);
  const comments = lines(up.calls).filter((line) => line.startsWith('comment add'));
  assert.match(comments[0], /provider unavailable/);
  assert.match(comments[1], /interrupted/);
  assert.deepEqual(readClaims(home), {});
});
