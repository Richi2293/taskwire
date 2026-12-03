import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import type { SpoolwireAttachment, SpoolwireTaskDetail } from '../src/spoolwire-types.ts';
import {
  SPOOLWIRE_KEYCHAINS,
  SPOOLWIRE_OTHER_PROJECT_ID,
  SPOOLWIRE_KEY,
  runCli,
  spoolwireConfig,
  spoolwireEnv,
  spoolwireTask,
} from './helpers.ts';
import type { Route } from './helpers.ts';

const TASK_ID = 'tabcdefabcdef';
const ATTACHMENT_ID = 'aabcdefabcdef';
const COMMENT_ID = 'cabcdefabcdef';
const CLICKUP_MESSAGE = 'Attachments are not available on ClickUp';

function attachment(overrides: Partial<SpoolwireAttachment> = {}): SpoolwireAttachment {
  return {
    id: ATTACHMENT_ID,
    taskId: TASK_ID,
    commentId: null,
    name: 'notes.txt',
    contentType: 'text/plain',
    size: 5,
    author: 'jane',
    createdAt: '2026-12-02T10:15:00.000Z',
    ...overrides,
  };
}

function detail(overrides: Partial<SpoolwireTaskDetail> = {}): SpoolwireTaskDetail {
  return {
    ...spoolwireTask(),
    description: '',
    subtasks: [],
    checklists: [],
    dependencies: { blockedBy: [], blocking: [] },
    comments: [],
    attachments: [],
    ...overrides,
  };
}

const taskRoute = (overrides: Partial<SpoolwireTaskDetail> = {}): Record<string, Route> => ({
  [`GET /tasks/${TASK_ID}`]: { body: detail(overrides) },
});

function runSpoolwire(argv: string[], routes: Record<string, Route>) {
  return runCli(argv, { routes, config: spoolwireConfig(), keychains: SPOOLWIRE_KEYCHAINS, env: spoolwireEnv() });
}

const requests = (run: { calls: { method: string; path: string }[] }): string[] => run.calls.map((call) => `${call.method} ${call.path}`);

function scratch(): string {
  return mkdtempSync(join(tmpdir(), 'taskwire-attachments-'));
}

function fileWith(name: string, content: string | Uint8Array): string {
  const path = join(scratch(), name);
  writeFileSync(path, content);
  return path;
}

test('attachment add uploads the raw bytes with the content type and the name', async () => {
  const path = fileWith('hello.txt', 'hello');
  const run = await runSpoolwire(['attachment', 'add', TASK_ID, '--file', path], {
    ...taskRoute(),
    [`POST /tasks/${TASK_ID}/attachments`]: { body: attachment({ name: 'hello.txt' }) },
  });
  assert.equal(run.code, 0, run.stderr);
  assert.deepEqual(requests(run), [`GET /tasks/${TASK_ID}`, `POST /tasks/${TASK_ID}/attachments`]);
  assert.equal(run.calls[0].url.searchParams.get('comments'), '0');
  const upload = run.calls[1];
  assert.equal(upload.url.searchParams.get('name'), 'hello.txt');
  assert.equal(upload.url.searchParams.has('commentId'), false);
  assert.equal(upload.headers.get('Content-Type'), 'text/plain');
  assert.equal(upload.token, `Bearer ${SPOOLWIRE_KEY}`);
  assert.deepEqual(Array.from(upload.rawBody ?? []), Array.from(Buffer.from('hello')));
  assert.deepEqual(run.json(), attachment({ name: 'hello.txt' }));
});

test('attachment add takes the name and the comment from the options', async () => {
  const path = fileWith('raw.bin', new Uint8Array([1, 2, 3]));
  const run = await runSpoolwire(['attachment', 'add', TASK_ID, '--file', path, '--name', 'Screen.PNG', '--comment', COMMENT_ID], {
    ...taskRoute(),
    [`POST /tasks/${TASK_ID}/attachments`]: { body: attachment({ name: 'Screen.PNG', commentId: COMMENT_ID }) },
  });
  assert.equal(run.code, 0, run.stderr);
  const upload = run.calls[1];
  assert.equal(upload.url.searchParams.get('name'), 'Screen.PNG');
  assert.equal(upload.url.searchParams.get('commentId'), COMMENT_ID);
  assert.equal(upload.headers.get('Content-Type'), 'image/png');
});

test('attachment add falls back to octet-stream for an unknown extension', async () => {
  const path = fileWith('data.xyz', 'x');
  const run = await runSpoolwire(['attachment', 'add', TASK_ID, '--file', path], {
    ...taskRoute(),
    [`POST /tasks/${TASK_ID}/attachments`]: { body: attachment() },
  });
  assert.equal(run.code, 0, run.stderr);
  assert.equal(run.calls[1].headers.get('Content-Type'), 'application/octet-stream');
});

test('attachment add refuses a missing file, a folder, an empty file and a missing --file before any call', async () => {
  const dir = scratch();
  const cases: string[][] = [
    ['--file', join(dir, 'missing.txt')],
    ['--file', dir],
    ['--file', fileWith('empty.txt', '')],
    [],
  ];
  for (const extra of cases) {
    const run = await runSpoolwire(['attachment', 'add', TASK_ID, ...extra], taskRoute());
    assert.equal(run.code, 2, `${extra.join(' ')}: ${run.stderr}`);
    assert.equal(run.calls.length, 0);
  }
});

test('attachment add refuses a file over 25 MB before any call', async () => {
  const path = fileWith('big.zip', Buffer.alloc(25 * 1024 * 1024 + 1));
  const run = await runSpoolwire(['attachment', 'add', TASK_ID, '--file', path], taskRoute());
  assert.equal(run.code, 2);
  assert.match(run.stderr, /25 MB/);
  assert.equal(run.calls.length, 0);
});

test('attachment add refuses a task of another project and uploads nothing', async () => {
  const path = fileWith('hello.txt', 'hello');
  const run = await runSpoolwire(['attachment', 'add', TASK_ID, '--file', path], taskRoute({ projectId: SPOOLWIRE_OTHER_PROJECT_ID }));
  assert.equal(run.code, 3);
  assert.deepEqual(requests(run), [`GET /tasks/${TASK_ID}`]);
});

test('attachment add maps too_large to an API error with the limits', async () => {
  const path = fileWith('hello.txt', 'hello');
  const run = await runSpoolwire(['attachment', 'add', TASK_ID, '--file', path], {
    ...taskRoute(),
    [`POST /tasks/${TASK_ID}/attachments`]: { status: 413, body: { error: { code: 'too_large', message: 'The file is too large' } } },
  });
  assert.equal(run.code, 1);
  const error = JSON.parse(run.stderr) as { hint?: string };
  assert.equal(error.hint, 'spoolwire accepts files up to 25 MB, and 5 GB per workspace');
});

test('attachment list prints the attachments of the task', async () => {
  const run = await runSpoolwire(['attachment', 'list', TASK_ID], {
    ...taskRoute(),
    [`GET /tasks/${TASK_ID}/attachments`]: { body: { attachments: [attachment(), attachment({ id: 'abcdefabcdefa' })] } },
  });
  assert.equal(run.code, 0, run.stderr);
  assert.deepEqual(requests(run), [`GET /tasks/${TASK_ID}`, `GET /tasks/${TASK_ID}/attachments`]);
  assert.equal((run.json() as unknown[]).length, 2);
});

const getRoutes = (taskOverrides: Partial<SpoolwireTaskDetail> = {}): Record<string, Route> => ({
  ...taskRoute(taskOverrides),
  [`GET /attachments/${ATTACHMENT_ID}`]: { body: attachment() },
  [`GET /attachments/${ATTACHMENT_ID}/content`]: { bytes: new Uint8Array(Buffer.from('hello')) },
});

test('attachment get checks the task, then writes the downloaded bytes', async () => {
  const output = join(scratch(), 'out.txt');
  const run = await runSpoolwire(['attachment', 'get', ATTACHMENT_ID, '--output', output], getRoutes());
  assert.equal(run.code, 0, run.stderr);
  assert.deepEqual(requests(run), [
    `GET /attachments/${ATTACHMENT_ID}`,
    `GET /tasks/${TASK_ID}`,
    `GET /attachments/${ATTACHMENT_ID}/content`,
  ]);
  assert.equal(run.calls[1].url.searchParams.get('comments'), '0');
  assert.equal(readFileSync(output, 'utf8'), 'hello');
  assert.deepEqual(run.json(), { id: ATTACHMENT_ID, name: 'notes.txt', path: output, size: 5 });
});

test('attachment get refuses an existing file, folder or symlink without --force, before any call', async () => {
  const dir = scratch();
  const file = join(dir, 'out.txt');
  writeFileSync(file, 'old');
  const link = join(dir, 'link.txt');
  symlinkSync(file, link);
  for (const output of [file, dir, link]) {
    const run = await runSpoolwire(['attachment', 'get', ATTACHMENT_ID, '--output', output], getRoutes());
    assert.equal(run.code, 2, run.stderr);
    assert.match(run.stderr, /already exists/);
    assert.equal(run.calls.length, 0);
  }
  assert.equal(readFileSync(file, 'utf8'), 'old');
});

test('attachment get --force replaces the file and leaves no temporary file', async () => {
  const output = fileWith('out.txt', 'old');
  const run = await runSpoolwire(['attachment', 'get', ATTACHMENT_ID, '--output', output, '--force'], getRoutes());
  assert.equal(run.code, 0, run.stderr);
  assert.equal(readFileSync(output, 'utf8'), 'hello');
  assert.deepEqual(readdirSync(dirname(output)), ['out.txt']);
});

test('attachment get --force refuses a symlink and a folder at the output', async () => {
  const dir = scratch();
  const target = join(dir, 'target.txt');
  writeFileSync(target, 'old');
  const link = join(dir, 'link.txt');
  symlinkSync(target, link);
  const linked = await runSpoolwire(['attachment', 'get', ATTACHMENT_ID, '--output', link, '--force'], getRoutes());
  assert.equal(linked.code, 2);
  assert.match(linked.stderr, /is a symbolic link/);
  assert.equal(linked.calls.length, 0);
  assert.equal(readFileSync(target, 'utf8'), 'old');
  const folder = await runSpoolwire(['attachment', 'get', ATTACHMENT_ID, '--output', dir, '--force'], getRoutes());
  assert.equal(folder.code, 2);
  assert.match(folder.stderr, /is a folder: pass a file path/);
  assert.equal(folder.calls.length, 0);
});

test('attachment get does not create folders and calls nothing when the folder is missing', async () => {
  const folder = join(scratch(), 'missing');
  const run = await runSpoolwire(['attachment', 'get', ATTACHMENT_ID, '--output', join(folder, 'out.txt')], getRoutes());
  assert.equal(run.code, 2);
  assert.equal(run.calls.length, 0);
  assert.equal(existsSync(folder), false);
});

test('attachment get requires --output', async () => {
  const run = await runSpoolwire(['attachment', 'get', ATTACHMENT_ID], getRoutes());
  assert.equal(run.code, 2);
  assert.equal(run.calls.length, 0);
});

test('attachment get refuses the attachment of a task in another project and downloads nothing', async () => {
  const folder = scratch();
  mkdirSync(folder, { recursive: true });
  const output = join(folder, 'out.txt');
  const run = await runSpoolwire(['attachment', 'get', ATTACHMENT_ID, '--output', output], getRoutes({ projectId: SPOOLWIRE_OTHER_PROJECT_ID }));
  assert.equal(run.code, 3);
  assert.equal(requests(run).includes(`GET /attachments/${ATTACHMENT_ID}/content`), false);
  assert.equal(existsSync(output), false);
});

test('attachment delete without --yes is refused before any call', async () => {
  const run = await runSpoolwire(['attachment', 'delete', ATTACHMENT_ID], getRoutes());
  assert.equal(run.code, 2);
  assert.equal(run.calls.length, 0);
});

test('attachment delete checks the task, then deletes', async () => {
  const run = await runSpoolwire(['attachment', 'delete', ATTACHMENT_ID, '--yes'], {
    ...getRoutes(),
    [`DELETE /attachments/${ATTACHMENT_ID}`]: { body: { deleted: ATTACHMENT_ID, name: 'notes.txt' } },
  });
  assert.equal(run.code, 0, run.stderr);
  assert.deepEqual(requests(run), [`GET /attachments/${ATTACHMENT_ID}`, `GET /tasks/${TASK_ID}`, `DELETE /attachments/${ATTACHMENT_ID}`]);
  assert.deepEqual(run.json(), { deleted: ATTACHMENT_ID, name: 'notes.txt' });
});

test('attachment delete refuses the attachment of a task in another project', async () => {
  const run = await runSpoolwire(['attachment', 'delete', ATTACHMENT_ID, '--yes'], getRoutes({ projectId: SPOOLWIRE_OTHER_PROJECT_ID }));
  assert.equal(run.code, 3);
  assert.equal(requests(run).includes(`DELETE /attachments/${ATTACHMENT_ID}`), false);
});

test('every attachment command on a ClickUp project fails with the same message and no request', async () => {
  const file = fileWith('hello.txt', 'hello');
  const output = join(scratch(), 'out.txt');
  const commands: string[][] = [
    ['attachment', 'add', 't1', '--file', file],
    ['attachment', 'list', 't1'],
    ['attachment', 'get', 'a1', '--output', output],
    ['attachment', 'delete', 'a1', '--yes'],
  ];
  for (const argv of commands) {
    const run = await runCli(argv);
    assert.equal(run.code, 2, `${argv.join(' ')}: ${run.stderr}`);
    assert.match(run.stderr, new RegExp(CLICKUP_MESSAGE));
    assert.equal(run.calls.length, 0);
  }
});
