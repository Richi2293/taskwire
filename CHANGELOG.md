# Changelog

All notable changes to taskwire are recorded here. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and versions follow [Semantic Versioning](https://semver.org/).

## [Unreleased]

## [0.1.12] - 2026-12-17

### Changed

- Spoolwire projects resolve local accounts by server and workspace. Legacy account names are ignored and new project files omit them. Upgrade every machine before sharing the new format. Use `--account` for ambiguous matches.
- Verify the active workspace before accessing project data. Find local registrations through `USERPROFILE` when Windows has no `HOME`.

## [0.1.11] - 2026-12-04

### Added

- The spoolwire provider: taskwire can manage the tasks of a self-hosted spoolwire server, with the same commands and the same output as on ClickUp. See `docs/providers/spoolwire.md`.
- Attachment commands for spoolwire projects: `taskwire attachment add`, `list`, `get` and `delete --yes`, for files of up to 25 MB.
- `taskwire account add <name> --provider spoolwire --url <url>` and `taskwire accounts`: the user registers a spoolwire account and its server on the machine, and the agent key goes only to that server. Agents never run `account add`.
- `--provider clickup|spoolwire` on the setup commands (`whoami`, `folders`, `lists --folder`, `init`), with `--account <name>` for spoolwire.
- `TASKWIRE_AGENT`: a label sent to spoolwire in the `X-Spoolwire-Agent` header, recorded in its activity.
- `agent` on each comment of `taskwire task get`: the label of the agent that wrote it on spoolwire, `null` for a person. On ClickUp it is always `null`.
- `attachments` in `taskwire task get` on spoolwire, with the same shape as `attachment list`, attachments of comments included.
- Resolve and assign comments on spoolwire: `comment add --assignee <id|me>`, and `comment update` with `--resolved`, `--unresolved` and `--assignee <id|me|none>`. `--text` and `--file` are optional when another change is given. On ClickUp these options are a usage error.

### Changed

- The help text and the setup guide no longer assume ClickUp.
- User ids in the output may be strings (spoolwire) as well as numbers (ClickUp).
- A named account now reads `~/.config/taskwire/accounts.json` (`$XDG_CONFIG_HOME/taskwire` when set, or `$TASKWIRE_HOME`) also on ClickUp projects. A broken file stops the commands until it is repaired with `taskwire account add --force`, or fixed or deleted by hand.
- A relative `TASKWIRE_HOME` or `XDG_CONFIG_HOME` is ignored.
- On spoolwire, `taskwire tags` reads the project tags with one call when the project has no `listIds`. The output is the same.

## [0.1.10] - 2026-10-10

### Fixed

- The agent rules require checking and aligning parent statuses whenever a subtask starts or changes status, considering all siblings across areas and each ancestor. Parents move to in progress when work starts, reach review only when all subtasks and their own work are ready, and close only when every subtask is closed and their own acceptance criteria are verified. Project overrides, forward-only transitions and human approval marks still apply.

## [0.1.9] - 2026-10-02

### Added

- Groups of projects: the projects that share one task list, recorded on the machine in `~/.config/taskwire/groups.json` (or `$XDG_CONFIG_HOME/taskwire`, or `$TASKWIRE_HOME`), never in the repositories or in the task system. Each area of a group has a description and, when it has code, the folder of its repository; areas without code, such as `infra` or `feedback`, have none. Commands: `taskwire group init <name>`, `taskwire group`, `taskwire area add <name> --description <text> [--path <dir>]` and `taskwire area remove <name>`.
- `taskwire area add` refuses a name close to an existing area of the group (`infrastructure` when `infra` exists), unless `--force`.
- `taskwire areas` lists the areas with their number of tasks, and counts the tasks with no area of the group.
- `taskwire tasks --no-area` lists the tasks with no area of the group, to sort them.
- `taskwire task create --area none` creates a task with no area tag.
- `taskwire project` and `taskwire rules` print the `group` of the project, or `null`.

### Changed

- `--area` can be repeated: `taskwire tasks` keeps the tasks with any of the areas, and `taskwire task create` adds every one. In a group, `--area` accepts only the areas of the group.
- `taskwire tags` marks the tags that are areas with `"area": true`.
- `taskwire area set` in a group renames the area in the group too, and refuses to remove it.
- The area rules list the areas of the group with the folder of their code, tell agents to tag work without code with an area without code instead of the area of the project, allow agents to create areas on their own and report them, and accept two forms for a task that touches several areas: one task with each area tag, or a container with one subtask per area. Without a group, they explain how to record one. The setup guide records the group.

## [0.1.8] - 2026-10-02

### Added

- The agent rules have a default status flow: `backlog` (not planned yet, where new tasks start), `todo`, `inProgress`, `review` (used with `--needs test|review`) and `closed` (merged and verified). The project `instructions` still win over it.
- `taskwire lists` shows in `flow` which status of each list matches each step of the flow, or `null` when the list has none, so agents skip that step instead of guessing.

### Changed

- The agent rules point to the `inProgress` and `review` steps of the flow instead of describing those statuses in words.

## [0.1.7] - 2026-10-02

### Added

- Projects that share one task list can each set their `area`, a tag such as `be`, `fe` or `mobile` (`taskwire area set <tag>`, or `init --area`). `taskwire tasks` then shows only the tasks of that area (`--area <tag>` for another one, `--all-areas` for every task), `taskwire task create` adds the tag (`--area` for another one), and `taskwire rules` explains it to agents.
- `taskwire project` prints the project configuration as JSON, never the token.
- Tasks can be marked as waiting for a person, with the reason: `taskwire task update <id> --needs decision|test|review` (`--needs none` clears it), `task create --needs <kind>`, and `taskwire tasks --needs <kind>|any` to list them. Every task has a `needs` field. The mark is a tag (`needs-decision`, `needs-test`, `needs-review`), so it also shows in the task system; `needsTags` in `.taskwire.json` renames the tags.
- Named accounts, for projects in different accounts of the same task system: `"account": "<name>"` in `.taskwire.json`, `--account <name>` on every command, or `init --account <name>`. A named account reads its own token (Keychain service `taskwire:<name>`, or `TASKWIRE_API_TOKEN_<NAME>`) and never falls back to the default one. `whoami` shows the account used.
- Every task in `taskwire tasks` has `blockedBy`, the ids of the tasks it waits for, at no extra API call.

### Changed

- The agent rules tell agents when to mark a task as waiting for a person, to leave marked tasks alone and never to clear the mark themselves. The comment of a marked task opens with fixed sections, in English whatever the project language, so tools can read them: `### Questions` and `### Proposal` for a decision, `### Checked` and `### By hand` for a test.
- The agent rules ask to move a task to its in-progress status as the first step, before any design, plan or code, and put this rule right after the search for a related task. The block for `AGENTS.md` repeats it.

## [0.1.6] - 2026-09-27

### Added

- `taskwire setup` prints a guide for AI agents to set up taskwire in a project, with the block for its `AGENTS.md`. It works without a token or a config: tell your agent "Set up taskwire in this project: run `taskwire setup` and follow it."
- `taskwire lists --folder <id>` shows the lists of any folder, also before `init`.
- `taskwire init --language` and `--instructions` write the project conventions.

### Changed

- Without a `.taskwire.json`, commands suggest `taskwire setup`.
- The block for the `AGENTS.md` of projects moved to `rules/agents-block.md`; its text is unchanged.

## [0.1.5] - 2026-09-27

### Changed

- The npm package has the same description and keywords as the repository: "Agents forget. Tasks don't. A CLI-first task board for AI agents."

### Fixed

- `taskwire task get` returns comments in markdown, with the formatting they were written with (quotes, bold, headings, lists, code, links, dividers). Before, it returned them as plain text, so an agent editing a comment with `comment update` lost its formatting.
- On Linux and Windows, the error for a missing token suggests setting `TASKWIRE_API_TOKEN` instead of a macOS Keychain command.

## [0.1.4] - 2026-09-27

### Changed

- The README is rewritten: shorter, with a quick start, a before and after demo, a diagram of how taskwire works, a command overview and the whole configuration in one place. New logo and images live in `docs/assets/`.

## [0.1.3] - 2026-09-26

### Added

- taskwire is published on npm as `@richi2293/taskwire`: install it with `npm install --global @richi2293/taskwire`. A release workflow compiles it to JavaScript and publishes it when a version tag is pushed.
- `taskwire --version` prints the installed version.
- `taskwire rules` checks npm for a newer version at most once a day and reports it in the `update` field, with the command to install it. The agent rules ask agents to tell the user and ask before updating. `TASKWIRE_NO_UPDATE_CHECK=1` turns the check off.

### Changed

- The block for the `AGENTS.md` of projects tells agents how to install taskwire when it is missing: replace the block once.

## [0.1.2] - 2026-09-26

### Added

- `taskwire rules` prints the task management rules for agents with the project conventions, so projects always get the rules of the installed version. `conventions.rulesFile` replaces them with a project file.
- `listIds` in `.taskwire.json` limits a project to some lists of its folder, so several projects can share one folder: taskwire refuses the tasks and lists of the others. `init --scope-list <id>` writes it.
- `taskwire tags` lists the tags used in the project, with their number of tasks, so agents can reuse them.

### Changed

- The block for the `AGENTS.md` of projects is now short and points to `taskwire rules`: replace the old, longer block once.
- Comments are sent as markdown, so ClickUp shows headings, lists and quotes formatted instead of raw.
- The agent rules ask agents to assign to the user (`me`) the tasks they create and the unassigned tasks they start working on.
- The agent rules describe how to write descriptions and comments: a short part for people first, then the details for agents.
- The agent rules ask agents to move a task to the in-progress status of its list when they start working on it, instead of changing the status only at the end.
- The agent rules point to `taskwire tags` to find the tags to reuse.
- The agent rules ask agents to check the acceptance criteria in the description once verified, and before closing a task. Criteria left unchecked are listed in the closing comment, and skipped ones are struck through with the reason.

## [0.1.1] - 2026-09-25

### Added

- `task get --comments <n>` reads only the n most recent comments, and `--comments 0` skips them.
- `tasks --due-before`, `--due-after`, `--top-level` and `--limit` filter and shorten the task list.
- `task update --due none` and `--priority none` remove the due date and the priority.
- `task update --list <id>` moves a task and its subtasks to another list of the project, `--parent <id>` makes a task a subtask of another one.
- `checklist add-item`, `checklist rename-item` and `checklist remove-item --yes` edit the items of an existing checklist.
- `tasks --search <words>` finds tasks by words in the name or description, ignoring case and accents.

## [0.1.0] - 2026-09-25

First release. ClickUp is the only provider.

### Added

- Setup commands: `whoami`, `folders`, `init` (saves the workspace of the folder, so accounts with several workspaces work) and `conventions`.
- Task conventions in `.taskwire.json` (`language`, `instructions`) that tell agents how to write tasks in the project.
- Lists: `lists` and `list create`.
- Tasks: `tasks` with filters by list, status, tag and assignee, `task get` with subtasks, checklists, dependencies and comments, `task create`, `task update` and `task delete --yes`.
- Comments (`comment add`, `comment update`), checklists (`checklist add`, `checklist check`) and dependencies (`dependency add`, `dependency remove`).
- Every write checks that the task or list belongs to the project folder.
- Token read from the macOS Keychain (service `taskwire`), with `TASKWIRE_API_TOKEN` as fallback. The token is never printed.
- Compact JSON output on stdout, `--pretty` for a human readable view, errors and warnings as JSON lines on stderr, documented exit codes.
- Warnings for rate limit waits and truncated results. On a 429 taskwire waits and retries once.
- Due dates at midnight in the system time zone.
- Provider-neutral agent rules in `docs/agent-rules.md`.

[Unreleased]: https://github.com/Richi2293/taskwire/compare/v0.1.12...HEAD
[0.1.12]: https://github.com/Richi2293/taskwire/compare/v0.1.11...v0.1.12
[0.1.11]: https://github.com/Richi2293/taskwire/compare/v0.1.10...v0.1.11
[0.1.10]: https://github.com/Richi2293/taskwire/compare/v0.1.9...v0.1.10
[0.1.9]: https://github.com/Richi2293/taskwire/compare/v0.1.8...v0.1.9
[0.1.8]: https://github.com/Richi2293/taskwire/compare/v0.1.7...v0.1.8
[0.1.7]: https://github.com/Richi2293/taskwire/compare/v0.1.6...v0.1.7
[0.1.6]: https://github.com/Richi2293/taskwire/compare/v0.1.5...v0.1.6
[0.1.5]: https://github.com/Richi2293/taskwire/compare/v0.1.4...v0.1.5
[0.1.4]: https://github.com/Richi2293/taskwire/compare/v0.1.3...v0.1.4
[0.1.3]: https://github.com/Richi2293/taskwire/compare/v0.1.2...v0.1.3
[0.1.2]: https://github.com/Richi2293/taskwire/compare/v0.1.1...v0.1.2
[0.1.1]: https://github.com/Richi2293/taskwire/compare/v0.1.0...v0.1.1
[0.1.0]: https://github.com/Richi2293/taskwire/releases/tag/v0.1.0
