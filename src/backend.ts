import type { Provider } from './config.ts';
import { usageError } from './errors.ts';
import type { NeedsKind } from './needs.ts';
import type { ChecklistOut, ListOut, TaskDetail, TaskSummary } from './shape.ts';

// What every task system offers taskwire: commands read and check the CLI input, a backend does the provider I/O.

// Numbers on ClickUp, strings on spoolwire.
export type UserId = number | string;
export type Priority = 'urgent' | 'high' | 'normal' | 'low';

export interface TaskQuery {
  listId?: string;
  status?: string;
  tags: string[];
  // "me" or a provider user id, as given: the backend checks it.
  assignee?: string;
  includeClosed: boolean;
  topLevel: boolean;
  // Folded search words (see foldText): every one must be in the name or the description.
  words?: string[];
  // YYYY-MM-DD, already checked; the given day is left out.
  dueBefore?: string;
  dueAfter?: string;
  needs?: NeedsKind | 'any';
  // Infinity when not given.
  limit: number;
  // The area filter computed by the command; null keeps every task.
  keep: ((tags: string[]) => boolean) | null;
  // The hint of the warning shown when the search stops before the end.
  truncatedHint: string;
}

export interface NewTaskInput {
  name: string;
  listId?: string;
  parentId?: string;
  description?: string;
  status?: string;
  priority?: Priority;
  // YYYY-MM-DD, already checked.
  due?: string;
  tags: string[];
  assignees: string[];
  needs?: NeedsKind;
}

export interface TaskChangeInput {
  name?: string;
  description?: string;
  status?: string;
  // null clears the value.
  priority?: Priority | null;
  due?: string | null;
  addTags: string[];
  removeTags: string[];
  addAssignees: string[];
  removeAssignees: string[];
  needs?: NeedsKind | null;
  listId?: string;
  // null detaches a subtask from its parent.
  parentId?: string | null;
}

// What `comment update` changes: only the given fields.
export interface CommentChangeInput {
  text?: string;
  resolved?: boolean;
  // "me" or a user id as given; null clears it. The backend checks it.
  assignee?: string | null;
}

export interface AttachmentOut {
  id: string;
  taskId: string;
  commentId: string | null;
  name: string;
  contentType: string;
  size: number;
  author: string | null;
  createdAt: string;
}

export interface Backend {
  provider: Provider;
  whoami(): Promise<{ id: UserId; username: string | null; email: string | null }>;
  lists(): Promise<ListOut[]>;
  createList(name: string): Promise<ListOut>;
  tasks(query: TaskQuery): Promise<TaskSummary[]>;
  // The tags of the whole project with their number of tasks (closed ones included) in one call, or null when the
  // provider cannot tell them apart from the tasks of the project: the caller counts them from the tasks.
  projectTags(): Promise<{ name: string; tasks: number }[] | null>;
  task(id: string, commentLimit?: number): Promise<TaskDetail>;
  createTask(input: NewTaskInput): Promise<TaskSummary>;
  updateTask(id: string, change: TaskChangeInput): Promise<TaskSummary>;
  deleteTask(id: string): Promise<{ deleted: string; name: string }>;
  // Resolving and assigning comments is spoolwire only: ClickUp refuses an assignee or a resolved change here.
  addComment(taskId: string, text: string, assignee?: string): Promise<{ id: string; taskId: string }>;
  updateComment(commentId: string, taskId: string, change: CommentChangeInput): Promise<{ id: string; taskId: string }>;
  addChecklist(taskId: string, name: string, items: string[]): Promise<ChecklistOut>;
  addChecklistItems(checklistId: string, taskId: string, items: string[]): Promise<ChecklistOut>;
  updateChecklistItem(itemId: string, taskId: string, change: { resolved?: boolean; name?: string }): Promise<ChecklistOut>;
  removeChecklistItem(itemId: string, taskId: string): Promise<{ removed: string; name: string; checklist: string }>;
  changeDependency(
    taskId: string,
    blockedBy: string,
    action: 'add' | 'remove',
  ): Promise<{ taskId: string; blockedBy: string; action: 'add' | 'remove' }>;
  addAttachment(taskId: string, file: { name: string; contentType: string; bytes: Uint8Array }, commentId?: string): Promise<AttachmentOut>;
  listAttachments(taskId: string): Promise<AttachmentOut[]>;
  downloadAttachment(id: string): Promise<{ attachment: AttachmentOut; bytes: Uint8Array }>;
  deleteAttachment(id: string): Promise<{ deleted: string; name: string }>;
}

export function normalizeTaskId(id: string): string {
  const cleaned = id.trim().replace(/^#/, '');
  if (cleaned === '' || /\s/.test(cleaned)) throw usageError(`Invalid task id "${id}"`);
  return cleaned;
}

// Lowercase without accents, so "priorita" finds "Priorità".
export function foldText(text: string): string {
  return text.normalize('NFD').replace(/\p{Diacritic}/gu, '').toLowerCase();
}
