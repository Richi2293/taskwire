import { runClaude } from './agent.ts';
import type { AgentOptions, AgentResult } from './agent.ts';
import type { RunCommand } from './commands.ts';
import { logSection, sessionRecord } from './journal.ts';
import type { Event, Role, SessionRecord } from './journal.ts';
import { fixFindingsPrompt, fixTestsPrompt, verifyPrompt } from './prompts.ts';
import type { TaskSummary } from './taskwire.ts';

export type Verdict = 'pass' | 'manual' | 'fail';

export interface Verification {
  tests: 'pass' | 'fail' | null;
  verdict: Verdict | null;
  // Why a person must look at the task, when the verification could not end well; null otherwise.
  problem: string | null;
  outputs: string[];
  // What the agent sessions of the verification cost, null when none reported a cost.
  costUsd: number | null;
  sessions: SessionRecord[];
}

export interface VerifyRequest {
  task: TaskSummary;
  worktree: string;
  testCommand: string | undefined;
  // The author's session, resumed to send it failing tests or the verifier's findings.
  authorSession: string | null;
  agentOptions: AgentOptions;
  // Told about every agent session and test run, for the diary.
  report?: (event: Event) => void;
}

// Output kept for comments and prompts: the end of a test run is where the failures are.
const OUTPUT_TAIL = 3000;

// Checks the author's work without trusting it: the project tests, then a separate verifier agent.
// The author gets one chance to fix what fails; after that a person decides.
export async function verifyWork(run: RunCommand, request: VerifyRequest): Promise<Verification> {
  const outputs: string[] = [];
  let costUsd: number | null = null;
  const sessions: SessionRecord[] = [];
  const report = request.report ?? (() => {});
  const track = (role: Role, result: AgentResult): void => {
    const session = sessionRecord(role, result);
    sessions.push(session);
    outputs.push(logSection(session, result.output));
    costUsd = addCost(costUsd, result.costUsd);
    report({ event: 'agent', ...session });
  };
  const resumeAuthor = async (role: Role, prompt: string): Promise<void> => {
    if (request.authorSession === null) return;
    track(role, await runClaude(run, { prompt, cwd: request.worktree, resume: request.authorSession }, request.agentOptions));
  };
  const testsPass = async (): Promise<{ tests: 'pass' | 'fail' | null; output: string }> => {
    if (request.testCommand === undefined) return { tests: null, output: '' };
    const result = await run('sh', ['-c', request.testCommand], { cwd: request.worktree });
    const output = `${result.stdout}${result.stderr}`.slice(-OUTPUT_TAIL);
    outputs.push(`[tests: ${request.testCommand}, exit ${result.code}]\n${output}`);
    const tests = result.code === 0 ? 'pass' : 'fail';
    report({ event: 'tests', command: request.testCommand, result: tests, exitCode: result.code });
    return { tests, output };
  };
  // A failed session gives no verdict, whatever its last message says: only a session that ended well is trusted.
  const verify = async (): Promise<{ verdict: Verdict | null; findings: string; failed: boolean }> => {
    const result = await runClaude(run, { prompt: verifyPrompt(request.task), cwd: request.worktree }, request.agentOptions);
    track('verifier', result);
    if (!result.ok) return { verdict: null, findings: result.summary, failed: true };
    return { verdict: parseVerdict(result.summary), findings: result.summary, failed: false };
  };
  const testsFailed = (output: string): Verification => ({
    tests: 'fail',
    verdict: null,
    problem: `the project tests still fail after one fix (\`${request.testCommand}\`):\n\n\`\`\`\n${output.trim()}\n\`\`\``,
    outputs,
    costUsd,
    sessions,
  });

  let tests = await testsPass();
  if (tests.tests === 'fail') {
    await resumeAuthor('fix-tests', fixTestsPrompt(request.task, request.testCommand ?? '', tests.output));
    tests = await testsPass();
    if (tests.tests === 'fail') return testsFailed(tests.output);
  }

  let check = await verify();
  if (check.verdict === 'fail') {
    await resumeAuthor('fix-findings', fixFindingsPrompt(request.task, check.findings));
    tests = await testsPass();
    if (tests.tests === 'fail') return testsFailed(tests.output);
    check = await verify();
  }

  let problem: string | null = null;
  if (check.failed) problem = `the verifier session failed: ${check.findings}`;
  else if (check.verdict === null) problem = 'the verifier gave no verdict';
  else if (check.verdict === 'fail') problem = `the verifier still finds problems after one fix: ${check.findings}`;
  return { tests: tests.tests, verdict: check.verdict, problem, outputs, costUsd, sessions };
}

// The verifier ends its answer with a line "VERDICT: pass", "VERDICT: manual" or "VERDICT: fail".
export function parseVerdict(text: string): Verdict | null {
  const matches = [...text.matchAll(/^VERDICT:\s*(pass|manual|fail)\s*$/gim)];
  const last = matches.at(-1)?.[1]?.toLowerCase();
  return last === 'pass' || last === 'manual' || last === 'fail' ? last : null;
}

export function addCost(total: number | null, cost: number | null): number | null {
  return cost === null ? total : (total ?? 0) + cost;
}
