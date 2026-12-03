import type { CommandInput } from '../args.ts';
import { flag, onePositional, optString, optStrings } from '../args.ts';
import { foldText } from '../backend.ts';
import { localMidnightMs } from '../dates.ts';
import { configError, usageError } from '../errors.ts';
import type { TaskDetail, TaskSummary } from '../shape.ts';
import { parseNeeds, projectConfig, projectTagNames } from './context.ts';
import type { Context } from './context.ts';
import { NO_GROUP_HINT, projectGroup, readAreas } from './group-context.ts';

const NARROW_HINT = 'Narrow the query with --list, --status or --tag';

// truncatedHint lets commands built on this one suggest only the options they accept.
export async function listTasks(ctx: Context, input: CommandInput, truncatedHint = NARROW_HINT): Promise<TaskSummary[]> {
  const keep = readAreaFilter(ctx, input);
  const words = readSearch(input);
  const limit = readLimit(input);
  const needsValue = optString(input.values, 'needs');
  const needs = needsValue === undefined ? undefined : parseNeeds(needsValue, 'any');
  return ctx.backend.tasks({
    listId: optString(input.values, 'list'),
    status: optString(input.values, 'status'),
    tags: projectTagNames(ctx, optStrings(input.values, 'tag')),
    dueBefore: readDay(input, 'due-before'),
    dueAfter: readDay(input, 'due-after'),
    assignee: optString(input.values, 'assignee'),
    includeClosed: flag(input.values, 'include-closed'),
    topLevel: flag(input.values, 'top-level'),
    words,
    needs,
    limit,
    keep,
    truncatedHint,
  });
}

// A YYYY-MM-DD option, checked before any network call.
function readDay(input: CommandInput, name: string): string | undefined {
  const value = optString(input.values, name);
  if (value !== undefined) localMidnightMs(value);
  return value;
}

// Which tasks to keep by their area tags: --area (any of them), --no-area, every task with --all-areas,
// else the project's area; null keeps every task.
function readAreaFilter(ctx: Context, input: CommandInput): ((tags: string[]) => boolean) | null {
  const values = optStrings(input.values, 'area');
  const all = flag(input.values, 'all-areas');
  const none = flag(input.values, 'no-area');
  if ([values.length > 0, all, none].filter(Boolean).length > 1) {
    throw usageError('Use only one of --area, --all-areas and --no-area');
  }
  if (all) return null;
  if (none) {
    const located = projectGroup(ctx);
    if (located === null) throw configError('This project is in no group, so taskwire does not know the other areas', NO_GROUP_HINT);
    const known = Object.keys(located.group.areas);
    return (tags) => !tags.some((tag) => known.includes(tag));
  }
  if (values.length === 0) {
    const { area } = projectConfig(ctx);
    return area === undefined ? null : (tags) => tags.includes(area);
  }
  const wanted = readAreas(ctx, values);
  return (tags) => tags.some((tag) => wanted.includes(tag));
}

// ClickUp returns the most recently created tasks first, so a limit keeps the newest ones.
function readLimit(input: CommandInput): number {
  const value = optString(input.values, 'limit');
  if (value === undefined) return Infinity;
  if (!/^[1-9]\d*$/.test(value)) throw usageError(`Invalid --limit "${value}"`, 'Use a whole number greater than 0');
  return Number(value);
}

// Every word must be in the name or the description, ignoring case and accents.
function readSearch(input: CommandInput): string[] | undefined {
  const search = optString(input.values, 'search');
  if (search === undefined) return undefined;
  const words = foldText(search).split(/\s+/).filter((word) => word !== '');
  if (words.length === 0) throw usageError('Empty search', 'Pass one or more words to --search');
  return words;
}

export async function getTask(ctx: Context, input: CommandInput): Promise<TaskDetail> {
  const limit = readCommentLimit(input);
  return ctx.backend.task(onePositional(input, 'task id'), limit);
}

// Comments can cost up to 20 requests, so agents that only need the description can skip or limit them.
function readCommentLimit(input: CommandInput): number | undefined {
  const value = optString(input.values, 'comments');
  if (value === undefined) return undefined;
  if (!/^\d+$/.test(value)) throw usageError(`Invalid --comments "${value}"`, 'Use 0 to skip the comments, or the number of recent comments to read');
  return Number(value);
}
