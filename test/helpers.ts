import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { main } from '../src/cli.ts';
import type { ProjectConfig, SpoolwireConfig } from '../src/config.ts';
import type { RawList, RawTask } from '../src/clickup-types.ts';
import type { SpoolwireList, SpoolwireTask } from '../src/spoolwire-types.ts';
import { createClient } from '../src/client.ts';
import type { Client, FetchFn } from '../src/client.ts';

export interface FakeCall {
  method: string;
  path: string;
  url: URL;
  body: unknown;
  // The bytes of a raw (non JSON) request body, as an upload sends them.
  rawBody: Uint8Array | undefined;
  // The Authorization header, to check which token a command used.
  token: string | null;
  headers: Headers;
}

export interface FakeReply {
  status?: number;
  body?: unknown;
  // A raw reply, as a file download sends it; replaces body.
  bytes?: Uint8Array<ArrayBuffer>;
  headers?: Record<string, string>;
}

export type Route = FakeReply | ((call: FakeCall) => FakeReply);

const missingClickUpRoute = (method: string, path: string): FakeReply => ({
  status: 500,
  body: { err: `No fake route for ${method} ${path}` },
});

export function fakeFetch(
  routes: Record<string, Route>,
  missing: (method: string, path: string) => FakeReply = missingClickUpRoute,
): { fetch: FetchFn; calls: FakeCall[] } {
  const calls: FakeCall[] = [];
  const fetch: FetchFn = async (input, init) => {
    const url = new URL(input);
    const method = init.method ?? 'GET';
    // ClickUp v2 and spoolwire v1 routes are keyed without a prefix ("/task/t1"), v3 routes keep theirs ("/v3/workspaces/...").
    const path = url.pathname.replace(/^\/api\/v[12](?=\/)/, '').replace(/^\/api(?=\/v3\/)/, '');
    const body: unknown = typeof init.body === 'string' ? JSON.parse(init.body) : undefined;
    const rawBody = init.body instanceof Uint8Array ? init.body : undefined;
    const headers = new Headers(init.headers);
    const call: FakeCall = { method, path, url, body, rawBody, token: headers.get('Authorization'), headers };
    calls.push(call);
    const route = routes[`${method} ${path}`] ?? missing(method, path);
    const reply = typeof route === 'function' ? route(call) : route;
    // Statuses like 204 must have a null body, so an empty reply maps to null.
    const text = reply.body === undefined ? null : JSON.stringify(reply.body);
    return new Response(reply.bytes ?? text, { status: reply.status ?? 200, headers: reply.headers });
  };
  return { fetch, calls };
}

// A spoolwire server: routes keyed without the /api/v1 prefix ("GET /projects/p.../tasks"), errors in its format.
export function fakeSpoolwire(routes: Record<string, Route>): { fetch: FetchFn; calls: FakeCall[] } {
  return fakeFetch(routes, (method, path) => ({
    status: 500,
    body: { error: { code: 'internal', message: `No fake route for ${method} ${path}` } },
  }));
}

export function sequence(...replies: FakeReply[]): (call: FakeCall) => FakeReply {
  let index = 0;
  return () => replies[Math.min(index++, replies.length - 1)];
}

export function testClient(
  routes: Record<string, Route>,
): { client: Client; calls: FakeCall[]; sleeps: number[]; warnings: string[] } {
  const { fetch, calls } = fakeFetch(routes);
  const sleeps: number[] = [];
  const warnings: string[] = [];
  const client = createClient({
    token: 'pk_test_token',
    fetch,
    sleep: async (ms) => {
      sleeps.push(ms);
    },
    now: () => 1_000_000,
    warn: (message) => {
      warnings.push(message);
    },
  });
  return { client, calls, sleeps, warnings };
}

export const WORKSPACE_ID = '1';
export const FOLDER_ID = '900';
export const OTHER_FOLDER_ID = '901';
export const LIST_ID = '800';

export function rawTask(overrides: Partial<RawTask> = {}): RawTask {
  return {
    id: 't1',
    name: 'Task one',
    url: 'https://app.clickup.com/t/t1',
    status: { status: 'to do', type: 'open' },
    priority: null,
    tags: [],
    assignees: [],
    due_date: null,
    date_updated: '1767225600000',
    parent: null,
    list: { id: LIST_ID, name: 'Backlog' },
    folder: { id: FOLDER_ID, name: 'Project' },
    ...overrides,
  };
}

export function rawList(overrides: Partial<RawList> = {}): RawList {
  return {
    id: LIST_ID,
    name: 'Backlog',
    folder: { id: FOLDER_ID, name: 'Project' },
    statuses: [
      { status: 'to do', type: 'open' },
      { status: 'in progress', type: 'custom' },
      { status: 'complete', type: 'closed' },
    ],
    ...overrides,
  };
}

export const SPOOLWIRE_URL = 'https://tasks.example.com';
export const SPOOLWIRE_KEY = 'sw_test_key';
export const SPOOLWIRE_WORKSPACE_ID = 'wabcdefabcdef';
export const SPOOLWIRE_PROJECT_ID = 'pabcdefabcdef';
export const SPOOLWIRE_OTHER_PROJECT_ID = 'pbcdefabcdefa';
export const SPOOLWIRE_LIST_ID = 'labcdefabcdef';
export const SPOOLWIRE_OTHER_LIST_ID = 'lbcdefabcdefa';
export const SPOOLWIRE_TASKS_PATH = `/projects/${SPOOLWIRE_PROJECT_ID}/tasks`;
export const SPOOLWIRE_ACCOUNT = 'spoolwire';
// The Keychain of a machine with the agent key of the spoolwire account.
export const SPOOLWIRE_KEYCHAINS = { [`taskwire:${SPOOLWIRE_ACCOUNT}`]: SPOOLWIRE_KEY };

export function spoolwireConfig(overrides: Partial<SpoolwireConfig> = {}): SpoolwireConfig {
  return {
    provider: 'spoolwire',
    url: SPOOLWIRE_URL,
    workspaceId: SPOOLWIRE_WORKSPACE_ID,
    projectId: SPOOLWIRE_PROJECT_ID,
    ...overrides,
  };
}

// A temporary TASKWIRE_HOME holding the given accounts file; null writes no file.
export function taskwireHome(accounts: Record<string, unknown> | null = {}): string {
  const home = mkdtempSync(join(tmpdir(), 'taskwire-home-'));
  if (accounts !== null) writeFileSync(join(home, 'accounts.json'), JSON.stringify({ accounts }));
  return home;
}

// The environment of a machine where the spoolwire account is registered for SPOOLWIRE_URL.
export function spoolwireEnv(extra: Record<string, string> = {}): Record<string, string> {
  return { TASKWIRE_HOME: taskwireHome({ [SPOOLWIRE_ACCOUNT]: { provider: 'spoolwire', url: SPOOLWIRE_URL } }), ...extra };
}

export function spoolwireTask(overrides: Partial<SpoolwireTask> = {}): SpoolwireTask {
  return {
    id: 'tabcdefabcdef',
    name: 'Task one',
    status: 'to do',
    priority: null,
    tags: [],
    needs: null,
    assignees: [],
    due: null,
    list: { id: SPOOLWIRE_LIST_ID, name: 'Backlog' },
    projectId: SPOOLWIRE_PROJECT_ID,
    parent: null,
    blockedBy: [],
    url: `${SPOOLWIRE_URL}/tasks/tabcdefabcdef`,
    createdAt: '2026-12-01T09:00:00.000Z',
    updatedAt: '2026-12-02T10:15:00.000Z',
    ...overrides,
  };
}

export function spoolwireList(overrides: Partial<SpoolwireList> = {}): SpoolwireList {
  return {
    id: SPOOLWIRE_LIST_ID,
    name: 'Backlog',
    projectId: SPOOLWIRE_PROJECT_ID,
    statuses: ['backlog', 'to do', 'in progress', 'in review', 'done'],
    flow: { backlog: 'backlog', todo: 'to do', inProgress: 'in progress', review: 'in review', closed: 'done' },
    ...overrides,
  };
}

export interface CliRun {
  code: number;
  stdout: string;
  stderr: string;
  calls: FakeCall[];
  cwd: string;
  json: () => unknown;
  // The Keychain services the command read, in order.
  keychainReads: string[];
}

export async function runCli(
  argv: string[],
  options: {
    routes?: Record<string, Route>;
    cwd?: string;
    config?: ProjectConfig | null;
    keychain?: string | null;
    // Tokens by Keychain service, for named accounts ("taskwire:<account>"); replaces keychain when given.
    keychains?: Record<string, string>;
    env?: Record<string, string>;
  } = {},
): Promise<CliRun> {
  const cwd = options.cwd ?? mkdtempSync(join(tmpdir(), 'taskwire-cli-'));
  const config: ProjectConfig | null =
    options.config === undefined
      ? { provider: 'clickup', workspaceId: WORKSPACE_ID, folderId: FOLDER_ID, defaultListId: LIST_ID }
      : options.config;
  if (options.cwd === undefined && config !== null) {
    writeFileSync(join(cwd, '.taskwire.json'), JSON.stringify(config));
  }
  const fake = config?.provider === 'spoolwire' ? fakeSpoolwire : fakeFetch;
  // Endpoint tests track business requests separately. Identity tests supply their own /me route.
  const routes = options.routes ?? {};
  const { fetch: endpointFetch, calls } = fake(routes);
  const identity = fakeSpoolwire({ 'GET /me': { body: { workspace: { id: SPOOLWIRE_WORKSPACE_ID } } } });
  const fetch: FetchFn = (url, init) => config?.provider === 'spoolwire' && !('GET /me' in routes) && new URL(url).pathname === '/api/v1/me'
    ? identity.fetch(url, init) : endpointFetch(url, init);
  const out: string[] = [];
  const err: string[] = [];
  const keychain = options.keychain === undefined ? 'pk_test_token' : options.keychain;
  const keychainReads: string[] = [];
  const code = await main({
    argv,
    env: options.env ?? {},
    cwd,
    stdout: { write: (chunk: string) => out.push(chunk) },
    stderr: { write: (chunk: string) => err.push(chunk) },
    fetch,
    sleep: async () => {},
    now: () => 0,
    readKeychain: (service) => {
      keychainReads.push(service);
      return options.keychains !== undefined ? (options.keychains[service] ?? null) : service === 'taskwire' ? keychain : null;
    },
  });
  const stdout = out.join('');
  return { code, stdout, stderr: err.join(''), calls, cwd, json: () => JSON.parse(stdout), keychainReads };
}
