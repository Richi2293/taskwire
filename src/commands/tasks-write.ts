import { readFileSync } from 'node:fs';
import type { CommandInput } from '../args.ts';
import { flag, onePositional, optString, optStrings, reqString } from '../args.ts';
import { normalizeTaskId } from '../backend.ts';
import type { Priority } from '../backend.ts';
import { localMidnightMs } from '../dates.ts';
import { usageError } from '../errors.ts';
import type { TaskSummary } from '../shape.ts';
import { parseNeeds, parsePriority, projectConfig, projectTagNames } from './context.ts';
import type { Context } from './context.ts';
import { readAreas } from './group-context.ts';

export function readDescription(input: CommandInput): string | undefined {
  const text = optString(input.values, 'description');
  const file = optString(input.values, 'description-file');
  if (text !== undefined && file !== undefined) {
    throw usageError('Use either --description or --description-file, not both');
  }
  if (file === undefined) return text;
  try {
    return readFileSync(file, 'utf8');
  } catch {
    throw usageError(`Cannot read description file ${file}`);
  }
}

// "none" clears a value, which only makes sense on a task that already has one.
function isClear(value: string): boolean {
  return value.trim().toLowerCase() === 'none';
}

function rejectClear(option: string, value: string | undefined): void {
  if (value !== undefined && isClear(value)) {
    throw usageError(`Invalid ${option} "${value}"`, `"none" clears the ${option}, so it works only with task update`);
  }
}

export async function createTask(ctx: Context, input: CommandInput): Promise<TaskSummary> {
  const config = projectConfig(ctx);
  const name = reqString(input.values, 'name');
  const description = readDescription(input);
  const status = optString(input.values, 'status');
  const priority = optString(input.values, 'priority');
  const due = optString(input.values, 'due');
  const parentId = optString(input.values, 'parent');
  const needsValue = optString(input.values, 'needs');
  const listId = optString(input.values, 'list');

  // Validate every local input before the first network call.
  rejectClear('priority', priority);
  rejectClear('due date', due);
  const priorityValue = priority === undefined ? undefined : parsePriority(priority);
  if (due !== undefined) localMidnightMs(due);
  const needs = needsValue === undefined ? undefined : parseNeeds(needsValue);
  const areas = readNewTaskAreas(ctx, input);
  if (listId === undefined && parentId === undefined && config.defaultListId === undefined) {
    throw usageError('No list given', 'Pass --list or set "defaultListId" in .taskwire.json');
  }

  const tags = projectTagNames(ctx, optStrings(input.values, 'tag'));
  for (const area of areas) if (!tags.includes(area)) tags.push(area);
  return ctx.backend.createTask({
    name,
    listId,
    parentId,
    description,
    status,
    priority: priorityValue,
    due,
    tags,
    assignees: optStrings(input.values, 'assignee'),
    needs,
  });
}

// The area tags of a new task: --area (repeatable, "none" for no area), or the project's area.
function readNewTaskAreas(ctx: Context, input: CommandInput): string[] {
  const values = optStrings(input.values, 'area');
  if (values.length === 0) {
    const { area } = projectConfig(ctx);
    return area === undefined ? [] : [area];
  }
  const none = values.filter((value) => value.trim().toLowerCase() === 'none');
  if (none.length === 0) return readAreas(ctx, values);
  if (none.length !== values.length) throw usageError('--area none means no area: do not pass it with other areas');
  return [];
}

// Checks --list and --parent before any network call and returns the normalized parent id, null for "none".
function readMove(input: CommandInput, taskId: string): { listId?: string; parentId?: string | null } {
  const listId = optString(input.values, 'list');
  const parent = optString(input.values, 'parent');
  if (parent === undefined) return { listId };
  if (listId !== undefined) {
    throw usageError('Use either --list or --parent, not both', 'A new parent already moves the task to the parent list');
  }
  if (isClear(parent)) return { parentId: null };
  const parentId = normalizeTaskId(parent);
  if (parentId === taskId) throw usageError(`Task ${taskId} cannot be a subtask of itself`);
  return { parentId };
}

export async function updateTask(ctx: Context, input: CommandInput): Promise<TaskSummary> {
  const taskId = normalizeTaskId(onePositional(input, 'task id'));
  const name = optString(input.values, 'name');
  const description = readDescription(input);
  const status = optString(input.values, 'status');
  const priority = optString(input.values, 'priority');
  const due = optString(input.values, 'due');
  const addTags = projectTagNames(ctx, optStrings(input.values, 'add-tag'));
  const removeTags = projectTagNames(ctx, optStrings(input.values, 'remove-tag'));
  const addAssignees = optStrings(input.values, 'add-assignee');
  const removeAssignees = optStrings(input.values, 'remove-assignee');
  const needsValue = optString(input.values, 'needs');
  const { listId, parentId } = readMove(input, taskId);
  const needs = needsValue === undefined ? undefined : parseNeeds(needsValue, 'none');

  let priorityValue: Priority | null | undefined;
  if (priority !== undefined) priorityValue = isClear(priority) ? null : parsePriority(priority);
  let dueValue: string | null | undefined;
  if (due !== undefined) dueValue = isClear(due) ? null : due;
  if (typeof dueValue === 'string') localMidnightMs(dueValue);
  const nothingToDo = [name, description, status, priority, due, listId, parentId, needs].every((v) => v === undefined) &&
    addTags.length + removeTags.length + addAssignees.length + removeAssignees.length === 0;
  if (nothingToDo) throw usageError('Nothing to update', 'Run "taskwire --help" to see the update options');

  return ctx.backend.updateTask(taskId, {
    name,
    description,
    status,
    priority: priorityValue,
    due: dueValue,
    addTags,
    removeTags,
    addAssignees,
    removeAssignees,
    needs: needs === 'none' ? null : needs,
    listId,
    parentId,
  });
}

export async function deleteTask(ctx: Context, input: CommandInput): Promise<{ deleted: string; name: string }> {
  const taskId = normalizeTaskId(onePositional(input, 'task id'));
  if (!flag(input.values, 'yes')) {
    throw usageError('Refusing to delete without --yes', 'Deleting is permanent: prefer moving the task to a closed status');
  }
  return ctx.backend.deleteTask(taskId);
}
