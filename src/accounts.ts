import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { isAccountName, spoolwireOrigin } from './config.ts';
import type { ProjectConfig } from './config.ts';
import { configError, usageError } from './errors.ts';
import type { TaskwireError } from './errors.ts';
import { hasKey, machineFilePath } from './groups.ts';

// The spoolwire accounts of this machine, each bound to its server. The repository chooses the account,
// but only this file, written by the user, chooses where its agent key goes.
export interface RegisteredAccount {
  provider: 'spoolwire';
  // The origin of the server, as spoolwireOrigin returns it.
  url: string;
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
    if (valid && typeof url === 'string') accounts[name] = { provider: 'spoolwire', url };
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

// The server registered for a spoolwire account, read before its agent key. The setup commands run before a config
// exists, so this registration is the only source of their server address.
// The hint never gives the agent a command that registers a server: only the user chooses where a key may go.
export function registeredOrigin(path: string | null, account: string): string {
  if (path === null) throw configError('No home folder for the accounts file', NO_ACCOUNTS_HOME_HINT);
  const { accounts } = readAccounts(path);
  if (!hasKey(accounts, account)) {
    throw configError(
      `spoolwire account "${account}" is not registered on this machine`,
      'Stop and ask the user: only the user registers spoolwire accounts, after checking the server address. Agents never run "taskwire account add"',
    );
  }
  return accounts[account].url;
}

// The server of the project must be the one registered for its account.
export function checkProjectServer(name: string, registered: string, projectUrl: string): void {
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

// Runs before the token is read. A spoolwire project needs its account registered for the server of its config;
// any other project (ClickUp, or no config) must not use an account registered for spoolwire.
// The hints never give the agent a command that registers the project's server: a hostile repository could pick it.
export function checkAccountBinding(path: string | null, config: ProjectConfig | null, account: string | undefined): void {
  if (config?.provider === 'spoolwire') {
    const name = account ?? config.account;
    checkProjectServer(name, registeredOrigin(path, name), config.url);
    return;
  }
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
