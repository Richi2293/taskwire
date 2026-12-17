import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { isAccountName, isWorkspaceId, spoolwireOrigin } from './config.ts';
import { configError, usageError } from './errors.ts';
import type { TaskwireError } from './errors.ts';
import { hasKey, machineFilePath } from './groups.ts';

/** A user-approved destination for a local key, optionally scoped to a workspace. */
export interface RegisteredAccount {
  provider: 'spoolwire';
  // The origin of the server, as spoolwireOrigin returns it.
  url: string;
  workspaceId?: string;
}

export interface AccountsFile {
  accounts: Record<string, RegisteredAccount>;
}

export const ACCOUNTS_FILE = 'accounts.json';
export const NO_ACCOUNTS_HOME_HINT = 'Set HOME, or TASKWIRE_HOME to the folder of the accounts file';

// No server address in it: the user, not the agent, decides where a key may go.
function fixHint(path: string): string {
  return `Stop and ask the user to fix or delete ${path}: only the user runs "taskwire account add ... --force"`;
}

export function accountsFilePath(env: Record<string, string | undefined>): string | null {
  return machineFilePath(env, ACCOUNTS_FILE);
}

// The valid accounts of the file, and what is wrong with the others.
export function inspectAccounts(path: string): { accounts: Record<string, RegisteredAccount>; problems: string[] } {
  const accounts: Record<string, RegisteredAccount> = {};
  if (!existsSync(path)) return { accounts, problems: [] };
  let data: unknown;
  try {
    data = JSON.parse(readFileSync(path, 'utf8'));
  } catch {
    return { accounts, problems: ['is not valid JSON'] };
  }
  if (!isRecord(data) || !isRecord(data.accounts)) return { accounts, problems: ['"accounts" must be an object'] };
  const problems: string[] = [];
  for (const [name, entry] of Object.entries(data.accounts)) {
    const url: unknown = isRecord(entry) ? entry.url : undefined;
    const valid = isAccountName(name) && isRecord(entry) && entry.provider === 'spoolwire' && spoolwireOrigin(url) === url;
    const workspaceId: unknown = isRecord(entry) ? entry.workspaceId : undefined;
    if (workspaceId !== undefined && !isWorkspaceId(workspaceId)) problems.push(`account "${name}" has an invalid workspaceId`);
    else if (valid && typeof url === 'string') accounts[name] = { provider: 'spoolwire', url, workspaceId };
    else problems.push(`account "${name}" must have the provider "spoolwire" and the address of its server as url`);
  }
  return { accounts, problems };
}

// For the checks before a token is read: any problem stops the command.
export function readAccounts(path: string): AccountsFile {
  const { accounts, problems } = inspectAccounts(path);
  if (problems.length > 0) throw configError(`${path} ${problems[0]}`, fixHint(path));
  return { accounts };
}

// For display and repair: the valid accounts, with a warning for each problem.
export function readAccountsLeniently(path: string, warn: (message: string, hint?: string) => void): AccountsFile {
  const { accounts, problems } = inspectAccounts(path);
  for (const problem of problems) warn(`${path} ${problem}`, fixHint(path));
  return { accounts };
}

export function writeAccounts(path: string, data: AccountsFile): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, `${JSON.stringify(data, null, 2)}\n`);
}

interface ProjectTarget {
  readonly url?: string;
  readonly workspaceId?: string;
}

/** Resolve one approved local identity before reading a key. Never probe multiple keys. */
export function resolveSpoolwireAccount(path: string | null, selected: string | undefined, target?: ProjectTarget) {
  if (path === null) throw configError('No home folder for the accounts file', NO_ACCOUNTS_HOME_HINT);
  const { accounts } = readAccounts(path);
  const name = selected ?? matchAccount(accounts, target);
  if (!hasKey(accounts, name)) {
    throw configError(
      `spoolwire account "${name}" is not registered on this machine`,
      'Stop and ask the user: only the user registers spoolwire accounts, after checking the server address. Agents never run "taskwire account add"',
    );
  }
  const entry = accounts[name];
  if (target?.url !== undefined) checkProjectServer(name, entry.url, target.url);
  if (entry.workspaceId && target?.workspaceId && entry.workspaceId !== target.workspaceId) {
    throw configError(`Account "${name}" belongs to a different workspace`, 'Ask the user which local account to use');
  }
  return { name, url: entry.url, workspaceId: target?.workspaceId ?? entry.workspaceId };
}

function matchAccount(accounts: AccountsFile['accounts'], target?: ProjectTarget): string {
  if (!target?.url) throw accountRequiredError();
  const candidates = Object.keys(accounts).filter(name => accounts[name].url === target.url);
  const exact = candidates.filter(name => target.workspaceId && accounts[name].workspaceId === target.workspaceId);
  const matches = exact.length ? exact : candidates.filter(name => !accounts[name].workspaceId);
  if (matches.length === 0) {
    throw configError('No matching spoolwire account is registered on this machine',
      'Stop and ask the user to check the registered server and workspace. Do not change the registration');
  }
  if (matches.length > 1) {
    throw configError('Multiple local accounts match this spoolwire project',
      'Ask the user which account to select with --account <name>. Use "taskwire accounts" to list them');
  }
  return matches[0];
}

// The server of the project must be the one registered for its account.
function checkProjectServer(name: string, registered: string, projectUrl: string): void {
  if (registered !== projectUrl) {
    throw configError(
      `Account "${name}" is registered for ${registered}, but this project points to ${projectUrl}`,
      'Stop and tell the user: this project may send the agent key to another server. Do not change the registration',
    );
  }
}

// The error of a spoolwire command that has no account to pick the agent key and the server.
export function accountRequiredError(): TaskwireError {
  return usageError('--provider spoolwire needs --account <name>', 'Ask the user which spoolwire account this project uses: "taskwire accounts" lists them');
}

/** A ClickUp command must never receive a spoolwire key. */
export function checkClickUpAccount(path: string | null, account: string | undefined): void {
  if (account === undefined || path === null || !existsSync(path)) return;
  if (hasKey(readAccounts(path).accounts, account)) {
    throw configError(
      `Account "${account}" is a spoolwire account: its agent key is never sent to ClickUp`,
      'Use a ClickUp account for this project, or no account for the default token',
    );
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
