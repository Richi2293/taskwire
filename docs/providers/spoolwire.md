# spoolwire

spoolwire is a task server you host yourself on Cloudflare. taskwire talks to its JSON API (v1) with an agent key. The server and its API contract live in the spoolwire repository.

## Agent key and server

Everything below is done by the user, not by an agent.

1. In spoolwire, open Settings > Agent keys and create a key. The key is shown once: copy it.
2. Save it in the macOS Keychain under the service of the account. On Windows, Linux or CI, set `TASKWIRE_API_TOKEN_<ACCOUNT>` instead (uppercase, `-` as `_`).

```
security add-generic-password -U -a "$USER" -s taskwire:acme -w
```

3. Register the account and the server it belongs to:

```
taskwire account add acme --provider spoolwire --url https://tasks.example.com
taskwire accounts
```

`taskwire accounts` lists the accounts registered on this machine. The registration is stored in `~/.config/taskwire/accounts.json` (`$XDG_CONFIG_HOME/taskwire` when set, or `$TASKWIRE_HOME`), next to the groups file. Relative `XDG_CONFIG_HOME` and `TASKWIRE_HOME` values are ignored.

To point an account to another server, run `taskwire account add` again with `--force`. If the file is broken, every command that reads an account stops until you repair it the same way.

### Local account selection

Each machine can name its accounts independently. On Windows, the home folder defaults to `USERPROFILE` when `HOME` is missing.

- A project specifies the server and workspace. Taskwire ignores legacy `account` fields and removes them the next time it writes the project file. Update the CLI on each machine before sharing a file without `account`.
- For one account per server, no further setup is needed. With several accounts on a server, the user can add `--workspace <workspace-id>` when registering an account. Repeating registration for the same server preserves its workspace. Changing a recorded workspace requires `--force`.
- An exact server and workspace match takes precedence over accounts on that server with no recorded workspace. If several choices remain, select one with `--account <name>`. No keys are tried to break a tie.
- An explicit choice must still match the server and any recorded workspace. Before accessing project data, the CLI checks the key against `GET /me` once per command. A mismatch stops the command. Local commands such as `project` report the resolved account without contacting the server.

### Why the registration exists

`.taskwire.json` is committed in the repository, so whoever controls a repository controls its `url`. Without a registration, a hostile repository could name its own server and receive your key. So the key of an account goes only to the server registered for it on your machine:

- the `url` in its `.taskwire.json` must have the same origin as the registered one, or the command stops with a configuration error (exit 3);
- an account registered for spoolwire is refused for ClickUp projects, and an unregistered account is ClickUp only;
- agents never run `taskwire account add`, and the hints of taskwire never offer a registration command: when a binding is missing or wrong, the agent stops and asks you.

## How a project maps to spoolwire

One project is one spoolwire project. taskwire reads and writes only the lists and tasks of that project, and checks it before every write.

```
cd path/to/project
taskwire setup                                              # the guide for the agent
taskwire folders --provider spoolwire --account acme        # the spoolwire projects (its "folders")
taskwire init --provider spoolwire --account acme --folder <project-id> [--list <id>]
taskwire lists
```

The setup commands (`whoami`, `folders`, `lists --folder`, `init`) take `--provider spoolwire --account <account>` until a `.taskwire.json` exists, and use the server registered for that account. They have no `--url` option: the registration is the only source of the server address.

A `.taskwire.json` for spoolwire:

```json
{
  "provider": "spoolwire",
  "url": "https://tasks.example.com",
  "workspaceId": "wabcdefabcdef",
  "projectId": "pabcdefabcdef",
  "listIds": ["labcdefabcdef"],
  "defaultListId": "labcdefabcdef",
  "area": "be",
  "conventions": { "language": "English" }
}
```

| Field | Meaning |
|---|---|
| `provider` | `spoolwire` |
| `url` | the server address, which must match the registration |
| `workspaceId` | the spoolwire workspace, found and saved by `init` |
| `projectId` | the spoolwire project (required) |
| `listIds` | lists of the project that belong to this taskwire project (optional: when missing, the project is every list) |
| `defaultListId` | list used by `task create` when `--list` is missing (optional; with `listIds`, one of them) |
| `area`, `conventions` | as in the README |

There is no `folderId` and no `needsTags`: spoolwire has projects instead of folders, and `needs` is a field of the task.

`taskwire init --list <id>` with a list outside the project (or outside `--scope-list`) exits 2.

## Differences from ClickUp

- `needs` is a field of the task, not a tag. `--needs decision|test|review` sets it and `--needs none` clears it.
- Tags never contain needs tags. `--tag`, `--add-tag` and `--remove-tag` refuse the names `needs-decision`, `needs-test` and `needs-review` with a usage error: use `--needs` instead.
- `taskwire tasks --search` is a text search made by the server, on the name and the description. `--needs`, `--due-before`, `--due-after` and `--top-level` are filtered by the server too. The area filter is applied by taskwire after reading, as on ClickUp.
- `taskwire tags` reads the tags of the project with one call (`GET /projects/:projectId/tags`, closed tasks included). When the project has `listIds`, the endpoint cannot be limited to them, so taskwire counts the tags from the tasks of those lists instead, as on ClickUp. The output is the same either way.
- `task update --parent none` works: it turns a subtask into a top-level task.
- Attachments are available (`attachment add`, `list`, `get`, `delete`), up to 25 MB per file and 5 GB per workspace. A file can be attached to a task or to one of its comments. `task get` also lists them in `attachments` (the same fields as `attachment list`, the ones of the comments included). On ClickUp the field is absent, because ClickUp attachments are not exposed.
- With `listIds`, `list create` is refused, as on ClickUp: create the list in spoolwire, then add its id to `listIds`.
- Due dates are days on the server. taskwire prints them as midnight of that day in the system time zone, like ClickUp.
- Comments can be assigned and resolved: `comment add --assignee <id|me>`, and `comment update` with `--resolved`, `--unresolved` and `--assignee <id|me|none>` (`none` clears it). On `comment update` `--text` and `--file` are optional when one of these is given. ClickUp refuses these options with a usage error (exit 2).
- Every comment of `task get` has `agent`: the label of the agent that wrote it, or `null` when a person did. On ClickUp it is always `null`.
- User ids in `assignees` and comments are strings, not numbers.
- Checking that a task or list belongs to the project uses its `projectId` (and `listIds` when set), with exit 3 when it does not.

## Agent label

When the environment variable `TASKWIRE_AGENT` is set, taskwire sends it in the `X-Spoolwire-Agent` header, and spoolwire records it as the agent in its activity. It must be 1 to 64 printable characters: any other value is ignored and no header is sent. Without it, no header is sent.

## Errors

| spoolwire answer | taskwire result |
|---|---|
| `invalid_request`, `conflict` | usage error, exit 2, with the message of the server |
| `unauthorized` | configuration error, exit 3: create a new agent key and save it again |
| `forbidden` | API error, exit 1: the key belongs to a viewer, ask a workspace owner for a member key |
| `not_found` | API error, exit 1: the id may be wrong, deleted, or in another workspace |
| `too_large` | API error, exit 1: files are limited to 25 MB, and 5 GB per workspace |
| network failure, other status | API error, exit 1 |

A 429 is retried once when the wait is 60 seconds or less. The agent key is never printed: the server messages are redacted.

## Notes for agents

The generic rules served by `taskwire rules` apply (see [agent-rules.md](../agent-rules.md)). On spoolwire, agents may use attachments, but never run `taskwire account add`: if the account or the server is not registered, they stop and ask the user.
