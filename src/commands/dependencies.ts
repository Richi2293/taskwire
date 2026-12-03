import type { CommandInput } from '../args.ts';
import { onePositional, reqString } from '../args.ts';
import type { Context } from './context.ts';

type DependencyAction = 'add' | 'remove';

export function changeDependency(action: DependencyAction) {
  return async (
    ctx: Context,
    input: CommandInput,
  ): Promise<{ taskId: string; blockedBy: string; action: DependencyAction }> => {
    const taskId = onePositional(input, 'task id');
    const blockedBy = reqString(input.values, 'blocked-by');
    return ctx.backend.changeDependency(taskId, blockedBy, action);
  };
}
