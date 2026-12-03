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
  SPOOLWIRE_TASKS_PATH,
  SPOOLWIRE_URL,
  runCli,
  spoolwireConfig,
  spoolwireEnv,
  taskwireHome,
} from './helpers.ts';

const EVIL_URL = 'https://evil.example';
const TASKS_ROUTE = { [`GET ${SPOOLWIRE_TASKS_PATH}`]: { body: { tasks: [], nextCursor: null } } };
// Every token a machine may hold: the default ClickUp token and the spoolwire agent key.
const ALL_KEYCHAINS = { taskwire: 'pk_default_token', ...SPOOLWIRE_KEYCHAINS };

function errorOf(stderr: string): { error: string; hint?: string } {
  return JSON.parse(stderr) as { error: string; hint?: string };
}

function registered(url = SPOOLWIRE_URL): string {
  return taskwireHome({ [SPOOLWIRE_ACCOUNT]: { provider: 'spoolwire', url } });
}

test('a hostile spoolwire config without an account reads no token and sends nothing', async () => {
  const run = await runCli(['tasks'], {
    config: spoolwireConfig({ url: EVIL_URL, account: undefined }),
    keychains: ALL_KEYCHAINS,
    env: { TASKWIRE_HOME: registered() },
    routes: TASKS_ROUTE,
  });
  assert.equal(run.code, 3);
  assert.match(errorOf(run.stderr).error, /"account" is required for spoolwire projects: it names the agent key in the Keychain/);
  assert.equal(run.calls.length, 0);
  assert.deepEqual(run.keychainReads, []);
});

test('a spoolwire config pointing to another server than the registered one reads no token and sends nothing', async () => {
  const run = await runCli(['tasks'], {
    config: spoolwireConfig({ url: EVIL_URL }),
    keychains: ALL_KEYCHAINS,
    env: { TASKWIRE_HOME: registered() },
    routes: TASKS_ROUTE,
  });
  assert.equal(run.code, 3);
  const { error, hint } = errorOf(run.stderr);
  assert.equal(error, `Account "spoolwire" is registered for ${SPOOLWIRE_URL}, but this project points to ${EVIL_URL}`);
  assert.match(hint ?? '', /taskwire account add spoolwire --provider spoolwire --url https:\/\/evil\.example --force/);
  assert.equal(run.calls.length, 0);
  assert.deepEqual(run.keychainReads, []);
});

test('an account that is not registered on this machine is refused before reading the token', async () => {
  const run = await runCli(['tasks'], {
    config: spoolwireConfig(),
    keychains: ALL_KEYCHAINS,
    env: { TASKWIRE_HOME: taskwireHome() },
    routes: TASKS_ROUTE,
  });
  assert.equal(run.code, 3);
  assert.deepEqual(errorOf(run.stderr), {
    error: 'spoolwire account "spoolwire" is not registered on this machine',
    hint: `Run: taskwire account add spoolwire --provider spoolwire --url ${SPOOLWIRE_URL}`,
  });
  assert.equal(run.calls.length, 0);
  assert.deepEqual(run.keychainReads, []);
});

test('without a home folder a spoolwire project cannot be checked, so it is refused', async () => {
  const run = await runCli(['tasks'], { config: spoolwireConfig(), keychains: ALL_KEYCHAINS, env: {}, routes: TASKS_ROUTE });
  assert.equal(run.code, 3);
  assert.match(errorOf(run.stderr).error, /No home folder for the accounts file/);
  assert.deepEqual(run.keychainReads, []);
});

test('a broken accounts file is a config error for the check', async () => {
  const home = mkdtempSync(join(tmpdir(), 'taskwire-home-'));
  writeFileSync(join(home, 'accounts.json'), '{ not json');
  const run = await runCli(['tasks'], { config: spoolwireConfig(), keychains: ALL_KEYCHAINS, env: { TASKWIRE_HOME: home }, routes: TASKS_ROUTE });
  assert.equal(run.code, 3);
  assert.match(errorOf(run.stderr).error, /accounts\.json is not valid JSON/);
  assert.deepEqual(run.keychainReads, []);
});

test('a registered account with the same server sends the key to that server only', async () => {
  const run = await runCli(['tasks'], {
    config: spoolwireConfig({ url: `${SPOOLWIRE_URL}/` }),
    keychains: ALL_KEYCHAINS,
    env: spoolwireEnv(),
    routes: TASKS_ROUTE,
  });
  assert.equal(run.code, 0, run.stderr);
  assert.deepEqual(run.keychainReads, ['taskwire:spoolwire']);
  assert.equal(run.calls.length, 1);
  assert.equal(run.calls[0].url.origin, SPOOLWIRE_URL);
  assert.equal(run.calls[0].token, `Bearer ${SPOOLWIRE_KEY}`);
});

test('--account on a spoolwire project goes through the same check', async () => {
  const run = await runCli(['tasks', '--account', 'acme'], {
    config: spoolwireConfig(),
    keychains: { ...ALL_KEYCHAINS, 'taskwire:acme': 'pk_acme' },
    env: spoolwireEnv(),
    routes: TASKS_ROUTE,
  });
  assert.equal(run.code, 3);
  assert.equal(errorOf(run.stderr).error, 'spoolwire account "acme" is not registered on this machine');
  assert.deepEqual(run.keychainReads, []);
  assert.equal(run.calls.length, 0);
});

test('a ClickUp project never uses an account registered for spoolwire', async () => {
  const clickup = { provider: 'clickup' as const, folderId: FOLDER_ID, account: SPOOLWIRE_ACCOUNT };
  const fromConfig = await runCli(['tasks'], { config: clickup, keychains: ALL_KEYCHAINS, env: spoolwireEnv() });
  assert.equal(fromConfig.code, 3);
  assert.deepEqual(errorOf(fromConfig.stderr), {
    error: 'Account "spoolwire" is a spoolwire account: its agent key is never sent to ClickUp',
    hint: 'Use a ClickUp account for this project, or no account for the default token',
  });
  assert.equal(fromConfig.calls.length, 0);
  assert.deepEqual(fromConfig.keychainReads, []);

  const fromFlag = await runCli(['tasks', '--account', SPOOLWIRE_ACCOUNT], { keychains: ALL_KEYCHAINS, env: spoolwireEnv() });
  assert.equal(fromFlag.code, 3);
  assert.equal(fromFlag.calls.length, 0);

  // Setup commands read no config, so they are ClickUp commands too.
  const whoami = await runCli(['whoami', '--account', SPOOLWIRE_ACCOUNT], { config: null, keychains: ALL_KEYCHAINS, env: spoolwireEnv() });
  assert.equal(whoami.code, 3);
  assert.deepEqual(whoami.keychainReads, []);
});

test('a ClickUp project with an account that is not registered works as before', async () => {
  const run = await runCli(['tasks'], {
    config: { provider: 'clickup', folderId: FOLDER_ID, workspaceId: '1', account: 'acme' },
    keychains: { 'taskwire:acme': 'pk_acme' },
    env: spoolwireEnv(),
    routes: { 'GET /team/1/task': { body: { tasks: [], last_page: true } } },
  });
  assert.equal(run.code, 0, run.stderr);
  assert.equal(run.calls[0].token, 'pk_acme');
});

test('account add registers a spoolwire server on this machine, without reading a token', async () => {
  const home = taskwireHome(null);
  const run = await runCli(['account', 'add', 'spoolwire', '--provider', 'spoolwire', '--url', `${SPOOLWIRE_URL}/`], {
    config: null,
    keychains: ALL_KEYCHAINS,
    env: { TASKWIRE_HOME: join(home, 'nested') },
  });
  assert.equal(run.code, 0, run.stderr);
  const path = join(home, 'nested', 'accounts.json');
  assert.deepEqual(run.json(), { path, account: 'spoolwire', provider: 'spoolwire', url: SPOOLWIRE_URL });
  assert.deepEqual(JSON.parse(readFileSync(path, 'utf8')), { accounts: { spoolwire: { provider: 'spoolwire', url: SPOOLWIRE_URL } } });
  assert.deepEqual(run.keychainReads, []);
  assert.equal(run.calls.length, 0);
});

test('account add keeps the other accounts and refuses to change one without --force', async () => {
  const env = spoolwireEnv();
  const path = join(env.TASKWIRE_HOME, 'accounts.json');
  const add = (args: string[]) => runCli(['account', 'add', ...args], { config: null, env });

  const other = await add(['acme', '--provider', 'spoolwire', '--url', 'http://localhost:3000']);
  assert.equal(other.code, 0, other.stderr);
  const same = await add([SPOOLWIRE_ACCOUNT, '--provider', 'spoolwire', '--url', SPOOLWIRE_URL]);
  assert.equal(same.code, 0, same.stderr);

  const moved = await add([SPOOLWIRE_ACCOUNT, '--provider', 'spoolwire', '--url', 'https://new.example.com']);
  assert.equal(moved.code, 2);
  assert.deepEqual(errorOf(moved.stderr), {
    error: `Account "spoolwire" is already registered for ${SPOOLWIRE_URL}`,
    hint: 'Pass --force to point it to https://new.example.com',
  });

  const forced = await add([SPOOLWIRE_ACCOUNT, '--provider', 'spoolwire', '--url', 'https://new.example.com', '--force']);
  assert.equal(forced.code, 0, forced.stderr);
  assert.deepEqual(JSON.parse(readFileSync(path, 'utf8')).accounts, {
    spoolwire: { provider: 'spoolwire', url: 'https://new.example.com' },
    acme: { provider: 'spoolwire', url: 'http://localhost:3000' },
  });
});

test('account add checks the name, the provider and the url', async () => {
  const env = { TASKWIRE_HOME: taskwireHome(null) };
  const cases: [string[], RegExp][] = [
    [['Bad_Name', '--provider', 'spoolwire', '--url', SPOOLWIRE_URL], /Invalid account name "Bad_Name"/],
    [['acme', '--provider', 'clickup', '--url', SPOOLWIRE_URL], /Only spoolwire accounts are registered/],
    [['acme', '--url', SPOOLWIRE_URL], /Missing --provider/],
    [['acme', '--provider', 'spoolwire', '--url', 'http://tasks.example.com'], /Invalid --url "http:\/\/tasks\.example\.com"/],
    [['acme', '--provider', 'spoolwire', '--url', 'https://tasks.example.com/api'], /Invalid --url/],
  ];
  for (const [args, message] of cases) {
    const run = await runCli(['account', 'add', ...args], { config: null, env });
    assert.equal(run.code, 2, args.join(' '));
    assert.match(errorOf(run.stderr).error, message);
  }
});

test('accounts lists the registered accounts', async () => {
  const run = await runCli(['accounts'], { config: null, env: spoolwireEnv(), keychains: ALL_KEYCHAINS });
  assert.equal(run.code, 0, run.stderr);
  assert.deepEqual(run.json(), [{ account: 'spoolwire', provider: 'spoolwire', url: SPOOLWIRE_URL }]);
  assert.deepEqual(run.keychainReads, []);

  const none = await runCli(['accounts'], { config: null, env: { TASKWIRE_HOME: taskwireHome(null) } });
  assert.deepEqual(none.json(), []);
});

test('accounts shows the valid entries of a damaged file and warns about the others', async () => {
  const home = taskwireHome({
    spoolwire: { provider: 'spoolwire', url: SPOOLWIRE_URL },
    broken: { provider: 'spoolwire', url: 'ftp://x' },
  });
  const run = await runCli(['accounts'], { config: null, env: { TASKWIRE_HOME: home } });
  assert.equal(run.code, 0, run.stderr);
  assert.deepEqual(run.json(), [{ account: 'spoolwire', provider: 'spoolwire', url: SPOOLWIRE_URL }]);
  assert.match((JSON.parse(run.stderr) as { warning: string }).warning, /account "broken"/);

  // The check is strict: the same file blocks spoolwire projects.
  const check = await runCli(['tasks'], { config: spoolwireConfig(), keychains: ALL_KEYCHAINS, env: { TASKWIRE_HOME: home } });
  assert.equal(check.code, 3);
  assert.match(errorOf(check.stderr).error, /"broken"/);
});

test('HELP lists the account commands under Setup', () => {
  const setup = HELP.slice(HELP.indexOf('Setup:'), HELP.indexOf('Groups of projects'));
  assert.match(setup, /taskwire account add <name> --provider spoolwire --url <url> \[--force\]/);
  assert.match(setup, /taskwire accounts /);
});
