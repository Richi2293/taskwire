import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { AREA_HINT, normalizeArea } from './area.ts';
import { configError, usageError } from './errors.ts';
import { DEFAULT_NEEDS_TAGS, NEEDS_KINDS, isNeedsKind } from './needs.ts';
import type { NeedsTags } from './needs.ts';

export const CONFIG_FILE = '.taskwire.json';

export const PROVIDERS = ['clickup', 'spoolwire'] as const;
export type Provider = (typeof PROVIDERS)[number];

// How agents should write tasks in this project (language, style). Guidance only: the CLI does not enforce it.
export interface TaskConventions {
  language?: string;
  instructions?: string;
  // Path, relative to .taskwire.json, of a markdown file that replaces the default task rules.
  rulesFile?: string;
}

interface BaseConfig {
  // Name of the task system account whose token this project uses; missing means the default token.
  account?: string;
  // The lists that belong to this project, for folders or projects shared by several. Missing means all of them.
  listIds?: string[];
  defaultListId?: string;
  // The tag of this project's tasks when several projects share the task list; missing means every task.
  area?: string;
  conventions?: TaskConventions;
}

export interface ClickUpConfig extends BaseConfig {
  provider: 'clickup';
  workspaceId?: string;
  folderId: string;
  // Tag names that replace the default needs tags (needs-decision, needs-test, needs-review), in lowercase like ClickUp.
  needsTags?: Partial<NeedsTags>;
}

export interface SpoolwireConfig extends BaseConfig {
  provider: 'spoolwire';
  // Required: the account registered on this machine for the server at url (see accounts.ts).
  account: string;
  // The address of the server: https, or http for localhost only, without a trailing slash.
  url: string;
  workspaceId: string;
  projectId: string;
}

export type ProjectConfig = ClickUpConfig | SpoolwireConfig;

const NUMERIC_ID = /^\d+$/;
const SPOOLWIRE_WORKSPACE_ID = /^w[a-z2-7]{12}$/;
const SPOOLWIRE_PROJECT_ID = /^p[a-z2-7]{12}$/;
const SPOOLWIRE_LIST_ID = /^l[a-z2-7]{12}$/;

// Account names end up in a Keychain service and an environment variable name, so they stay simple.
const ACCOUNT_NAME = /^[a-z0-9][a-z0-9-]*$/;
export const ACCOUNT_NAME_HINT = 'Use lowercase letters, digits and dashes, for example "acme"';

export function isAccountName(value: string): boolean {
  return ACCOUNT_NAME.test(value);
}

export function isSpoolwireProjectId(value: string): boolean {
  return SPOOLWIRE_PROJECT_ID.test(value);
}

export function isSpoolwireListId(value: string): boolean {
  return SPOOLWIRE_LIST_ID.test(value);
}

export function findConfig(startDir: string): { path: string; config: ProjectConfig } | null {
  const path = findConfigPath(startDir);
  return path === null ? null : { path, config: parseConfig(readFileSync(path, 'utf8'), path) };
}

// The nearest .taskwire.json in the folder or its parents, without reading it.
export function findConfigPath(startDir: string): string | null {
  let dir = startDir;
  while (true) {
    const candidate = join(dir, CONFIG_FILE);
    if (existsSync(candidate)) return candidate;
    const parent = dirname(dir);
    if (parent === dir) return null;
    dir = parent;
  }
}

export function parseConfig(text: string, path: string): ProjectConfig {
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    throw configError(`${path} is not valid JSON`);
  }
  if (typeof data !== 'object' || data === null || Array.isArray(data)) {
    throw configError(`${path} must contain a JSON object`);
  }
  const raw = data as Record<string, unknown>;
  const provider = parseProvider(raw.provider, path);
  return provider === 'spoolwire' ? parseSpoolwire(raw, path) : parseClickUp(raw, path);
}

// The keys are set in the order of the file (provider, folderId, account, workspaceId, listIds, defaultListId,
// area, needsTags, conventions), so that "area set" rewrites the file as it was and the first error is stable.
function parseClickUp(raw: Record<string, unknown>, path: string): ClickUpConfig {
  const config: ClickUpConfig = {
    provider: 'clickup',
    folderId: checkId(raw.folderId, 'folderId', path, 'Run "taskwire folders" to find the folder id'),
  };
  if (raw.account !== undefined) {
    config.account = parseAccount(raw.account, path);
  }
  if (raw.workspaceId !== undefined) {
    config.workspaceId = checkId(raw.workspaceId, 'workspaceId', path, 'Run "taskwire init --force" to rewrite it');
  }
  parseLists(config, raw, path);
  if (raw.area !== undefined) {
    config.area = parseArea(raw.area, path);
  }
  if (raw.needsTags !== undefined) {
    config.needsTags = parseNeedsTags(raw.needsTags, path);
  }
  parseConventionsField(config, raw, path);
  return config;
}

function parseSpoolwire(raw: Record<string, unknown>, path: string): SpoolwireConfig {
  if (raw.folderId !== undefined) {
    throw configError(`${path}: "folderId" is a ClickUp field: spoolwire projects use "projectId"`);
  }
  if (raw.needsTags !== undefined) {
    throw configError(`${path}: "needsTags" is not used by spoolwire: needs is a field there`);
  }
  // The account binds the agent key to the server registered on this machine, so a repository cannot pick the server.
  if (raw.account === undefined) {
    throw configError(
      `${path}: "account" is required for spoolwire projects: it names the agent key in the Keychain`,
      'Example: "account": "spoolwire". Only the user registers spoolwire accounts on this machine, after checking the server address',
    );
  }
  const config: SpoolwireConfig = {
    provider: 'spoolwire',
    account: parseAccount(raw.account, path),
    url: parseUrl(raw.url, path),
    workspaceId: checkSpoolwireId(raw.workspaceId, SPOOLWIRE_WORKSPACE_ID, 'workspaceId', path),
    projectId: checkSpoolwireId(raw.projectId, SPOOLWIRE_PROJECT_ID, 'projectId', path),
  };
  parseLists(config, raw, path);
  if (raw.area !== undefined) {
    config.area = parseArea(raw.area, path);
  }
  parseConventionsField(config, raw, path);
  return config;
}

function parseLists(config: ProjectConfig, raw: Record<string, unknown>, path: string): void {
  if (raw.listIds !== undefined) {
    config.listIds = parseListIds(raw.listIds, path, config.provider);
  }
  if (raw.defaultListId !== undefined) {
    config.defaultListId = parseDefaultListId(raw.defaultListId, path, config.provider);
    if (config.listIds !== undefined && !config.listIds.includes(config.defaultListId)) {
      throw configError(`${path}: "defaultListId" must be one of "listIds"`, 'Add it to "listIds" or pick one of them');
    }
  }
}

function parseConventionsField(config: ProjectConfig, raw: Record<string, unknown>, path: string): void {
  if (raw.conventions === undefined) return;
  const parsed = parseConventions(raw.conventions, path);
  if (Object.keys(parsed).length > 0) config.conventions = parsed;
}

function parseUrl(value: unknown, path: string): string {
  const origin = spoolwireOrigin(value);
  if (origin === null) {
    throw configError(`${path}: "url" must be the address of the spoolwire server`, `Example: "url": "https://tasks.example.com". ${SPOOLWIRE_URL_RULE}`);
  }
  return origin;
}

export const SPOOLWIRE_URL_RULE = 'Use https, or http for localhost only';

// The origin of a spoolwire server address, or null when it is not one: https, or http for localhost only.
// The server lives at the root, so a path, query or fragment is a mistake.
export function spoolwireOrigin(value: unknown): string | null {
  if (typeof value !== 'string' || value !== value.trim() || value.includes('?') || value.includes('#')) return null;
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return null;
  }
  const local = url.hostname === 'localhost' || url.hostname === '127.0.0.1';
  const secure = url.protocol === 'https:' || (url.protocol === 'http:' && local);
  if (!secure || url.username !== '' || url.password !== '' || url.pathname !== '/') return null;
  return url.origin;
}

function checkSpoolwireId(value: unknown, pattern: RegExp, key: string, path: string): string {
  if (typeof value !== 'string' || !pattern.test(value)) {
    throw configError(`${path}: "${key}" must be a spoolwire id`, 'Check the id in spoolwire and fix it in the file');
  }
  return value;
}

function parseListIds(value: unknown, path: string, provider: Provider): string[] {
  const spoolwire = provider === 'spoolwire';
  const invalid = () => configError(
    `${path}: "listIds" must be a non empty array of distinct ${spoolwire ? 'spoolwire list ids' : 'numeric strings'}`,
    `Example: "listIds": ["${spoolwire ? 'labcdefabcdef' : '901234890'}"]. Run "taskwire lists" to find the list ids`,
  );
  if (!Array.isArray(value) || value.length === 0) throw invalid();
  const ids: string[] = [];
  for (const id of value as unknown[]) {
    if (typeof id !== 'string' || !isListId(id, provider) || ids.includes(id)) throw invalid();
    ids.push(id);
  }
  return ids;
}

function parseDefaultListId(value: unknown, path: string, provider: Provider): string {
  if (provider === 'spoolwire') {
    if (typeof value !== 'string' || !SPOOLWIRE_LIST_ID.test(value)) {
      throw configError(`${path}: "defaultListId" must be a spoolwire list id`, 'Run "taskwire lists" to find the list id');
    }
    return value;
  }
  return checkId(value, 'defaultListId', path, 'Run "taskwire lists" to find the list id');
}

function isListId(id: string, provider: Provider): boolean {
  return (provider === 'spoolwire' ? SPOOLWIRE_LIST_ID : NUMERIC_ID).test(id);
}

function parseArea(value: unknown, path: string): string {
  const tag = typeof value === 'string' ? normalizeArea(value) : null;
  if (tag === null) throw configError(`${path}: "area" must be one word`, AREA_HINT);
  return tag;
}

function parseAccount(value: unknown, path: string): string {
  if (typeof value !== 'string' || !isAccountName(value)) {
    throw configError(`${path}: "account" must be a simple name`, ACCOUNT_NAME_HINT);
  }
  return value;
}

function parseNeedsTags(value: unknown, path: string): Partial<NeedsTags> {
  const invalid = (reason: string) => configError(
    `${path}: "needsTags" ${reason}`,
    `Example: "needsTags": { "test": "to-test" }. Kinds: ${NEEDS_KINDS.join(', ')}`,
  );
  if (typeof value !== 'object' || value === null || Array.isArray(value)) throw invalid('must be an object');
  const renamed: Partial<NeedsTags> = {};
  for (const [kind, name] of Object.entries(value)) {
    if (!isNeedsKind(kind)) throw invalid(`has an unknown kind "${kind}"`);
    if (typeof name !== 'string' || name.trim() === '') throw invalid(`must give a non empty tag name for "${kind}"`);
    renamed[kind] = name.trim().toLowerCase();
  }
  const names = Object.values({ ...DEFAULT_NEEDS_TAGS, ...renamed });
  if (new Set(names).size !== names.length) throw invalid('must give each kind its own tag');
  return renamed;
}

function parseConventions(value: unknown, path: string): TaskConventions {
  const hint = 'Example: "conventions": { "language": "English", "instructions": "..." }';
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw configError(`${path}: "conventions" must be an object`, hint);
  }
  const { language, instructions, rulesFile } = value as Record<string, unknown>;
  const conventions: TaskConventions = {};
  if (language !== undefined) conventions.language = checkText(language, 'conventions.language', path, hint);
  if (instructions !== undefined) conventions.instructions = checkText(instructions, 'conventions.instructions', path, hint);
  if (rulesFile !== undefined) conventions.rulesFile = checkText(rulesFile, 'conventions.rulesFile', path, hint);
  return conventions;
}

function checkText(value: unknown, key: string, path: string, hint: string): string {
  if (typeof value !== 'string' || value.trim() === '') {
    throw configError(`${path}: "${key}" must be a non empty string`, hint);
  }
  return value;
}

function checkId(value: unknown, key: string, path: string, hint: string): string {
  if (typeof value !== 'string' || !NUMERIC_ID.test(value)) {
    throw configError(`${path}: "${key}" must be a numeric string`, hint);
  }
  return value;
}

function parseProvider(value: unknown, path: string): Provider {
  if (value === undefined) return 'clickup';
  const found = PROVIDERS.find((provider) => provider === value);
  if (found === undefined) {
    throw configError(`${path}: unsupported provider ${JSON.stringify(value)}`, `Supported providers: ${PROVIDERS.join(', ')}`);
  }
  return found;
}

// Conventions from the config file in dir, read leniently so that "init --force" can repair a broken file without losing them.
export function readConventions(dir: string): TaskConventions | undefined {
  const path = join(dir, CONFIG_FILE);
  if (!existsSync(path)) return undefined;
  try {
    const data: unknown = JSON.parse(readFileSync(path, 'utf8'));
    if (typeof data !== 'object' || data === null || !('conventions' in data)) return undefined;
    const conventions = parseConventions(data.conventions, path);
    return Object.keys(conventions).length > 0 ? conventions : undefined;
  } catch {
    return undefined;
  }
}

// The account of the config file in dir, read leniently like readConventions, so that commands run before
// or without a valid config (whoami, init --force) still use the project's token.
export function readAccount(dir: string): string | undefined {
  const path = join(dir, CONFIG_FILE);
  if (!existsSync(path)) return undefined;
  try {
    const data: unknown = JSON.parse(readFileSync(path, 'utf8'));
    if (typeof data !== 'object' || data === null || !('account' in data)) return undefined;
    return parseAccount(data.account, path);
  } catch {
    return undefined;
  }
}

// What the nearest config file says about a spoolwire project, read leniently like readAccount, so that the setup
// commands (whoami, folders, init --force) follow the project's provider even when the file is damaged.
// Undefined when there is no file or it is not for spoolwire (ClickUp is the default). The url is undefined
// when it is not a valid server address: the setup commands then use the registered server.
export function readSpoolwireHints(dir: string): { account: string | undefined; url: string | undefined } | undefined {
  const path = findConfigPath(dir);
  if (path === null) return undefined;
  try {
    const data: unknown = JSON.parse(readFileSync(path, 'utf8'));
    if (typeof data !== 'object' || data === null || !('provider' in data) || data.provider !== 'spoolwire') return undefined;
    const account = 'account' in data && typeof data.account === 'string' && isAccountName(data.account) ? data.account : undefined;
    const url = 'url' in data ? spoolwireOrigin(data.url) : null;
    return { account, url: url ?? undefined };
  } catch {
    return undefined;
  }
}

// The area of the config file in dir, read leniently like readConventions, so that "init --force" keeps it.
export function readArea(dir: string): string | undefined {
  const path = join(dir, CONFIG_FILE);
  if (!existsSync(path)) return undefined;
  try {
    const data: unknown = JSON.parse(readFileSync(path, 'utf8'));
    if (typeof data !== 'object' || data === null || !('area' in data)) return undefined;
    return parseArea(data.area, path);
  } catch {
    return undefined;
  }
}

// The listIds of the config file in dir when it is for the same ClickUp folder or spoolwire project (scopeId),
// read leniently like readConventions.
export function readListIds(dir: string, scopeId: string): string[] | undefined {
  const path = join(dir, CONFIG_FILE);
  if (!existsSync(path)) return undefined;
  try {
    const data: unknown = JSON.parse(readFileSync(path, 'utf8'));
    if (typeof data !== 'object' || data === null || !('listIds' in data)) return undefined;
    const spoolwire = 'provider' in data && data.provider === 'spoolwire';
    const savedScope = spoolwire ? ('projectId' in data ? data.projectId : undefined) : ('folderId' in data ? data.folderId : undefined);
    return savedScope === scopeId ? parseListIds(data.listIds, path, spoolwire ? 'spoolwire' : 'clickup') : undefined;
  } catch {
    return undefined;
  }
}

export function writeConfig(dir: string, config: ProjectConfig, force: boolean): string {
  const path = join(dir, CONFIG_FILE);
  if (existsSync(path) && !force) {
    throw usageError(`${CONFIG_FILE} already exists in ${dir}`, 'Use --force to overwrite it');
  }
  writeFileSync(path, `${JSON.stringify(config.provider === 'spoolwire' ? inFileOrder(config) : config, null, 2)}\n`);
  return path;
}

// The keys of a spoolwire config in the order the file shows them; keys left undefined are not written.
function inFileOrder(config: SpoolwireConfig): SpoolwireConfig {
  return {
    provider: config.provider,
    account: config.account,
    url: config.url,
    workspaceId: config.workspaceId,
    projectId: config.projectId,
    listIds: config.listIds,
    defaultListId: config.defaultListId,
    area: config.area,
    conventions: config.conventions,
  };
}
