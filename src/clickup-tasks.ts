import { foldText } from './backend.ts';
import type { NewTaskInput, Priority, TaskChangeInput, TaskQuery } from './backend.ts';
import type { ClickUpScope } from './clickup-backend.ts';
import type { QueryValue } from './client.ts';
import type { RawList, RawTask } from './clickup-types.ts';
import { localMidnightMs, nextLocalMidnightMs } from './dates.ts';
import { EXIT, TaskwireError, usageError } from './errors.ts';
import { NEEDS_KINDS, needsFromTags } from './needs.ts';
import type { NeedsKind, NeedsTags } from './needs.ts';
import { toTask } from './shape.ts';
import type { TaskSummary } from './shape.ts';

export const MAX_PAGES = 50;
const PAGE_SIZE = 100;

const PRIORITY_NUMBERS: Record<Priority, number> = { urgent: 1, high: 2, normal: 3, low: 4 };

export async function searchTasks(scope: ClickUpScope, query: TaskQuery): Promise<TaskSummary[]> {
  const { folderId, listIds } = scope.config();
  const needsTags = scope.needsTags();
  const { listId, status, needs, limit, keep, words } = query;
  const filters: Record<string, QueryValue | undefined> = {
    statuses: status === undefined ? undefined : [status],
    tags: query.tags,
    // Both bounds leave the given day out: before its midnight, or from the next day's midnight.
    due_date_lt: query.dueBefore === undefined ? undefined : localMidnightMs(query.dueBefore),
    due_date_gt: query.dueAfter === undefined ? undefined : nextLocalMidnightMs(query.dueAfter) - 1,
    assignees: query.assignee === undefined ? undefined : [await scope.resolveAssignee(query.assignee)],
    include_closed: query.includeClosed,
    subtasks: !query.topLevel,
  };

  let path: string;
  let list: RawList | undefined;
  if (listId !== undefined) {
    list = await scope.loadList(listId);
    path = `/list/${listId}/task`;
  } else {
    path = `/team/${await scope.workspaceId()}/task`;
    if (listIds === undefined) {
      filters.project_ids = [folderId];
    } else {
      filters.list_ids = listIds;
    }
  }

  let read = 0;
  const found: RawTask[] = [];
  let complete = false;
  for (let page = 0; page < MAX_PAGES && !complete && found.length < limit; page++) {
    const response = await scope.client.request<{ tasks: RawTask[]; last_page?: boolean }>('GET', path, {
      query: { ...filters, page },
    });
    read += response.tasks.length;
    // list_ids may also return tasks that only show in a project list, while their home list belongs to another project.
    const owned = listIds === undefined ? response.tasks : response.tasks.filter((task) => listIds.includes(task.list.id));
    // Filtered here, so that the area adds to --tag instead of widening it.
    const kept = keep === null ? owned : owned.filter((task) => keep(task.tags.map((tag) => tag.name)));
    const matching = words === undefined ? kept : kept.filter((task) => matchesAllWords(task, words));
    // Filtered here, like --search, so that "any" and --tag keep their meaning.
    found.push(...(needs === undefined ? matching : matching.filter((task) => matchesNeeds(task, needs, needsTags))));
    complete = response.last_page === true || response.tasks.length < PAGE_SIZE;
  }
  if (!complete && found.length < limit) {
    scope.warn(`Stopped after ${read} tasks, there may be more`, query.truncatedHint);
  }
  // ClickUp answers an unknown status or list with no tasks, so a typo would look like an empty result.
  const checkLists = read === 0 && (status !== undefined || (list === undefined && listIds !== undefined));
  if (checkLists) {
    const lists = list === undefined ? await scope.projectLists() : [list];
    if (status !== undefined) assertStatusExists(lists, status);
  }
  return found.slice(0, limit).map((task) => toTask(task, needsTags));
}

function matchesNeeds(task: RawTask, wanted: NeedsKind | 'any', needsTags: NeedsTags): boolean {
  const needs = needsFromTags(task.tags.map((tag) => tag.name), needsTags);
  return wanted === 'any' ? needs !== null : needs === wanted;
}

// ClickUp has no text search in its API, so taskwire filters the tasks it reads.
function matchesAllWords(task: RawTask, words: string[]): boolean {
  const text = foldText(`${task.name}\n${task.text_content ?? ''}`);
  return words.every((word) => text.includes(word));
}

function assertStatusExists(lists: RawList[], wanted: string): void {
  const statuses = [...new Set(lists.flatMap((list) => (list.statuses ?? []).map((s) => s.status)))];
  if (statuses.some((status) => status.toLowerCase() === wanted.trim().toLowerCase())) return;
  throw usageError(`Status "${wanted}" does not exist in this project's lists`, `Valid statuses: ${statuses.join(', ')}`);
}

function matchStatus(list: RawList, wanted: string): string {
  const statuses = (list.statuses ?? []).map((s) => s.status);
  const found = statuses.find((status) => status.toLowerCase() === wanted.trim().toLowerCase());
  if (found === undefined) {
    throw usageError(`Status "${wanted}" does not exist in list "${list.name}"`, `Valid statuses: ${statuses.join(', ')}`);
  }
  return found;
}

export async function createTask(scope: ClickUpScope, input: NewTaskInput): Promise<TaskSummary> {
  let listId = input.listId;
  let parent: RawTask | undefined;
  if (input.parentId !== undefined) {
    parent = await scope.loadTask(input.parentId);
    listId = listId ?? parent.list.id;
  }
  const targetListId = listId ?? scope.config().defaultListId;
  if (targetListId === undefined) throw usageError('No list given');
  const list = await scope.loadList(targetListId);

  const assignees: number[] = [];
  for (const value of input.assignees) assignees.push(await scope.resolveAssignee(value));
  const tags = [...input.tags];
  const needsTags = scope.needsTags();
  if (input.needs !== undefined && !tags.includes(needsTags[input.needs])) tags.push(needsTags[input.needs]);

  const body: Record<string, unknown> = { name: input.name };
  if (input.description !== undefined) body.markdown_content = input.description;
  if (input.status !== undefined) body.status = matchStatus(list, input.status);
  if (input.priority !== undefined) body.priority = PRIORITY_NUMBERS[input.priority];
  if (tags.length > 0) body.tags = tags;
  if (assignees.length > 0) body.assignees = assignees;
  if (input.due !== undefined) {
    body.due_date = localMidnightMs(input.due);
    body.due_date_time = false;
  }
  if (parent !== undefined) body.parent = parent.id;

  const created = await scope.client.request<RawTask>('POST', `/list/${list.id}/task`, { body });
  return toTask(created, needsTags);
}

export async function updateTask(scope: ClickUpScope, id: string, change: TaskChangeInput): Promise<TaskSummary> {
  if (change.parentId === null) {
    throw usageError('A subtask cannot be detached from its parent here', 'The ClickUp API does not support it: do it in the ClickUp UI');
  }
  const task = await scope.loadTask(id);
  const path = `/task/${encodeURIComponent(task.id)}`;
  const targetList = change.listId === undefined ? undefined : await scope.loadList(change.listId);
  if (targetList !== undefined && task.parent !== null) {
    throw usageError(
      `Task ${task.id} is a subtask and cannot be moved to another list on its own`,
      'Move its parent with --list, or give it another parent with --parent',
    );
  }
  const parent = change.parentId === undefined ? undefined : await scope.loadTask(change.parentId);

  const body: Record<string, unknown> = {};
  if (change.name !== undefined) body.name = change.name;
  if (change.description !== undefined) body.markdown_content = change.description;
  if (change.status !== undefined) {
    // After a move the status must exist in the list the task ends up in.
    const list = targetList ?? (await scope.client.request<RawList>('GET', `/list/${parent?.list.id ?? task.list.id}`));
    body.status = matchStatus(list, change.status);
  }
  if (parent !== undefined) body.parent = parent.id;
  if (change.priority !== undefined) body.priority = change.priority === null ? null : PRIORITY_NUMBERS[change.priority];
  if (change.due === null) {
    body.due_date = null;
  } else if (change.due !== undefined) {
    body.due_date = localMidnightMs(change.due);
    body.due_date_time = false;
  }
  if (change.addAssignees.length + change.removeAssignees.length > 0) {
    const add: number[] = [];
    const rem: number[] = [];
    for (const value of change.addAssignees) add.push(await scope.resolveAssignee(value));
    for (const value of change.removeAssignees) rem.push(await scope.resolveAssignee(value));
    body.assignees = { add, rem };
  }

  const steps: UpdateStep[] = [];
  if (targetList !== undefined) {
    // Only the v3 API can change the list of a task; its subtasks follow it.
    const movePath = `/workspaces/${await scope.workspaceId()}/tasks/${encodeURIComponent(task.id)}/home_list/${targetList.id}`;
    steps.push({ label: `move to list "${targetList.name}"`, apply: () => scope.client.request('PUT', movePath, { api: 'v3' }) });
  }
  if (Object.keys(body).length > 0) {
    steps.push({ label: 'fields', apply: () => scope.client.request('PUT', path, { body }) });
  }
  const needsTags = scope.needsTags();
  const addTags = [...change.addTags];
  const removeTags = [...change.removeTags];
  if (change.needs !== undefined) {
    // Only one needs tag at a time: the chosen one stays or is added, the others the task has are removed.
    const current = task.tags.map((tag) => tag.name);
    for (const kind of NEEDS_KINDS) {
      const tag = needsTags[kind];
      if (kind === change.needs && !current.includes(tag) && !addTags.includes(tag)) addTags.push(tag);
      if (kind !== change.needs && current.includes(tag) && !removeTags.includes(tag)) removeTags.push(tag);
    }
  }
  for (const tag of addTags) {
    steps.push({ label: `add tag "${tag}"`, apply: () => scope.client.request('POST', `${path}/tag/${encodeURIComponent(tag)}`) });
  }
  for (const tag of removeTags) {
    steps.push({ label: `remove tag "${tag}"`, apply: () => scope.client.request('DELETE', `${path}/tag/${encodeURIComponent(tag)}`) });
  }
  await applySteps(task.id, steps);

  return toTask(await scope.loadTask(task.id), needsTags);
}

interface UpdateStep {
  label: string;
  apply: () => Promise<unknown>;
}

// ClickUp changes tags one call at a time, so a failure after the first call leaves the task partly updated.
async function applySteps(taskId: string, steps: UpdateStep[]): Promise<void> {
  for (const [index, step] of steps.entries()) {
    try {
      await step.apply();
    } catch (error) {
      if (index === 0) throw error;
      const reason = error instanceof Error ? error.message : String(error);
      const exitCode = error instanceof TaskwireError ? error.exitCode : EXIT.api;
      const labels = (list: UpdateStep[]) => list.map((s) => s.label).join(', ');
      throw new TaskwireError(
        `Task ${taskId} was partly updated: ${step.label} failed with ${reason}`,
        exitCode,
        `Applied: ${labels(steps.slice(0, index))}. Not applied: ${labels(steps.slice(index))}`,
      );
    }
  }
}

export async function deleteTask(scope: ClickUpScope, id: string): Promise<{ deleted: string; name: string }> {
  const task = await scope.loadTask(id);
  await scope.client.request('DELETE', `/task/${encodeURIComponent(task.id)}`);
  return { deleted: task.id, name: task.name };
}
