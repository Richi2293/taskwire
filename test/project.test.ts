import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { FOLDER_ID, LIST_ID, runCli, taskwireHome } from './helpers.ts';

// A project folder with the given .taskwire.json, to read the file back after the command.
function projectDir(config: Record<string, unknown>): string {
  const dir = mkdtempSync(join(tmpdir(), 'taskwire-project-'));
  writeFileSync(join(dir, '.taskwire.json'), JSON.stringify(config));
  return dir;
}

const readConfigFile = (dir: string): unknown => JSON.parse(readFileSync(join(dir, '.taskwire.json'), 'utf8'));

test('project prints the project configuration without calling the provider', async () => {
  const cwd = projectDir({ folderId: FOLDER_ID, listIds: [LIST_ID], defaultListId: LIST_ID, account: 'acme', area: 'mobile' });
  const run = await runCli(['project'], { cwd, keychains: { 'taskwire:acme': 'pk_secret' } });
  assert.equal(run.code, 0);
  assert.deepEqual(run.json(), {
    provider: 'clickup',
    account: 'acme',
    workspaceId: null,
    folderId: FOLDER_ID,
    listIds: [LIST_ID],
    defaultListId: LIST_ID,
    area: 'mobile',
    group: null,
  });
  assert.equal(run.calls.length, 0);
  assert.doesNotMatch(run.stdout, /pk_secret/);
});

test('project prints null for what the config leaves out', async () => {
  const run = await runCli(['project'], { cwd: projectDir({ folderId: FOLDER_ID }) });
  assert.deepEqual(run.json(), {
    provider: 'clickup', account: null, workspaceId: null, folderId: FOLDER_ID, listIds: null, defaultListId: null, area: null, group: null,
  });
});

test('project of a spoolwire project has folderId null plus projectId and url', async () => {
  const config = {
    provider: 'spoolwire', account: 'acme', url: 'https://tasks.example.com', workspaceId: 'wabcdefabcdef', projectId: 'pabcdefabcdef',
    listIds: ['labcdefabcdef'], defaultListId: 'labcdefabcdef', area: 'web',
  };
  const run = await runCli(['project'], {
    cwd: projectDir(config),
    keychains: { 'taskwire:acme': 'sw_secret' },
    env: { TASKWIRE_HOME: taskwireHome({ acme: { provider: 'spoolwire', url: 'https://tasks.example.com' } }) },
  });
  assert.equal(run.code, 0);
  assert.deepEqual(run.json(), {
    provider: 'spoolwire',
    account: 'acme',
    workspaceId: 'wabcdefabcdef',
    folderId: null,
    projectId: 'pabcdefabcdef',
    url: 'https://tasks.example.com',
    listIds: ['labcdefabcdef'],
    defaultListId: 'labcdefabcdef',
    area: 'web',
    group: null,
  });
  assert.equal(run.calls.length, 0);
  assert.doesNotMatch(run.stdout, /sw_secret/);
});

test('project of a ClickUp project has no spoolwire keys', async () => {
  const run = await runCli(['project'], { cwd: projectDir({ folderId: FOLDER_ID, workspaceId: '5' }) });
  assert.deepEqual(Object.keys(run.json() as object), ['provider', 'account', 'workspaceId', 'folderId', 'listIds', 'defaultListId', 'area', 'group']);
});

test('area set rewrites a full ClickUp config byte for byte, changing only the area', async () => {
  const full = {
    provider: 'clickup',
    folderId: FOLDER_ID,
    account: 'acme',
    workspaceId: '5',
    listIds: [LIST_ID],
    defaultListId: LIST_ID,
    area: 'be',
    needsTags: { test: 'to-test' },
    conventions: { language: 'Italian', instructions: 'Short names.' },
  };
  const cwd = projectDir(full);
  const run = await runCli(['area', 'set', 'mobile'], { cwd, keychains: { 'taskwire:acme': 'pk_secret' } });
  assert.equal(run.code, 0);
  assert.equal(readFileSync(join(cwd, '.taskwire.json'), 'utf8'), `${JSON.stringify({ ...full, area: 'mobile' }, null, 2)}\n`);
});

test('area set keeps a spoolwire project in its fixed key order', async () => {
  const config = { provider: 'spoolwire', account: 'acme', url: 'http://localhost:3000', workspaceId: 'wabcdefabcdef', projectId: 'pabcdefabcdef' };
  const cwd = projectDir(config);
  const run = await runCli(['area', 'set', 'web'], {
    cwd,
    keychains: { 'taskwire:acme': 'sw_secret' },
    env: { TASKWIRE_HOME: taskwireHome({ acme: { provider: 'spoolwire', url: 'http://localhost:3000' } }) },
  });
  assert.equal(run.code, 0);
  assert.deepEqual(readConfigFile(cwd), { provider: config.provider, url: config.url, workspaceId: config.workspaceId, projectId: config.projectId, area: 'web' });
});

test('area set writes the area and keeps the rest of the config', async () => {
  const config = { provider: 'clickup', folderId: FOLDER_ID, listIds: [LIST_ID], account: 'acme', conventions: { language: 'Italian' } };
  const cwd = projectDir(config);
  const run = await runCli(['area', 'set', 'Mobile'], { cwd, keychains: { 'taskwire:acme': 'pk_secret' } });
  assert.equal(run.code, 0);
  assert.deepEqual(readConfigFile(cwd), { ...config, area: 'mobile' });
  assert.deepEqual(run.json(), { path: join(cwd, '.taskwire.json'), area: 'mobile' });
  assert.equal(run.calls.length, 0);
});

test('area set none removes the area', async () => {
  const cwd = projectDir({ provider: 'clickup', folderId: FOLDER_ID, area: 'be' });
  const run = await runCli(['area', 'set', 'none'], { cwd });
  assert.equal(run.code, 0);
  assert.deepEqual(readConfigFile(cwd), { provider: 'clickup', folderId: FOLDER_ID });
  assert.equal((run.json() as { area: null }).area, null);
});

test('area set rejects a value that is not one word and leaves the config as it is', async () => {
  const cwd = projectDir({ provider: 'clickup', folderId: FOLDER_ID, area: 'be' });
  const run = await runCli(['area', 'set', 'two words'], { cwd });
  assert.equal(run.code, 2);
  assert.equal((readConfigFile(cwd) as { area: string }).area, 'be');
});

test('area set and project need a .taskwire.json', async () => {
  assert.equal((await runCli(['area', 'set', 'be'], { config: null })).code, 3);
  assert.equal((await runCli(['project'], { config: null })).code, 3);
});
