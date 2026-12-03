import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createClickUpBackend } from '../src/clickup-backend.ts';
import { TaskwireError } from '../src/errors.ts';
import { FOLDER_ID, WORKSPACE_ID, testClient } from './helpers.ts';

const CONFIG = { provider: 'clickup' as const, workspaceId: WORKSPACE_ID, folderId: FOLDER_ID };

test('the ClickUp backend refuses a spoolwire config with a config error and no request', async () => {
  const { client, calls } = testClient({});
  const spoolwire = {
    provider: 'spoolwire' as const, account: 'acme', url: 'https://tasks.example.com', workspaceId: 'wabcdefabcdef', projectId: 'pabcdefabcdef',
  };
  const backend = createClickUpBackend(client, spoolwire, () => {});
  await assert.rejects(backend.lists(), (e: unknown) => e instanceof TaskwireError && e.exitCode === 3 && e.message.includes('spoolwire'));
  assert.equal(calls.length, 0);
});

test('the ClickUp backend refuses every attachment method with a usage error and no request', async () => {
  const { client, calls } = testClient({});
  const backend = createClickUpBackend(client, CONFIG, () => {});
  const file = { name: 'notes.txt', contentType: 'text/plain', bytes: new Uint8Array([104, 105]) };
  const refusals = [
    backend.addAttachment('t1', file),
    backend.listAttachments('t1'),
    backend.downloadAttachment('a1'),
    backend.deleteAttachment('a1'),
  ];
  for (const refusal of refusals) {
    await assert.rejects(refusal, (e: unknown) =>
      e instanceof TaskwireError &&
      e.exitCode === 2 &&
      e.message === 'Attachments are not available on ClickUp' &&
      e.hint === 'The ClickUp free plan does not expose attachments to taskwire: use a spoolwire project for files');
  }
  assert.equal(calls.length, 0);
});
