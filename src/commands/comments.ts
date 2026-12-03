import { readFileSync } from 'node:fs';
import type { CommandInput } from '../args.ts';
import { onePositional, optString, reqString } from '../args.ts';
import { usageError } from '../errors.ts';
import type { Context } from './context.ts';

function readCommentText(input: CommandInput): string {
  const text = optString(input.values, 'text');
  const file = optString(input.values, 'file');
  if ((text === undefined) === (file === undefined)) throw usageError('Pass exactly one of --text or --file');
  if (text !== undefined) return text;
  try {
    return readFileSync(file as string, 'utf8');
  } catch {
    throw usageError(`Cannot read comment file ${file}`);
  }
}

export async function addComment(ctx: Context, input: CommandInput): Promise<{ id: string; taskId: string }> {
  const taskId = onePositional(input, 'task id');
  const text = readCommentText(input);
  return ctx.backend.addComment(taskId, text);
}

export async function updateComment(ctx: Context, input: CommandInput): Promise<{ id: string; taskId: string }> {
  const commentId = onePositional(input, 'comment id');
  const taskId = reqString(input.values, 'task');
  const text = readCommentText(input);
  return ctx.backend.updateComment(commentId, taskId, text);
}
