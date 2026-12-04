import { mkdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { runClaude } from './agent.ts';
import type { AgentOptions, AgentResult } from './agent.ts';
import type { RunCommand } from './commands.ts';
import { DEFAULT_BLOCK_TAG, DEFAULT_START_STATUSES, DEFAULT_WORK_STATUS } from './config.ts';
import type { ProjectEntry } from './config.ts';
import { configError } from './errors.ts';
import { logSection, sessionRecord } from './journal.ts';
import type { Event, Log, Role, SessionRecord } from './journal.ts';
import { afterPass } from './merging.ts';
import type { PassOutcome } from './merging.ts';
import { pickTask } from './picker.ts';
import { markPrompt, workPrompt } from './prompts.ts';
import { appendRun, readClaims, writeClaims } from './state.ts';
import type { Claim, RunRecord } from './state.ts';
import { readArea } from './taskwire.ts';
import type { RunTaskwire, TaskSummary } from './taskwire.ts';
import { addCost, verifyWork } from './verify.ts';
import type { Verification } from './verify.ts';
import { createWorktree, worktreePath } from './worktree.ts';

export interface CycleDeps {
  home: string;
  runTaskwire: RunTaskwire;
  runCommand: RunCommand;
  now: () => number;
  // The taskwire the orchestrator uses, when it is not the one on the PATH; the agent must use it too.
  taskwireCommand?: string;
  // The diary of what the orchestrator does; without it nothing is recorded.
  log?: Log;
}

export interface CycleResult {
  project: string;
  task: { id: string; name: string; needs: string | null; status: string | null } | null;
}

// The task an agent would take next in the project, and the project's area from taskwire. It reads every area:
// a task may wait for an open task of another area, which taskwire leaves out by default.
export async function nextTask(runTaskwire: RunTaskwire, project: ProjectEntry): Promise<{ task: TaskSummary | null; area: string | null }> {
  const tasks = (await runTaskwire(['tasks', '--all-areas'], project.path)) as TaskSummary[];
  assertNeedsSupport(tasks);
  const area = await readArea(runTaskwire, project.path);
  const task = pickTask(tasks, {
    statuses: project.startStatuses ?? DEFAULT_START_STATUSES,
    blockTag: project.blockTag ?? DEFAULT_BLOCK_TAG,
    area: area ?? undefined,
  });
  return { task, area };
}

// One pass on a project: pick a task, let an agent work on it in its own worktree, and make sure it ends marked for a person.
export async function runCycle(deps: CycleDeps, project: ProjectEntry): Promise<CycleResult> {
  const { task, area } = await nextTask(deps.runTaskwire, project);
  if (task === null) return { project: project.path, task: null };

  const startedAt = new Date(deps.now()).toISOString();
  const worktree = worktreePath(deps.home, project.path, task.id);
  await deps.runTaskwire(['task', 'update', task.id, '--status', project.workStatus ?? DEFAULT_WORK_STATUS], project.path);
  writeClaims(deps.home, { ...readClaims(deps.home), [task.id]: { project: project.path, name: task.name, worktree, startedAt } });
  const note = (event: Event): void => deps.log?.({ ...event, at: new Date(deps.now()).toISOString(), project: project.path, task: task.id });
  note({ event: 'claim', name: task.name });
  const sessions: SessionRecord[] = [];
  const outputs: string[] = [];
  const track = (role: Role, result: AgentResult): void => {
    const session = sessionRecord(role, result);
    sessions.push(session);
    outputs.push(logSection(session, result.output));
    note({ event: 'agent', ...session });
  };

  const agentOptions: AgentOptions = {
    sandbox: project.sandbox ?? false,
    allowedDomains: project.allowedDomains ?? [],
    env: agentEnv(deps.home, deps.taskwireCommand),
  };
  const log = logPath(deps.home, task.id, startedAt);
  let agent: AgentResult | null = null;
  let failure: string | null = null;
  try {
    await createWorktree(deps.runCommand, project.path, worktree);
    agent = await runClaude(deps.runCommand, { prompt: workPrompt(task, project, area), cwd: worktree }, agentOptions);
    track('author', agent);
    if (!agent.ok) failure = agent.summary;
  } catch (error) {
    failure = error instanceof Error ? error.message : String(error);
  }

  let costUsd = agent?.costUsd ?? null;
  let after: TaskState = { needs: null, status: null };
  let verification: Verification | null = null;
  let pass: PassOutcome = { branch: null, pr: null, sha: null, problem: null };
  // An error after the author's session (the provider, the tests, gh) must not lose what the agent did: the run is still recorded.
  let broken: string | null = null;
  try {
    after = await readTask(deps, project.path, task.id);
    if (after.needs === null && failure === null && agent?.sessionId) {
      const nudge = await runClaude(deps.runCommand, { prompt: markPrompt(task), cwd: worktree, resume: agent.sessionId }, agentOptions);
      track('nudge', nudge);
      costUsd = addCost(costUsd, nudge.costUsd);
      after = await readTask(deps, project.path, task.id);
    }
    // Only work the agent says is done gets checked: a decision or a failed run goes straight to a person.
    if (failure === null && (after.needs === 'review' || after.needs === 'test')) {
      verification = await verifyWork(deps.runCommand, {
        task,
        worktree,
        testCommand: project.testCommand,
        authorSession: agent?.sessionId ?? null,
        agentOptions,
        report: note,
      });
      outputs.push(...verification.outputs);
      sessions.push(...verification.sessions);
      costUsd = addCost(costUsd, verification.costUsd);
      after = await readTask(deps, project.path, task.id);
    }
    const verified = verification !== null && verification.verdict === 'pass' && verification.problem === null && after.needs === 'review';
    // Also after a failed run: an agent may merge on its own and then fail.
    pass = await afterPass(deps, project, { task, worktree, verified, startedAt });
  } catch (error) {
    broken = error instanceof Error ? error.message : String(error);
    note({ event: 'error', error: broken });
  }
  writeLog(log, outputs, [failure, broken].filter((text) => text !== null).join('\n') || null);
  // The agent alarm comes first: its comment must say that agents are now off, even when the verification failed too.
  let problem = broken === null ? (pass.problem ?? verification?.problem ?? null) : `the orchestrator stopped after the agent worked: ${broken}`;
  if (problem === null && after.needs === null) {
    problem = failure === null ? 'the agent stopped without marking the task' : `the agent run failed: ${failure}`;
  }
  // Marking needs the provider: when it fails, the run is still recorded and the claim stays, to be marked again later.
  let unmarked: string | null = null;
  if (problem !== null) {
    try {
      await markForReview(deps, project.path, task.id, `${problem}.`, worktree, log);
      after = { ...after, needs: 'review' };
    } catch (error) {
      unmarked = error instanceof Error ? error.message : String(error);
    }
  }

  const record: RunRecord = {
    project: project.path,
    task: task.id,
    name: task.name,
    url: task.url,
    startedAt,
    finishedAt: new Date(deps.now()).toISOString(),
    durationMs: agent?.durationMs ?? null,
    costUsd,
    needs: after.needs,
    status: after.status,
    summary: problem ?? agent?.summary ?? '',
    tests: verification?.tests ?? null,
    // A run cut short by an error is never a verified one, whatever the verifier said before it.
    verdict: broken === null ? (verification?.verdict ?? null) : null,
    sessions,
    worktree,
    branch: pass.branch,
    pr: pass.pr,
    sha: pass.sha,
    log,
  };
  appendRun(deps.home, record);
  const claims = readClaims(deps.home);
  if (unmarked !== null && problem !== null) {
    const claim = claims[task.id];
    if (claim !== undefined) claims[task.id] = { ...claim, failure: problem };
    writeClaims(deps.home, claims);
    throw new Error(`could not mark task ${task.id} for a person: ${unmarked}. The orchestrator tries again at the next tick`);
  }
  delete claims[task.id];
  writeClaims(deps.home, claims);
  return { project: project.path, task: { id: task.id, name: task.name, needs: after.needs, status: after.status } };
}

// Claims left on disk belong to runs cut short (a crash, a restart): hand those tasks to a person.
// A task the provider refuses to mark keeps its claim, with the reason, for retryFailedClaims.
export async function closeInterruptedClaims(deps: CycleDeps): Promise<string[]> {
  const claims = readClaims(deps.home);
  const closed: string[] = [];
  for (const [taskId, claim] of Object.entries(claims)) {
    // An analysis cut short changed no task of its own: it runs again at the next start.
    if (claim.kind === 'analysis') {
      dropClaim(deps.home, taskId);
      continue;
    }
    const reason = claim.failure ?? `the orchestrator was interrupted while an agent worked on it (started ${claim.startedAt})`;
    if (await markClaim(deps, taskId, { ...claim, failure: reason })) closed.push(taskId);
  }
  return closed;
}

// The runs that ended but could not mark their task for a person: mark them now. A claim with no failure is still at work.
export async function retryFailedClaims(deps: CycleDeps): Promise<string[]> {
  const marked: string[] = [];
  for (const [taskId, claim] of Object.entries(readClaims(deps.home))) {
    if (claim.failure === undefined || claim.kind === 'analysis') continue;
    if (await markClaim(deps, taskId, { ...claim, failure: claim.failure })) marked.push(taskId);
  }
  return marked;
}

// Marks the task of a claim for a person and drops the claim. When the provider fails, the claim stays with its reason.
async function markClaim(deps: CycleDeps, taskId: string, claim: Claim & { failure: string }): Promise<boolean> {
  try {
    await markForReview(deps, claim.project, taskId, `${claim.failure}.`, claim.worktree);
  } catch (error) {
    deps.log?.({ event: 'error', at: new Date(deps.now()).toISOString(), project: claim.project, task: taskId, error: error instanceof Error ? error.message : String(error) });
    const claims = readClaims(deps.home);
    if (claims[taskId] !== undefined) claims[taskId] = { ...claims[taskId], failure: claim.failure };
    writeClaims(deps.home, claims);
    return false;
  }
  dropClaim(deps.home, taskId);
  return true;
}

function dropClaim(home: string, taskId: string): void {
  const claims = readClaims(home);
  delete claims[taskId];
  writeClaims(home, claims);
}

// The orchestrator's own comments are in English: the agent writes in the project language.
export async function markForReview(deps: CycleDeps, project: string, taskId: string, reason: string, worktree: string, log?: string): Promise<void> {
  await deps.runTaskwire(['task', 'update', taskId, '--needs', 'review'], project);
  deps.log?.({ event: 'marked', at: new Date(deps.now()).toISOString(), project, task: taskId, needs: 'review', reason });
  const logLine = log === undefined ? '' : ` The agent log is \`${log}\`.`;
  const text = `> **Status:** waiting for a person: ${reason}\n> **Next:** check the work in \`${worktree}\`, then clear \`needs\` or move the task.${logLine}`;
  await deps.runTaskwire(['comment', 'add', taskId, '--text', text], project);
}

interface TaskState {
  needs: string | null;
  status: string | null;
}

async function readTask(deps: CycleDeps, project: string, taskId: string): Promise<TaskState> {
  const task = (await deps.runTaskwire(['task', 'get', taskId, '--comments', '0'], project)) as Partial<TaskSummary>;
  return { needs: task.needs ?? null, status: task.status ?? null };
}

// The agent runs "taskwire" from its PATH: a link in the orchestrator's bin folder makes it the configured one.
export function agentEnv(home: string, taskwireCommand: string | undefined): Record<string, string> {
  if (taskwireCommand === undefined) return {};
  const bin = join(home, 'bin');
  const link = join(bin, 'taskwire');
  mkdirSync(bin, { recursive: true });
  // force also removes a link whose target is gone.
  rmSync(link, { force: true });
  symlinkSync(taskwireCommand, link);
  return { PATH: `${bin}:${process.env.PATH ?? ''}` };
}

export function logPath(home: string, taskId: string, startedAt: string): string {
  return join(home, 'logs', `${taskId}-${startedAt.replace(/[:.]/g, '-')}.log`);
}

export function writeLog(path: string, outputs: string[], failure: string | null): void {
  mkdirSync(join(path, '..'), { recursive: true });
  writeFileSync(path, `${outputs.join('\n\n')}${failure === null ? '' : `\n\n[failure]\n${failure}`}\n`);
}

// taskwire 0.1.6 and older have no needs mark: the orchestrator could never tell which tasks wait for a person.
function assertNeedsSupport(tasks: TaskSummary[]): void {
  if (tasks.length > 0 && !('needs' in tasks[0])) {
    throw configError(
      'This taskwire is too old: its tasks have no "needs" field',
      'Point "taskwireCommand" in the orchestrator config to a taskwire with --needs, for example a clone: /path/to/taskwire/bin/taskwire',
    );
  }
}
