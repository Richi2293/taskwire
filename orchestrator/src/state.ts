import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { configError } from './errors.ts';
import type { SessionRecord } from './journal.ts';

// A task the orchestrator is working on. Kept on disk, so a run cut short is found at the next start.
export interface Claim {
  project: string;
  name: string;
  worktree: string;
  startedAt: string;
  // An analysis of the project, not a task: keyed "analysis:<project>" and never marked for a person.
  kind?: 'analysis';
  // Set when the run is over but the task could not be marked for a person: why it must be, retried at every tick.
  failure?: string;
}

// One agent run, appended to runs.jsonl: the history the dashboard shows.
export interface RunRecord {
  project: string;
  task: string;
  name: string;
  url: string;
  startedAt: string;
  finishedAt: string;
  durationMs: number | null;
  costUsd: number | null;
  needs: string | null;
  status: string | null;
  summary: string;
  // Result of the project tests run by the orchestrator, null without a test command or when nothing was checked.
  tests: 'pass' | 'fail' | null;
  // What the verifier agent concluded, null when it did not run or gave no verdict.
  verdict: 'pass' | 'manual' | 'fail' | null;
  // Every agent session of the run, in order; missing in runs recorded before the diary.
  sessions?: SessionRecord[];
  worktree: string;
  // The branch the agent left the worktree on and its pull request; null when there is none, missing in older runs.
  branch?: string | null;
  pr?: number | null;
  // The commit the worktree was at when the pass ended: the one a person approves with the task.
  sha?: string | null;
  log: string;
}

const CLAIMS_FILE = 'claims.json';
const RUNS_FILE = 'runs.jsonl';

export function readClaims(home: string): Record<string, Claim> {
  const path = join(home, CLAIMS_FILE);
  if (!existsSync(path)) return {};
  try {
    return JSON.parse(readFileSync(path, 'utf8')) as Record<string, Claim>;
  } catch {
    throw configError(`${path} is not valid JSON`, 'Check the tasks it lists, then remove the file');
  }
}

// Written to a temporary file first, then renamed over the old one: a write cut short never leaves a broken claims file.
// Errors are not caught: a claim that could not be saved must not go unnoticed.
export function writeClaims(home: string, claims: Record<string, Claim>): void {
  mkdirSync(home, { recursive: true });
  const file = join(home, CLAIMS_FILE);
  writeFileSync(`${file}.tmp`, `${JSON.stringify(claims, null, 2)}\n`);
  renameSync(`${file}.tmp`, file);
}

export function appendRun(home: string, record: RunRecord): void {
  mkdirSync(home, { recursive: true });
  appendFileSync(join(home, RUNS_FILE), `${JSON.stringify(record)}\n`);
}

// The most recent runs, newest first. A line that is not valid JSON (a write cut short) is skipped.
export function readRuns(home: string, limit: number): RunRecord[] {
  const path = join(home, RUNS_FILE);
  if (!existsSync(path)) return [];
  const records: RunRecord[] = [];
  for (const line of readFileSync(path, 'utf8').split('\n')) {
    if (line.trim() === '') continue;
    try {
      records.push(JSON.parse(line) as RunRecord);
    } catch {
      // Skipped: see above.
    }
  }
  return records.slice(-limit).reverse();
}
