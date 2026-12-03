import type { Priority } from './backend.ts';
import type { NeedsKind } from './needs.ts';
import type { ChecklistOut, ListFlow } from './shape.ts';

// The shapes of the spoolwire API v1, as written in its contract (docs/api-v1.md of spoolwire).

export interface SpoolwireUserRef {
  id: string;
  // The user's name.
  username: string | null;
}

export interface SpoolwireMe {
  user: { id: string; name: string; email: string };
  workspace: { id: string; name: string };
  role: 'member' | 'viewer';
  key: { id: string; name: string };
}

export interface SpoolwireList {
  id: string;
  name: string;
  projectId: string;
  // In order.
  statuses: string[];
  flow: ListFlow;
}

export interface SpoolwireTask {
  id: string;
  name: string;
  status: string;
  priority: Priority | null;
  // Lowercase, sorted.
  tags: string[];
  needs: NeedsKind | null;
  assignees: SpoolwireUserRef[];
  // A day, YYYY-MM-DD.
  due: string | null;
  list: { id: string; name: string };
  projectId: string;
  parent: string | null;
  blockedBy: string[];
  url: string;
  createdAt: string;
  updatedAt: string;
}

export interface SpoolwireComment {
  id: string;
  author: string | null;
  // The agent label when an agent key wrote the comment.
  agent: string | null;
  date: string;
  text: string;
  resolved: boolean;
  assignee: SpoolwireUserRef | null;
}

export interface SpoolwireAttachment {
  id: string;
  taskId: string;
  commentId: string | null;
  name: string;
  contentType: string;
  size: number;
  author: string | null;
  createdAt: string;
}

export interface SpoolwireTaskDetail extends SpoolwireTask {
  description: string;
  subtasks: SpoolwireTask[];
  checklists: ChecklistOut[];
  dependencies: { blockedBy: string[]; blocking: string[] };
  // Newest first.
  comments: SpoolwireComment[];
  attachments: SpoolwireAttachment[];
}

export interface SpoolwireTaskPage {
  tasks: SpoolwireTask[];
  nextCursor: string | null;
}
