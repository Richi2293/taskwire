# Agent rules

AI agents get the task management rules from taskwire itself: `taskwire rules` prints the rules of the installed version together with the project conventions. Updating taskwire updates the rules in every project, with no change to the project files.

The rules cover only task management (tasks, comments, checklists, dependencies, statuses). They do not change how agents write code, commits or pull requests. The default rules are in [rules/tasks.md](../rules/tasks.md).

## Project setup

The simplest way is to let an agent do it. From the project root, tell it:

```
Set up taskwire in this project: run `taskwire setup` and follow it.
```

`taskwire setup` prints a guide for the agent ([rules/setup.md](../rules/setup.md)) and the block for the project's `AGENTS.md`. The agent checks the token, asks which folder, lists and language to use, runs `taskwire init`, adds the block to `AGENTS.md` and asks whether to commit `.taskwire.json`.

To do it by hand, paste the block from [rules/agents-block.md](../rules/agents-block.md) into the `AGENTS.md` of the project. If the project also has a `CLAUDE.md`, make it reference `AGENTS.md`. The block is short on purpose and should not need updates.

Projects set up before `taskwire rules` existed have a longer block copied from this page, projects set up with taskwire 0.1.2 lack the install line, and projects set up with taskwire 0.1.6 or earlier lack the in-progress line: replace the block with the one in [rules/agents-block.md](../rules/agents-block.md).

## Status flow

The default rules give every task the same flow: `backlog` (not planned yet, where new tasks start), `todo` (planned), `inProgress` (someone is working on it), `review` (a pull request or a deploy to check, used with `--needs test|review`) and `closed` (merged and verified). Lists name their statuses freely, so `taskwire lists` shows in `flow` which status of each list matches each step, or `null` when the list has none, and agents skip the steps that are `null`. How the provider finds them is on [its page](providers/clickup.md).

Projects that share a list therefore read the statuses the same way. A project adds only what differs, in `instructions`: for example "close a task only after a check in production", or the status to use for a step that is `null`.

### Parent tasks and subtasks

The default rules ask agents to check the parent whenever they start a subtask or change its status. They read all siblings, including those in other areas, and repeat the check for each ancestor using its list's `flow`.

- A parent moves to at least `inProgress` as soon as any subtask starts, even when other subtasks are still in `backlog` or `todo`.
- It stays in `inProgress` while any subtask or the parent's own work still needs work.
- It moves to `review` only when every subtask is in `review` or `closed` and its own work is ready for review.
- It closes only when every subtask is closed and its own acceptance criteria are verified.

The CLI updates only the task named in the command. Agents align parent statuses with separate commands; this is not automatic synchronisation. The existing rules still apply: no backward moves without the user's request, no clearing `needs` without permission, and no changes to a parent waiting for a person without their go-ahead. Agents report inconsistencies they cannot resolve under those rules.

## Project overrides

The defaults apply unless the project chooses otherwise, in the `conventions` of `.taskwire.json`:

- `language` and `instructions` are added on top of the default rules and win when they conflict. Use `instructions` for project habits, for example stricter conditions on the status flow or a naming rule. `taskwire init --language <l> --instructions <text>` writes them.
- `rulesFile` replaces the default rules entirely with a markdown file, given as a path relative to `.taskwire.json`. The project then no longer gets rule updates from taskwire, so use it only when the defaults do not fit at all.

```json
{
  "conventions": {
    "language": "Italian",
    "instructions": "Close a task only after a check in production.",
    "rulesFile": "docs/task-rules.md"
  }
}
```

## Projects that share a task list

Several projects of one product (for example the backend, the frontend and the app) may share one task list. Each project then sets its `area` in `.taskwire.json`, a tag such as `be`, `fe` or `mobile`, with `taskwire area set <tag>` or `taskwire init --area <tag>`. The area is meant for projects in separate repositories: a monorepo with a single `.taskwire.json` leaves it out and sees every task.

With an area, `taskwire tasks` shows only the tasks with its tag, `taskwire task create` adds the tag, and `taskwire rules` ends with a section ([rules/areas.md](../rules/areas.md)) that tells agents how to pick the area of a task, how to reach the other areas and how to split a task that touches several of them. Writes are not limited to the area: an agent may comment on a task of another area or create its subtask there.

The projects that share a task list form a group, recorded on the machine with `taskwire group init` and `taskwire area add` (see Groups of projects in the README). The group also holds the areas without code, such as `infra` or `feedback`, so that work outside every repository gets its own tag instead of the area of the project the agent runs in. With a group, the area section lists every area with the folder of its code ([rules/areas-no-group.md](../rules/areas-no-group.md) replaces the list when there is none, and tells agents how to record the group). Agents may create areas without asking, unlike other tags: `taskwire area add` refuses a name close to an existing area, and the rules ask for a report of the areas created at the end of the session.

A task that touches several areas is either one task with each area tag, for one piece of work done in one go (a decision, an analysis), or a container with one subtask per area when each repository has code to change. An agent does only the part of its repository; it leaves the other subtasks ready and, when its tool can start another agent in a folder, starts one in the folder of that area. taskwire itself never starts agents.

## Tasks waiting for a person

The rules ask agents to mark a task when the work stops because a person is needed, with `taskwire task update <id> --needs decision|test|review`, and to explain in a comment what the person must do. The mark is a tag on ClickUp, so it also shows and filters in its UI, and a field on spoolwire. Agents leave these tasks alone and never clear the mark: the person clears it (`--needs none`, or on ClickUp by removing the tag) as the go-ahead. On ClickUp the tag names can be changed with `needsTags` in `.taskwire.json`.

The comment opens its details with fixed English headings, whatever the project language, so tools can show them: `### Questions` and `### Proposal` for a decision, `### Checked` and `### By hand` for a test by hand.

## Sources of the writing rules

The writing rules follow plain language and web readability guidance: the [inverted pyramid](https://www.nngroup.com/articles/inverted-pyramid/) and [concise, scannable text](https://www.nngroup.com/articles/concise-scannable-and-objective-how-to-write-for-the-web/) (Nielsen Norman Group), the [GOV.UK style guide](https://guidance.publishing.service.gov.uk/writing-to-gov-uk-standards/style-guides/a-to-z-style-guide/) (sentences over 25 words, bullets, numbered steps) and the [Federal Plain Language Guidelines](https://wid.org/wp-content/uploads/2022/03/FederalPLGuidelines.pdf) (short sentences, active voice).
