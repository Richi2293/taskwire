import { normalizeTaskId } from './backend.ts';
import type { AttachmentOut, Backend, TaskQuery } from './backend.ts';
import type { QueryValue, Warn } from './client.ts';
import type { SpoolwireClient } from './spoolwire-client.ts';
import type { ProjectConfig, SpoolwireConfig } from './config.ts';
import { localMidnightMs, msToLocalIso } from './dates.ts';
import { MISSING_CONFIG_HINT, configError, usageError } from './errors.ts';
import type { TaskwireError } from './errors.ts';
import type { ChecklistOut, ListOut, TaskDetail, TaskSummary } from './shape.ts';
import type { SpoolwireAttachment, SpoolwireComment, SpoolwireList, SpoolwireMe, SpoolwireTask, SpoolwireTaskDetail, SpoolwireTaskPage } from './spoolwire-types.ts';

export const SPOOLWIRE_MAX_PAGES = 50;
const PAGE_SIZE = 200;
const USER_ID = /^u[a-z2-7]{12}$/;

export function createSpoolwireBackend(client: SpoolwireClient, config: ProjectConfig | null, warn: Warn): Backend {
  const project = (): SpoolwireConfig => {
    if (config === null) throw configError('No .taskwire.json found for this project', MISSING_CONFIG_HINT);
    if (config.provider !== 'spoolwire') throw configError(`This project uses ${config.provider}, not spoolwire`);
    return config;
  };

  // A list of this project and, when the config sets listIds, one of those lists.
  const loadList = async (id: string): Promise<SpoolwireList> => {
    const { projectId, listIds } = project();
    const list = await client.request<SpoolwireList>('GET', `/lists/${encodeURIComponent(id)}`);
    if (list.projectId !== projectId) throw configError(`List ${id} is outside this project`, `Expected project ${projectId}, found ${list.projectId}`);
    if (listIds !== undefined && !listIds.includes(list.id)) throw outsideLists(`List ${id}`, listIds, list.id, list.name);
    return list;
  };

  const readTask = async (taskId: string, commentLimit?: number): Promise<SpoolwireTaskDetail> => {
    const id = normalizeTaskId(taskId);
    const { projectId, listIds } = project();
    const task = await client.request<SpoolwireTaskDetail>('GET', `/tasks/${encodeURIComponent(id)}`, {
      query: { comments: commentLimit },
    });
    if (task.projectId !== projectId) throw configError(`Task ${id} is outside this project`, `Expected project ${projectId}, found ${task.projectId}`);
    if (listIds !== undefined && !listIds.includes(task.list.id)) throw outsideLists(`Task ${id}`, listIds, task.list.id, task.list.name);
    return task;
  };

  // The guarded task of a write: the comments are not needed, so none are loaded.
  const loadTask = (taskId: string): Promise<SpoolwireTaskDetail> => readTask(taskId, 0);

  // The attachment, once the task it belongs to has passed the project guard.
  const loadAttachment = async (id: string): Promise<AttachmentOut> => {
    const attachment = toAttachmentOut(await client.request<SpoolwireAttachment>('GET', `/attachments/${encodeURIComponent(id)}`));
    await loadTask(attachment.taskId);
    return attachment;
  };

  // Loads the task and finds the checklist holding the item, so items of other tasks are refused.
  const findItem = async (itemId: string, taskId: string): Promise<{ checklist: ChecklistOut; item: ChecklistOut['items'][number] }> => {
    const task = await loadTask(taskId);
    for (const checklist of task.checklists) {
      const item = checklist.items.find((candidate) => candidate.id === itemId);
      if (item !== undefined) return { checklist, item };
    }
    throw usageError(`Checklist item ${itemId} is not in task ${task.id}`, `Run "taskwire task get ${task.id}" to see the item ids`);
  };

  const searchTasks = async (query: TaskQuery): Promise<TaskSummary[]> => {
    const { projectId, listIds } = project();
    const { limit, keep } = query;
    if (query.assignee !== undefined && query.assignee !== 'me' && !USER_ID.test(query.assignee)) {
      throw usageError(`Invalid assignee "${query.assignee}"`, 'Use "me" or a spoolwire user id');
    }
    if (query.listId !== undefined) await loadList(query.listId);
    const filters: Record<string, QueryValue | undefined> = {
      list: query.listId,
      status: query.status,
      tag: query.tags,
      assignee: query.assignee,
      needs: query.needs,
      includeClosed: query.includeClosed ? true : undefined,
      topLevel: query.topLevel ? true : undefined,
      search: query.words?.join(' '),
      dueBefore: query.dueBefore,
      dueAfter: query.dueAfter,
      limit: PAGE_SIZE,
    };

    let read = 0;
    const found: SpoolwireTask[] = [];
    let cursor: string | null = null;
    let complete = false;
    for (let page = 0; page < SPOOLWIRE_MAX_PAGES && !complete && found.length < limit; page++) {
      const response: SpoolwireTaskPage = await client.request<SpoolwireTaskPage>('GET', `/projects/${projectId}/tasks`, {
        query: { ...filters, cursor: cursor ?? undefined },
      });
      read += response.tasks.length;
      // The API filters by one list at most, so the lists of listIds are kept here.
      const owned = listIds === undefined ? response.tasks : response.tasks.filter((task) => listIds.includes(task.list.id));
      // Filtered here, so that the area adds to --tag instead of widening it.
      found.push(...(keep === null ? owned : owned.filter((task) => keep(task.tags))));
      cursor = response.nextCursor;
      complete = cursor === null;
    }
    if (!complete && found.length < limit) warn(`Stopped after ${read} tasks, there may be more`, query.truncatedHint);
    return found.slice(0, limit).map(toSummary);
  };

  return {
    provider: 'spoolwire',

    async whoami() {
      const { user } = await client.request<SpoolwireMe>('GET', '/me');
      return { id: user.id, username: user.name, email: user.email };
    },

    async lists() {
      const { projectId, listIds } = project();
      const { lists } = await client.request<{ lists: SpoolwireList[] }>('GET', `/projects/${projectId}/lists`);
      return (listIds === undefined ? lists : lists.filter((list) => listIds.includes(list.id))).map(toListOut);
    },

    tasks: searchTasks,

    async projectTags() {
      const { projectId, listIds } = project();
      // The endpoint counts every list of the project and has no list filter.
      if (listIds !== undefined) return null;
      const { tags } = await client.request<{ tags: { name: string; tasks: number }[] }>('GET', `/projects/${projectId}/tags`);
      return tags.map((tag) => ({ name: tag.name, tasks: tag.tasks }));
    },

    async task(id, commentLimit) {
      return toDetail(await readTask(id, commentLimit));
    },

    async createList(name) {
      const list = await client.request<SpoolwireList>('POST', `/projects/${project().projectId}/lists`, { body: { name } });
      return toListOut(list);
    },

    async createTask(input) {
      const { defaultListId } = project();
      checkAssignees(input.assignees);
      let listId = input.listId;
      let parent: SpoolwireTaskDetail | undefined;
      if (input.parentId !== undefined) {
        parent = await loadTask(input.parentId);
        listId = listId ?? parent.list.id;
      }
      const targetListId = listId ?? defaultListId;
      if (targetListId === undefined) throw usageError('No list given');
      const list = await loadList(targetListId);

      const body: Record<string, unknown> = { name: input.name };
      if (input.description !== undefined) body.description = input.description;
      if (input.status !== undefined) body.status = input.status;
      if (input.priority !== undefined) body.priority = input.priority;
      if (input.due !== undefined) body.due = input.due;
      if (input.tags.length > 0) body.tags = input.tags;
      if (input.assignees.length > 0) body.assignees = input.assignees;
      if (parent !== undefined) body.parent = parent.id;
      if (input.needs !== undefined) body.needs = input.needs;
      return toSummary(await client.request<SpoolwireTask>('POST', `/lists/${list.id}/tasks`, { body }));
    },

    async updateTask(id, change) {
      checkAssignees(change.addAssignees);
      checkAssignees(change.removeAssignees);
      const task = await loadTask(id);
      const list = change.listId === undefined ? undefined : await loadList(change.listId);
      if (list !== undefined && task.parent !== null) {
        throw usageError(
          `Task ${task.id} is a subtask and cannot be moved to another list on its own`,
          'Move its parent with --list, or give it another parent with --parent',
        );
      }
      const parent = typeof change.parentId === 'string' ? await loadTask(change.parentId) : undefined;

      // One request: spoolwire applies the whole change or none of it.
      const body: Record<string, unknown> = {};
      if (change.name !== undefined) body.name = change.name;
      if (change.description !== undefined) body.description = change.description;
      if (change.status !== undefined) body.status = change.status;
      if (change.priority !== undefined) body.priority = change.priority;
      if (change.due !== undefined) body.due = change.due;
      if (change.needs !== undefined) body.needs = change.needs;
      if (change.addTags.length > 0) body.addTags = change.addTags;
      if (change.removeTags.length > 0) body.removeTags = change.removeTags;
      if (change.addAssignees.length > 0) body.addAssignees = change.addAssignees;
      if (change.removeAssignees.length > 0) body.removeAssignees = change.removeAssignees;
      if (list !== undefined) body.listId = list.id;
      if (parent !== undefined) body.parentId = parent.id;
      if (change.parentId === null) body.parentId = null;
      return toSummary(await client.request<SpoolwireTask>('PATCH', `/tasks/${encodeURIComponent(task.id)}`, { body }));
    },

    async deleteTask(id) {
      const task = await loadTask(id);
      await client.request('DELETE', `/tasks/${encodeURIComponent(task.id)}`);
      return { deleted: task.id, name: task.name };
    },

    async addComment(taskId, text, assignee) {
      if (assignee !== undefined) checkAssignees([assignee]);
      const task = await loadTask(taskId);
      const body: { text: string; assignee?: string } = { text };
      if (assignee !== undefined) body.assignee = assignee;
      const created = await client.request<SpoolwireComment>('POST', `/tasks/${encodeURIComponent(task.id)}/comments`, { body });
      return { id: created.id, taskId: task.id };
    },

    async updateComment(commentId, taskId, change) {
      if (typeof change.assignee === 'string') checkAssignees([change.assignee]);
      const task = await loadTask(taskId);
      const { comments } = await client.request<{ comments: SpoolwireComment[] }>('GET', `/tasks/${encodeURIComponent(task.id)}/comments`);
      if (!comments.some((comment) => comment.id === commentId)) {
        throw usageError(`Comment ${commentId} is not in task ${task.id}`, `Run "taskwire task get ${task.id}" to see the comment ids`);
      }
      await client.request('PATCH', `/comments/${encodeURIComponent(commentId)}`, { body: change });
      return { id: commentId, taskId: task.id };
    },

    async addChecklist(taskId, name, items) {
      const task = await loadTask(taskId);
      const body: { name: string; items?: string[] } = { name };
      if (items.length > 0) body.items = items;
      return toChecklistOut(await client.request<ChecklistOut>('POST', `/tasks/${encodeURIComponent(task.id)}/checklists`, { body }));
    },

    async addChecklistItems(checklistId, taskId, items) {
      const task = await loadTask(taskId);
      if (!task.checklists.some((checklist) => checklist.id === checklistId)) {
        throw usageError(`Checklist ${checklistId} is not in task ${task.id}`, `Run "taskwire task get ${task.id}" to see the checklist ids`);
      }
      const updated = await client.request<ChecklistOut>('POST', `/checklists/${encodeURIComponent(checklistId)}/items`, { body: { names: items } });
      return toChecklistOut(updated);
    },

    async updateChecklistItem(itemId, taskId, change) {
      const { item } = await findItem(itemId, taskId);
      const body: { resolved?: boolean; name?: string } = {};
      if (change.resolved !== undefined) body.resolved = change.resolved;
      if (change.name !== undefined) body.name = change.name;
      return toChecklistOut(await client.request<ChecklistOut>('PATCH', `/checklist-items/${encodeURIComponent(item.id)}`, { body }));
    },

    async removeChecklistItem(itemId, taskId) {
      const { checklist, item } = await findItem(itemId, taskId);
      await client.request('DELETE', `/checklist-items/${encodeURIComponent(item.id)}`);
      return { removed: item.id, name: item.name, checklist: checklist.id };
    },

    async changeDependency(taskId, blockedBy, action) {
      const task = await loadTask(taskId);
      const blocker = await loadTask(blockedBy);
      const path = `/tasks/${encodeURIComponent(task.id)}/dependencies`;
      if (action === 'add') {
        await client.request('POST', path, { body: { blockedBy: blocker.id } });
      } else {
        await client.request('DELETE', `${path}/${encodeURIComponent(blocker.id)}`);
      }
      return { taskId: task.id, blockedBy: blocker.id, action };
    },

    async addAttachment(taskId, file, commentId) {
      const task = await loadTask(taskId);
      const query = { name: file.name, commentId };
      const created = await client.upload<SpoolwireAttachment>(`/tasks/${encodeURIComponent(task.id)}/attachments`, query, file);
      return toAttachmentOut(created);
    },

    async listAttachments(taskId) {
      const task = await loadTask(taskId);
      const { attachments } = await client.request<{ attachments: SpoolwireAttachment[] }>('GET', `/tasks/${encodeURIComponent(task.id)}/attachments`);
      return attachments.map(toAttachmentOut);
    },

    async downloadAttachment(id) {
      const attachment = await loadAttachment(id);
      const bytes = await client.download(`/attachments/${encodeURIComponent(attachment.id)}/content`);
      return { attachment, bytes };
    },

    async deleteAttachment(id) {
      const attachment = await loadAttachment(id);
      await client.request('DELETE', `/attachments/${encodeURIComponent(attachment.id)}`);
      return { deleted: attachment.id, name: attachment.name };
    },
  };
}

function toAttachmentOut(attachment: SpoolwireAttachment): AttachmentOut {
  const { id, taskId, commentId, name, contentType, size, author, createdAt } = attachment;
  return { id, taskId, commentId, name, contentType, size, author, createdAt };
}

// "me" or a spoolwire user id: anything else is refused before the first request.
function checkAssignees(values: string[]): void {
  for (const value of values) {
    if (value !== 'me' && !USER_ID.test(value)) throw usageError(`Invalid assignee "${value}"`, 'Use "me" or a spoolwire user id');
  }
}

function toChecklistOut(checklist: ChecklistOut): ChecklistOut {
  return {
    id: checklist.id,
    name: checklist.name,
    items: checklist.items.map((item) => ({ id: item.id, name: item.name, resolved: item.resolved })),
  };
}

function outsideLists(subject: string, listIds: readonly string[], foundId: string, foundName: string): TaskwireError {
  return configError(
    `${subject} is outside this project's lists`,
    `Expected one of ${listIds.join(', ')}, found ${foundId} (${foundName}). The project lists are "listIds" in .taskwire.json`,
  );
}

// spoolwire stores due days; taskwire prints local midnight of that day, as for ClickUp.
function dueOut(day: string | null): string | null {
  return day === null ? null : msToLocalIso(localMidnightMs(day));
}

// The keys in the order of the ClickUp output, without the spoolwire-only fields (projectId, createdAt).
export function toSummary(task: SpoolwireTask): TaskSummary {
  return {
    id: task.id,
    name: task.name,
    status: task.status,
    priority: task.priority,
    tags: task.tags,
    needs: task.needs,
    assignees: task.assignees.map((user) => ({ id: user.id, username: user.username })),
    due: dueOut(task.due),
    list: { id: task.list.id, name: task.list.name },
    parent: task.parent,
    blockedBy: task.blockedBy,
    url: task.url,
    updatedAt: task.updatedAt,
  };
}

// The ClickUp output plus the attachments, which only spoolwire has.
function toDetail(task: SpoolwireTaskDetail): TaskDetail {
  return {
    ...toSummary(task),
    description: task.description,
    subtasks: task.subtasks.map(toSummary),
    checklists: task.checklists.map((checklist) => ({
      id: checklist.id,
      name: checklist.name,
      items: checklist.items.map((item) => ({ id: item.id, name: item.name, resolved: item.resolved })),
    })),
    dependencies: { blockedBy: task.dependencies.blockedBy, blocking: task.dependencies.blocking },
    comments: task.comments.map((comment) => ({
      id: comment.id,
      author: comment.author,
      agent: comment.agent,
      date: comment.date,
      text: comment.text,
      resolved: comment.resolved,
      assignee: comment.assignee === null ? null : { id: comment.assignee.id, username: comment.assignee.username },
    })),
    attachments: task.attachments.map(toAttachmentOut),
  };
}

export function toListOut(list: SpoolwireList): ListOut {
  const { backlog, todo, inProgress, review, closed } = list.flow;
  return { id: list.id, name: list.name, statuses: list.statuses, flow: { backlog, todo, inProgress, review, closed } };
}
