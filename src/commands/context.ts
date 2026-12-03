import type { Backend, Priority } from '../backend.ts';
import type { Client, Warn } from '../client.ts';
import type { ProjectConfig } from '../config.ts';
import { MISSING_CONFIG_HINT, configError, usageError } from '../errors.ts';
import { DEFAULT_NEEDS_TAGS, NEEDS_KINDS, isNeedsKind } from '../needs.ts';
import type { NeedsKind } from '../needs.ts';
import type { SpoolwireClient } from '../spoolwire-client.ts';
import type { UpdateNotice } from '../update-check.ts';

export interface SpoolwireServer {
  client: SpoolwireClient;
  // The origin the client talks to: the one registered for the account, or the project's own, which must match it.
  url: string;
}

export interface Context {
  // The task system of the project: every task, list, comment and checklist goes through it.
  backend: Backend;
  // The ClickUp client, only for the setup commands of ClickUp projects (folders, init, lists --folder).
  client: Client;
  // The spoolwire server and its client, only for the setup commands of spoolwire projects; null on ClickUp.
  spoolwire: SpoolwireServer | null;
  config: ProjectConfig | null;
  // Where the config was found, to resolve paths written in it; null when the command reads no config.
  configPath: string | null;
  cwd: string;
  // The groups file of this machine (see groups.ts); null when no home folder is known.
  groupsPath: string | null;
  // The accounts file of this machine (see accounts.ts); null when no home folder is known.
  accountsPath: string | null;
  // The account whose token the command uses (--account, or the project's); null for the default token.
  account: string | null;
  warn: Warn;
  // Looks for a newer taskwire on npm; only the rules command uses it, since agents run it at the start of a session.
  checkUpdate: () => Promise<UpdateNotice | null>;
}

export function projectConfig(ctx: Context): ProjectConfig {
  if (ctx.config === null) throw configError('No .taskwire.json found for this project', MISSING_CONFIG_HINT);
  return ctx.config;
}

const PRIORITIES: readonly Priority[] = ['urgent', 'high', 'normal', 'low'];

export function parsePriority(value: string): Priority {
  const wanted = value.toLowerCase();
  const priority = PRIORITIES.find((candidate) => candidate === wanted);
  if (priority === undefined) throw usageError(`Invalid priority "${value}"`, 'Use urgent, high, normal or low');
  return priority;
}

// Both providers store tag names in lowercase: any other spelling finds no task and removes nothing, without an error.
export function tagNames(values: string[]): string[] {
  return values.map((value) => value.toLowerCase());
}

// The tag names of --tag, --add-tag or --remove-tag. On spoolwire needs is a field and never a tag,
// so a default needs tag name is refused instead of silently matching nothing.
export function projectTagNames(ctx: Context, values: string[]): string[] {
  const names = tagNames(values);
  if (ctx.config?.provider !== 'spoolwire') return names;
  const needsTags: string[] = Object.values(DEFAULT_NEEDS_TAGS);
  const found = names.find((name) => needsTags.includes(name));
  if (found !== undefined) {
    throw usageError(`"${found}" is a needs mark on ClickUp: spoolwire keeps needs as a field`, 'Use --needs <kind> (or --needs none to clear it)');
  }
  return names;
}

// Reads --needs; "none" (task update) or "any" (tasks) is accepted only when the command allows it.
export function parseNeeds<Extra extends string = never>(value: string, extra?: Extra): NeedsKind | Extra {
  const wanted = value.trim().toLowerCase();
  if (isNeedsKind(wanted)) return wanted;
  if (extra !== undefined && wanted === extra) return extra;
  const choices = extra === undefined ? `${NEEDS_KINDS.slice(0, -1).join(', ')} or ${NEEDS_KINDS.at(-1)}` : `${NEEDS_KINDS.join(', ')} or ${extra}`;
  throw usageError(`Invalid --needs "${value}"`, `Use ${choices}`);
}
