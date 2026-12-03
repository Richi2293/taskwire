import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { isAccountName, spoolwireOrigin } from './config.ts';
import type { ProjectConfig } from './config.ts';
import { configError } from './errors.ts';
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
const FIX_HINT = 'Fix the file, or register the account again with "taskwire account add <name> --provider spoolwire --url <url> --force"';

export function accountsFilePath(env: Record<string, string | undefined>): string | null {
  return machineFilePath(env, ACCOUNTS_FILE);
}

// The valid accounts of the file, and what is wrong with the others.
function parseAccounts(path: string): { accounts: Record<string, RegisteredAccount>; problems: string[] } {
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
  const { accounts, problems } = parseAccounts(path);
  if (problems.length > 0) throw configError(`${path} ${problems[0]}`, FIX_HINT);
  return { accounts };
}

// For display only: the valid accounts, with a warning for each problem.
export function readAccountsLeniently(path: string, warn: (message: string, hint?: string) => void): AccountsFile {
  const { accounts, problems } = parseAccounts(path);
  for (const problem of problems) warn(`${path} ${problem}`, FIX_HINT);
  return { accounts };
}

export function writeAccounts(path: string, data: AccountsFile): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, `${JSON.stringify(data, null, 2)}\n`);
}

// Runs before the token is read. A spoolwire project needs its account registered for the server of its config;
// any other project (ClickUp, or no config) must not use an account registered for spoolwire.
export function checkAccountBinding(path: string | null, config: ProjectConfig | null, account: string | undefined): void {
  if (config?.provider === 'spoolwire') {
    const name = account ?? config.account;
    if (path === null) throw configError('No home folder for the accounts file', NO_ACCOUNTS_HOME_HINT);
    const { accounts } = readAccounts(path);
    const add = `taskwire account add ${name} --provider spoolwire --url ${config.url}`;
    if (!hasKey(accounts, name)) throw configError(`spoolwire account "${name}" is not registered on this machine`, `Run: ${add}`);
    const registered = accounts[name].url;
    if (registered !== config.url) {
      throw configError(
        `Account "${name}" is registered for ${registered}, but this project points to ${config.url}`,
        `Check the "url" in .taskwire.json. If the server really moved, run: ${add} --force`,
      );
    }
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
