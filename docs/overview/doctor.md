# Doctor

`bismuth doctor` answers one question: is this machine (and this vault) in the state the current
build expects? It finds leftovers from older builds, version skew between the app and what it
installed, and pending vault migrations, and `--fix` repairs them. Run it when the CLI or MCP server
is missing after an update, or when the daemon will not start; [troubleshooting](troubleshooting.md)
maps other symptoms to fixes.

It is one engine behind every surface, so they never disagree:

- the CLI: `bismuth doctor`, which an agent runs in its shell or through the `bismuth_cli` MCP tool
- two core routes, `GET /doctor` and `POST /doctor/fix` ([HTTP reference](../api/http-reference.md))
- the app's launch toast, and a boot pass that applies the safe repairs

## Running it

```bash
bismuth doctor                       # dry run: list findings, change nothing
bismuth doctor --fix                 # apply every repair (safe and destructive)
bismuth doctor --fix --safe-only     # apply safe repairs only
bismuth doctor --fix --only <id>[,<id>…]   # apply just these findings
bismuth doctor --section <id>[,<id>…]      # run only these sections
bismuth doctor --vault <path>        # also run the vault section on this vault
bismuth doctor --json                # the raw report
```

Sections: `install`, `legacy` (leftovers from older builds, such as the claude-bot service and old skill links), `daemon`, `runtime`, `backends`, and `vault`. On Windows the `daemon` section finds nothing, because the daemon is not available there. The vault section runs
only when a vault is given (`--vault` or `BISMUTH_VAULT`); without one the output says
`vault checks skipped // pass --vault <path>`.

A healthy machine prints `bismuth doctor // all clear`. Otherwise a header
`bismuth doctor // <n> findings // <d> need consent` is followed by one line per finding:
`<mark> <id>  <title>`, and `  -> <what the repair does> [<risk>]` when it has one. Marks are `✗`
error, `!` warn, `·` info, `✓` ok. Findings whose repair is destructive come first. With `--fix`,
each repaired line ends ` // fixed` or ` // failed: <first warning>`, and a destructive repair adds
` // backup <commit>`. `--only` with an id that matches
no finding applies nothing and prints `unknown id: <id>`.

A section that throws never stops the others: it becomes one `<section>.check-failed` error finding.

## Safe versus destructive

Every repair carries a risk.

- **safe**: removes only what is provably Bismuth's own and dead (ownership is judged by path shape
  under a `.bismuth` directory, never by a substring match), or reruns an installer or migration that
  boot already runs.
- **destructive**: deletes a directory a person might still want, unloads a service, or rewrites
  notes in a way boot does not already.

A repair never throws. It returns warnings, and a second run finds nothing left to do.

## See what the doctor repaired

Every repair the doctor applies, from the boot pass, the launch toast or `bismuth doctor --fix`,
becomes one `doctor` event in the daemon activity log. Run **Open daemon log**, or ask for it:

```bash
bismuth daemon logs --vault <path> --kind doctor
```

Each event reads `doctor  repair success` (or `repair failed`), and its note is the finding id, what
the repair did, the backup commit for a destructive repair, and the first warning of a failed one:

```text
legacy.claude-bot-home // delete /Users/you/.claude-bot // backup 3f9c2ab in /Users/you/.bismuth/doctor-backups
```

A run with a vault logs to that vault; a run without one (the boot pass with no vault, or the CLI
without `--vault`) logs to every vault Bismuth has registered. A vault whose daemon has never run
has no log, so it gets no event. A dry run, and a
repair that `--only` or `--safe-only` left out, logs nothing.

## Restore what a destructive repair removed

A destructive repair runs only after the doctor commits what it is about to delete or rewrite to a
local git repo, `~/.bismuth/doctor-backups`. If that backup fails, the repair is not applied and
reports `failed: backup failed, nothing changed: <reason>`. Safe repairs delete without a backup.

Each backup is one commit holding a tar archive of the touched paths. The repo's work tree stays
empty; the archive lives in the commit. To put the files back, take the commit from the log line or
the ` // backup <commit>` suffix:

```bash
git -C ~/.bismuth/doctor-backups log --oneline              # one "<id> // <what>" commit per backup
git -C ~/.bismuth/doctor-backups show --stat <commit>       # the archive's file name
git -C ~/.bismuth/doctor-backups show <commit>:<file> | tar -xzf - -C /
```

Restoring a service file does not reload the service. Nothing prunes the backup repo; delete it once
the copies are not needed.

## What boot does

In the bundled app, after the machine-wide install settles, core runs the
doctor with **safe repairs only** and logs `bismuth doctor: fixed <n>, <d> waiting for consent`, plus
the first warning of any repair that failed. Dev runs skip it, and `BISMUTH_NO_BOOT_DOCTOR=1` skips it
everywhere. Boot runs every section except `vault`, because boot already runs the vault's own migrations itself.

Destructive repairs wait for you. When any are pending, each window shows one toast at launch:
`doctor // 2 repairs need your ok: <title 1>, <title 2>` (with more than two, the end reads
`<title 1>, <title 2> +<n> more`). Its **fix** button applies exactly those findings and the toast
becomes `doctor // fixed <k> of <n>`. It disappears after 20 seconds, and there is no toast when
nothing is pending or `/doctor` is unavailable (the in-process backend for mobile answers 501). Running
`bismuth doctor --fix` in a shell is the same decision, made by hand.

## What does the doctor check with `BISMUTH_HOME` set?

When `BISMUTH_HOME` names a folder other than `~/.bismuth`, the doctor checks and repairs that folder and nothing else on the machine: not the `PATH` link, the agent registrations, the daemon service, or leftovers in your home folder and the app's config.
In a folder not named `.bismuth`, which [may hold files of yours](storage.md#what-do-install-and-uninstall-do-with-bismuth_home-set), it also skips every cleanup that would judge a file by its name alone.

## Agent mode

A process Bismuth stamped as an agent's hand (`BISMUTH_AGENT_CHANNEL` set to anything but owner), or
one spawned by the MCP server (`BISMUTH_MCP_CHANNEL` set), runs the doctor in **agent mode**.
The visibility gate classes `doctor` as always safe because it never prints a note body, so the
command itself holds the two limits:

- `--fix` is forced to **safe repairs only**, whatever flags were passed. Destructive repairs stay
  pending for the owner, and the CLI prints `agent mode // destructive repairs need the owner`.
- If the vault hides anything from that channel (see [visibility](../vault/visibility.md)), the
  `vault` section is dropped, because its finding ids carry note paths.

A chat's shell is sandboxed and cannot register the daemon with launchd. A daemon repair run there fails with `EPERM`; its error gives the first line of the failure, then says to run `bismuth doctor --fix` through the `bismuth_cli` MCP tool, which runs outside the sandbox, or to quit and reopen Bismuth, which registers the daemon again.

`GET /doctor` and `POST /doctor/fix` are owner-only: an agent channel gets `403`.

## Finding ids

Ids are `<section>.<slug>`. A problem that can hit many items (stale run records, bases with a `views:` list, leftover
temp files) is ONE finding per kind: its title carries the count, its detail lists the items (the first
10, then `+<n> more`), and one repair covers them all. Only the few-at-most kinds carry a
`:<qualifier>` (`install.cli-link-stale:<path>`, `install.mcp-other-stale:<id>`, `legacy.skill-link:<id>`).
Ids are unique within a report. The human report pads the id column to at most 32 characters.

| id | what it means | what the repair does (risk) |
|---|---|---|
| `<section>.check-failed` | A section threw while checking (for example, unreadable folder). | none |
| `backends.<backendId>` | An agent CLI is installed but its probe failed. | none |
| `backends.claude` | `claude` is not on PATH. | none |
| `backends.hermes-mcp` | hermes is installed but its own Python cannot import the MCP SDK, so hermes skips Bismuth's tool; the fix line gives the `uv tool install --reinstall` command, which doctor never runs. | none |
| `install.not-installed` | Bismuth's machine-wide CLI and MCP are not installed (a dev checkout, usually). | none |
| `install.version-skew` | The installed CLI/MCP tools differ from the ones bundled with this app. | reruns the installer (safe) |
| `install.cli-link-missing` | The `bismuth` command is not linked onto PATH (macOS and Linux). | relinks it (safe) |
| `install.cli-not-on-path` | On Windows, `~/.bismuth/bin` holds `bismuth.exe` but that folder is not on `PATH`; the detail gives the PowerShell command that adds it. | none |
| `install.cli-link-stale:<path>` | A `bismuth` link on PATH points at a Bismuth that is missing. | unlinks it, then relinks (safe) |
| `install.mcp-claude-missing` | Claude has no `bismuth` MCP registration. | registers it (safe) |
| `install.mcp-claude-stale` | Claude's `bismuth` MCP registration points at a stale binary. | re-registers it (safe) |
| `install.mcp-other-stale:<registrarId>` | Another agent CLI's `bismuth` MCP entry (one you opted into) is stale. | re-registers that entry (safe) |
| `legacy.skill-link:<id>` | An old Bismuth skill symlink remains in `~/.claude/skills`. | unlinks it (safe) |
| `legacy.skills-dir` | `~/.bismuth/skills` remains from a build that shipped skills. Not reported when `~/.bismuth` is a link to a folder of another name. | removes the directory (safe) |
| `legacy.claude-bot-service` | The old claude-bot service is still registered with launchd/systemd. | unloads and removes it (destructive) |
| `legacy.claude-bot-clone` | A clone of the old claude-bot repo sits in `~/.bismuth/claude-bot`. | removes the directory (destructive) |
| `legacy.claude-bot-home` | `~/.claude-bot` still exists (info when its contents are already in a vault, warn when not). | removes it, only when the migrated copy is found in the destination vault's `.daemon/memory` (destructive) |
| `legacy.claude-bot-marker-old-home` | A claude-bot migration marker records an old home directory. | none |
| `legacy.obsidian-bundle-dirs` | App-support folders from an old `com.michael.obsidian*` bundle id remain. | removes each (destructive) |
| `legacy.sandboxes` | Old sandbox folders remain. | none |
| `daemon.unit-missing-binary` | The daemon service points at a binary that does not exist. | removes the service (destructive) |
| `daemon.unit-old-home` | The daemon service was written under an old home directory. | re-registers the service (safe) |
| `daemon.not-loaded` | The daemon service is registered (a written plist, or the app's agent in Login Items) but launchd holds no job for it, so the daemon is not running (macOS). In a chat's sandboxed shell, which cannot ask launchd, a live daemon process raises no finding. | registers the service again and starts it (safe) |
| `daemon.not-running` | launchd holds the daemon's job but no daemon is alive and its last exit code is non-zero, e.g. 78 when launchd cannot find its program (macOS). | registers the service again and starts it (safe) |
| `daemon.binary-skew` | The installed daemon binary differs from the one bundled with this app. | reinstalls it from the bundle (safe) |
| `daemon.app-removed` | `~/.bismuth/bin/bismuth-daemon` links into a Bismuth.app that is missing, while the daemon service stays registered. | removes the service and the link (safe) |
| `daemon.temp-binary` | Half-placed daemon binaries or links were left in `~/.bismuth/bin`. | unlinks them all (safe) |
| `daemon.atomic-tmp` | Leftover atomic-write temp files sit in the daemon directory. | unlinks them all (safe) |
| `daemon.log-size` | Daemon logs have grown past 10 MB. | keeps the last 1 MiB of each (safe) |
| `runtime.stale-run-record` | Run records name owner processes that are not alive; the detail lists their vaults. | unlinks them all (safe) |
| `runtime.trusted-commands-orphans` | The status-bar trust store has entries for vaults that are missing. | rewrites it without them (safe) |
| `runtime.gcal-orphan-keys` | The Google Calendar sync manifest has keys from an old home. | none (needs a migration, not a delete) |
| `runtime.app-config-vault-missing` | The app's saved vault folder is missing. | none |
| `runtime.agent-shim` | Leftover agent PATH-shim directories remain. | removes them all (safe) |
| `vault.settings-location` | The vault's settings sit in the old `settings.yaml` location. | migrates them to `.settings` (safe) |
| `vault.settings-link` | An error: `.settings`, or the older `settings.yaml` in use, is a link that leads to nothing, to an empty file or to a folder with no settings in it, so the app runs on defaults and agents are refused. | none |
| `vault.settings-retired-keys` | `.settings` carries keys the schema does not define. | reconciles the file (safe) |
| `vault.pages-link` | `.daemon/pages` is a link to a folder of notes, or to one that cannot be told from a hidden folder of this vault or another, so the inbox is empty. | none |
| `vault.daemon-folder-link` | A folder the daemon keeps files in, such as `.daemon/crons`, is a link that leads out of the vault or to another folder of it, or all of `.daemon` is one to a hidden folder, so what needs it waits. The line gives the `bismuth link-writes allow` command that allows it, or says to remove a link to a hidden folder of the vault. | none |
| `vault.pages-second-name` | A page has a second name on the disk, and a hidden folder that may hold it cannot be read, so the inbox leaves the page out. | none |
| `vault.chats-not-read` | With [learn from chats](../daemon/memory.md#learn-from-chats) on, the last `dream` could not tell which chats hold a hidden note, so it read none: something hidden, `.settings`, the list of vaults or the private marks cannot be read. | none |
| `vault.task-syntax` | Notes use the old emoji task syntax. | converts them to bracketed fields (safe) |
| `vault.base-views-list` | Bases use a one-entry `views:` list. | rewrites each flat (destructive) |
| `vault.base-views-multi` | Bases have a `views:` list with two or more entries, which cannot be flattened. | none |
| `vault.base-jsonl-config` | A warning: the first line of a `.base.jsonl` file, its config, does not parse. The detail lists the files. | none |
| `vault.ink-dir` | A leftover `<vault>/.ink` directory remains. | removes it, only when every file is empty or a drawing with no strokes, `.DS_Store` aside (destructive) |
| `vault.daemon-md` | A leftover `daemon.md` file remains. | none |
| `vault.visibility-profiles` | Old sandbox visibility profiles sit in `.daemon/tmp`. | unlinks those older than 7 days (safe) |
| `vault.backup-exclude` | The backup repo's `.git/info/exclude` lists stale lines. | prunes them (safe) |

## How it works

One engine in `core/src/doctor/` runs each section (`sections/*.ts`) against a context, applies the
eligible repairs and builds one sorted report.

`machineFolder()` in `core/src/bismuthInstall.ts` tells the context whether `BISMUTH_HOME` moved the machine
folder and whether that folder may hold other files; `claimMachineFiles()` beside it guards what the daemon's
installer (`core/src/daemonInstall.ts`) places there.

A destructive `Repair` must list `touches`, the paths it deletes or rewrites; the type makes it
required. Before applying one, `runDoctor` calls the context's `backup`, which in the real context is
`gitBackup` (`gitBackup.ts`): it archives the paths relative to `/` with `tar` (their parent
directories resolved, because tar will not extract through a symlinked ancestor such as macOS's
`/var`), commits the archive, then removes it from the work tree in a second commit. Every git call
runs under `env -u` for the variables that redirect which repo git targets, the same list
`core/src/backup.ts` strips. The backup lands in the report as `repair.backup` (`{repo, commit, file}`).

After each attempted repair, `runDoctor` calls the context's `logActivity`. The real context's
`activityVaults()` picks the run's vault, else `registeredVaultRoots()` from `vaults.json`, and
`appendActivity()` in `core/src/daemonActivity.ts` appends the event to each vault's
`.daemon/logs/activity-<day>.jsonl`.
 The CLI command, the two core routes and the app's
launch toast all call it, so they never disagree. Related: [install](install.md),
[self-update](self-update.md), [status messages](status-messages.md).

Source: `core/src/doctor/run.ts`, `core/src/doctor/format.ts`, `core/src/doctor/routes.ts`,
`core/src/doctor/context.ts`, `core/src/doctor/gitBackup.ts`, `core/src/doctor/sections/`,
`core/src/daemonActivity.ts`, `cli/src/commands/doctor.ts`, `app/src/doctorToast.ts`
