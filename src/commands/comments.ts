import { readFileSync } from 'node:fs';
import type { CommandInput } from '../args.ts';
import { flag, onePositional, optString, reqString } from '../args.ts';
import type { CommentChangeInput } from '../backend.ts';
import { usageError } from '../errors.ts';
import type { Context } from './context.ts';

function readCommentText(input: CommandInput): string {
  const text = readOptionalCommentText(input);
  if (text === undefined) throw usageError('Pass exactly one of --text or --file');
  return text;
}

// The text of --text or --file, undefined when neither is given; both given is a usage error.
function readOptionalCommentText(input: CommandInput): string | undefined {
  const text = optString(input.values, 'text');
  const file = optString(input.values, 'file');
  if (text !== undefined && file !== undefined) throw usageError('Pass exactly one of --text or --file');
  if (text !== undefined || file === undefined) return text;
  try {
    return readFileSync(file as string, 'utf8');
  } catch {
    throw usageError(`Cannot read comment file ${file}`);
  }
}

export async function addComment(ctx: Context, input: CommandInput): Promise<{ id: string; taskId: string }> {
  const taskId = onePositional(input, 'task id');
  const text = readCommentText(input);
  return ctx.backend.addComment(taskId, text, optString(input.values, 'assignee'));
}

export async function updateComment(ctx: Context, input: CommandInput): Promise<{ id: string; taskId: string }> {
  const commentId = onePositional(input, 'comment id');
  const taskId = reqString(input.values, 'task');
  const change: CommentChangeInput = {};
  const text = readOptionalCommentText(input);
  if (text !== undefined) change.text = text;
  if (flag(input.values, 'resolved') && flag(input.values, 'unresolved')) throw usageError('Pass only one of --resolved or --unresolved');
  if (flag(input.values, 'resolved')) change.resolved = true;
  if (flag(input.values, 'unresolved')) change.resolved = false;
  const assignee = optString(input.values, 'assignee');
  if (assignee !== undefined) change.assignee = assignee === 'none' ? null : assignee;
  if (Object.keys(change).length === 0) {
    throw usageError('Nothing to change', 'Pass at least one of --text, --file, --resolved, --unresolved or --assignee');
  }
  return ctx.backend.updateComment(commentId, taskId, change);
}
