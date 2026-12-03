import type { Backend } from './backend.ts';
import type { Client, Warn } from './client.ts';
import type { RawChecklist, RawChecklistItem, RawComment, RawList, RawTask, RawUser } from './clickup-types.ts';
import type { ClickUpConfig, ProjectConfig } from './config.ts';
import { MISSING_CONFIG_HINT, configError, usageError } from './errors.ts';
import { loadListInFolder, loadTaskInFolder } from './guard.ts';
import { DEFAULT_NEEDS_TAGS } from './needs.ts';
import type { NeedsTags } from './needs.ts';
import { toChecklist, toList, toTaskDetail } from './shape.ts';
import type { ChecklistOut } from './shape.ts';
import { createTask, deleteTask, searchTasks, updateTask } from './clickup-tasks.ts';

export const MAX_COMMENT_PAGES = 20;
const COMMENT_PAGE_SIZE = 25;

// What the ClickUp task functions share: the client and the project, with its guards.
export interface ClickUpScope {
  client: Client;
  warn: Warn;
  config: () => ClickUpConfig;
  // The needs tags of this project: the defaults, with the names renamed in .taskwire.json.
  needsTags: () => NeedsTags;
  // A task or list of this project: in its folder and, when the config sets listIds, in one of those lists.
  loadTask: (id: string) => Promise<RawTask>;
  loadList: (id: string) => Promise<RawList>;
  // The lists of the project, each loaded on its own to get its statuses.
  projectLists: () => Promise<RawList[]>;
  workspaceId: () => Promise<string>;
  resolveAssignee: (value: string) => Promise<number>;
}

export function createClickUpBackend(client: Client, config: ProjectConfig | null, warn: Warn): Backend {
  let currentUser: RawUser | undefined;

  const project = (): ClickUpConfig => {
    if (config === null) throw configError('No .taskwire.json found for this project', MISSING_CONFIG_HINT);
    if (config.provider !== 'clickup') throw configError(`This project uses ${config.provider}, not ClickUp`);
    return config;
  };

  const loadUser = async (): Promise<RawUser> => {
    if (currentUser !== undefined) return currentUser;
    const { user } = await client.request<{ user: RawUser }>('GET', '/user');
    currentUser = user;
    return user;
  };

  const scope: ClickUpScope = {
    client,
    warn,
    config: project,
    needsTags: () => ({ ...DEFAULT_NEEDS_TAGS, ...project().needsTags }),
    loadTask: (id) => {
      const { folderId, listIds } = project();
      return loadTaskInFolder(client, id, folderId, listIds);
    },
    loadList: (id) => {
      const { folderId, listIds } = project();
      return loadListInFolder(client, id, folderId, listIds);
    },
    projectLists: async () => {
      const { folderId, listIds } = project();
      if (listIds === undefined) return loadFolderLists(client, folderId);
      const detailed: RawList[] = [];
      for (const id of listIds) detailed.push(await scope.loadList(id));
      return detailed;
    },
    // Uses the workspaceId saved by init; older or hand-written configs fall back to a search.
    workspaceId: async () => {
      const { workspaceId, folderId } = project();
      if (workspaceId !== undefined) return workspaceId;
      const folder = await client.request<{ space: { id: string } }>('GET', `/folder/${folderId}`);
      return findWorkspaceId(client, folder.space.id);
    },
    resolveAssignee: async (value) => {
      if (value === 'me') return (await loadUser()).id;
      if (/^\d+$/.test(value)) return Number(value);
      throw usageError(`Invalid assignee "${value}"`, 'Use "me" or a numeric ClickUp user id');
    },
  };

  // Loads the task and finds the checklist holding the item, so items of other tasks are refused.
  const findItem = async (itemId: string, taskId: string): Promise<{ checklist: RawChecklist; item: RawChecklistItem }> => {
    const task = await scope.loadTask(taskId);
    for (const checklist of task.checklists ?? []) {
      const item = checklist.items.find((candidate) => candidate.id === itemId);
      if (item !== undefined) return { checklist, item };
    }
    throw usageError(`Checklist item ${itemId} is not in task ${task.id}`, `Run "taskwire task get ${task.id}" to see the item ids`);
  };

  const addItems = async (checklist: RawChecklist, items: string[]): Promise<ChecklistOut> => {
    let current = checklist;
    for (const item of items) {
      ({ checklist: current } = await client.request<{ checklist: RawChecklist }>('POST', `/checklist/${current.id}/checklist_item`, {
        body: { name: item },
      }));
    }
    return toChecklist(current);
  };

  return {
    provider: 'clickup',

    async whoami() {
      const user = await loadUser();
      return { id: user.id, username: user.username, email: user.email ?? null };
    },

    async lists() {
      return (await scope.projectLists()).map(toList);
    },

    async createList(name) {
      const list = await client.request<RawList>('POST', `/folder/${project().folderId}/list`, { body: { name } });
      return toList(list);
    },

    tasks: (query) => searchTasks(scope, query),

    async task(id, commentLimit) {
      const task = await scope.loadTask(id);
      const comments = commentLimit === 0 ? [] : await loadComments(scope, task.id, commentLimit);
      return toTaskDetail(task, comments, scope.needsTags());
    },

    // ClickUp has no such call: the tags of its space also belong to other folders and projects.
    projectTags: () => Promise.resolve(null),

    createTask: (input) => createTask(scope, input),
    updateTask: (id, change) => updateTask(scope, id, change),
    deleteTask: (id) => deleteTask(scope, id),

    async addComment(taskId, text, assignee) {
      if (assignee !== undefined) throw refuseCommentStates();
      const task = await scope.loadTask(taskId);
      const created = await client.request<{ id: string | number }>('POST', `/task/${encodeURIComponent(task.id)}/comment`, {
        // comment_markdown is rendered by ClickUp; comment_text would show the markdown as plain text.
        body: { comment_markdown: text, notify_all: false },
      });
      return { id: String(created.id), taskId: task.id };
    },

    async updateComment(commentId, taskId, change) {
      const { text } = change;
      if (change.resolved !== undefined || change.assignee !== undefined || text === undefined) throw refuseCommentStates();
      const task = await scope.loadTask(taskId);
      const comment = (await loadComments(scope, task.id)).find((candidate) => candidate.id === commentId);
      if (comment === undefined) {
        throw usageError(`Comment ${commentId} is not in task ${task.id}`, `Run "taskwire task get ${task.id}" to see the comment ids`);
      }
      // ClickUp requires assignee and resolved on every update: send the current values so only the text changes.
      const body: { comment_markdown: string; resolved: boolean; assignee?: number } = {
        comment_markdown: text,
        resolved: comment.resolved ?? false,
      };
      if (comment.assignee) body.assignee = comment.assignee.id;
      await client.request<unknown>('PUT', `/comment/${encodeURIComponent(commentId)}`, { body });
      return { id: commentId, taskId: task.id };
    },

    async addChecklist(taskId, name, items) {
      const task = await scope.loadTask(taskId);
      const { checklist } = await client.request<{ checklist: RawChecklist }>('POST', `/task/${encodeURIComponent(task.id)}/checklist`, {
        body: { name },
      });
      return addItems(checklist, items);
    },

    async addChecklistItems(checklistId, taskId, items) {
      const task = await scope.loadTask(taskId);
      const checklist = (task.checklists ?? []).find((candidate) => candidate.id === checklistId);
      if (checklist === undefined) {
        throw usageError(`Checklist ${checklistId} is not in task ${task.id}`, `Run "taskwire task get ${task.id}" to see the checklist ids`);
      }
      return addItems(checklist, items);
    },

    async updateChecklistItem(itemId, taskId, change) {
      const { checklist, item } = await findItem(itemId, taskId);
      const body: { resolved?: boolean; name?: string } = {};
      if (change.resolved !== undefined) body.resolved = change.resolved;
      if (change.name !== undefined) body.name = change.name;
      const updated = await client.request<{ checklist: RawChecklist }>(
        'PUT',
        `/checklist/${checklist.id}/checklist_item/${encodeURIComponent(item.id)}`,
        { body },
      );
      return toChecklist(updated.checklist);
    },

    async removeChecklistItem(itemId, taskId) {
      const { checklist, item } = await findItem(itemId, taskId);
      await client.request('DELETE', `/checklist/${checklist.id}/checklist_item/${encodeURIComponent(item.id)}`);
      return { removed: item.id, name: item.name, checklist: checklist.id };
    },

    async changeDependency(taskId, blockedBy, action) {
      const task = await scope.loadTask(taskId);
      const blocker = await scope.loadTask(blockedBy);
      const path = `/task/${encodeURIComponent(task.id)}/dependency`;
      if (action === 'add') {
        await client.request('POST', path, { body: { depends_on: blocker.id } });
      } else {
        await client.request('DELETE', path, { query: { depends_on: blocker.id } });
      }
      return { taskId: task.id, blockedBy: blocker.id, action };
    },

    addAttachment: refuseAttachments,
    listAttachments: refuseAttachments,
    downloadAttachment: refuseAttachments,
    deleteAttachment: refuseAttachments,
  };
}

function refuseCommentStates() {
  return usageError(
    'Resolving and assigning comments is not available on ClickUp',
    'Use --assignee, --resolved and --unresolved on a spoolwire project; on ClickUp a comment update takes only --text or --file',
  );
}

function refuseAttachments(): Promise<never> {
  return Promise.reject(
    usageError(
      'Attachments are not available on ClickUp',
      'The ClickUp free plan does not expose attachments to taskwire: use a spoolwire project for files',
    ),
  );
}

// The lists of any folder, each loaded on its own to get its statuses.
export async function loadFolderLists(client: Client, folderId: string): Promise<RawList[]> {
  const { lists } = await client.request<{ lists: RawList[] }>('GET', `/folder/${folderId}/list`);
  const detailed: RawList[] = [];
  for (const list of lists) {
    detailed.push(await client.request<RawList>('GET', `/list/${list.id}`));
  }
  return detailed;
}

// The workspace (ClickUp "team") that owns the given space. One workspace needs no search.
export async function findWorkspaceId(client: Client, spaceId: string): Promise<string> {
  const { teams } = await client.request<{ teams: { id: string; name: string }[] }>('GET', '/team');
  if (teams.length === 1) return teams[0].id;
  for (const team of teams) {
    const { spaces } = await client.request<{ spaces: { id: string }[] }>('GET', `/team/${team.id}/space`);
    if (spaces.some((space) => space.id === spaceId)) return team.id;
  }
  throw configError(`No ClickUp workspace contains space ${spaceId}`, 'Check the folder id with "taskwire folders"');
}

// ClickUp returns comments newest first, 25 at a time; older pages start from the oldest comment seen.
// With a limit, only the pages holding the most recent `limit` comments are read.
async function loadComments(scope: ClickUpScope, taskId: string, limit = Infinity): Promise<RawComment[]> {
  const path = `/task/${encodeURIComponent(taskId)}/comment`;
  const comments: RawComment[] = [];
  let complete = false;
  for (let page = 0; page < MAX_COMMENT_PAGES && !complete && comments.length < limit; page++) {
    const oldest = comments.at(-1);
    const query = oldest === undefined ? {} : { start: oldest.date, start_id: oldest.id };
    const response = await scope.client.request<{ comments: RawComment[] }>('GET', path, { query });
    comments.push(...response.comments);
    complete = response.comments.length < COMMENT_PAGE_SIZE;
  }
  if (!complete && comments.length < limit) {
    scope.warn(`Stopped after ${comments.length} comments, older ones are missing`, 'Open the task in ClickUp to read the full history');
  }
  return comments.slice(0, limit);
}
