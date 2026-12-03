import type { CommandInput } from '../args.ts';
import { flag, optString, reqString } from '../args.ts';
import { readArea, readConventions, readListIds, writeConfig } from '../config.ts';
import type { SpoolwireConfig, TaskConventions } from '../config.ts';
import { isSpoolwireListId, isSpoolwireProjectId } from '../config.ts';
import { usageError } from '../errors.ts';
import type { ListOut } from '../shape.ts';
import { toListOut } from '../spoolwire-backend.ts';
import type { SpoolwireList, SpoolwireMe } from '../spoolwire-types.ts';
import type { Context, SpoolwireServer } from './context.ts';
import { readAreaFlag, readConventionFlags, readScopeLists } from './init-flags.ts';

// The setup commands on spoolwire: the folders are its projects. They run before a config exists,
// so the server is the one registered for the account (see SpoolwireServer).

export interface InitResult {
  path: string;
  workspaceId: string;
  folderId: string;
  folderName: string;
  listIds: string[] | null;
  defaultListId: string | null;
  area: string | null;
}

function foldersHint(ctx: Context): string {
  return `Run "taskwire folders --provider spoolwire --account ${ctx.account ?? '<name>'}" to see the project ids`;
}

function checkProjectId(ctx: Context, id: string): void {
  if (!isSpoolwireProjectId(id)) throw usageError(`Invalid project id "${id}"`, foldersHint(ctx));
}

export async function spoolwireFolders(server: SpoolwireServer): Promise<{ id: string; name: string; space: null; workspace: string }[]> {
  const { workspace } = await server.client.request<SpoolwireMe>('GET', '/me');
  const { projects } = await server.client.request<{ projects: { id: string; name: string }[] }>('GET', '/projects');
  return projects.map((project) => ({ id: project.id, name: project.name, space: null, workspace: workspace.name }));
}

// Read only, so any project of the workspace is allowed: the setup guide shows the lists before init.
export async function spoolwireProjectLists(ctx: Context, server: SpoolwireServer, projectId: string): Promise<ListOut[]> {
  checkProjectId(ctx, projectId);
  const { lists } = await server.client.request<{ lists: SpoolwireList[] }>('GET', `/projects/${projectId}/lists`);
  return lists.map(toListOut);
}

export async function initSpoolwire(ctx: Context, server: SpoolwireServer, input: CommandInput): Promise<InitResult> {
  const projectId = reqString(input.values, 'folder');
  checkProjectId(ctx, projectId);
  if (ctx.account === null) throw usageError('--provider spoolwire needs --account <name>');
  const listId = optString(input.values, 'list');
  const listsHint = `Run "taskwire lists --folder ${projectId} --provider spoolwire --account ${ctx.account}" to see the list ids`;
  if (listId !== undefined && !isSpoolwireListId(listId)) throw usageError(`Invalid list id "${listId}"`, listsHint);
  const scopeListIds = readScopeLists(input, listId, isSpoolwireListId, listsHint);
  const newConventions = readConventionFlags(input);
  const newArea = readAreaFlag(input);

  const { workspace } = await server.client.request<SpoolwireMe>('GET', '/me');
  const project = await server.client.request<{ id: string; name: string }>('GET', `/projects/${projectId}`);
  const { lists } = await server.client.request<{ lists: SpoolwireList[] }>('GET', `/projects/${projectId}/lists`);

  // --force keeps the project lists of the same project unless new ones are given.
  const listIds = scopeListIds ?? readListIds(ctx.cwd, projectId);
  const inProject = (id: string): void => {
    if (!lists.some((list) => list.id === id)) throw usageError(`List ${id} is not in project ${project.name}`, listsHint);
  };
  for (const id of listIds ?? []) inProject(id);
  if (listId !== undefined) {
    inProject(listId);
    if (listIds !== undefined && !listIds.includes(listId)) {
      throw usageError(`The default list ${listId} is not one of the project lists`, 'Add it with --scope-list or pick one of them');
    }
  }
  // With a single project list there is nothing to choose, so it is also the default list.
  const defaultListId = listId ?? (listIds?.length === 1 ? listIds[0] : undefined);

  const config: SpoolwireConfig = {
    provider: 'spoolwire',
    account: ctx.account,
    url: server.url,
    workspaceId: workspace.id,
    projectId,
  };
  if (listIds !== undefined) config.listIds = listIds;
  if (defaultListId !== undefined) config.defaultListId = defaultListId;
  // --force keeps the area and the conventions already there; the flags replace only their own field.
  const area = newArea ?? readArea(ctx.cwd);
  if (area !== undefined) config.area = area;
  const conventions: TaskConventions = { ...readConventions(ctx.cwd), ...newConventions };
  if (Object.keys(conventions).length > 0) config.conventions = conventions;
  const path = writeConfig(ctx.cwd, config, flag(input.values, 'force'));
  return {
    path,
    workspaceId: workspace.id,
    folderId: projectId,
    folderName: project.name,
    listIds: listIds ?? null,
    defaultListId: defaultListId ?? null,
    area: area ?? null,
  };
}
