import { copyFileSync } from 'node:fs';
import type { CommandInput } from '../args.ts';
import { flag, onePositional, optString, reqString } from '../args.ts';
import { NO_ACCOUNTS_HOME_HINT, inspectAccounts, readAccountsLeniently, writeAccounts } from '../accounts.ts';
import type { AccountsFile } from '../accounts.ts';
import { ACCOUNT_NAME_HINT, SPOOLWIRE_URL_RULE, isAccountName, isWorkspaceId, spoolwireOrigin } from '../config.ts';
import { configError, usageError } from '../errors.ts';
import { hasKey } from '../groups.ts';
import type { Context } from './context.ts';

export interface AccountOut {
  account: string;
  provider: 'spoolwire';
  url: string;
  workspaceId?: string;
}

// Registers the server of a spoolwire account: its agent key is then sent to that server only.
export function addAccount(ctx: Context, input: CommandInput): { path: string } & AccountOut {
  const name = onePositional(input, 'account name');
  if (!isAccountName(name)) throw usageError(`Invalid account name "${name}"`, ACCOUNT_NAME_HINT);
  if (reqString(input.values, 'provider') !== 'spoolwire') {
    throw usageError('Only spoolwire accounts are registered', 'A ClickUp account needs no registration: save its token in the Keychain');
  }
  const value = reqString(input.values, 'url');
  const url = spoolwireOrigin(value);
  if (url === null) throw usageError(`Invalid --url "${value}"`, `Pass the address of the spoolwire server, such as https://tasks.example.com. ${SPOOLWIRE_URL_RULE}`);
  const workspace = optString(input.values, 'workspace');
  if (workspace !== undefined && !isWorkspaceId(workspace)) throw usageError('Invalid --workspace identifier');
  const path = ctx.accountsPath;
  if (path === null) throw configError('No home folder for the accounts file', NO_ACCOUNTS_HOME_HINT);

  // --force also repairs a damaged file: it keeps the valid accounts and drops the others, with a warning.
  const force = flag(input.values, 'force');
  const { accounts, problems } = inspectAccounts(path);
  if (problems.length > 0 && !force) {
    throw usageError(`${path} ${problems[0]}`, 'Pass --force to rewrite it without the entries taskwire cannot read, or fix it');
  }
  if (problems.length > 0) {
    // The user may want back what is dropped, so the original is kept next to the file (replacing an older copy).
    const backup = `${path}.bak`;
    copyFileSync(path, backup);
    for (const problem of problems) ctx.warn(`${path} ${problem}`, `Dropped from the file; the original file is saved as ${backup}`);
  }
  const data: AccountsFile = { accounts };
  const existing = hasKey(data.accounts, name) ? data.accounts[name] : undefined;
  if (existing !== undefined && existing.url !== url && !force) {
    throw usageError(`Account "${name}" is already registered for ${existing.url}`, `Pass --force to point it to ${url}`);
  }
  const workspaceId = workspace ?? (existing?.url === url ? existing.workspaceId : undefined);
  if (existing?.workspaceId && existing.workspaceId !== workspaceId && !force) {
    throw usageError('The account already has a different workspace', 'Pass --force to change the workspace');
  }
  data.accounts[name] = { provider: 'spoolwire', url, workspaceId };
  writeAccounts(path, data);
  return { path, account: name, ...data.accounts[name] };
}

// The accounts registered on this machine; the keys stay in the Keychain.
export function listAccounts(ctx: Context): AccountOut[] {
  if (ctx.accountsPath === null) return [];
  const { accounts } = readAccountsLeniently(ctx.accountsPath, ctx.warn);
  return Object.entries(accounts).map(([account, entry]) => ({ account, ...entry }));
}
