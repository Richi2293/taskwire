import { parseArgs } from 'node:util';
import type { ParseArgsOptionsConfig } from 'node:util';
import type { CommandInput } from './args.ts';
import { flag, optString } from './args.ts';
import type { Backend } from './backend.ts';
import { createClickUpBackend } from './clickup-backend.ts';
import { createClient } from './client.ts';
import type { Client, FetchFn, Warn } from './client.ts';
import { ACCOUNT_NAME_HINT, CONFIG_FILE, PROVIDERS, findConfig, isAccountName, readAccount, readSpoolwireHints } from './config.ts';
import type { ProjectConfig, Provider } from './config.ts';
import { createSpoolwireBackend } from './spoolwire-backend.ts';
import { agentLabel, createSpoolwireClient } from './spoolwire-client.ts';
import { EXIT, MISSING_CONFIG_HINT, TaskwireError, configError, usageError } from './errors.ts';
import { printError, printResult, printWarning } from './output.ts';
import type { Writer } from './output.ts';
import { groupsFilePath } from './groups.ts';
import { accountRequiredError, accountsFilePath, checkAccountBinding, checkProjectServer, registeredOrigin } from './accounts.ts';
import { addAccount, listAccounts } from './commands/accounts.ts';
import { packageInfo } from './package-info.ts';
import { resolveToken } from './token.ts';
import type { KeychainReader } from './token.ts';
import { checkForUpdate } from './update-check.ts';
import type { Context, SpoolwireServer } from './commands/context.ts';
import { conventions, folders, init, whoami } from './commands/setup.ts';
import { formatRules, rules } from './commands/rules.ts';
import { projectInfo, setArea } from './commands/project.ts';
import { addArea, initGroup, listAreas, removeArea, showGroup } from './commands/groups.ts';
import { formatSetup, setup } from './commands/setup-guide.ts';
import type { SetupOut } from './commands/setup-guide.ts';
import type { RulesOut } from './commands/rules.ts';
import { createList, listLists } from './commands/lists.ts';
import { listTags } from './commands/tags.ts';
import { getTask, listTasks } from './commands/tasks-read.ts';
import { createTask, deleteTask, updateTask } from './commands/tasks-write.ts';
import { addComment, updateComment } from './commands/comments.ts';
import { addChecklist, addChecklistItems, checkChecklistItem, removeChecklistItem, renameChecklistItem } from './commands/checklists.ts';
import { changeDependency } from './commands/dependencies.ts';
import { addAttachment, deleteAttachment, getAttachment, listAttachments } from './commands/attachments.ts';

export interface CommandSpec {
  options: ParseArgsOptionsConfig;
  // How many positional arguments (ids) the command accepts after its name.
  positionals: 0 | 1;
  // "optional": the config is read when there is one, as for "lists --folder" before init.
  needsConfig: boolean | 'optional';
  // Only "setup" runs without a token, so it can explain how to store one.
  needsToken?: false;
  run: (ctx: Context, input: CommandInput) => Promise<unknown>;
  // Replaces the generic --pretty view for commands whose result reads better as text.
  formatPretty?: (result: unknown) => string;
}

export interface CliDeps {
  argv: string[];
  env: Record<string, string | undefined>;
  cwd: string;
  stdout: Writer;
  stderr: Writer;
  fetch: FetchFn;
  sleep: (ms: number) => Promise<void>;
  now: () => number;
  readKeychain: KeychainReader;
}

export const HELP = `taskwire: manage the tasks of this project (ClickUp or spoolwire)

Setup:
  taskwire setup                  how an agent sets up taskwire in this project (guide and AGENTS.md block)
  taskwire account add <name> --provider spoolwire --url <url> [--force]
                  registers a spoolwire account on this machine: its agent key goes only to that server,
                  --force points an account to another server; only the user runs it
  taskwire accounts               the accounts registered on this machine
  taskwire whoami [--provider clickup|spoolwire]
  taskwire folders [--provider clickup|spoolwire]
                  on spoolwire, the folders are its projects
  taskwire init --folder <id> [--scope-list <id>]... [--list <id>] [--language <l>] [--instructions <text>]
                [--area <tag>] [--force] [--provider clickup|spoolwire]
                  --scope-list limits the project to some lists of the folder, --list is the default list,
                  --language and --instructions set the project conventions,
                  --area the tag of the project's tasks when several projects share the task list
                  Before a config exists, ClickUp is the default. For spoolwire pass --provider spoolwire
                  and --account <name>: the server is the one registered for that account,
                  and --folder is a spoolwire project id
  taskwire rules                  how agents must manage tasks in this project (rules and conventions)
  taskwire conventions            the project conventions only (language, instructions)
  taskwire project                the project configuration (folder, lists, account, area, group)
  taskwire area set <tag>|none    the area of the project in a task list shared by several projects

Groups of projects (on this machine, for projects that share a task list):
  taskwire group                  the group of this project: its areas, with the path of each repository
  taskwire group init <name> --description <text>   records a group, with this project's area described
  taskwire area add <name> --description <text> [--path <dir>] [--force]
                  adds or updates an area of the group; --path for an area with code in another repository,
                  --force for a name close to an existing area
  taskwire area remove <name>     takes an area out of the group, its tasks keep the tag
  taskwire areas [--include-closed]   the areas of the group with their number of tasks, and the tasks with no area

Lists:
  taskwire lists [--folder <id>] [--provider clickup|spoolwire]
                  --folder shows the lists of any folder (on spoolwire, of any project), also before init
  taskwire list create --name <name>   not available when the project is limited to some lists

Tasks:
  taskwire tasks [--list <id>] [--status <s>] [--tag <t>]... [--assignee <id|me>] [--include-closed]
                 [--search <words>]   every word in the name or description, ignoring case and accents
                 [--due-before YYYY-MM-DD] [--due-after YYYY-MM-DD]   the given day excluded
                 [--top-level]        leave out subtasks
                 [--limit <n>]        the n most recently created tasks
                 [--needs decision|test|review|any]   tasks waiting for a person, for that reason
                 [--area <tag>]... | --all-areas | --no-area   the tasks of other areas, of every area or of no
                                      area of the group (default: the project's area)
  taskwire tags                       the tags used in the project, with their number of tasks
  taskwire task get <id> [--comments <n>]   n most recent comments, 0 to skip them (default: up to 500)
  taskwire task create --name <name> [--list <id>] [--description <text> | --description-file <path>]
                       [--status <s>] [--priority urgent|high|normal|low] [--tag <t>]...
                       [--assignee <id|me>]... [--due YYYY-MM-DD] [--parent <id>]
                       [--needs decision|test|review]
                       [--area <tag>|none]...   the area tags of the task (default: the project's area)
  taskwire task update <id> [--name <name>] [--description <text> | --description-file <path>]
                       [--status <s>] [--priority <p>|none] [--add-tag <t>]... [--remove-tag <t>]...
                       [--add-assignee <id|me>]... [--remove-assignee <id|me>]... [--due YYYY-MM-DD|none]
                       [--list <id> | --parent <id>]
                       [--needs decision|test|review|none]   why the task waits for a person, none clears it
  taskwire task delete <id> --yes

Comments, checklists, dependencies:
  taskwire comment add <task-id> (--text <text> | --file <path>) [--assignee <id|me>]
  taskwire comment update <comment-id> --task <task-id> [--text <text> | --file <path>]
                  [--resolved | --unresolved] [--assignee <id|me|none>]   at least one change; none clears the assignee
                  (spoolwire only: --assignee, --resolved and --unresolved are refused on ClickUp)
  taskwire checklist add <task-id> --name <name> [--item <text>]...
  taskwire checklist check <item-id> --task <task-id> [--uncheck]
  taskwire checklist add-item <checklist-id> --task <task-id> --item <text>...
  taskwire checklist rename-item <item-id> --task <task-id> --name <text>
  taskwire checklist remove-item <item-id> --task <task-id> --yes
  taskwire dependency add <task-id> --blocked-by <task-id>
  taskwire dependency remove <task-id> --blocked-by <task-id>

Attachments (spoolwire projects only):
  taskwire attachment add <task-id> --file <path> [--name <name>] [--comment <id>]
                  attaches a file of up to 25 MB to the task, or to one of its comments
  taskwire attachment list <task-id>
  taskwire attachment get <attachment-id> --output <path> [--force]
                  saves the file, --force replaces an existing file
  taskwire attachment delete <attachment-id> --yes

Global options: --pretty (human readable output), --help, --version,
                --account <name> (use the token of that account instead of the project's; the setup commands
                need it with --provider spoolwire, and follow the provider of the project's .taskwire.json)
Output is JSON on stdout; errors and warnings are JSON lines on stderr.
Exit codes: 0 ok, 1 provider or network error, 2 usage error, 3 configuration error.
`;

const GLOBAL_OPTIONS: ParseArgsOptionsConfig = {
  pretty: { type: 'boolean' },
  help: { type: 'boolean' },
  account: { type: 'string' },
};

export const COMMANDS: Record<string, CommandSpec> = {
  setup: {
    options: {},
    positionals: 0,
    needsConfig: false,
    needsToken: false,
    run: (ctx) => setup(ctx),
    formatPretty: (result) => formatSetup(result as SetupOut),
  },
  'account add': {
    options: { provider: { type: 'string' }, url: { type: 'string' }, force: { type: 'boolean' } },
    positionals: 1,
    needsConfig: false,
    needsToken: false,
    run: async (ctx, input) => addAccount(ctx, input),
  },
  accounts: { options: {}, positionals: 0, needsConfig: false, needsToken: false, run: async (ctx) => listAccounts(ctx) },
  whoami: { options: { provider: { type: 'string' } }, positionals: 0, needsConfig: false, run: (ctx) => whoami(ctx) },
  folders: { options: { provider: { type: 'string' } }, positionals: 0, needsConfig: false, run: (ctx) => folders(ctx) },
  init: {
    options: {
      provider: { type: 'string' },
      folder: { type: 'string' },
      list: { type: 'string' },
      'scope-list': { type: 'string', multiple: true },
      language: { type: 'string' },
      instructions: { type: 'string' },
      area: { type: 'string' },
      force: { type: 'boolean' },
    },
    positionals: 0,
    needsConfig: false,
    run: (ctx, input) => init(ctx, input),
  },
  rules: {
    options: {},
    positionals: 0,
    needsConfig: true,
    run: (ctx) => rules(ctx),
    formatPretty: (result) => formatRules(result as RulesOut),
  },
  conventions: { options: {}, positionals: 0, needsConfig: true, run: async (ctx) => conventions(ctx) },
  project: { options: {}, positionals: 0, needsConfig: true, run: async (ctx) => projectInfo(ctx) },
  'area set': { options: {}, positionals: 1, needsConfig: true, run: async (ctx, input) => setArea(ctx, input) },
  group: { options: {}, positionals: 0, needsConfig: true, run: async (ctx) => showGroup(ctx) },
  'group init': {
    options: { description: { type: 'string' } },
    positionals: 1,
    needsConfig: true,
    run: async (ctx, input) => initGroup(ctx, input),
  },
  'area add': {
    options: { description: { type: 'string' }, path: { type: 'string' }, force: { type: 'boolean' } },
    positionals: 1,
    needsConfig: true,
    run: async (ctx, input) => addArea(ctx, input),
  },
  'area remove': { options: {}, positionals: 1, needsConfig: true, run: async (ctx, input) => removeArea(ctx, input) },
  areas: {
    options: { 'include-closed': { type: 'boolean' } },
    positionals: 0,
    needsConfig: true,
    run: (ctx, input) => listAreas(ctx, input),
  },
  lists: {
    options: { folder: { type: 'string' }, provider: { type: 'string' } },
    positionals: 0,
    needsConfig: 'optional',
    run: (ctx, input) => listLists(ctx, input),
  },
  'list create': {
    options: { name: { type: 'string' } },
    positionals: 0,
    needsConfig: true,
    run: (ctx, input) => createList(ctx, input),
  },
  tasks: {
    options: {
      list: { type: 'string' },
      status: { type: 'string' },
      tag: { type: 'string', multiple: true },
      assignee: { type: 'string' },
      'include-closed': { type: 'boolean' },
      search: { type: 'string' },
      'due-before': { type: 'string' },
      'due-after': { type: 'string' },
      'top-level': { type: 'boolean' },
      limit: { type: 'string' },
      needs: { type: 'string' },
      area: { type: 'string', multiple: true },
      'all-areas': { type: 'boolean' },
      'no-area': { type: 'boolean' },
    },
    positionals: 0,
    needsConfig: true,
    run: (ctx, input) => listTasks(ctx, input),
  },
  tags: { options: {}, positionals: 0, needsConfig: true, run: (ctx) => listTags(ctx) },
  'task get': {
    options: { comments: { type: 'string' } },
    positionals: 1,
    needsConfig: true,
    run: (ctx, input) => getTask(ctx, input),
  },
  'task create': {
    options: {
      name: { type: 'string' },
      list: { type: 'string' },
      description: { type: 'string' },
      'description-file': { type: 'string' },
      status: { type: 'string' },
      priority: { type: 'string' },
      tag: { type: 'string', multiple: true },
      assignee: { type: 'string', multiple: true },
      due: { type: 'string' },
      parent: { type: 'string' },
      needs: { type: 'string' },
      area: { type: 'string', multiple: true },
    },
    positionals: 0,
    needsConfig: true,
    run: (ctx, input) => createTask(ctx, input),
  },
  'task update': {
    options: {
      name: { type: 'string' },
      description: { type: 'string' },
      'description-file': { type: 'string' },
      status: { type: 'string' },
      priority: { type: 'string' },
      due: { type: 'string' },
      'add-tag': { type: 'string', multiple: true },
      'remove-tag': { type: 'string', multiple: true },
      'add-assignee': { type: 'string', multiple: true },
      'remove-assignee': { type: 'string', multiple: true },
      list: { type: 'string' },
      parent: { type: 'string' },
      needs: { type: 'string' },
    },
    positionals: 1,
    needsConfig: true,
    run: (ctx, input) => updateTask(ctx, input),
  },
  'task delete': {
    options: { yes: { type: 'boolean' } },
    positionals: 1,
    needsConfig: true,
    run: (ctx, input) => deleteTask(ctx, input),
  },
  'comment add': {
    options: { text: { type: 'string' }, file: { type: 'string' }, assignee: { type: 'string' } },
    positionals: 1,
    needsConfig: true,
    run: (ctx, input) => addComment(ctx, input),
  },
  'comment update': {
    options: {
      task: { type: 'string' },
      text: { type: 'string' },
      file: { type: 'string' },
      resolved: { type: 'boolean' },
      unresolved: { type: 'boolean' },
      assignee: { type: 'string' },
    },
    positionals: 1,
    needsConfig: true,
    run: (ctx, input) => updateComment(ctx, input),
  },
  'checklist add': {
    options: { name: { type: 'string' }, item: { type: 'string', multiple: true } },
    positionals: 1,
    needsConfig: true,
    run: (ctx, input) => addChecklist(ctx, input),
  },
  'checklist check': {
    options: { task: { type: 'string' }, uncheck: { type: 'boolean' } },
    positionals: 1,
    needsConfig: true,
    run: (ctx, input) => checkChecklistItem(ctx, input),
  },
  'checklist add-item': {
    options: { task: { type: 'string' }, item: { type: 'string', multiple: true } },
    positionals: 1,
    needsConfig: true,
    run: (ctx, input) => addChecklistItems(ctx, input),
  },
  'checklist rename-item': {
    options: { task: { type: 'string' }, name: { type: 'string' } },
    positionals: 1,
    needsConfig: true,
    run: (ctx, input) => renameChecklistItem(ctx, input),
  },
  'checklist remove-item': {
    options: { task: { type: 'string' }, yes: { type: 'boolean' } },
    positionals: 1,
    needsConfig: true,
    run: (ctx, input) => removeChecklistItem(ctx, input),
  },
  'dependency add': {
    options: { 'blocked-by': { type: 'string' } },
    positionals: 1,
    needsConfig: true,
    run: changeDependency('add'),
  },
  'dependency remove': {
    options: { 'blocked-by': { type: 'string' } },
    positionals: 1,
    needsConfig: true,
    run: changeDependency('remove'),
  },
  'attachment add': {
    options: { file: { type: 'string' }, name: { type: 'string' }, comment: { type: 'string' } },
    positionals: 1,
    needsConfig: true,
    run: (ctx, input) => addAttachment(ctx, input),
  },
  'attachment list': { options: {}, positionals: 1, needsConfig: true, run: (ctx, input) => listAttachments(ctx, input) },
  'attachment get': {
    options: { output: { type: 'string' }, force: { type: 'boolean' } },
    positionals: 1,
    needsConfig: true,
    run: (ctx, input) => getAttachment(ctx, input),
  },
  'attachment delete': {
    options: { yes: { type: 'boolean' } },
    positionals: 1,
    needsConfig: true,
    run: (ctx, input) => deleteAttachment(ctx, input),
  },
};

const GLOBAL_FLAGS = ['--pretty', '--help'];

// A command that runs without a token never calls the provider; this guards against a mistake.
const refuseWithoutToken = (): Promise<never> =>
  Promise.reject(new Error('This command runs without a token and cannot call the provider'));

const NO_TOKEN_CLIENT: Client = { request: refuseWithoutToken };

// On spoolwire projects the ClickUp-only setup commands (lists --folder) must not send the agent key to ClickUp.
const CLICKUP_ONLY_CLIENT: Client = {
  request: () => Promise.reject(usageError('This command works only on ClickUp projects')),
};

const noTokenBackend = (provider: Provider): Backend => ({
  provider,
  whoami: refuseWithoutToken,
  lists: refuseWithoutToken,
  createList: refuseWithoutToken,
  tasks: refuseWithoutToken,
  projectTags: refuseWithoutToken,
  task: refuseWithoutToken,
  createTask: refuseWithoutToken,
  updateTask: refuseWithoutToken,
  deleteTask: refuseWithoutToken,
  addComment: refuseWithoutToken,
  updateComment: refuseWithoutToken,
  addChecklist: refuseWithoutToken,
  addChecklistItems: refuseWithoutToken,
  updateChecklistItem: refuseWithoutToken,
  removeChecklistItem: refuseWithoutToken,
  changeDependency: refuseWithoutToken,
  addAttachment: refuseWithoutToken,
  listAttachments: refuseWithoutToken,
  downloadAttachment: refuseWithoutToken,
  deleteAttachment: refuseWithoutToken,
});

// The provider of the command: the config's, the one chosen with --provider for a setup command, or ClickUp.
// A spoolwire setup command has no config, so its server is the registered one (setupUrl).
function buildBackend(
  deps: CliDeps,
  config: ProjectConfig | null,
  setupUrl: string | null,
  token: string | undefined,
  warn: Warn,
): { client: Client; backend: Backend; spoolwire: SpoolwireServer | null } {
  const url = config?.provider === 'spoolwire' ? config.url : setupUrl;
  if (token === undefined) {
    const provider = url !== null ? 'spoolwire' : (config?.provider ?? 'clickup');
    return { client: NO_TOKEN_CLIENT, backend: noTokenBackend(provider), spoolwire: null };
  }
  const { fetch, sleep, now } = deps;
  if (url !== null) {
    const client = createSpoolwireClient({ url, key: token, fetch, sleep, warn, agent: agentLabel(deps.env) });
    return { client: CLICKUP_ONLY_CLIENT, backend: createSpoolwireBackend(client, config, warn), spoolwire: { client, url } };
  }
  const client = createClient({ token, fetch, sleep, now, warn });
  return { client, backend: createClickUpBackend(client, config, warn), spoolwire: null };
}

// The provider given with --provider, for the setup commands that run before a config says it.
function readProviderChoice(spec: CommandSpec, input: CommandInput): Provider | undefined {
  const value = optString(input.values, 'provider');
  // "account add" has its own --provider: it runs without a token and never reaches a provider.
  if (value === undefined || spec.needsToken === false) return undefined;
  const provider = PROVIDERS.find((candidate) => candidate === value);
  if (provider === undefined) throw usageError(`Unknown --provider "${value}"`, `Supported providers: ${PROVIDERS.join(', ')}`);
  return provider;
}

// The command name comes first; only the global flags may precede it.
function resolveCommand(argv: string[]): { spec: CommandSpec; rest: string[] } | null {
  const start = argv.findIndex((arg) => !GLOBAL_FLAGS.includes(arg));
  if (start === -1) return null;
  const first = argv[start];
  if (first.startsWith('-')) {
    throw usageError(`Options must come after the command, found "${first}" before it`, 'Example: taskwire tasks --list <id>');
  }
  const second = argv[start + 1];
  const twoWords = `${first} ${second}`;
  const key = second !== undefined && COMMANDS[twoWords] ? twoWords : first;
  const spec = COMMANDS[key];
  if (spec === undefined) {
    const shown = second === undefined || second.startsWith('-') ? first : twoWords;
    throw usageError(`Unknown command "${shown}"`, 'Run "taskwire --help"');
  }
  const consumed = key.split(' ').length;
  return { spec, rest: [...argv.slice(0, start), ...argv.slice(start + consumed)] };
}

function parseInput(spec: CommandSpec, rest: string[]): CommandInput {
  let input: CommandInput;
  try {
    const { values, positionals } = parseArgs({
      args: rest,
      options: { ...spec.options, ...GLOBAL_OPTIONS },
      allowPositionals: true,
      strict: true,
    });
    input = { values, positionals };
  } catch (error) {
    throw usageError(error instanceof Error ? error.message : String(error), 'Run "taskwire --help"');
  }
  const extra = input.positionals[spec.positionals];
  if (extra !== undefined) throw usageError(`Unexpected argument "${extra}"`, 'Run "taskwire --help"');
  return input;
}

// --account wins; otherwise the project's account. Commands that skip the config read it leniently from configDir.
function readAccountChoice(input: CommandInput, projectAccount: string | undefined, configDir: string | null): string | undefined {
  const chosen = optString(input.values, 'account');
  if (chosen !== undefined && !isAccountName(chosen)) throw usageError(`Invalid --account "${chosen}"`, ACCOUNT_NAME_HINT);
  return chosen ?? projectAccount ?? (configDir === null ? undefined : readAccount(configDir));
}

export async function main(deps: CliDeps): Promise<number> {
  let token: string | undefined;
  try {
    if (deps.argv.length === 1 && deps.argv[0] === '--version') {
      deps.stdout.write(`${packageInfo().version}\n`);
      return EXIT.ok;
    }
    const resolved = resolveCommand(deps.argv);
    if (resolved === null) {
      deps.stdout.write(HELP);
      return EXIT.ok;
    }
    const input = parseInput(resolved.spec, resolved.rest);
    if (flag(input.values, 'help')) {
      deps.stdout.write(HELP);
      return EXIT.ok;
    }
    // Setup commands never read the config, so a broken file cannot block the commands that repair it.
    const found = resolved.spec.needsConfig === false ? null : findConfig(deps.cwd);
    if (resolved.spec.needsConfig === true && found === null) {
      throw configError(`No ${CONFIG_FILE} found in ${deps.cwd} or its parents`, MISSING_CONFIG_HINT);
    }
    const chosen = readProviderChoice(resolved.spec, input);
    // --provider wins over a config of another provider (lists --folder looks at any project, whatever the folder holds).
    const config = found !== null && (chosen === undefined || found.config.provider === chosen) ? found.config : null;
    // The commands that skip the config follow the provider of the nearest file, read leniently, so a broken file can be repaired.
    const hints = resolved.spec.needsConfig === false && resolved.spec.needsToken !== false ? readSpoolwireHints(deps.cwd) : undefined;
    const provider = chosen ?? config?.provider ?? (hints === undefined ? undefined : 'spoolwire');
    const account =
      readAccountChoice(input, config?.account, resolved.spec.needsConfig === false ? deps.cwd : null) ??
      (provider === 'spoolwire' ? hints?.account : undefined);
    const accountsPath = accountsFilePath(deps.env);
    // Before the token is read, so a repository cannot send a key to a server the user did not register.
    let setupUrl: string | null = null;
    if (provider === 'spoolwire' && config === null) {
      // No valid config: the server is the one registered for the account, never an address given to the command.
      if (account === undefined) throw accountRequiredError();
      setupUrl = registeredOrigin(accountsPath, account);
      if (hints?.url !== undefined) checkProjectServer(account, setupUrl, hints.url);
    } else if (resolved.spec.needsToken !== false) {
      checkAccountBinding(accountsPath, config, account);
    }
    const tokenProvider = setupUrl === null ? config?.provider : 'spoolwire';
    token = resolved.spec.needsToken === false ? undefined : resolveToken(deps.readKeychain, deps.env, process.platform, account, tokenProvider);
    const secrets = token === undefined ? [] : [token];
    const warn = (message: string, hint?: string) => printWarning(deps.stderr, message, hint, secrets);
    const { client, backend, spoolwire } = buildBackend(deps, config, setupUrl, token, warn);
    const ctx: Context = {
      backend,
      client,
      spoolwire,
      config,
      configPath: config === null ? null : (found?.path ?? null),
      cwd: deps.cwd,
      groupsPath: groupsFilePath(deps.env),
      accountsPath,
      account: account ?? null,
      warn,
      checkUpdate: () => checkForUpdate({ fetch: deps.fetch, now: deps.now, env: deps.env }, packageInfo()),
    };
    const result = await resolved.spec.run(ctx, input);
    const pretty = flag(input.values, 'pretty');
    if (pretty && resolved.spec.formatPretty !== undefined) {
      deps.stdout.write(resolved.spec.formatPretty(result));
    } else {
      printResult(deps.stdout, result, pretty);
    }
    return EXIT.ok;
  } catch (error) {
    const known =
      error instanceof TaskwireError
        ? error
        : new TaskwireError(error instanceof Error ? error.message : String(error), EXIT.api);
    printError(deps.stderr, known, token === undefined ? [] : [token]);
    return known.exitCode;
  }
}
