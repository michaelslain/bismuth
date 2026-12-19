# Daily dogfood run

The dogfood run is a headless Claude that does a stretch of real work in Bismuth once a day, on a made-up vault, and writes down every UX problem it hits. It finds problems a person would hit without anyone having to look for them.

```bash
bun bench/dogfood/run.ts                    # one run now
bun bench/dogfood/run.ts --install          # turn the daily run on (13:00)
bun bench/dogfood/run.ts --uninstall        # turn it off
```

## What a run does

A run plays Wren, a writer who keeps a weekly column for Moltbook in Bismuth. Moltbook is pretend: the agent has no internet and posts nothing. Each day it takes three errands from a rotating list (write in a draft, move cards on the ideas board, schedule posts in the calendar, review flashcards, tidy files, make a sheet, and so on), so a fortnight of runs walks every part of the app. It works the app through a headless browser the way a person does, with clicks, keys and typing, and checks what the app saved with the `bismuth` command line.

The vault is seeded on the first run and then kept, so it grows the way a real vault does. Every problem it reports carries where it happened, the steps to see it again, what it expected, what happened, and a screenshot.

## Where the finds go

Each problem becomes one line in `finds.md` in the dogfood folder:

```
- [ ] 2026-12-19 annoying // kanban base: renaming a card does nothing // the title stays (expected: the new title) // steps: … // shot: …/shots/014.png
```

An open line (`- [ ]`) has not been judged yet. A problem already in the file, open or ticked, is not filed again, and the agent is shown every filed one so it does not spend turns on them. The Roadmap's daily review turns open lines into Roadmap items and ticks them.

## Turn the daily run on or off

The daily run is off until `--install` writes a launchd agent that starts it at 13:00 every day (`--hour <h>` picks another hour); a Mac asleep at that hour runs it on waking. Install it from the main checkout: the agent runs the checkout it was installed from, and `--install` refuses a worktree. `--uninstall` removes the agent. Only one run goes at a time: a second start while one runs leaves at once.

## Options

| flag | default | effect |
|---|---|---|
| `--model` | `sonnet` | the model the agent runs on |
| `--max-turns` | `80` | the turns the agent is told it has; it is stopped 10 past that, and a run stopped before its answer files nothing |
| `--minutes` | `45` | a wall-clock cap; the agent is stopped past it |
| `--errands` | `3` | errands a day |
| `--day` | today | which day's errands, `YYYY-MM-DD` |
| `--dry` | | seed, start the app and print the brief, with no agent |
| `--keep` | | leave the app and its browser up after the run, until Ctrl-C |

`DOGFOOD_HOME` moves the dogfood folder, `~/.bismuth/dogfood` by default. `CLAUDE_BIN` names the Claude Code binary, `~/.local/bin/claude` by default.

## Read what a run used

Each run's folder (`runs/<day>-<time>/` in the dogfood folder) holds `usage.json` with the turns taken, minutes, and the tokens read and written, beside the brief, the full transcript, the screenshots and the result. The agent loads none of the user's Claude Code rules, memories, hooks, skills or MCP servers, and has only the Bash and Read tools, with Bash limited to the two commands it is given. Nothing a run starts reaches the app you use or `~/.bismuth`: the app it drives keeps its state in `home/` of the dogfood folder.

## How it works

`run.ts` keeps the vault under the dogfood folder, starts this checkout's core and Vite on free ports with one owner token (Vite with its own dependency cache, so a person's `dev:browser` tab never reloads under them), opens the app in a headless Chrome, and serves the driver on a local port. In a fresh run folder it writes two wrappers, `./drive` (the driver's client) and `./bismuth` (the command line on the dogfood vault), and runs `claude -p` there, with every `BISMUTH_` variable and the relay address dropped from its environment and `BISMUTH_HOME` set to the dogfood folder's `home/`, with the day's brief, a JSON Schema for the answer, `--setting-sources project`, an empty `--mcp-config` and `CLAUDE_CODE_DISABLE_CLAUDE_MDS=1`. It appends the answer's findings to `finds.md` and stops every process it started.

`driver.ts` turns `look`, `click`, `dblclick`, `rightclick`, `hover`, `type`, `key`, `scroll`, `drag`, `text` and `errors` into CDP input events. `look` saves a screenshot and numbers the controls on screen; later commands address a control by that number until the next `look`. A drag of a `draggable` element runs as a drag and drop through CDP's drag interception.

`vault.ts` holds the seeded vault, `errands.ts` the errands, their rotation, the brief and the answer's schema, and `ledger.ts` the `finds.md` format and its dedupe.

Source: `bench/dogfood/run.ts`, `bench/dogfood/driver.ts`, `bench/dogfood/drive.ts`, `bench/dogfood/vault.ts`, `bench/dogfood/errands.ts`, `bench/dogfood/ledger.ts`
