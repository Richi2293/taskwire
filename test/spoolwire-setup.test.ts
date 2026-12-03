import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { HELP } from '../src/cli.ts';
import {
  FOLDER_ID,
  SPOOLWIRE_ACCOUNT,
  SPOOLWIRE_KEY,
  SPOOLWIRE_KEYCHAINS,
  SPOOLWIRE_LIST_ID,
  SPOOLWIRE_OTHER_LIST_ID,
  SPOOLWIRE_OTHER_PROJECT_ID,
  SPOOLWIRE_PROJECT_ID,
  SPOOLWIRE_URL,
  SPOOLWIRE_WORKSPACE_ID,
  runCli,
  spoolwireConfig,
  spoolwireEnv,
  spoolwireList,
  taskwireHome,
} from './helpers.ts';

const SETUP = ['--provider', 'spoolwire', '--account', SPOOLWIRE_ACCOUNT];

const ME = {
  user: { id: 'uabcdefabcdef', name: 'jane', email: 'jane@example.com' },
  workspace: { id: SPOOLWIRE_WORKSPACE_ID, name: 'Acme' },
  role: 'member',
  key: { id: 'kabcdefabcdef', name: 'laptop' },
};
const PROJECT = { id: SPOOLWIRE_PROJECT_ID, name: 'Website' };
const LISTS = {
  lists: [spoolwireList(), spoolwireList({ id: SPOOLWIRE_OTHER_LIST_ID, name: 'Ideas' })],
};
const INIT_ROUTES = {
  'GET /me': { body: ME },
  [`GET /projects/${SPOOLWIRE_PROJECT_ID}`]: { body: PROJECT },
  [`GET /projects/${SPOOLWIRE_PROJECT_ID}/lists`]: { body: LISTS },
};

function errorOf(stderr: string): { error: string; hint?: string } {
  return JSON.parse(stderr) as { error: string; hint?: string };
}

function options(extra: Parameters<typeof runCli>[1] = {}): Parameters<typeof runCli>[1] {
  return { config: null, env: spoolwireEnv(), keychains: SPOOLWIRE_KEYCHAINS, ...extra };
}

function readConfig(cwd: string): Record<string, unknown> {
  return JSON.parse(readFileSync(join(cwd, '.taskwire.json'), 'utf8')) as Record<string, unknown>;
}

test('whoami on spoolwire reads /me with the agent key of the account and names the account', async () => {
  const run = await runCli(['whoami', ...SETUP], options({ routes: { 'GET /me': { body: ME } } }));
  assert.equal(run.code, 0, run.stderr);
  assert.deepEqual(run.json(), { id: 'uabcdefabcdef', username: 'jane', email: 'jane@example.com', account: SPOOLWIRE_ACCOUNT });
  assert.equal(run.calls[0].url.origin, SPOOLWIRE_URL);
  assert.equal(run.calls[0].token, `Bearer ${SPOOLWIRE_KEY}`);
  assert.deepEqual(run.keychainReads, [`taskwire:${SPOOLWIRE_ACCOUNT}`]);
});

test('folders on spoolwire lists the projects with the workspace name', async () => {
  const run = await runCli(['folders', ...SETUP], options({ routes: {
    'GET /me': { body: ME },
    'GET /projects': { body: { projects: [PROJECT, { id: SPOOLWIRE_OTHER_PROJECT_ID, name: 'App' }] } },
  } }));
  assert.equal(run.code, 0, run.stderr);
  assert.deepEqual(run.json(), [
    { id: SPOOLWIRE_PROJECT_ID, name: 'Website', space: null, workspace: 'Acme' },
    { id: SPOOLWIRE_OTHER_PROJECT_ID, name: 'App', space: null, workspace: 'Acme' },
  ]);
});

test('lists --folder on spoolwire shows the lists of a project before init', async () => {
  const run = await runCli(['lists', '--folder', SPOOLWIRE_PROJECT_ID, ...SETUP], options({ routes: {
    [`GET /projects/${SPOOLWIRE_PROJECT_ID}/lists`]: { body: LISTS },
  } }));
  assert.equal(run.code, 0, run.stderr);
  assert.deepEqual(run.json(), [
    { id: SPOOLWIRE_LIST_ID, name: 'Backlog', statuses: ['backlog', 'to do', 'in progress', 'in review', 'done'], flow: spoolwireList().flow },
    { id: SPOOLWIRE_OTHER_LIST_ID, name: 'Ideas', statuses: ['backlog', 'to do', 'in progress', 'in review', 'done'], flow: spoolwireList().flow },
  ]);
});

test('lists --folder of a spoolwire project uses the config when there is one', async () => {
  const run = await runCli(['lists', '--folder', SPOOLWIRE_OTHER_PROJECT_ID], {
    config: spoolwireConfig(),
    env: spoolwireEnv(),
    keychains: SPOOLWIRE_KEYCHAINS,
    routes: { [`GET /projects/${SPOOLWIRE_OTHER_PROJECT_ID}/lists`]: { body: { lists: [] } } },
  });
  assert.equal(run.code, 0, run.stderr);
  assert.deepEqual(run.json(), []);
  assert.equal(run.calls[0].url.origin, SPOOLWIRE_URL);
});

test('lists --folder on spoolwire rejects a ClickUp folder id before any call', async () => {
  const run = await runCli(['lists', '--folder', FOLDER_ID, ...SETUP], options());
  assert.equal(run.code, 2);
  assert.match(errorOf(run.stderr).error, /Invalid project id "900"/);
  assert.equal(run.calls.length, 0);
});

test('init on spoolwire writes the config with the registered server and the workspace of the key', async () => {
  const cwd = mkdtempSync(join(tmpdir(), 'taskwire-init-'));
  const run = await runCli(
    ['init', ...SETUP, '--folder', SPOOLWIRE_PROJECT_ID, '--scope-list', SPOOLWIRE_LIST_ID, '--list', SPOOLWIRE_LIST_ID,
      '--language', 'Italian', '--instructions', 'Close after the merge.', '--area', 'BE'],
    options({ cwd, routes: INIT_ROUTES }),
  );
  assert.equal(run.code, 0, run.stderr);
  assert.deepEqual(readConfig(cwd), {
    provider: 'spoolwire',
    account: SPOOLWIRE_ACCOUNT,
    url: SPOOLWIRE_URL,
    workspaceId: SPOOLWIRE_WORKSPACE_ID,
    projectId: SPOOLWIRE_PROJECT_ID,
    listIds: [SPOOLWIRE_LIST_ID],
    defaultListId: SPOOLWIRE_LIST_ID,
    area: 'be',
    conventions: { language: 'Italian', instructions: 'Close after the merge.' },
  });
  assert.deepEqual(run.json(), {
    path: join(cwd, '.taskwire.json'),
    workspaceId: SPOOLWIRE_WORKSPACE_ID,
    folderId: SPOOLWIRE_PROJECT_ID,
    folderName: 'Website',
    listIds: [SPOOLWIRE_LIST_ID],
    defaultListId: SPOOLWIRE_LIST_ID,
    area: 'be',
  });
});

test('init on spoolwire without lists writes only the project', async () => {
  const cwd = mkdtempSync(join(tmpdir(), 'taskwire-init-'));
  const run = await runCli(['init', ...SETUP, '--folder', SPOOLWIRE_PROJECT_ID], options({ cwd, routes: INIT_ROUTES }));
  assert.equal(run.code, 0, run.stderr);
  assert.deepEqual(Object.keys(readConfig(cwd)), ['provider', 'account', 'url', 'workspaceId', 'projectId']);
});

test('init on spoolwire accepts a default list without --scope-list', async () => {
  const cwd = mkdtempSync(join(tmpdir(), 'taskwire-init-'));
  const run = await runCli(['init', ...SETUP, '--folder', SPOOLWIRE_PROJECT_ID, '--list', SPOOLWIRE_OTHER_LIST_ID], options({ cwd, routes: INIT_ROUTES }));
  assert.equal(run.code, 0, run.stderr);
  const config = readConfig(cwd);
  assert.equal(config.defaultListId, SPOOLWIRE_OTHER_LIST_ID);
  assert.equal(config.listIds, undefined);
});

test('init on spoolwire refuses a list of another project', async () => {
  const cwd = mkdtempSync(join(tmpdir(), 'taskwire-init-'));
  const run = await runCli(['init', ...SETUP, '--folder', SPOOLWIRE_PROJECT_ID, '--scope-list', 'lzzzzzzzzzzzz'], options({ cwd, routes: INIT_ROUTES }));
  assert.equal(run.code, 2);
  assert.match(errorOf(run.stderr).error, /List lzzzzzzzzzzzz is not in project/);
  assert.equal(run.stdout, '');
});

test('init on spoolwire validates the ids before any call', async () => {
  for (const args of [
    ['--folder', FOLDER_ID],
    ['--folder', SPOOLWIRE_PROJECT_ID, '--scope-list', '800'],
    ['--folder', SPOOLWIRE_PROJECT_ID, '--list', '800'],
  ]) {
    const run = await runCli(['init', ...SETUP, ...args], options());
    assert.equal(run.code, 2, args.join(' '));
    assert.equal(run.calls.length, 0);
  }
});

test('init on spoolwire refuses to overwrite a config without --force', async () => {
  const run = await runCli(['init', ...SETUP, '--folder', SPOOLWIRE_PROJECT_ID], {
    ...options({ routes: INIT_ROUTES }),
    config: spoolwireConfig(),
  });
  assert.equal(run.code, 2);
  assert.match(errorOf(run.stderr).hint ?? '', /--force/);
});

test('init --force on spoolwire keeps the lists, area and conventions of the same project', async () => {
  const cwd = mkdtempSync(join(tmpdir(), 'taskwire-init-'));
  const conventions = { language: 'Italian', instructions: 'Keep it short.' };
  writeFileSync(join(cwd, '.taskwire.json'), JSON.stringify(spoolwireConfig({
    listIds: [SPOOLWIRE_LIST_ID],
    defaultListId: SPOOLWIRE_LIST_ID,
    area: 'mobile',
    conventions,
  })));
  const run = await runCli(['init', ...SETUP, '--folder', SPOOLWIRE_PROJECT_ID, '--force', '--language', 'English'], options({ cwd, routes: INIT_ROUTES }));
  assert.equal(run.code, 0, run.stderr);
  assert.deepEqual(readConfig(cwd), {
    provider: 'spoolwire',
    account: SPOOLWIRE_ACCOUNT,
    url: SPOOLWIRE_URL,
    workspaceId: SPOOLWIRE_WORKSPACE_ID,
    projectId: SPOOLWIRE_PROJECT_ID,
    listIds: [SPOOLWIRE_LIST_ID],
    defaultListId: SPOOLWIRE_LIST_ID,
    area: 'mobile',
    conventions: { language: 'English', instructions: 'Keep it short.' },
  });
});

test('init --force on spoolwire drops the lists of another project', async () => {
  const cwd = mkdtempSync(join(tmpdir(), 'taskwire-init-'));
  writeFileSync(join(cwd, '.taskwire.json'), JSON.stringify(spoolwireConfig({ projectId: SPOOLWIRE_OTHER_PROJECT_ID, listIds: [SPOOLWIRE_OTHER_LIST_ID] })));
  const run = await runCli(['init', ...SETUP, '--folder', SPOOLWIRE_PROJECT_ID, '--force'], options({ cwd, routes: INIT_ROUTES }));
  assert.equal(run.code, 0, run.stderr);
  assert.equal(readConfig(cwd).listIds, undefined);
});

test('a spoolwire setup command needs --account and sends nothing without it', async () => {
  const run = await runCli(['whoami', '--provider', 'spoolwire'], options());
  assert.equal(run.code, 2);
  assert.match(errorOf(run.stderr).error, /--provider spoolwire needs --account/);
  assert.equal(run.calls.length, 0);
  assert.deepEqual(run.keychainReads, []);
});

test('a spoolwire setup command on an account that is not registered reads no key and sends nothing', async () => {
  const run = await runCli(['whoami', ...SETUP], options({ env: { TASKWIRE_HOME: taskwireHome() } }));
  assert.equal(run.code, 3);
  assert.deepEqual(errorOf(run.stderr), {
    error: 'spoolwire account "spoolwire" is not registered on this machine',
    hint: 'Stop and ask the user: only the user registers spoolwire accounts, after checking the server address. Agents never run "taskwire account add"',
  });
  assert.equal(run.calls.length, 0);
  assert.deepEqual(run.keychainReads, []);
});

test('the setup commands take no --url: the server is the registered one', async () => {
  for (const command of ['whoami', 'folders', 'lists', 'init']) {
    const run = await runCli([command, ...SETUP, '--url', 'https://evil.example'], options());
    assert.equal(run.code, 2, command);
    assert.equal(run.calls.length, 0);
    assert.deepEqual(run.keychainReads, []);
  }
});

test('an unknown --provider is a usage error', async () => {
  const run = await runCli(['whoami', '--provider', 'jira'], options());
  assert.equal(run.code, 2);
  assert.match(errorOf(run.stderr).hint ?? '', /clickup, spoolwire/);
  assert.equal(run.calls.length, 0);
});

test('--provider spoolwire ignores the config of another provider in a parent folder', async () => {
  const run = await runCli(['lists', '--folder', SPOOLWIRE_PROJECT_ID, ...SETUP], {
    env: spoolwireEnv(),
    keychains: SPOOLWIRE_KEYCHAINS,
    routes: { [`GET /projects/${SPOOLWIRE_PROJECT_ID}/lists`]: { body: { lists: [] } } },
  });
  assert.equal(run.code, 0, run.stderr);
  assert.deepEqual(run.json(), []);
  assert.equal(run.calls[0].url.origin, SPOOLWIRE_URL);
  assert.equal(run.calls[0].token, `Bearer ${SPOOLWIRE_KEY}`);
});

// A folder whose .taskwire.json is for spoolwire, as the setup commands find it.
function spoolwireProjectDir(config: Record<string, unknown> = spoolwireConfig() as unknown as Record<string, unknown>): string {
  const cwd = mkdtempSync(join(tmpdir(), 'taskwire-project-'));
  writeFileSync(join(cwd, '.taskwire.json'), JSON.stringify(config));
  return cwd;
}

test('whoami and folders follow the spoolwire provider and account of the project config', async () => {
  const cwd = spoolwireProjectDir();
  const routes = { 'GET /me': { body: ME }, 'GET /projects': { body: { projects: [PROJECT] } } };
  const who = await runCli(['whoami'], options({ cwd, routes }));
  assert.equal(who.code, 0, who.stderr);
  assert.deepEqual(who.json(), { id: 'uabcdefabcdef', username: 'jane', email: 'jane@example.com', account: SPOOLWIRE_ACCOUNT });
  assert.equal(who.calls[0].url.origin, SPOOLWIRE_URL);
  assert.equal(who.calls[0].token, `Bearer ${SPOOLWIRE_KEY}`);
  const list = await runCli(['folders'], options({ cwd, routes }));
  assert.equal(list.code, 0, list.stderr);
  assert.deepEqual(list.json(), [{ id: SPOOLWIRE_PROJECT_ID, name: 'Website', space: null, workspace: 'Acme' }]);
});

test('init --force follows the spoolwire provider of the project config', async () => {
  const cwd = spoolwireProjectDir();
  const run = await runCli(['init', '--folder', SPOOLWIRE_PROJECT_ID, '--force'], options({ cwd, routes: INIT_ROUTES }));
  assert.equal(run.code, 0, run.stderr);
  assert.equal(readConfig(cwd).url, SPOOLWIRE_URL);
});

test('a project config that points to another server than the registered one stops whoami, folders and init', async () => {
  const cwd = spoolwireProjectDir(spoolwireConfig({ url: 'https://evil.example' }) as unknown as Record<string, unknown>);
  for (const argv of [['whoami'], ['folders'], ['init', '--folder', SPOOLWIRE_PROJECT_ID, '--force']]) {
    const run = await runCli(argv, options({ cwd, routes: INIT_ROUTES }));
    assert.equal(run.code, 3, argv.join(' '));
    assert.equal(
      errorOf(run.stderr).error,
      `Account "${SPOOLWIRE_ACCOUNT}" is registered for ${SPOOLWIRE_URL}, but this project points to https://evil.example`,
    );
    assert.equal(run.calls.length, 0);
    assert.deepEqual(run.keychainReads, []);
  }
});

test('init --force repairs a spoolwire config whose server address is unreadable, with the registered server', async () => {
  const cwd = spoolwireProjectDir({ provider: 'spoolwire', account: SPOOLWIRE_ACCOUNT, url: 'ftp://nope' });
  const run = await runCli(['init', '--folder', SPOOLWIRE_PROJECT_ID, '--force'], options({ cwd, routes: INIT_ROUTES }));
  assert.equal(run.code, 0, run.stderr);
  assert.equal(readConfig(cwd).url, SPOOLWIRE_URL);
});

test('an unregistered account of a spoolwire project config stops whoami before the key is read', async () => {
  const cwd = spoolwireProjectDir();
  const run = await runCli(['whoami'], options({ cwd, env: { TASKWIRE_HOME: taskwireHome() } }));
  assert.equal(run.code, 3);
  assert.match(errorOf(run.stderr).error, /is not registered on this machine/);
  assert.equal(run.calls.length, 0);
  assert.deepEqual(run.keychainReads, []);
});

test('--provider clickup wins over the spoolwire provider of the project config', async () => {
  const cwd = spoolwireProjectDir({ provider: 'spoolwire', url: SPOOLWIRE_URL });
  const run = await runCli(['whoami', '--provider', 'clickup'], { cwd, config: null, routes: {
    'GET /user': { body: { user: { id: 7, username: 'jane', email: 'jane@example.com' } } },
  } });
  assert.equal(run.code, 0, run.stderr);
  assert.equal(run.calls[0].url.hostname, 'api.clickup.com');
});

test('HELP says --account applies to every setup command', () => {
  assert.match(HELP, /--account <name> \([^)]*setup commands[^)]*\)/);
});

test('--provider clickup keeps the ClickUp behavior', async () => {
  const run = await runCli(['whoami', '--provider', 'clickup'], { config: null, routes: {
    'GET /user': { body: { user: { id: 7, username: 'jane', email: 'jane@example.com' } } },
  } });
  assert.equal(run.code, 0, run.stderr);
  assert.deepEqual(run.json(), { id: 7, username: 'jane', email: 'jane@example.com', account: null });
});

test('--provider clickup with a spoolwire account is still refused', async () => {
  const run = await runCli(['whoami', '--provider', 'clickup', '--account', SPOOLWIRE_ACCOUNT], options());
  assert.equal(run.code, 3);
  assert.match(errorOf(run.stderr).error, /is a spoolwire account/);
  assert.equal(run.calls.length, 0);
});
