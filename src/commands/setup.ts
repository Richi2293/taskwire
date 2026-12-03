import type { CommandInput } from '../args.ts';
import { flag, optString, reqString } from '../args.ts';
import type { UserId } from '../backend.ts';
import { findWorkspaceId } from '../clickup-backend.ts';
import { readArea, readConventions, readListIds, writeConfig } from '../config.ts';
import type { ClickUpConfig, TaskConventions } from '../config.ts';
import { usageError } from '../errors.ts';
import { loadListInFolder } from '../guard.ts';
import { projectConfig } from './context.ts';
import type { Context } from './context.ts';
import { readAreaFlag, readConventionFlags, readScopeLists } from './init-flags.ts';
import { initSpoolwire, spoolwireFolders } from './setup-spoolwire.ts';
import type { InitResult } from './setup-spoolwire.ts';

interface Named {
  id: string;
  name: string;
}

export async function whoami(
  ctx: Context,
): Promise<{ id: UserId; username: string | null; email: string | null; account: string | null }> {
  const user = await ctx.backend.whoami();
  return { id: user.id, username: user.username, email: user.email, account: ctx.account };
}

// On spoolwire the folders are the projects: they have no space.
export async function folders(ctx: Context): Promise<{ id: string; name: string; space: string | null; workspace: string }[]> {
  if (ctx.spoolwire !== null) return spoolwireFolders(ctx.spoolwire);
  const { teams } = await ctx.client.request<{ teams: Named[] }>('GET', '/team');
  const rows: { id: string; name: string; space: string; workspace: string }[] = [];
  for (const team of teams) {
    const { spaces } = await ctx.client.request<{ spaces: Named[] }>('GET', `/team/${team.id}/space`);
    for (const space of spaces) {
      const { folders: found } = await ctx.client.request<{ folders: Named[] }>('GET', `/space/${space.id}/folder`);
      for (const folder of found) {
        rows.push({ id: folder.id, name: folder.name, space: space.name, workspace: team.name });
      }
    }
  }
  return rows;
}

export async function init(ctx: Context, input: CommandInput): Promise<InitResult> {
  if (ctx.spoolwire !== null) return initSpoolwire(ctx, ctx.spoolwire, input);
  const folderId = reqString(input.values, 'folder');
  if (!/^\d+$/.test(folderId)) throw usageError(`Invalid folder id "${folderId}"`, 'Run "taskwire folders" to see the ids');
  const listId = optString(input.values, 'list');
  const scopeListIds = readScopeLists(input, listId, (id) => /^\d+$/.test(id), 'Run "taskwire lists" to see the list ids');
  const newConventions = readConventionFlags(input);
  const newArea = readAreaFlag(input);
  const folder = await ctx.client.request<Named & { space: { id: string } }>('GET', `/folder/${folderId}`);
  const workspaceId = await findWorkspaceId(ctx.client, folder.space.id);

  // --force keeps the project lists of the same folder unless new ones are given.
  const listIds = scopeListIds ?? readListIds(ctx.cwd, folderId);
  if (listIds !== undefined) {
    for (const id of listIds) await loadListInFolder(ctx.client, id, folderId);
  }
  if (listId !== undefined) await loadListInFolder(ctx.client, listId, folderId, listIds);
  // With a single project list there is nothing to choose, so it is also the default list.
  const defaultListId = listId ?? (listIds?.length === 1 ? listIds[0] : undefined);

  const config: ClickUpConfig = { provider: 'clickup', workspaceId, folderId };
  // The account is --account, or the one already in the config when --force rewrites it.
  if (ctx.account !== null) config.account = ctx.account;
  if (listIds !== undefined) config.listIds = listIds;
  if (defaultListId !== undefined) config.defaultListId = defaultListId;
  // --force keeps the area already there unless --area replaces it.
  const area = newArea ?? readArea(ctx.cwd);
  if (area !== undefined) config.area = area;
  // --force keeps the conventions already there; --language and --instructions replace only their own field.
  const conventions: TaskConventions = { ...readConventions(ctx.cwd), ...newConventions };
  if (Object.keys(conventions).length > 0) config.conventions = conventions;
  const path = writeConfig(ctx.cwd, config, flag(input.values, 'force'));
  return { path, workspaceId, folderId, folderName: folder.name, listIds: listIds ?? null, defaultListId: defaultListId ?? null, area: area ?? null };
}

export const DEFAULT_LANGUAGE = 'English';

export function conventions(ctx: Context): { language: string; instructions: string | null } {
  const found = projectConfig(ctx).conventions;
  return { language: found?.language ?? DEFAULT_LANGUAGE, instructions: found?.instructions ?? null };
}
