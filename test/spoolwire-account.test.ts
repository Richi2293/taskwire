import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { accountsFilePath } from '../src/accounts.ts';
import { HELP } from '../src/cli.ts';
import { groupsFilePath } from '../src/groups.ts';
import {
  FOLDER_ID,
  SPOOLWIRE_ACCOUNT,
  SPOOLWIRE_KEY,
  SPOOLWIRE_KEYCHAINS,
  SPOOLWIRE_TASKS_PATH,
  SPOOLWIRE_URL,
  SPOOLWIRE_WORKSPACE_ID,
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
    config: spoolwireConfig({ url: EVIL_URL }),
    keychains: ALL_KEYCHAINS,
    env: { TASKWIRE_HOME: registered() },
    routes: TASKS_ROUTE,
  });
  assert.equal(run.code, 3);
  assert.match(errorOf(run.stderr).error, /No matching spoolwire account/);
  assert.equal(run.calls.length, 0);
  assert.deepEqual(run.keychainReads, []);
});

test('a spoolwire config pointing to another server than the registered one reads no token and sends nothing', async () => {
  const run = await runCli(['tasks', '--account', SPOOLWIRE_ACCOUNT], {
    config: spoolwireConfig({ url: EVIL_URL }),
    keychains: ALL_KEYCHAINS,
    env: { TASKWIRE_HOME: registered() },
    routes: TASKS_ROUTE,
  });
  assert.equal(run.code, 3);
  const { error, hint } = errorOf(run.stderr);
  assert.equal(error, `Account "spoolwire" is registered for ${SPOOLWIRE_URL}, but this project points to ${EVIL_URL}`);
  assert.equal(hint, 'Stop and tell the user: this project may send the agent key to another server. Do not change the registration');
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
  assert.match(errorOf(run.stderr).error, /No matching spoolwire account/);
  assert.equal(run.calls.length, 0);
  assert.deepEqual(run.keychainReads, []);
});

test('no binding error hands the agent a command that registers the server of the project', async () => {
  const broken = mkdtempSync(join(tmpdir(), 'taskwire-home-'));
  writeFileSync(join(broken, 'accounts.json'), '{ not json');
  const cases: { config: ReturnType<typeof spoolwireConfig>; home: string | null }[] = [
    { config: spoolwireConfig({ url: EVIL_URL }), home: registered() },
    { config: spoolwireConfig({ url: EVIL_URL }), home: taskwireHome() },
    { config: spoolwireConfig({ url: EVIL_URL }), home: taskwireHome(null) },
    { config: spoolwireConfig({ url: EVIL_URL }), home: broken },
    { config: spoolwireConfig({ url: EVIL_URL }), home: null },
  ];
  for (const { config, home } of cases) {
    const run = await runCli(['tasks'], {
      config,
      keychains: ALL_KEYCHAINS,
      env: home === null ? {} : { TASKWIRE_HOME: home },
      routes: TASKS_ROUTE,
    });
    assert.equal(run.code, 3, run.stderr);
    const { error, hint } = errorOf(run.stderr);
    for (const text of [error, hint ?? '']) {
      assert.doesNotMatch(text, /account add[^"]*evil\.example/, text);
      assert.doesNotMatch(text, /--url <url>/, text);
    }
    assert.equal(run.calls.length, 0);
  }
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
  const { error, hint } = errorOf(run.stderr);
  assert.equal(error, `${join(home, 'accounts.json')} is not valid JSON`);
  assert.equal(hint, `Stop and ask the user to fix or delete ${join(home, 'accounts.json')}: only the user runs "taskwire account add ... --force"`);
  assert.deepEqual(run.keychainReads, []);
});

test('account add --force repairs a broken accounts file, keeping the valid entries', async () => {
  const home = taskwireHome({
    acme: { provider: 'spoolwire', url: 'http://localhost:3000' },
    broken: { provider: 'spoolwire', url: 'ftp://x' },
  });
  const path = join(home, 'accounts.json');
  const args = ['account', 'add', SPOOLWIRE_ACCOUNT, '--provider', 'spoolwire', '--url', SPOOLWIRE_URL];

  const refused = await runCli(args, { config: null, env: { TASKWIRE_HOME: home } });
  assert.equal(refused.code, 2);
  assert.match(errorOf(refused.stderr).hint ?? '', /--force/);

  const forced = await runCli([...args, '--force'], { config: null, env: { TASKWIRE_HOME: home } });
  assert.equal(forced.code, 0, forced.stderr);
  assert.deepEqual(JSON.parse(readFileSync(path, 'utf8')), {
    accounts: { acme: { provider: 'spoolwire', url: 'http://localhost:3000' }, spoolwire: { provider: 'spoolwire', url: SPOOLWIRE_URL } },
  });
  const backup = `${path}.bak`;
  const warning = JSON.parse(forced.stderr.split('\n')[0]) as { warning: string; hint: string };
  assert.match(warning.warning, /account "broken"/);
  assert.equal(warning.hint, `Dropped from the file; the original file is saved as ${backup}`);
  assert.deepEqual(JSON.parse(readFileSync(backup, 'utf8')).accounts.broken, { provider: 'spoolwire', url: 'ftp://x' });

  const unreadable = taskwireHome(null);
  const unreadablePath = join(unreadable, 'accounts.json');
  writeFileSync(unreadablePath, '{ not json');
  writeFileSync(`${unreadablePath}.bak`, 'an older backup');
  const rewritten = await runCli([...args, '--force'], { config: null, env: { TASKWIRE_HOME: unreadable } });
  assert.equal(rewritten.code, 0, rewritten.stderr);
  assert.deepEqual(JSON.parse(readFileSync(unreadablePath, 'utf8')).accounts, {
    spoolwire: { provider: 'spoolwire', url: SPOOLWIRE_URL },
  });
  assert.equal(readFileSync(`${unreadablePath}.bak`, 'utf8'), '{ not json');
  assert.ok((JSON.parse(rewritten.stderr) as { hint: string }).hint.endsWith(`${unreadablePath}.bak`));
});

test('account add on a valid file makes no backup', async () => {
  const env = spoolwireEnv();
  const run = await runCli(['account', 'add', 'acme', '--provider', 'spoolwire', '--url', SPOOLWIRE_URL, '--force'], { config: null, env });
  assert.equal(run.code, 0, run.stderr);
  assert.equal(run.stderr, '');
  assert.equal(existsSync(join(env.TASKWIRE_HOME, 'accounts.json.bak')), false);
});

test('relative TASKWIRE_HOME and XDG_CONFIG_HOME are ignored when locating the accounts file', () => {
  const home = tmpdir();
  const xdg = join(home, 'xdg');
  assert.equal(accountsFilePath({ TASKWIRE_HOME: 'repo/home', XDG_CONFIG_HOME: xdg, HOME: home }), join(xdg, 'taskwire', 'accounts.json'));
  assert.equal(accountsFilePath({ TASKWIRE_HOME: './home', XDG_CONFIG_HOME: 'config', HOME: home }), join(home, '.config', 'taskwire', 'accounts.json'));
  assert.equal(accountsFilePath({ TASKWIRE_HOME: home }), join(home, 'accounts.json'));
  assert.equal(groupsFilePath({ TASKWIRE_HOME: 'rel', HOME: home }), join(home, '.config', 'taskwire', 'groups.json'));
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

const workspaceId = SPOOLWIRE_WORKSPACE_ID;
const otherWorkspace = 'wbcdefabcdefa';
const server = { provider: 'spoolwire', url: SPOOLWIRE_URL };
const localKeys = { 'taskwire:local': SPOOLWIRE_KEY };
const routes = { ...TASKS_ROUTE, 'GET /me': { body: { workspace: { id: workspaceId } } } };

test('the same checkout works with a different local name and ignores a legacy project account', async () => {
  const config = { ...spoolwireConfig(), account: 'remote' };
  const env = { TASKWIRE_HOME: taskwireHome({ local: server }) };
  const run = await runCli(['tasks'], { config, env, keychains: localKeys, routes });
  assert.equal(run.code, 0, run.stderr);
  assert.deepEqual(run.keychainReads, ['taskwire:local']);
  assert.deepEqual(run.calls.map(call => call.url.pathname), ['/api/v1/me', '/api/v1' + SPOOLWIRE_TASKS_PATH]);
});

test('multiple identities require a choice before reading a key, even with a legacy name', async () => {
  const env = { TASKWIRE_HOME: taskwireHome({ local: server, spoolwire: server }) };
  const options = { config: { ...spoolwireConfig(), account: 'local' }, env, keychains: localKeys, routes };
  const run = await runCli(['tasks'], options);
  assert.equal(run.code, 3);
  assert.match(run.stderr, /--account/);
  assert.deepEqual(run.keychainReads, []);
  assert.equal(run.calls.length, 0);
  const selected = await runCli(['tasks', '--account', 'local'], options);
  assert.equal(selected.code, 0, selected.stderr);
});

test('local workspace registration selects the correct identity on a shared server', async () => {
  const env = { TASKWIRE_HOME: taskwireHome({ second: server }) };
  const added = await runCli(['account', 'add', 'local', '--provider', 'spoolwire', '--url', SPOOLWIRE_URL, '--workspace', workspaceId], { config: null, env });
  assert.equal(added.code, 0, added.stderr);
  const run = await runCli(['project'], { config: spoolwireConfig(), env, keychains: localKeys });
  assert.equal(run.code, 0, run.stderr);
  assert.partialDeepStrictEqual(run.json(), { account: 'local' });
  assert.equal(run.calls.length, 0);
});

test('a replaced key from a different workspace cannot reach project endpoints', async () => {
  const env = { TASKWIRE_HOME: taskwireHome({ local: { ...server, workspaceId } }) };
  const run = await runCli(['tasks', '--account', 'local'], {
    env, config: spoolwireConfig(), keychains: localKeys,
    routes: { ...TASKS_ROUTE, 'GET /me': { body: { workspace: { id: otherWorkspace } } } },
  });
  assert.equal(run.code, 3);
  assert.match(run.stderr, /workspace/);
  assert.deepEqual(run.calls.map(call => call.url.pathname), ['/api/v1/me']);
});

test('Windows profiles locate local accounts without HOME', () => {
  const profile = tmpdir();
  assert.equal(accountsFilePath({ USERPROFILE: profile }), join(profile, '.config', 'taskwire', 'accounts.json'));
  assert.equal(accountsFilePath({ USERPROFILE: 'relative' }), null);
});

test('a different registered workspace blocks explicit and automatic selection before reading keys', async () => {
  const env = { TASKWIRE_HOME: taskwireHome({ local: { ...server, workspaceId: otherWorkspace } }) };
  for (const argv of [['tasks'], ['tasks', '--account', 'local']]) {
    const run = await runCli(argv, { config: spoolwireConfig(), env, keychains: localKeys, routes });
    assert.equal(run.code, 3);
    assert.deepEqual(run.keychainReads, []);
    assert.deepEqual(run.calls, []);
  }
});

test('multiple workspace matches never use the name from Git to break a tie', async () => {
  const entry = { ...server, workspaceId };
  const env = { TASKWIRE_HOME: taskwireHome({ local: entry, second: entry }) };
  const config = { ...spoolwireConfig(), account: 'local' };
  const run = await runCli(['tasks'], { config, env, keychains: localKeys, routes });
  assert.equal(run.code, 3);
  assert.deepEqual(run.keychainReads, []);
  assert.deepEqual(run.calls, []);
});

test('a workspace-bound registration survives repeat registration and rejects invalid workspace ids', async () => {
  const env = { TASKWIRE_HOME: taskwireHome({ local: { ...server, workspaceId } }) };
  const args = ['account', 'add', 'local', '--provider', 'spoolwire', '--url', SPOOLWIRE_URL];
  const options = { config: null, env };
  const repeated = await runCli(args, options);
  assert.partialDeepStrictEqual(repeated.json(), { workspaceId });
  for (const value of ['invalid', otherWorkspace]) {
    const rejected = await runCli([...args, '--workspace', value], options);
    assert.equal(rejected.code, 2);
  }
  const listed = await runCli(['accounts'], options);
  assert.deepEqual(listed.json(), [{ account: 'local', ...server, workspaceId }]);
});

test('Windows uses the local account environment variable with an account-free project', async () => {
  const profile = mkdtempSync(join(tmpdir(), 'taskwire-profile-'));
  const env = { USERPROFILE: profile, TASKWIRE_API_TOKEN_WORK_PC: SPOOLWIRE_KEY };
  const added = await runCli(['account', 'add', 'work-pc', '--provider', 'spoolwire', '--url', SPOOLWIRE_URL], { config: null, env });
  assert.equal(added.code, 0, added.stderr);
  const run = await runCli(['tasks'], { config: spoolwireConfig(), env, keychains: {}, routes });
  assert.equal(run.code, 0, run.stderr);
  assert.deepEqual(run.keychainReads, ['taskwire:work-pc']);
  assert.equal(run.calls[1].token, `Bearer ${SPOOLWIRE_KEY}`);
});
