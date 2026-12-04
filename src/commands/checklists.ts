import type { CommandInput } from '../args.ts';
import { flag, onePositional, optStrings, reqString } from '../args.ts';
import { usageError } from '../errors.ts';
import type { ChecklistOut } from '../shape.ts';
import type { Context } from './context.ts';

export async function addChecklist(ctx: Context, input: CommandInput): Promise<ChecklistOut> {
  const taskId = onePositional(input, 'task id');
  const name = reqString(input.values, 'name');
  const items = optStrings(input.values, 'item');
  return ctx.backend.addChecklist(taskId, name, items);
}

export async function addChecklistItems(ctx: Context, input: CommandInput): Promise<ChecklistOut> {
  const checklistId = onePositional(input, 'checklist id');
  const taskId = reqString(input.values, 'task');
  const items = optStrings(input.values, 'item');
  if (items.length === 0) throw usageError('Missing --item', 'Pass one or more --item <text>');
  return ctx.backend.addChecklistItems(checklistId, taskId, items);
}

// The item and the task named by --task: the backend refuses items of other tasks.
function readItem(input: CommandInput): { itemId: string; taskId: string } {
  return { itemId: onePositional(input, 'checklist item id'), taskId: reqString(input.values, 'task') };
}

export async function checkChecklistItem(ctx: Context, input: CommandInput): Promise<ChecklistOut> {
  const resolved = !flag(input.values, 'uncheck');
  const { itemId, taskId } = readItem(input);
  return ctx.backend.updateChecklistItem(itemId, taskId, { resolved });
}

export async function renameChecklistItem(ctx: Context, input: CommandInput): Promise<ChecklistOut> {
  const name = reqString(input.values, 'name');
  const { itemId, taskId } = readItem(input);
  return ctx.backend.updateChecklistItem(itemId, taskId, { name });
}

export async function removeChecklistItem(
  ctx: Context,
  input: CommandInput,
): Promise<{ removed: string; name: string; checklist: string }> {
  if (!flag(input.values, 'yes')) {
    throw usageError('Refusing to remove a checklist item without --yes', 'Removing is permanent: prefer checking the item');
  }
  const { itemId, taskId } = readItem(input);
  return ctx.backend.removeChecklistItem(itemId, taskId);
}
