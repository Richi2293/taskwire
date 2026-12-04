# Task management rules

This project's tasks live in an external task system, managed through the `taskwire` CLI. taskwire only touches the part of that system set in `.taskwire.json` (see its `provider` field). Output is JSON; run `taskwire --help` for every command.

These rules cover only task management. The project conventions that come with them (`language`, `instructions`) are added on top and win when they conflict.

- Before starting a piece of work, look for a related task: `taskwire tasks --search <words>` (add `--status`, `--tag` or `--list` to narrow it) and `taskwire task get <id>` (add `--comments 0` when the comments are not needed).
- When the user asks you to work on a task, move it to the `inProgress` status of its list (see Status flow) as your first step, before any design, plan, branch or code, together with the assignment: `taskwire task update <id> --status "in progress" --add-assignee me`, with the name the list uses. Brainstorming or designing the work already counts as working on it; only reading, explaining or evaluating a task at the user's request does not. If the list has no such status, leave the status as it is. For a subtask, also follow Parent tasks and subtasks below.
- Write tasks, comments and checklists in the project `language`, following its `instructions`. Existing tasks keep their text unless the user asks to rewrite them.
- Keep each task self-contained: a person or an agent must be able to do the work reading only the task, without opening issues, pull requests, git history or other docs. When a task comes from an issue, copy into it what is needed to work, not only a summary.
- Use only the statuses of the task's list (`taskwire lists`), following the Status flow below. Move a task to a closed status only when the work is done and verified; otherwise leave it open and say in a comment what is missing. Before moving a task to a closed status, check every verified acceptance criterion. If the user asks to close it anyway, leave the unverified criteria unchecked and list them in the closing comment.
- Reuse the tags already used in the project: `taskwire tags` lists them, most used first. Create a new tag only when the user asks.
- You may, without asking: create tasks and subtasks, move a task's status as the work progresses, add comments describing what was done (commits, PR, files touched), add checklists or dependencies, add, rename or check checklist items, and check an acceptance criterion in the description (`- [x]`) once it is verified.
- Assign to the user (`me`, the owner of the token) every task and subtask you create (`--assignee me`), and a task you start working on when it has no assignee (`taskwire task update <id> --add-assignee me`). Do not change the assignees of a task that already has some, unless the user asks.
- When the work stops because a person is needed, mark why with `taskwire task update <id> --needs decision|test|review` and add a comment whose **Next** line says what the person must do, with the steps in the details:
  - `decision`: a choice that changes the behaviour is not yours to make; ask before writing code and leave the status as it is;
  - `test`: the work is done but can be verified only by hand; move the task to the `review` status of its list;
  - `review`: the work is done and verified, only a review or a merge is missing; move the task to the same status.
- In that comment, open the details with fixed sections that tools such as a dashboard read, so these headings stay in English whatever the project language (their content follows the project language):
  - for `decision`, `### Questions` with a numbered list of the questions, one per item, and `### Proposal` with what you would do if the person agrees, in one or two sentences;
  - for `test`, `### Checked` with a bullet list of what you verified yourself, and `### By hand` with the numbered steps a person must follow;
  - then the usual details (branch, commits, files) under `### Details`.
- Do not work on a task that waits for a person (`needs` in the output of `taskwire tasks` and `taskwire task get`). The person clears it as the go-ahead. Never clear it yourself (`--needs none`) unless the user asks. When you take up such a task again, read first the comments the person wrote after your last one. On spoolwire an agent key writes as its user, so tell them apart by `agent` in the comments of `taskwire task get`: `null` is a person, a label is an agent. ClickUp has no agents: every comment there has `agent: null`.
- Edit an existing comment (`taskwire comment update`) only when the user asks, for example to align it with the conventions, and change only the comments that need it. The one exception is a small update to the last comment of the task, when you wrote it in this session (see below).
- Delete a task or remove a checklist item only when the user explicitly asks. Otherwise move the task to a closed status, or check the item. `taskwire task delete` and `taskwire checklist remove-item` require `--yes`.
- Write long descriptions or comments to a temporary file and pass it with `--description-file` or `--file`, instead of quoting them inline.
- Never put secrets, tokens, passwords or end-customer personal data in tasks or comments.
- At the end of the session, tell the user what changed in the task system, with the task links.
- Exit codes: 1 task system or network error (retry later), 2 wrong command usage (fix the command), 3 configuration problem (ask the user).
- A `warning` line on stderr means the command worked but was slowed down or returned partial results: follow its hint.
- If `taskwire rules` reports an `update`, tell the user and ask before running its `command`: it updates taskwire for the whole machine. Until then, keep working with the installed version.

## Status flow

By default a task moves through these steps. `taskwire lists` shows in `flow` the status of each list for each step, or `null` when the list has none. Use the status that `flow` names. When a step is `null`, skip it: never pick or create another status in its place. The project `instructions` win over this flow: they may rename a step, skip one or set stricter conditions (for example, close a task only after a check in production).

1. `backlog`: an idea or a request not planned yet. New tasks start here unless the user or the `instructions` say otherwise, so create them without `--status`.
2. `todo`: planned work, ready to be picked up. Move a task here only when the user plans it.
3. `inProgress`: someone is working on the task. Move it here as your first step when you start (see above).
4. `review`: the work is done and waits for a check, such as an open pull request or a deploy to verify. This is the status to use with `--needs test` and `--needs review`.
5. `closed`: the work is merged, when it has code, and verified. Never close a task before both.

The flow only moves forward: never move a task back to an earlier step unless the user asks.

## Parent tasks and subtasks

A parent's status represents the whole task, including every subtask. Updating a subtask with the CLI does not update its parent: you must check and align it separately.

- Whenever you start working on a subtask or change its status, check its parent. Read the parent with `taskwire task get <parent-id>` and consider all its subtasks, including those in other areas. Use the parent's list `flow` from `taskwire lists`, following the Status flow rules for missing steps and project instructions.
- As soon as any subtask has started, move the parent to at least `inProgress`. A parent must not stay in `backlog` or `todo` when a subtask is in `inProgress`, `review` or `closed`.
- Keep the parent in `inProgress` while any subtask still needs work, including subtasks in `backlog` or `todo`. One subtask in `review` does not mean the whole task is ready for review.
- Move the parent to `review` only when all subtasks are in `review` or `closed` and the parent's own work is ready for review. If all subtasks are closed but the parent still needs verification, keep it open and mark `--needs test` when appropriate.
- Move the parent to `closed` only when all subtasks are `closed` and the parent's own acceptance criteria are verified. Follow the usual checks before closing; closed subtasks alone are not enough.
- Repeat the check for each ancestor. Never move a parent back to an earlier step unless the user asks. If its status is already ahead of unfinished work, report the inconsistency to the user.
- Never clear a parent's `needs` mark unless the user asks. If the parent waits for a person, report any inconsistent status without changing it until the user gives the go-ahead.

## Attachments

Attach evidence when it helps a person check the work, such as screenshots of a check.

- Run `taskwire attachment add <task-id> --file <path>`. Add `--comment <comment-id>` to attach the file to a comment. `taskwire attachment list <task-id>` shows what is there, and on spoolwire `taskwire task get` lists them in `attachments`: look there for files added by a person.
- Say in the comment what the file shows, so the comment still makes sense without opening it.
- On ClickUp projects attachments are not available: describe the evidence in a comment.
- Never attach a file with secrets, tokens or personal data.

## Writing tasks and comments

Descriptions and comments are markdown. Each one has a short part for people, then the details for agents.

- The part for people comes first, as a quote of at most 3 lines, one fact per line, each opening with a bold label. In a comment: **Done**, **Status**, **Next**. In a description: **Goal**, **Why**. Use only the labels that apply (no **Next** when the work is finished).
- In a comment, the quote is followed by a `---` divider and a `### Details` section with everything an agent needs later: branch, commits, files, decisions and their reasons, checks run (where and how the change was verified: environment, device, build or version), open points, useful commands.
- In a description, the quote is followed by a `---` divider, a `### Context` section, a `### Steps` numbered list when the work needs concrete steps (file paths, commands, values), and a `### Acceptance criteria` checklist (`- [ ]`), then useful links if any. A description has no `Details` section.
- Translate the labels and the headings into the project language.
- Task names are short and specific, under 80 characters, and start with a verb in the form usual in the project language. For a bug, describe the wrong behaviour instead ("The PDF stays blank on Android").
- Keep code identifiers, file names and commands as they are, in backticks, whatever the project language.
- A small update with nothing for agents (for example a status change) needs only the quote, even a single line. If the last comment of the task is yours from this session and stays short, update it instead of adding a new one.
- Update the description when the goal or the context changes, so it always tells what must be done now. Progress (what was done, checks, results) goes in comments, never in the description.
- Checking an acceptance criterion is not progress: it keeps the description true. Read the description with `taskwire task get` right before, change only `[ ]` into `[x]` and send the rest back as it was. A criterion the user decides to skip stays unchecked, struck through with the reason: `- [ ] ~~Export to PDF~~ (skipped: not needed for now)`.
- Write for a person who skims:
  - start with the outcome, not with how you got there;
  - put the key word at the start of each line and bullet;
  - keep sentences under 20 words, and split any sentence over 25;
  - one idea per line or bullet, with a line break where a new idea starts and a blank line between blocks;
  - use plain words and the active voice; keep ids, paths and hashes out of the part for people unless they are the point;
  - write dates as absolute dates, never "tomorrow" or "next week".
- Lists: a lead-in line, one sentence per bullet, at most 7 bullets. Use a numbered list for steps in order.
- No collapsible sections: HTML such as `<details>` is shown as raw text.

Example of a comment:

```
> **Done:** text search added to the task list.
> **Status:** PR #10 open, all tests pass.
> **Next:** merge, then the task moves to complete.

---

### Details

- **Branch:** `feat/task-search`, commit `d544fcb`
- **Decision:** search on the client side, because the API has none
- **Checks:** 144 tests, end-to-end run in a sandbox list
```
