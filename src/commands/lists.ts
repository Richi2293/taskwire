import type { CommandInput } from '../args.ts';
import { optString, reqString } from '../args.ts';
import { loadFolderLists } from '../clickup-backend.ts';
import { usageError } from '../errors.ts';
import { toList } from '../shape.ts';
import type { ListOut } from '../shape.ts';
import { projectConfig } from './context.ts';
import type { Context } from './context.ts';
import { spoolwireProjectLists } from './setup-spoolwire.ts';

export async function listLists(ctx: Context, input: CommandInput): Promise<ListOut[]> {
  const folderId = optString(input.values, 'folder');
  if (folderId === undefined) return ctx.backend.lists();
  if (ctx.spoolwire !== null) return spoolwireProjectLists(ctx, ctx.spoolwire, folderId);
  // Read only, so any folder is allowed: the setup guide shows the lists before init.
  if (!/^\d+$/.test(folderId)) throw usageError(`Invalid folder id "${folderId}"`, 'Run "taskwire folders" to see the ids');
  return (await loadFolderLists(ctx.client, folderId)).map(toList);
}

export async function createList(ctx: Context, input: CommandInput): Promise<ListOut> {
  const { listIds } = projectConfig(ctx);
  if (listIds !== undefined) {
    const providerName = ctx.backend.provider === 'clickup' ? 'ClickUp' : 'spoolwire';
    throw usageError(
      'This project is limited to the lists in "listIds", so taskwire does not create lists',
      `Create the list in ${providerName}, then add its id to "listIds" in .taskwire.json`,
    );
  }
  return ctx.backend.createList(reqString(input.values, 'name'));
}
