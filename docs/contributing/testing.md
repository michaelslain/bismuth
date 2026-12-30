# Testing

Bismuth's tests run on Bun's built-in runner (`bun:test`) in every workspace, and git hooks run them for you: the fast tests a change can reach on commit, and the slow suites too on push.
This page is for contributors.
It covers running and filtering tests, what the hooks enforce, how to write a test, and which guard tests fail when a change leaves something out of sync.
Browser-based checks of the UI have their own page, [Visual checks](visual-checks.md).

```bash
bun test core/test/vault.test.ts   # one file, exact path
bun test vault                     # every file whose path contains "vault"
bun run test:fast                  # everything except the slow suites, in parallel, then the watcher files one at a time
bun test                           # everything, slow suites included, one file at a time
bun run typecheck                  # tsc --noEmit in every workspace and tooling folder, test files included
bun run gate                       # what the pre-commit hook runs, by hand
bun run gate:tree                  # typecheck + fast tests for HEAD's tree: the merge check
```

## Run one test file or a subset

Pass an exact path to run one file, or a bare pattern to run every file whose relative path contains it.

```bash
bun test core/test/vault.test.ts   # exactly one file
bun test app/src/panes.test.ts
bun test bases/query               # every path containing "bases/query"
bun test -t "wikilink"             # only tests whose NAME matches the regex
bun test --watch core/test/vault.test.ts
```

Check the file count in the summary line: a pattern is a substring match on the path, so `bun test bases/query` matches `query.test.ts`, `queryBlock.test.ts` and the app's `queryGen.test.ts`, not one file.

### Why `bun test core -- <pattern>` runs too much

`bun test core -- <pattern>` does not filter.
Bun's positional arguments are OR'd substring matches on the file path, and `core` is one of them.
It matches every file under `core/test/`, so appending a pattern never narrows the run.
It can widen it: a pattern that matches a file outside `core/` adds that file to the set.
Drop the `core`/`app` argument and pass an exact path or a bare pattern instead.

`core` and `app` are not workspace selectors. `bun test core` is the conventional "most of the suite" run only because `core/` holds the most test files. Plain `bun test` from the repo root is the only command that runs every workspace.

### Tests that skip themselves

These tests skip without failing.

| Skipped when | Why | Applies to |
|---|---|---|
| `BISMUTH_FAST_TESTS=1` | The suite is slow: it spawns real agent binaries, PTYs or websockets, or runs the layout benchmark | The pre-commit gate sets it; plain `bun test` leaves it unset, so everything runs |
| The agent binary is not installed | A mocked-CLI test has nothing to drive | `claude`, `opencode`, `codex`, `goose`, `gemini`, `cline`, `openclaw` |
| `BISMUTH_LIVE_TESTS` is not `1` | The test spends a real account's quota | The live block in `core/test/chat.test.ts` |
| `OPENCODE_CHAT_LIVE` is not `1` | The benchmark needs opencode 2 and LM Studio serving `qwen/qwen3.5-9b` at an 8192-token window, and takes minutes | `bench/opencodeChat.test.ts` |

A skipped test is not a pass. Read the `skip` count in the summary when you expect a suite to run.

## What do the commit and push hooks run?

Both hooks live in `.githooks/`. A fresh clone enables them with `bun run hooks:install`, which sets `core.hooksPath`.

| Hook | Runs | Scope |
|---|---|---|
| `pre-commit` | `scripts/gate.ts` | The design-system steps and guard tests, then the typecheck of every workspace and the fast tests your change can reach; less for [one piece of a larger change](#commit-one-piece-of-a-larger-change) |
| `pre-push` | `scripts/check-docs.ts --pre-push`, then `bun run gate:tree --full` | Docs check (links, anchors, history lint, cited commands, workspace parity), then the typecheck and every test the push can reach, slow suites included; a tree that already passed the fast tier runs only its slow suites |

A push that moves only `gate/<branch>` refs skips the local test run: that ref asks CI to run the gate on a merge (`.github/workflows/gate.yml` runs `bun run gate:tree` on a macOS runner and removes the ref when it ends), so the suite runs there. That run has no `--full`, so CI's gate runs the fast tier. A push that also moves any other ref is tested as usual.

The commit gate runs these steps and stops at the first failure:

1. **Design-system gate and `tokenLint`** when a staged path is under `app/src/`, `design/` or `scripts/designSystem/`, or is `DESIGN.md`. See [Visual checks](visual-checks.md#how-do-the-design-system-gate-and-tokenlint-work).
2. **Guard tests** when a code, config or stylesheet file changed: the tests that only read the source for a broken house rule, such as icons, tokens, tab stops and keybindings (`GUARD_TESTS` in `scripts/gate.ts`).
3. **`bench/moduleClassCheck.ts`** when a staged path is an `app/src/**/*.css` file. It builds the app, so it is the slowest of the first three. A change to a `.tsx` file alone does not trigger it, so run it by hand after editing class names in TSX.
4. **Typecheck** across all workspaces and the root tooling folders (`scripts/`, `bench/`, `services/`), whenever a code, config or stylesheet file changed. The workspaces import each other's source, so it is the step that catches a change in one breaking another's types. Each one's typecheck includes its test files, and `scripts/tsconfigCoversTests.test.ts` fails when a `tsconfig.json` leaves one out. It runs at the same time as step 5, and a failed typecheck stops the tests so the next run gets the test lock.
5. **Fast tests** (`BISMUTH_FAST_TESTS=1`) the change can reach, in any workspace: see [Which tests does a change run?](#which-tests-does-a-change-run). Touching `package.json`, `bun.lock`, `tsconfig.base.json`, `bunfig.toml`, `scripts/`, `.githooks/` or `patches/` runs every test.

Steps 1 to 3 take seconds and need no test lock, so a commit that breaks a design, token or icon rule hears it before it waits in line for the tests.

The gate reads the working tree, not the staged snapshot, and selects tests from every path that differs from `HEAD`, staged or not.
When the tree the commit records has already passed, steps 4 and 5 print `already passed` and are skipped, and step 2 does not run: see [Skip a tree that already passed](#skip-a-tree-that-already-passed).

### Commit one piece of a larger change

A change built in pieces that are merged into one integration branch later commits each piece with the piece gate:

```bash
BISMUTH_GATE=piece git commit …    # typecheck of the touched workspaces + the piece's own tests
```

Steps 4 and 5 shrink to the typecheck of the workspaces holding a changed code file, and to the test files the change adds or changes plus the tests named after a changed file: the same name up to the first dot, in the file's own folder, its `src/` → `test/` mirror or its workspace's `test/` folder (`core/src/files.ts` selects `core/test/files.test.ts`; `core/src/server/access.ts` selects `core/test/server/access.test.ts`; `PaneLeaf.module.css` selects `PaneLeaf.contain.test.ts` beside it).
A root config file such as `package.json` still typechecks every workspace, and steps 1 to 3 run as in the full gate.
The piece typecheck does not see another workspace's use of a changed file: a renamed `core` export that `cli` calls fails at the merge's `gate:tree`, not at the piece commit.
A repository's first commit runs the full gate whatever the mode.
A piece commit records no pass, so the `gate:tree` run at the merge that joins it runs every test the piece can reach, and pre-push runs them again before the push.
Any other value of `BISMUTH_GATE` stops the commit with an error.

### Skip a gate

Skip a gate deliberately, for example for a work-in-progress commit on a branch:

```bash
BISMUTH_SKIP_GATE=1 git commit …    # skip the commit gate (or the push test run)
git commit --no-verify              # skip every hook
```

`BISMUTH_SKIP_GATE=1 git push` skips only the test run; the docs check still runs. A push that only deletes branches skips the test run.

A failing gate prints the failing step's output and the path of a file holding the full output of every step, so the failure can be handed over by path.

## Which tests does a change run?

A gate runs every test file that can reach a changed file, in any workspace, and no other file.
A test file reaches a file it imports, directly or through other files, or replaces with `mock.module`, and a file it names by path or builds the path of from `import.meta.dir`.
A test that spawns `bun run cli/src/index.ts` reaches the whole CLI; a test that walks `app/src/` with `readdirSync` reaches every file under it, including a file you just created.

Print the selection for a set of paths:

```bash
bun run scripts/testGraph.ts cli/src/commands/calendar.ts
```

The selection widens where the dependency cannot be read from the code:

| Change | Runs |
|---|---|
| A shared root file: `package.json`, `bun.lock`, `tsconfig.base.json`, `bunfig.toml`, `scripts/`, `.githooks/`, `patches/` | Every test |
| A file inside a workspace that no file loads, names or reads, such as a fixture read through a computed path | Every test in that workspace |
| Anything | The always-run tests: those that read a repo file through a path the graph cannot evaluate |

A change under `docs/` runs the tests that read or name that page themselves, plus the tests that reach a source file reading `docs/` (the `bismuth docs` command) and say "docs" in their own code or a test helper they load. A test that loads such a source file only for its other commands does not run.
If a test reads a repo file through a path built at run time from something other than `import.meta.dir`, `__dirname` or the cwd, a change to that file selects the test only through the always-run rule; build such paths with `join(import.meta.dir, …)` so the dependency is visible.
A file a test writes into a child process's script as `JSON.stringify(join(import.meta.dir, …))` is an ordinary dependency, and a `git ls-files` run in a directory the test made outside the repo does not make it always-run.

## Skip a tree that already passed

A gate records a pass against the git tree it tested, and skips a tree that already passed.
A tree id names the exact content of every tracked file, so a pass holds in every worktree and for every commit with that tree: a branch rebased onto `main` and fast-forward merged is not tested again.

A tree has passed when it passed the whole tier, or when the tests a diff from a base tree selects passed and that base tree has passed.
A pass is recorded only when the working tree had no unstaged or untracked changes, so what ran was exactly the tree.
A full pass (slow suites included) counts as a fast pass; a record from another Bun version does not count.
Records live in `.git/bismuth-gate/passes.jsonl`; `--no-cache` ignores them for one run.

## Check a merge before it lands

`bun run gate:tree` runs the typecheck and the fast tests for `HEAD`'s tree, and records the pass.

```bash
bun run gate:tree                   # base: the upstream, else HEAD~1
bun run gate:tree --base "$M^1"     # a merge commit M, against main before the merge
bun run gate:tree --full            # slow suites too: what pre-push runs
bun run gate:tree --no-cache        # ignore and do not write pass records
```

When `HEAD`'s tree already passed, it prints `already passed` and runs nothing.
When `HEAD` is a merge commit and both parents' trees passed, it runs only the tests that both sides' diffs select, and the typecheck only when both sides changed code: a test that one side's diff alone reaches sees the same files as on the other parent, where it passed. A merge of a branch whose commits passed their own gates therefore runs the always-run tests and the tests both sides touch.
Otherwise, when the base passed, it runs only the tests the diff from the base selects. A base with no pass of its own, such as a merge that landed after its one failing test passed alone, is stood in for by the newest commit on its first-parent line that passed. With no passed commit there either, it runs every test.
With `--full` on a clean tree that already passed the fast tier, it runs only the slow suites in the selection and no typecheck, since everything else already passed on those exact files.
The pre-commit gate (`bun run gate`) checks nothing on a merged tip with nothing staged, so a merge uses `gate:tree`.

## Wait for another test run

A gate, `bun run test:fast` and `bun run gate:tree` take a machine-wide test lock and wait while it has no room for them; a single `bun test <file>` takes no lock.
A run's parallel phase shares the lock with other runs' parallel phases while the machine has room for one more: the cores left free hold at least 4 workers, free memory covers one more run, and, when `BISMUTH_TEST_SLOTS` is set, fewer than that many runs hold it (1 turns sharing off). There is no fixed number of runs: how many fit follows the machine, and three runs of 4 workers fit on a 15-core Mac. While a person uses the Mac (a key or the pointer within the last 10 minutes) or it runs on its battery, only one of the runs sharing the lock may be a long one: a second long run waits, and a short one still joins. Each run looks again while it waits, so runs that queued with the lid closed do not all start when it opens. `BISMUTH_TEST_PERSON=0` or `1` answers in place of the Mac.
Gates run at a lower priority (`nice` 10) than the person's own programs.
A run that starts beside another sharing run, or with one next in line to join it, takes 4 workers; a run alone takes up to half the cores.
The cores in use are the greater of two readings: the cores busy now (from the CPU time the cores spent idle) and the cores the runs in the lock reserved. The load average is not one of them: on macOS it counts waiting processes, so a single run reads as a full machine while most cores sit idle. Each run reserves 8 cores when it joins and its workers' cores once it sizes them, in `test.lock/cores/<pid>`. For 5 seconds after it writes that (a phase's CPU shows within about a second of its start), its reservation counts on top of the readings, since its workers have not started and no reading shows them yet.
When the phase starts it takes only the workers that fit in the cores left free, so the runs together keep the cores in use at or under the machine's core count: past it, tests finish no faster.
Its watcher and slow phases hold the lock alone, because watcher tests time out when other suites churn files beside them; the run keeps its place in line when it asks for the lock whole.
A run that needs the lock whole holds back every run that asked after it, so a stream of sharing runs never keeps it waiting.
Runs take the lock in the order they asked for it, with two exceptions: a push from the main checkout, or a merge check there or in the landing worktree (`.claude/worktrees/landing`), goes ahead of every run that asked up to an hour before it, since every ticket waits for it, and a run with only seconds of work goes ahead of every longer run that asked up to 15 minutes before it.
Tests in the parallel phase get 30 seconds each instead of Bun's 5, because a healthy test can take longer than 5 on a machine other work is using.
A run is short when the last recorded durations of its test files put it at 15 seconds or less; a file with no recorded duration, a watcher or slow suite among them, makes it long.
A run whose typecheck has already failed leaves the line at once instead of waiting for its turn.
While waiting, the gate prints `[test lock] waiting`, the holder's owner line and how many runs are ahead, every 30 seconds.

A run in which no test has finished for 10 minutes (16 in the slow suites) is stuck: it is stopped, fails, and frees the lock for the next run.
A run whose tests keep finishing is left to end by itself, however long the machine makes it take.
Only time the machine is awake counts, so closing the laptop does not fail a healthy run.
The failure ends with a `[test run hung]` line naming a log with the run's processes, a stack sample of the busiest one and the output so far.
Nothing reruns it for you.
On a machine where a single healthy test needs longer, set `BISMUTH_TEST_HANG_MINUTES`.

The lock is the directory `.claude/coord/test.lock` in the main checkout, shared by every worktree; its `owner` file names the holder and, as `at=`, when it took the lock in epoch milliseconds.
Every run writes `test.lock.waiting/<pid>` beside it before it tries the lock, and removes it once it takes the lock or exits (a killed run's file is removed by the next run to look); the `at=` in those files is the order of the line: when the run asked, in epoch milliseconds, less an hour for a landing and 15 minutes for a short run.
A run ahead in line that leaves a free lock alone for a few seconds, such as a suspended process, is passed over.
Runs sharing the lock are listed in `test.lock/members/<pid>`, and the `owner` file names one of them; a short one is also in `test.lock/short/<pid>`, and a waiting run that can share leaves `test.lock.shared/<pid>`.
A checkout whose scripts know only a whole lock sees a shared lock as held and waits for it; the runs sharing it point the `owner` file at a live member every second, so it never names a dead run for long.
Each run appends one JSON line to `.claude/coord/test-lock-history.jsonl` when it lets go of the lock, with the label, the checkout, how long it held the lock and waited for it, and, for a run that shared it, how many runs held it when it joined (`shared`), the CPU time its shared phase used (`cpuMs`) and its held time split into shared and whole (`sharedMs`, `wholeMs`); shared holds overlap in time, so held times add up to more than the clock; tools read the holder, the waiters and that history to estimate when the lock frees up.
`bun scripts/testLockReplay.ts` replays the history under 1 to 3 sharing runs, each slowed as the history's side-by-side runs were (`--slowdown`), and prints how many runs an hour each could finish and how long runs would have waited.
A lock whose holder process has exited, with no sharing run left in it, is taken over.
A lock made by hand (`mkdir` of the directory, with no `pid=` in its owner line) is waited on until it is removed or an hour old; a session holding one runs its gates with `BISMUTH_TEST_LOCK_HELD=1`, or they wait on its own lock.

## Run the type checker

`bun test` and the production build do not run `tsc`. Type errors only show up in `bun run typecheck` and in the commit gate.

```bash
bun run typecheck
(cd core && bunx tsc --noEmit)     # one workspace
```

`bun run typecheck` (`scripts/typecheck.ts`) runs `tsc --noEmit --incremental` from inside every directory in `WORKSPACES` (`scripts/treeGate.ts`) at once, the same check the gates run, and prints the output of every one that fails. Each run is incremental: a workspace's `tsc` keeps its build info in `.claude/tsc/<workspace>.tsbuildinfo` of the checkout, so the next run rechecks only the files changed since, in that workspace or in another one it imports, and still reports every error, old ones included. A run works on its own copy of that file and moves it into place when `tsc` exits, so two runs in one checkout do not write the same file. That list is the workspaces plus the root tooling folders `scripts`, `bench` and `services`, each with its own `tsconfig.json`. Each workspace pins its own `typescript` in its `package.json`, so one compiler version never leaks into another; the tooling folders use the root's `typescript`, `@types/bun` and `@types/node`. `bench/tsconfig.json` maps `pdf-lib` and `@napi-rs/canvas` to core's copies, since bench tools load them through core at run time. Test files are part of every workspace's program, so a type error in a test fails the typecheck; `scripts/tsconfigCoversTests.test.ts` asks each workspace's own `tsc --listFilesOnly` for its files and fails naming any `*.test.ts(x)` the `tsconfig.json` does not select.

Every workspace and tooling `tsconfig.json` extends `tsconfig.base.json`, which sets `strict`, `noUnusedLocals`, `noUnusedParameters`, `noFallthroughCasesInSwitch`, bundler module resolution and `noEmit`.
The `app` program also checks the `core/src/` files it imports. Its `include` covers `src`, `test` and `scripts`, so a compile-time assertion inside a test file is evaluated too.

## Where do tests live?

A frontend test sits next to the module it covers; a backend test sits under its workspace's `test/` directory, mirroring the module's path. There is no `__tests__` directory.

| Location | Covers |
|---|---|
| `core/test/` | Backend modules in `core/src/`, with subdirectories mirroring `core/src/` (`bases/`, `routes/`, `srs/`, `drawing/`, `schema/`, `gcal/`, `theme/`, `chatProviders/`); `core/src/` holds no tests |
| `core/test/upgrade/` | What an update does to an existing user's data |
| `core/test/support/` | Mock LLM server, fake ACP agent and other harness code |
| `app/src/**` | Frontend tests colocated with their module (`panes.test.ts` beside `panes.ts`) |
| `cli/test/`, `mcp/test/`, `daemon/test/`, `memory/test/`, `relay/test/` | One directory per workspace |
| `scripts/`, `bench/` | The gate, the docs check and the pure halves of bench tools |

## Write a test

### A backend module

1. Create `core/test/<module>.test.ts`, or a file in the matching subdirectory.
2. Import from `bun:test` and from the module under test by relative path.
3. Allocate directories with `tempDir(prefix)`, or use `makeSampleVault()`.

```ts
// core/test/mymodule.test.ts
import { test, expect } from 'bun:test'
import { myFunction } from '../src/mymodule'

test('does the right thing', () => {
    expect(myFunction('input')).toBe('expected')
})
```

Run it with `bun test core/test/mymodule.test.ts`.

### A frontend module

Create `app/src/<path>/<module>.test.ts` beside the source. Keep the logic under test in a plain `.ts` module with no framework imports. Pure parsers, state machines and models test well. No test file mounts a Solid component; verify components through their Storybook stories instead.

A test that needs a DOM can install `happy-dom` explicitly with `new GlobalWindow()`, as `app/src/graph/AsciiGraphRenderer.test.ts` does.

### An HTTP endpoint

Start the real server on a free port with `createServer({ vault, memory, port: 0 })` and call it with `ownerFetch` from `core/test/support/ownerFetch.ts`, which adds the owner token the core wrote to its run record; a plain `fetch` is refused `401`. `agentFetch(url, init, channel)` makes the same call lowered to the `chat` or `daemon` channel, and `ownerSocketUrl(url)` signs a WebSocket address. Always stop the server in a `finally` block, or the port leaks between tests.

```ts
import { createServer } from '../src/server'
import { makeSampleVault } from './helpers'
import { ownerFetch } from './support/ownerFetch'

test('GET /my-route returns the right shape', async () => {
    const { vault, memory } = await makeSampleVault()
    const server = createServer({ vault, memory, port: 0 })
    try {
        const res = await ownerFetch(`http://localhost:${server.port}/my-route`)
        expect(res.status).toBe(200)
    } finally {
        server.stop(true)
    }
})
```

### A test that starts a process or a server

A test file whose tests start a process (the CLI, a shell, a fake agent binary, `git`) or a worker
calls `useSpawnBudget()` once after its imports. Process start-up slows down when the machine is
busy, so in a plain `bun test <file>` or a phase that runs one file at a time, Bun's 5-second default
fails such a test on the clock while the behaviour it checks is fine. The budget raises that file's
default to 30 seconds, which the parallel phase gives every test; a test that really
hangs still fails. A chat test waiting on a backend's frames keeps the frame collector's 30-second
default wait, since its first frame waits on the same process start.

A test stops every process it starts, in `onTestFinished` or `afterAll`, so a failed test stops it too.
As a net under that, `test:fast` and the gates stop whatever still runs in the run's own temp folder or
with its `BISMUTH_RUN_TMPDIR`, when the run ends, is interrupted or is killed, and print
`[test run] stopped … the tests left running` with each command (`scripts/testLeftovers.ts`). A plain
`bun test <file>` stops them too, a moment after it ends, and prints nothing.

### A test that needs something of the machine

A test that cannot run on some machines is skipped there with `test.skipIf`, so a failure always means
a fault. `core/test/support/machine.ts` says what this one has: `hasSandbox` (macOS's `sandbox-exec`,
which holds an agent to a vault's hidden files), `hasChrome` (true on every Mac, so a missing Chrome fails there)
and `foldsNames()` (a disk that takes `A` and `a` for one file).

A test never binds a fixed port. Pass `port: 0` to `Bun.serve` or `createServer` and read
`server.port`; use `freePort()` for a port handed to a subprocess (`core/src/server.ts --port`) or
one that must have no listener. Two suites running at once otherwise take the same port, and a
readiness probe can reach the other suite's server.

```ts
import { useSpawnBudget } from '../../core/test/spawnBudget'
import { freePort } from '../../core/test/ports'

useSpawnBudget()

const port = freePort()
```

### A new settings section

After adding a top-level section to `core/src/schema/settingsSchema.ts`:

1. Add the section name to the hardcoded key list in `core/test/schema/settingsSchema.test.ts`.
2. Add the matching field to the `Settings` interface in `app/src/settings.ts`. `DEFAULTS` derives from the schema.
3. Run `bun run test:bless-schema` and commit the snapshot diff, as [Upgrade tests](#what-do-the-upgrade-tests-protect) explains.
4. `app/src/settings.parity.test.ts` then fails on any leaf that lacks a default or a `doc` string.

### Import a Solid component without breaking the test

A test may import a module that reaches a `.tsx` Solid component, but the component does not render in it.
Bun compiles every `.tsx` as React JSX when the run starts at the repo root, and React is not a dependency.
The test preload answers `react/jsx-dev-runtime` with a stand-in (`core/test/jsxRuntime.ts`), so the import loads and each element is an empty object: a check on what was drawn passes or fails without meaning.

To mount a component, call `installSolidRuntime()` from `app/src/editor/_solidTestRuntime.ts` first, then reach the component with a dynamic `import()`.
For everything else, keep the code under test in a module with no `.tsx` imports.
`app/src/pickResult.ts` is separate from `appWindow.ts` for this reason, and `app/src/ui/toastStore.ts` holds the toast state so modules can import it without importing `ui/ToastHost.tsx`.
Do not turn a production import into a lazy `await import(...)` only to dodge the problem.

### Make module-level side effects testable

A module that opens a connection or starts a timer at import time cannot be imported by a test: Bun has no `EventSource`, and a leaked timer outlives its test.
Export a `start(deps?)` function that performs the side effects and returns a disposer, and call it once from the app boot.
`app/src/serverVersion.ts` does this: `start()` accepts the `EventSource` factory, the version fetch and the timer functions, so `app/src/serverVersionStart.test.ts` drives the whole chain with fakes.

## Test helpers

`core/test/helpers.ts` provides two builders.

- `makeSampleVault()` returns `{ vault, memory }`: three notes (`essay.md`, `housing.md`, `internship.md`) and one memory note (`michael-profile.md`) in fresh temp directories. Each call is isolated, so tests that write cannot affect each other.
- `makeVault(files, prefix?)` builds a vault from a `{ relativePath: content }` map.

`core/test/spawnBudget.ts` exports `useSpawnBudget()` and `core/test/ports.ts` exports `freePort()`,
for tests that start processes or servers ([A test that starts a process or a server](#a-test-that-starts-a-process-or-a-server)).
`core/test/spawnBudgetCoverage.test.ts` fails if a core test file that starts a fake binary from `core/test/support/` skips `useSpawnBudget()`, unless it is a slow suite gated by `core/test/slowGate.ts`.

Allocate every temporary directory with `tempDir(prefix)` from `core/test/tempDirs.ts`, never a raw `mkdtempSync`.
`tempDir` records the path, and the root `bunfig.toml` preloads `core/test/setup.ts`, which removes every recorded directory after the run.
`core/test/noRawMkdtemp.test.ts` fails if a test file in `core`, `relay`, `memory` or `mcp` calls `mkdtemp` directly.
Use `registerTempDir(dir)` for a directory a subsystem creates itself.
The preload first points `TMPDIR` at one fresh directory per run (one per file under `--parallel`; under `test:fast` and the gates, the runner's own directory for the whole run), so every temporary directory a test, a spawned CLI, a shell's `mktemp` or a browser makes lands inside it. It is removed when the tests end, and a small shell outside the process removes it when the run is interrupted or killed, or when a job wrote to it late (`guardRun` in `scripts/testLeftovers.ts`). A run leaves nothing in the machine's `$TMPDIR`; `core/test/testTmpdir.test.ts` fails when it does.
Each workspace, `bench/` and `scripts/` has a `bunfig.toml` that loads the same preload, because Bun reads only the one in the folder a run starts in.

The preload also points `BISMUTH_LAYOUT_CACHE_DIR` at a temp directory, so the suite never writes to the real layout cache under `~/.bismuth`.
It points `BISMUTH_RUN_DIR` at a fresh temp directory (one per file under `--parallel`), so a core a test boots never registers in the real `~/.bismuth/run`, and a CLI a test spawns never sees another worker's cores.
It also points `BISMUTH_HOME` at a fresh temp directory, which replaces `~/.bismuth` for everything that resolves the machine-wide home through `bismuthHome()` (the daemon's `vaults.json`, the run registry, gcal credentials, the notifier pointer, scratch files). Under `bun test` (`NODE_ENV=test`) `bismuthHome()` throws when `BISMUTH_HOME` is unset, so run `bun test` from the repo root or a workspace folder, whose `bunfig.toml` loads the preload. The preload sets `BISMUTH_ASK_IN_TEMP=1`, which has an agent's command ask before it makes a file in a temp folder, where every test folder is; a test of the [free places](../vault/visibility-for-agents.md#a-new-file-in-a-temp-folder) unsets it. The preload also makes `Bun.spawn` and `Bun.spawnSync` pass the current `process.env` to a child that gets no `env` of its own, because Bun's default is the environment the process started with and would drop every override above. `core/test/testHomeGuard.test.ts` fails when a machine-wide path resolves into the real `~/.bismuth` or a temp vault can reach the real registry.

The preload gives the test process plain, synchronous `process.stdout` and `process.stderr` streams (`usePlainStdio` in `core/test/stdioStreams.ts`).
Bun before 1.4.3 can spin forever inside `Bun.spawnSync` when it garbage-collects one of its own stdio streams during the call, and a parallel worker holds the streams of every file it has finished.
`core/test/stdioStreams.test.ts` fails when a test file creates Bun's stream.
Replace a stream in a test by assigning to `process.stderr`: `Object.defineProperty` creates Bun's stream first.

Never set `HTTP_PROXY`, `HTTPS_PROXY`, `ALL_PROXY` or `NO_PROXY` on `process.env` in a test: pass it in the `env` of a child process.
Bun keeps the value for `fetch` after it is deleted, so every later test file in that worker sends its requests to the closed proxy and fails with `ConnectionRefused`.
`core/test/noProxyEnv.test.ts` fails when a test assigns one.

### A test that waits on the vault watcher

A test file that waits on real file-watch events is listed in `WATCHER_TESTS` in `scripts/fastTests.ts`, so `bun run test:fast` and the gates run it alone, after the parallel phase.
macOS delivers file events late, or drops them, while other processes churn files, and parallel test workers are that churn: beside them a watcher test times out on an event that has not arrived, and alone it passes.
A watcher test file left off the list fails at random, not every run.
The phase runs whole files, so a watcher test goes in a file of watcher tests: `core/test/serverWatch.test.ts` holds the server tests that wait on the watcher, and the rest of the server tests run in parallel in `core/test/server.test.ts`.

A test that waits on the vault watcher reads the server's `/events` stream through `openVaultEvents(base, vault)` from `core/test/support/vaultEvents.ts`, never a fixed sleep.
The watcher takes seconds to go live on a loaded machine, then reports the writes made just before it started.
`quiesce()` writes a marker file and resolves once the marker's frame arrives, by which point everything the watcher saw earlier is published; bracket an action between two `quiesce()` calls to assert that nothing else happened.
Give such a test the `WATCH_TEST_TIMEOUT_MS` timeout, so a missing frame fails with the frames that did arrive, and derive any deadline of its own from it rather than a fixed few seconds.
To let a fixture's own writes drain before a server boots, call `waitForFsQuiet(dir)` from `core/test/helpers.ts`.

### A test that waits on a background pass

A test of work core runs in the background awaits the promise the pass returns, never a fixed sleep.
Parallel test workers slow every file read and write, so a sleep that covers the pass alone ends before it does beside them, and the pass then runs into the next test's stubs.
`syncImageDescriptions` returns a promise that settles once the pass holding its images has drained; production callers drop it with `void`.

## What do the upgrade tests protect?

`core/test/upgrade/` answers one question: if a user updates Bismuth, do they lose anything? Every other test starts from a vault the current code just created; these start from state an older build wrote. Run them alone with `bun run test:upgrade`.

- **`settingsUpgrade.test.ts`** moves each historical settings layout (a vault-root `settings.yaml`, a `.settings/settings.yaml` directory, the current `.settings` file) through the open path.
  It asserts that valid values and hand-written comments survive, that keys the schema does not know are kept rather than dropped, that keys added later read as their defaults without being written, and that reconcile is idempotent.
  A corrupt file is left alone for the user to repair.
- **`schemaSnapshot.test.ts`** pins every schema path, type, default, bound and enum member to `core/test/fixtures/upgrade/settings-schema-snapshot.json`.
  A setting's default is what every user who never touched the key is running, so changing it changes behaviour for the whole installed base.
  The test does not forbid the change; it forces it into the diff.
  After an intentional schema change, regenerate the snapshot and commit it with your change:

  ```bash
  bun run test:bless-schema
  ```

- **`taskSyntaxUpgrade.test.ts`** checks that task lines written with emoji signifiers migrate through `taskMigrate` with every field intact, that an impossible date is flagged and stays visible, and that migration is idempotent.

## How do the offline agent tests work?

The default `bun test` never calls a real model API or spends anyone's quota. Two mechanisms provide that.

**Live tests are opt-in.** The live block in `core/test/chat.test.ts` drives the real `claude` binary against the real API. It runs only when `BISMUTH_LIVE_TESTS=1` and the binary exists (`core/test/liveGate.ts`).

**The opencode chat benchmark is opt-in too.** `OPENCODE_CHAT_LIVE=1 bun test bench/opencodeChat.test.ts` drives the real opencode chat driver against LM Studio on `127.0.0.1:1234` with `qwen/qwen3.5-9b` loaded at 8192 tokens, through a logging proxy.
It checks four things: a first turn that starts on the compact prompt, sends no request over the window and leaves one user message, the agent list and an agent switch, the model list's names, groups and detected window, and thinking turned off and on.
With the variable set, a missing prerequisite fails the run instead of skipping it.

**The backend benchmark is not part of the gate or CI.** `bun bench/backendBench.ts` spawns every installed chat backend's real CLI and compares it with a reference; [How do I check a backend works end to end?](../chat/backends.md#how-do-i-check-a-backend-works-end-to-end) has the labels, flags and verdicts.

**The backend contract runs by default.** `core/test/chatProviders/backendContract.test.ts` walks every chat backend in the catalog and checks the instructions it sends (the daemon's name and the `bismuth` CLI note), the Bismuth MCP it wires, a history source matching its `sessionPicker`, and window sizing when it runs local models. A backend with no probe in its tables fails, and a local-model backend that sizes nothing must be named in its `UNSIZED` list with the reason.

**Mocked-CLI tests run by default.** Each `core/test/chatProviders/<backend>Mocked.test.ts` (`claude`, `opencode`, `codex`, `goose`, `gemini`, `cline`, `openclaw`) drives a real agent binary through Bismuth's production chat driver, with the binary's base URL pointed at a local mock LLM server.
The test asserts that the fixture's exact reply text arrives, which no real model would produce verbatim.
A mocked test skips when its binary is missing or when `BISMUTH_FAST_TESTS=1` is set.
It never skips because an account is not logged in.

Start the mock server only through `startMockLlm()` in `core/test/support/mockLlm.ts`.
It runs the `llmock` binary from the `@copilotkit/aimock` dev dependency and answers Anthropic-, OpenAI- and Gemini-shaped requests from JSON fixtures (`core/test/fixtures/llm/`).
It resolves that binary by its installed path.
Never use `bunx llmock` or `npx llmock`: an unrelated npm package has the same name, and a bare-name lookup can silently start it.
Per-backend environment wiring (base-URL variables, config files) lives in `backendMockEnv()` in `core/test/support/backendEnv.ts`, and each case's comments say how far it was verified.

A **fake ACP agent** (`core/test/support/fakeAcpAgent.ts`) covers behaviour no single installed CLI can show: both model shapes of `session/new`, an authentication gate, a held prompt with a permission round trip, session-load rejection, tool calls, crashes, noisy output and split chunks, a slow reply and a replay on load.
Each is an opt-in mode selected by an environment variable (`FAKE_ACP_SLOW_REPLY=<chunks>:<ms>`, `FAKE_ACP_REPLAY_ON_LOAD`, `FAKE_ACP_MODEL_SHAPE`, `FAKE_ACP_AUTH_GATE`, `FAKE_ACP_PROMPT_HOLD`, `FAKE_ACP_REJECT_SESSION_LOAD`, `FAKE_ACP_TOOL_CALL`, `FAKE_ACP_CRASH_AFTER`, `FAKE_ACP_NOISE`, `FAKE_ACP_CHUNK_SPLIT`).
With none set, the fake behaves as a plain agent.
The `acp*FakeAgent.test.ts` and `clineAuthFakeAgent.test.ts` files write the fake as a stub binary on `PATH`, so they need no real CLI.

Recording a new fixture with `llmock --record` makes real API calls with your own credentials. Run it by hand only, and never from a test or CI.

## Which guard tests fail when a change is incomplete?

Several tests exist to fail when two things that must agree drift apart. If one of these goes red after your change, you skipped a step.

| Test | Fails when |
|---|---|
| `core/test/routes/routeTable.test.ts` | The set of `METHOD /path` routes `createServer` serves differs from the expected list |
| `core/test/server/access.test.ts` | A route or socket `createServer` serves answers without a valid credential, or a signature opens more than its one address |
| `app/src/settings.parity.test.ts` | A settable schema leaf has no default in the frontend store, or no `doc` string |
| `core/test/schema/settingsSchema.test.ts` | The top-level section list, or the keybinding id set, differs from the schema |
| `core/test/upgrade/schemaSnapshot.test.ts` | Any schema default, type, bound or enum changed without re-blessing |
| `app/src/tokenRegistry.test.ts` | A `:root` token in `global.css` is not registered in `DESIGN_TOKENS`, or the registry and the projection disagree |
| `core/test/theme/tokensDoc.test.ts` | `docs/settings/tokens.md` differs from the token registry |
| `cli/test/startupImports.test.ts` | The CLI entry point statically imports a module listed in its `LOAD_ON_USE`, which then loads on every `bismuth` start; import it with `await import()` inside the command that uses it |
| `app/src/keybindingCoverage.test.ts` | A file outside the allow-list hardcodes a key literal instead of reading a `KEYBINDING_CATALOG` id |
| `app/src/cssLayering.test.ts` | A class emitted as a runtime string (`bismuth-`, `callout-`, `cm-`) is defined inside a CSS module, or `global.css`'s page-frame section gains more class rules than its pinned ceiling |
| `app/src/cssComments.test.ts` | A CSS comment contains `*/` early and swallows the next rule |
| `app/src/ui/oneButton.test.ts` | Production code renders a raw `<button>` or imports `ui/Button` directly |
| `app/src/ui/uiLint.test.ts` | The lowercase-label and icon-name lint helpers for `TextButton` and `IconButton` regress |
| `app/src/ui/barDropLevels.test.ts` | A `data-bar-drop` level is not one `barFit.ts` defines, or the toolbar hides controls by width instead of by fit |
| `core/test/guides.test.ts` | A Bases authoring page is missing for a layout, lacks its three fixed sections, or cites a missing docs page |
| `cli/test/guideCommands.test.ts` | A `bismuth …` command shown in a guide is not a real CLI command |
| `cli/test/mcpParity.test.ts` | An MCP tool has no CLI twin in `CLI_TWINS`, a twin names a missing command, or the server lists a tool other than `bismuth_cli` and the memory tools |
| `cli/test/mcpArgParity.test.ts` | A tool parameter or a twin command's flag or positional has no partner and no `ARG_EXCEPTIONS` entry, a command's `args` disagrees with what its `run` reads, or an argv mapper drops a parameter |
| `cli/test/vaultFromCwd.test.ts` | A flagless command inside a vault stops resolving that vault, `--vault` or `BISMUTH_VAULT` stops winning over the working directory, or the run registry stops matching that vault to its app |
| `core/test/agentEnvFile.test.ts` | The env file `CLAUDE_ENV_FILE` names stops putting the bismuth bin directory on `PATH`, drops the user's own env file, or `agentShellEnv` stops aiming at the vault |
| `mcp/test/serverInstructions.test.ts` | The MCP server instructions grow past their size pin or name a missing docs page |
| `core/test/agentBackends/catalogParity.test.ts` | A backend's capability flag in `catalog.ts` is true but its `CHAT_BACKENDS` entry lacks the matching verb, or the reverse |
| `core/test/noRawMkdtemp.test.ts` | A test calls `mkdtemp` instead of `tempDir` |

## What does `bun test` not cover?

- **Mounting components.** No test mounts a Solid component. Storybook stories and the [visual checks](visual-checks.md) cover rendering.
- **CodeMirror editor interactions.** Pure helpers (parsers, completers) are tested; live view state needs a real DOM.
- **Tauri APIs** (`@tauri-apps/api`, `@tauri-apps/plugin-*`). They are stubbed or skipped; only native builds exercise them.
- **The spellchecker WASM** (`harper.js`). Its store and offset helpers are tested; the binary is not loaded.
- **The sheet editor** (Univer). It loads behind a code-split boundary; the snapshot and sync helpers are tested, not the workbook.
- **Canvas output.** The graph renderer is tested headlessly with a recording 2D context; pixels need a browser check.

## How it works

`scripts/gate.ts` decides what a commit runs; `plan`, `touchesDesignSystem` and `touchesStylesheets` pin its routing in `scripts/gate.test.ts`, and `gateMode`, `pieceTests` and `touchedWorkspaces` (`scripts/treeGate.ts`) pin the piece gate's.
`scripts/treeGate.ts` holds the steps the commit gate, the merge check and pre-push share: `planTests`, `startTypecheck` and `runChecks`.
Both strip git's repository-location variables (`sanitizeGitEnv`) from the children they spawn, so tests that run `git` against temp directories cannot write into the real repository.

`scripts/testGraph.ts` builds the dependency graph and selects tests (`buildGraph`, `selectTests`, `alwaysTests`).
Imports come from Bun's own parser and resolver (`Bun.Transpiler.scanImports`, `Bun.resolveSync`), so type-only imports, which cannot change a test's result, are not edges.
Path literals and paths built from `import.meta.dir` are read from the file with comments stripped, and `foldPath` evaluates `join`, `resolve`, templates, `+` and `new URL(…, import.meta.url)`.
`scripts/testGraph.test.ts` pins each edge kind on small in-memory repos.

`scripts/fastTests.ts` turns a selection into phases (`testPhases`): the parallel phase across `testWorkers()` processes (half the cores, capped by memory; `BISMUTH_TEST_WORKERS` overrides it), which `runPhases` lowers with `fitWorkers` when the phase starts so the cores in use (`coresInUse`) stay within `LOAD_TARGET` of the machine's, and reserves with `reserveCores`, then `WATCHER_TESTS` one at a time, then, in the full tier, the files that import `core/test/slowGate.ts` one at a time; `sharesLock` says which phases may share the test lock.
The parallel phase passes `--timings` with the per-file durations of earlier runs (`.git/bismuth-gate/timings.json`, refreshed by `--update-timings`), so Bun starts the slowest files first.
A selection is passed as `./`-prefixed paths, because a bare path is a substring match.
`scripts/passCache.ts` reads and writes the pass records (`isGreen`, `recordPass`), and `scripts/testLock.ts` holds the test lock (`acquireTestLock`; `hasRoom` decides whether one more run may share it, `reservations` reads what its members reserved). `scripts/testLockReplay.ts` replays the history (`replay`).
The preload `core/test/setup.ts` adds a byte to the file `BISMUTH_TEST_BEAT` names whenever a test finishes, and `runPhases` in `scripts/fastTests.ts` stops a phase whose file has not grown for `HANG_MS` or, in the slow suites, `SLOW_HANG_MS` (`scripts/testHang.ts`), which counts awake time (`awakeDeadline`), saves the log under `.git/bismuth-gate/hangs/`, and kills only the stuck run's own process tree (`stopHungRun`).

The CLI end-to-end suite is split across `cli/test/cli*.test.ts`, which share `cli/test/cliHarness.ts`, because Bun runs files in parallel but the tests inside one file one at a time.

`core/test/slowGate.ts` (`shouldRunSlowTests`) is opt-out: it returns false only when `BISMUTH_FAST_TESTS=1`, so a forgotten flag never drops a suite. `core/test/liveGate.ts` (`shouldRunLiveTests`) is the opt-in sibling.

`.githooks/pre-push` runs `scripts/check-docs.ts --pre-push`, which checks relative `.md` links, `page.md#heading` anchors, the history-word lint, the `bun run` scripts CLAUDE.md cites, and workspace parity, then warns when source changed without docs.
Run `bun run scripts/check-docs.ts` by hand to check a docs change.

Source: `scripts/gate.ts`, `scripts/treeGate.ts`, `scripts/testGraph.ts`, `scripts/fastTests.ts`, `scripts/passCache.ts`, `scripts/testLock.ts`, `scripts/testHang.ts`, `scripts/check-docs.ts`, `cli/test/cliHarness.ts`, `.githooks/pre-commit`, `.githooks/pre-push`, `bunfig.toml`, `package.json`, `tsconfig.base.json`, `core/test/setup.ts`, `core/test/testHomeGuard.test.ts`, `core/test/testTmpdir.test.ts`, `core/src/processEnv.ts`, `core/test/stdioStreams.ts`, `core/test/helpers.ts`, `core/test/tempDirs.ts`, `core/test/slowGate.ts`, `core/test/spawnBudget.ts`, `core/test/ports.ts`, `core/test/support/vaultEvents.ts`, `core/src/imageDescribe.ts`, `core/test/upgrade/`
