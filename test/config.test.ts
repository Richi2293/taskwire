import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { CONFIG_FILE, findConfig, parseConfig, readListIds, writeConfig } from '../src/config.ts';
import { TaskwireError } from '../src/errors.ts';

function tempDir(): string {
  return mkdtempSync(join(tmpdir(), 'taskwire-config-'));
}

test('finds the config in a parent directory', () => {
  const root = tempDir();
  writeFileSync(join(root, CONFIG_FILE), JSON.stringify({ folderId: '123', defaultListId: '456' }));
  const nested = join(root, 'src', 'deep');
  mkdirSync(nested, { recursive: true });
  const found = findConfig(nested);
  assert.deepEqual(found, {
    path: join(root, CONFIG_FILE),
    config: { provider: 'clickup', folderId: '123', defaultListId: '456' },
  });
});

test('returns null when no config exists up to the root', () => {
  assert.equal(findConfig(tempDir()), null);
});

test('rejects invalid JSON with a config error', () => {
  assert.throws(() => parseConfig('{nope', '/x/.taskwire.json'), (e: unknown) => e instanceof TaskwireError && e.exitCode === 3);
});

test('rejects a non numeric folderId', () => {
  assert.throws(() => parseConfig('{"folderId":"abc"}', '/x'), (e: unknown) => e instanceof TaskwireError && e.exitCode === 3);
  assert.throws(() => parseConfig('{"folderId":123}', '/x'), (e: unknown) => e instanceof TaskwireError && e.exitCode === 3);
});

test('rejects a non numeric defaultListId', () => {
  assert.throws(() => parseConfig('{"folderId":"1","defaultListId":"x"}', '/x'), (e: unknown) => e instanceof TaskwireError);
});

test('drops unknown keys', () => {
  assert.deepEqual(parseConfig('{"folderId":"1","extra":true}', '/x'), { provider: 'clickup', folderId: '1' });
});

test('accepts an explicit clickup provider', () => {
  assert.deepEqual(parseConfig('{"provider":"clickup","folderId":"1"}', '/x'), { provider: 'clickup', folderId: '1' });
});

test('rejects an unsupported provider with a config error listing the supported ones', () => {
  assert.throws(() => parseConfig('{"provider":"jira","folderId":"1"}', '/x'), (e: unknown) =>
    e instanceof TaskwireError && e.exitCode === 3 && (e.hint ?? '').includes('clickup'));
});

test('writeConfig writes pretty JSON and refuses to overwrite without force', () => {
  const dir = tempDir();
  const path = writeConfig(dir, { provider: 'clickup', folderId: '1' }, false);
  assert.equal(readFileSync(path, 'utf8'), '{\n  "provider": "clickup",\n  "folderId": "1"\n}\n');
  assert.throws(() => writeConfig(dir, { provider: 'clickup', folderId: '2' }, false), (e: unknown) =>
    e instanceof TaskwireError && e.exitCode === 2);
  writeConfig(dir, { provider: 'clickup', folderId: '2' }, true);
  assert.deepEqual(JSON.parse(readFileSync(path, 'utf8')), { provider: 'clickup', folderId: '2' });
});

test('accepts an optional numeric workspaceId', () => {
  assert.deepEqual(parseConfig('{"workspaceId":"5","folderId":"1"}', '/x'), { provider: 'clickup', workspaceId: '5', folderId: '1' });
});

test('rejects a non numeric workspaceId', () => {
  assert.throws(() => parseConfig('{"workspaceId":"abc","folderId":"1"}', '/x'), (e: unknown) =>
    e instanceof TaskwireError && e.exitCode === 3);
});

test('parses optional task conventions', () => {
  assert.deepEqual(parseConfig('{"folderId":"1","conventions":{"language":"Italian","instructions":"Short names."}}', '/x'), {
    provider: 'clickup',
    folderId: '1',
    conventions: { language: 'Italian', instructions: 'Short names.' },
  });
});

test('drops unknown and empty convention keys', () => {
  assert.deepEqual(parseConfig('{"folderId":"1","conventions":{"language":"English","extra":true}}', '/x'), {
    provider: 'clickup',
    folderId: '1',
    conventions: { language: 'English' },
  });
  assert.deepEqual(parseConfig('{"folderId":"1","conventions":{}}', '/x'), { provider: 'clickup', folderId: '1' });
});

test('rejects conventions that are not an object of non empty strings', () => {
  for (const conventions of ['"Italian"', '[]', 'null', '{"language":3}', '{"language":" "}', '{"instructions":false}']) {
    assert.throws(() => parseConfig(`{"folderId":"1","conventions":${conventions}}`, '/x'), (e: unknown) =>
      e instanceof TaskwireError && e.exitCode === 3, conventions);
  }
});

test('parses optional listIds and keeps a defaultListId among them', () => {
  const config = parseConfig('{"folderId":"1","listIds":["2","3"],"defaultListId":"3"}', '/x');
  assert.deepEqual(config, { provider: 'clickup', folderId: '1', listIds: ['2', '3'], defaultListId: '3' });
});

test('rejects listIds that are not a non empty array of distinct numeric strings', () => {
  for (const listIds of ['"2"', '[]', '[2]', '["x"]', '["2","2"]']) {
    assert.throws(() => parseConfig(`{"folderId":"1","listIds":${listIds}}`, '/x'), (e: unknown) =>
      e instanceof TaskwireError && e.exitCode === 3 && e.message.includes('listIds'), listIds);
  }
});

test('rejects a defaultListId outside listIds', () => {
  assert.throws(() => parseConfig('{"folderId":"1","listIds":["2"],"defaultListId":"3"}', '/x'), (e: unknown) =>
    e instanceof TaskwireError && e.exitCode === 3 && e.message.includes('defaultListId'));
});

test('reads needsTags that rename some needs tags', () => {
  assert.deepEqual(parseConfig('{"folderId":"1","needsTags":{"test":"da-provare"}}', '/x'), {
    provider: 'clickup',
    folderId: '1',
    needsTags: { test: 'da-provare' },
  });
});

test('rejects needsTags with an unknown kind, an empty name or two kinds on the same tag', () => {
  const invalid = [
    '{"folderId":"1","needsTags":{"approval":"x"}}',
    '{"folderId":"1","needsTags":{"test":" "}}',
    '{"folderId":"1","needsTags":["needs-test"]}',
    '{"folderId":"1","needsTags":{"test":"Needs-Review"}}',
  ];
  for (const text of invalid) {
    assert.throws(() => parseConfig(text, '/x'), (e: unknown) => e instanceof TaskwireError && e.exitCode === 3, text);
  }
});

test('reads the account of the project', () => {
  assert.deepEqual(parseConfig('{"folderId":"1","account":"acme-corp"}', '/x'), { provider: 'clickup', folderId: '1', account: 'acme-corp' });
});

test('rejects an account name that is not lowercase letters, digits and dashes', () => {
  for (const account of ['"Acme"', '"acme corp"', '""', '"-acme"', '7']) {
    const text = `{"folderId":"1","account":${account}}`;
    assert.throws(() => parseConfig(text, '/x'), (e: unknown) => e instanceof TaskwireError && e.exitCode === 3, text);
  }
});

test('reads the area of the project in lowercase', () => {
  assert.equal(parseConfig('{"folderId":"1","area":" Mobile "}', '/x').area, 'mobile');
});

test('rejects an area that is not one word', () => {
  for (const area of ['"two words"', '""', '3', '"-be"']) {
    assert.throws(() => parseConfig(`{"folderId":"1","area":${area}}`, '/x'), (e: unknown) => e instanceof TaskwireError && e.exitCode === 3);
  }
});

const WORKSPACE = 'wabcdefabcdef';
const PROJECT = 'pabcdefabcdef';
const LIST_A = 'labcdefabcdef';
const LIST_B = 'l234567234567';

function spoolwireText(extra: Record<string, unknown> = {}, base: Record<string, unknown> = {}): string {
  return JSON.stringify({
    provider: 'spoolwire', account: 'acme', url: 'https://tasks.example.com', workspaceId: WORKSPACE, projectId: PROJECT, ...base, ...extra,
  });
}

const isConfigError = (e: unknown): boolean => e instanceof TaskwireError && e.exitCode === 3;

test('parses a spoolwire project with every optional field', () => {
  const text = spoolwireText({
    account: 'acme', listIds: [LIST_A, LIST_B], defaultListId: LIST_B, area: 'Web', conventions: { language: 'English' },
  });
  assert.deepEqual(parseConfig(text, '/x'), {
    provider: 'spoolwire',
    url: 'https://tasks.example.com',
    workspaceId: WORKSPACE,
    projectId: PROJECT,
    account: 'acme',
    listIds: [LIST_A, LIST_B],
    defaultListId: LIST_B,
    area: 'web',
    conventions: { language: 'English' },
  });
});

test('a spoolwire project needs account, url, workspaceId and projectId', () => {
  for (const key of ['account', 'url', 'workspaceId', 'projectId']) {
    const data: Record<string, unknown> = JSON.parse(spoolwireText());
    delete data[key];
    assert.throws(() => parseConfig(JSON.stringify(data), '/x'), (e: unknown) => isConfigError(e) && (e as TaskwireError).message.includes(key), key);
  }
});

test('a spoolwire project without an account says why it needs one', () => {
  const data: Record<string, unknown> = JSON.parse(spoolwireText());
  delete data.account;
  assert.throws(() => parseConfig(JSON.stringify(data), '/x'), (e: unknown) =>
    isConfigError(e) && (e as TaskwireError).message === '/x: "account" is required for spoolwire projects: it names the agent key in the Keychain');
});

test('spoolwire ids must have the right prefix and shape', () => {
  const invalid: Record<string, unknown>[] = [
    { workspaceId: PROJECT }, { workspaceId: '123' }, { projectId: WORKSPACE }, { projectId: 'pABCDEFABCDEF' }, { projectId: 'pabcdefabcde' },
    { listIds: [PROJECT] }, { listIds: [] }, { listIds: [LIST_A, LIST_A] }, { listIds: LIST_A }, { defaultListId: '5' },
  ];
  for (const extra of invalid) {
    assert.throws(() => parseConfig(spoolwireText(extra), '/x'), isConfigError, JSON.stringify(extra));
  }
});

test('a spoolwire defaultListId must be one of listIds', () => {
  assert.throws(() => parseConfig(spoolwireText({ listIds: [LIST_A], defaultListId: LIST_B }), '/x'), (e: unknown) =>
    isConfigError(e) && (e as TaskwireError).message.includes('defaultListId'));
  assert.equal(parseConfig(spoolwireText({ defaultListId: LIST_B }), '/x').defaultListId, LIST_B);
});

test('spoolwire url accepts https and http only for localhost, and drops one trailing slash', () => {
  const cases: Record<string, string> = {
    'https://tasks.example.com': 'https://tasks.example.com',
    'https://tasks.example.com/': 'https://tasks.example.com',
    'https://tasks.example.com:8443/': 'https://tasks.example.com:8443',
    'http://localhost:3000': 'http://localhost:3000',
    'http://127.0.0.1:3000/': 'http://127.0.0.1:3000',
  };
  for (const [url, expected] of Object.entries(cases)) {
    const config = parseConfig(spoolwireText({ url }), '/x');
    assert.equal(config.provider === 'spoolwire' ? config.url : null, expected, url);
  }
});

test('spoolwire url rejects insecure hosts, paths, queries, fragments and other shapes', () => {
  const invalid = [
    'http://tasks.example.com', 'ftp://tasks.example.com', 'tasks.example.com', '', 'https://', 'https://tasks.example.com/api',
    ' https://tasks.example.com', 'https://tasks.example.com ', 'https://tasks.example.com/\n',
    'https://tasks.example.com//', 'https://tasks.example.com?a=1', 'https://tasks.example.com/#top', 'https://jane:pw@tasks.example.com',
  ];
  for (const url of invalid) {
    assert.throws(() => parseConfig(spoolwireText({ url }), '/x'), isConfigError, url);
  }
  assert.throws(() => parseConfig(spoolwireText({ url: 5 }), '/x'), isConfigError);
});

test('a spoolwire project rejects the ClickUp fields', () => {
  assert.throws(() => parseConfig(spoolwireText({ folderId: '1' }), '/x'), (e: unknown) =>
    isConfigError(e) && (e as TaskwireError).message.includes('"folderId" is a ClickUp field: spoolwire projects use "projectId"'));
  assert.throws(() => parseConfig(spoolwireText({ needsTags: { test: 'x' } }), '/x'), (e: unknown) =>
    isConfigError(e) && (e as TaskwireError).message.includes('"needsTags" is not used by spoolwire: needs is a field there'));
});

test('a ClickUp project still ignores spoolwire keys and still needs a folderId', () => {
  assert.deepEqual(parseConfig('{"folderId":"1","url":"https://x.com","projectId":"p"}', '/x'), { provider: 'clickup', folderId: '1' });
  assert.throws(() => parseConfig('{"provider":"clickup"}', '/x'), isConfigError);
});

test('a parsed ClickUp config keeps the key order of the file format', () => {
  const text = JSON.stringify({
    conventions: { language: 'English' }, needsTags: { test: 'to-test' }, area: 'be', defaultListId: '3', listIds: ['2', '3'],
    workspaceId: '5', account: 'acme', folderId: '1', provider: 'clickup',
  });
  assert.deepEqual(Object.keys(parseConfig(text, '/x')), [
    'provider', 'folderId', 'account', 'workspaceId', 'listIds', 'defaultListId', 'area', 'needsTags', 'conventions',
  ]);
});

test('with several bad ClickUp fields, the first error is the one of the file order', () => {
  const first = (data: Record<string, unknown>): string => {
    try {
      parseConfig(JSON.stringify({ folderId: '1', ...data }), '/x');
    } catch (e: unknown) {
      return (e as TaskwireError).message;
    }
    return '';
  };
  assert.match(first({ account: 'Bad', workspaceId: 'x', listIds: 'x', area: '', needsTags: 1 }), /"account"/);
  assert.match(first({ workspaceId: 'x', listIds: 'x', area: '', needsTags: 1 }), /"workspaceId"/);
  assert.match(first({ listIds: 'x', area: '', needsTags: 1 }), /"listIds"/);
  assert.match(first({ area: '', needsTags: 1, conventions: 1 }), /"area"/);
  assert.match(first({ needsTags: 1, conventions: 1 }), /"needsTags"/);
});

test('the unsupported provider hint lists both providers', () => {
  assert.throws(() => parseConfig('{"provider":"jira"}', '/x'), (e: unknown) =>
    isConfigError(e) && (e as TaskwireError).hint === 'Supported providers: clickup, spoolwire');
});

test('writeConfig writes a spoolwire project with its keys in a fixed order', () => {
  const dir = tempDir();
  const path = writeConfig(dir, {
    conventions: { language: 'English' },
    area: 'web',
    defaultListId: LIST_A,
    listIds: [LIST_A],
    projectId: PROJECT,
    workspaceId: WORKSPACE,
    url: 'https://tasks.example.com',
    account: 'acme',
    provider: 'spoolwire',
  }, false);
  assert.deepEqual(Object.keys(JSON.parse(readFileSync(path, 'utf8'))), [
    'provider', 'account', 'url', 'workspaceId', 'projectId', 'listIds', 'defaultListId', 'area', 'conventions',
  ]);
  const minimal = writeConfig(dir, { provider: 'spoolwire', account: 'acme', url: 'http://localhost:3000', workspaceId: WORKSPACE, projectId: PROJECT }, true);
  assert.equal(
    readFileSync(minimal, 'utf8'),
    `{\n  "provider": "spoolwire",\n  "account": "acme",\n  "url": "http://localhost:3000",\n  "workspaceId": "${WORKSPACE}",\n  "projectId": "${PROJECT}"\n}\n`,
  );
});

test('readListIds keeps the lists of the same ClickUp folder or spoolwire project only', () => {
  const clickup = tempDir();
  writeFileSync(join(clickup, CONFIG_FILE), JSON.stringify({ folderId: '1', listIds: ['2'] }));
  assert.deepEqual(readListIds(clickup, '1'), ['2']);
  assert.equal(readListIds(clickup, '9'), undefined);
  const spoolwire = tempDir();
  writeFileSync(join(spoolwire, CONFIG_FILE), spoolwireText({ listIds: [LIST_A] }));
  assert.deepEqual(readListIds(spoolwire, PROJECT), [LIST_A]);
  assert.equal(readListIds(spoolwire, 'pzzzzzzzzzzzz'), undefined);
  assert.equal(readListIds(spoolwire, '1'), undefined);
});
