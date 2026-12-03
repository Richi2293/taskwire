import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { FOLDER_ID, runCli } from './helpers.ts';
import type { Route } from './helpers.ts';

const DEFAULT_RULES = readFileSync(new URL('../rules/tasks.md', import.meta.url), 'utf8');
const PACKAGE = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as { name: string; version: string };
const VERSION = PACKAGE.version;
const DIST_TAGS = `GET /-/package/${PACKAGE.name.replace('/', '%2f')}/dist-tags`;

interface RulesOut {
  version: string;
  scope: string;
  rulesSource: string;
  rules: string;
  conventions: { language: string; instructions: string | null };
  update: { latest: string; command: string } | null;
}

// An environment with an empty cache folder, so rules asks the registry.
function cacheEnv(): Record<string, string> {
  return { XDG_CACHE_HOME: mkdtempSync(join(tmpdir(), 'taskwire-cache-')) };
}

function latest(version: string): Record<string, Route> {
  return { [DIST_TAGS]: { body: { latest: version } } };
}

// A project folder with its own .taskwire.json, for the cases that need files next to it.
function projectDir(conventions: Record<string, unknown>): string {
  const dir = mkdtempSync(join(tmpdir(), 'taskwire-rules-'));
  writeFileSync(join(dir, '.taskwire.json'), JSON.stringify({ provider: 'clickup', folderId: FOLDER_ID, conventions }));
  return dir;
}

test('rules prints the default rules, their scope and the project conventions without calling the provider', async () => {
  const run = await runCli(['rules']);
  assert.equal(run.code, 0);
  const out = run.json() as RulesOut;
  assert.equal(out.version, VERSION);
  assert.match(out.scope, /only to task management/);
  assert.equal(out.rulesSource, 'default');
  assert.equal(out.rules, DEFAULT_RULES);
  assert.deepEqual(out.conventions, { language: 'English', instructions: null });
  assert.equal(out.update, null);
  assert.equal(run.calls.length, 0);
});

test('rules includes the language and instructions of the project', async () => {
  const run = await runCli(['rules'], { config: {
    provider: 'clickup',
    folderId: FOLDER_ID,
    conventions: { language: 'Italian', instructions: 'Names in the imperative.' },
  } });
  assert.deepEqual((run.json() as RulesOut).conventions, { language: 'Italian', instructions: 'Names in the imperative.' });
});

test('rules uses the project rules file instead of the defaults, found next to .taskwire.json', async () => {
  const dir = projectDir({ rulesFile: 'docs/task-rules.md' });
  mkdirSync(join(dir, 'docs'));
  writeFileSync(join(dir, 'docs', 'task-rules.md'), '# Our task rules\n');
  const nested = join(dir, 'src', 'deep');
  mkdirSync(nested, { recursive: true });

  const run = await runCli(['rules'], { cwd: nested });
  assert.equal(run.code, 0);
  const out = run.json() as RulesOut;
  assert.equal(out.rules, '# Our task rules\n');
  assert.equal(out.rulesSource, join(dir, 'docs', 'task-rules.md'));
});

test('rules with a missing rules file exits 3', async () => {
  const run = await runCli(['rules'], { cwd: projectDir({ rulesFile: 'missing.md' }) });
  assert.equal(run.code, 3);
  assert.match(JSON.parse(run.stderr).error, /missing\.md/);
});

test('a rulesFile that is not a string is a configuration error', async () => {
  const run = await runCli(['rules'], { cwd: projectDir({ rulesFile: 42 }) });
  assert.equal(run.code, 3);
  assert.match(JSON.parse(run.stderr).error, /conventions\.rulesFile/);
});

test('rules --pretty prints the rules as markdown with the project conventions at the end', async () => {
  const run = await runCli(['rules', '--pretty'], { config: {
    provider: 'clickup',
    folderId: FOLDER_ID,
    conventions: { language: 'Italian' },
  } });
  assert.equal(run.code, 0);
  assert.ok(run.stdout.startsWith(`# taskwire rules (v${VERSION})\n`));
  assert.ok(run.stdout.includes(DEFAULT_RULES));
  assert.match(run.stdout, /## Project conventions\n\n- Language: Italian\n- Instructions: none\n$/);
});

test('rules needs a .taskwire.json', async () => {
  const run = await runCli(['rules'], { config: null });
  assert.equal(run.code, 3);
});

test('the default rules say who checks the acceptance criteria and when', () => {
  assert.match(DEFAULT_RULES, /check an acceptance criterion in the description \(`- \[x\]`\) once it is verified/);
  assert.match(DEFAULT_RULES, /Checking an acceptance criterion is not progress/);
  assert.match(DEFAULT_RULES, /Before moving a task to a closed status, check every verified acceptance criterion/);
});

test('the default rules ask to move a task to its in-progress status as the first step of the work', () => {
  assert.match(DEFAULT_RULES, /When the user asks you to work on a task, move it to the `inProgress` status of its list \(see Status flow\) as your first step/);
  assert.match(DEFAULT_RULES, /before any design, plan, branch or code/);
  assert.match(DEFAULT_RULES, /If the list has no such status, leave the status as it is/);
});

test('the default rules put the in-progress rule right after the search for a related task', () => {
  const lines = DEFAULT_RULES.split('\n');
  const search = lines.findIndex((line) => line.startsWith('- Before starting a piece of work, look for a related task'));
  assert.match(lines[search + 1], /^- When the user asks you to work on a task/);
});

test('the default rules describe the status flow, read from the lists, with the project instructions on top', () => {
  assert.match(DEFAULT_RULES, /^## Status flow$/m);
  assert.match(DEFAULT_RULES, /`taskwire lists` shows in `flow` the status of each list for each step/);
  assert.match(DEFAULT_RULES, /When a step is `null`, skip it: never pick or create another status in its place/);
  assert.match(DEFAULT_RULES, /The project `instructions` win over this flow/);
  for (const step of ['backlog', 'todo', 'inProgress', 'review', 'closed']) assert.match(DEFAULT_RULES, new RegExp(`^\\d\\. \`${step}\`: `, 'm'));
  assert.match(DEFAULT_RULES, /never move a task back to an earlier step unless the user asks/);
});

test('the default rules send work to check to the review step of the flow', () => {
  assert.match(DEFAULT_RULES, /`test`: the work is done but can be verified only by hand; move the task to the `review` status of its list/);
  assert.match(DEFAULT_RULES, /This is the status to use with `--needs test` and `--needs review`/);
  assert.doesNotMatch(DEFAULT_RULES, /the status the project uses for work to check/);
});

test('the default rules keep parent statuses aligned with all subtasks', async () => {
  const run = await runCli(['rules']);
  assert.equal(run.code, 0);
  const rules = (run.json() as RulesOut).rules;
  assert.match(rules, /^## Parent tasks and subtasks$/m);
  assert.match(rules, /Whenever you start working on a subtask or change its status, check its parent/);
  assert.match(rules, /Read the parent with `taskwire task get <parent-id>` and consider all its subtasks, including those in other areas/);
  assert.match(rules, /As soon as any subtask has started, move the parent to at least `inProgress`/);
  assert.match(rules, /Keep the parent in `inProgress` while any subtask still needs work/);
  assert.match(rules, /Move the parent to `review` only when all subtasks are in `review` or `closed`/);
  assert.match(rules, /Move the parent to `closed` only when all subtasks are `closed` and the parent's own acceptance criteria are verified/);
  assert.match(rules, /Repeat the check for each ancestor/);
  assert.match(rules, /Never clear a parent's `needs` mark/);
});

test('rules reports a newer version on npm with the command to install it', async () => {
  const run = await runCli(['rules'], { env: cacheEnv(), routes: latest('99.0.0') });
  assert.equal(run.code, 0);
  assert.deepEqual((run.json() as RulesOut).update, { latest: '99.0.0', command: `npm i -g ${PACKAGE.name}@latest` });
  assert.deepEqual(run.calls.map((call) => `${call.method} ${call.path}`), [DIST_TAGS]);
});

test('rules reports no update when the installed version is the latest', async () => {
  const run = await runCli(['rules'], { env: cacheEnv(), routes: latest(VERSION) });
  assert.equal((run.json() as RulesOut).update, null);
});

test('rules works as usual when the registry fails', async () => {
  const run = await runCli(['rules'], { env: cacheEnv(), routes: { [DIST_TAGS]: { status: 503 } } });
  assert.equal(run.code, 0);
  assert.equal((run.json() as RulesOut).update, null);
  assert.equal(run.stderr, '');
});

test('rules --pretty shows the update right after the title', async () => {
  const run = await runCli(['rules', '--pretty'], { env: cacheEnv(), routes: latest('99.0.0') });
  assert.ok(run.stdout.startsWith(
    `# taskwire rules (v${VERSION})\n\n` +
      `Update available: taskwire 99.0.0 (installed ${VERSION}). Tell the user and ask before running: npm i -g ${PACKAGE.name}@latest\n`,
  ));
});

test('the default rules explain the attachments, and that ClickUp projects use comments instead', () => {
  assert.match(DEFAULT_RULES, /^## Attachments$/m);
  assert.match(DEFAULT_RULES, /taskwire attachment add/);
  assert.match(DEFAULT_RULES, /screenshots/);
  assert.match(DEFAULT_RULES, /ClickUp projects/);
  assert.match(DEFAULT_RULES, /describe the evidence in a comment/);
});

test('the default rules say what to do with an update notice', () => {
  assert.match(DEFAULT_RULES, /If `taskwire rules` reports an `update`, tell the user and ask before running its `command`/);
});

test('the default rules say how to mark a task that waits for a person, and that only the person clears it', () => {
  assert.match(DEFAULT_RULES, /When the work stops because a person is needed, mark why with `taskwire task update <id> --needs decision\|test\|review`/);
  assert.match(DEFAULT_RULES, /Do not work on a task that waits for a person/);
  assert.match(DEFAULT_RULES, /Never clear it yourself \(`--needs none`\) unless the user asks/);
  assert.match(DEFAULT_RULES, /read first the comments the person wrote after your last one/);
});

test('the default rules give fixed English headings to the comment of a task waiting for a person, for tools to read', () => {
  assert.match(DEFAULT_RULES, /`### Questions`/);
  assert.match(DEFAULT_RULES, /`### Proposal`/);
  assert.match(DEFAULT_RULES, /`### Checked`/);
  assert.match(DEFAULT_RULES, /`### By hand`/);
  assert.match(DEFAULT_RULES, /stay in English whatever the project language/);
});

const AREA_RULES = readFileSync(new URL('../rules/areas.md', import.meta.url), 'utf8');
const NO_GROUP_RULES = readFileSync(new URL('../rules/areas-no-group.md', import.meta.url), 'utf8').trimEnd();
// The area section of a project in no group, as taskwire fills it.
const areaRules = (area: string) => AREA_RULES.replaceAll('{area}', area).replace('{group}', NO_GROUP_RULES.replaceAll('{area}', area));

test('rules adds the area section, with the area of the project, when the project has one', async () => {
  const run = await runCli(['rules'], { config: { provider: 'clickup', folderId: FOLDER_ID, area: 'mobile' } });
  const out = run.json() as RulesOut & { area: string | null };
  assert.equal(out.area, 'mobile');
  assert.equal(out.rules, `${DEFAULT_RULES}\n${areaRules('mobile')}`);
  assert.match(out.rules, /`mobile` area/);
  assert.doesNotMatch(out.rules, /\{(area|group)\}/);
});

test('rules has no area section when the project has no area', async () => {
  const out = (await runCli(['rules'])).json() as RulesOut & { area: string | null };
  assert.equal(out.area, null);
  assert.equal(out.rules, DEFAULT_RULES);
});

test('rules adds the area section to a project rules file too', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'taskwire-rules-'));
  writeFileSync(join(dir, '.taskwire.json'), JSON.stringify({ folderId: FOLDER_ID, area: 'be', conventions: { rulesFile: 'rules.md' } }));
  writeFileSync(join(dir, 'rules.md'), '# Our task rules\n');
  const run = await runCli(['rules', '--pretty'], { cwd: dir });
  assert.ok(run.stdout.includes(`# Our task rules\n\n${areaRules('be')}`));
});
