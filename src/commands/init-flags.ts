import type { CommandInput } from '../args.ts';
import { optString, optStrings } from '../args.ts';
import { AREA_HINT, normalizeArea } from '../area.ts';
import { readArea, readConventions } from '../config.ts';
import type { TaskConventions } from '../config.ts';
import { usageError } from '../errors.ts';

// The flags of "init" that every provider reads the same way. All of them are checked before any network call.

// The --area value.
export function readAreaFlag(input: CommandInput): string | undefined {
  const value = optString(input.values, 'area');
  if (value === undefined) return undefined;
  const area = normalizeArea(value);
  if (area === null) throw usageError(`Invalid --area "${value}"`, AREA_HINT);
  return area;
}

// The --language and --instructions values.
export function readConventionFlags(input: CommandInput): TaskConventions {
  const found: TaskConventions = {};
  for (const name of ['language', 'instructions'] as const) {
    const value = optString(input.values, name);
    if (value === undefined) continue;
    if (value.trim() === '') throw usageError(`--${name} cannot be empty`);
    found[name] = value.trim();
  }
  return found;
}

// The area and the conventions of the new config: --force keeps what the existing file has, and the flags
// replace only their own field.
export function keepExisting(
  cwd: string,
  newArea: string | undefined,
  newConventions: TaskConventions,
): { area: string | undefined; conventions: TaskConventions | undefined } {
  const conventions: TaskConventions = { ...readConventions(cwd), ...newConventions };
  return {
    area: newArea ?? readArea(cwd),
    conventions: Object.keys(conventions).length > 0 ? conventions : undefined,
  };
}

// The --scope-list values; isListId and invalidHint belong to the provider of the project.
export function readScopeLists(
  input: CommandInput,
  listId: string | undefined,
  isListId: (id: string) => boolean,
  invalidHint: string,
): string[] | undefined {
  const ids = optStrings(input.values, 'scope-list');
  if (ids.length === 0) return undefined;
  for (const id of ids) {
    if (!isListId(id)) throw usageError(`Invalid list id "${id}"`, invalidHint);
  }
  if (new Set(ids).size !== ids.length) throw usageError('The same --scope-list is given twice');
  if (listId !== undefined && !ids.includes(listId)) {
    throw usageError(`The default list ${listId} is not one of the --scope-list lists`, 'Add it with --scope-list or pick one of them');
  }
  return ids;
}
