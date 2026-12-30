// Checkpoint command group for the `bismuth` CLI.
// A checkpoint is a lightweight git ref (refs/bismuth/<name>) marking how far a periodic
// consumer has processed a repo's autosave history — so background jobs only handle "what
// changed since I last ran" instead of re-scanning everything. Generic over any tracked
// dir: vault-review → the vault repo, the dream cron → the memory repo. Headless (no server).
//
//   bismuth checkpoint diff dream --dir <vault>/.daemon/memory      # changed files since last dream
//   …process the delta…
//   bismuth checkpoint advance dream --dir <vault>/.daemon/memory   # move the bookmark to HEAD
import type { CommandMap } from '../types'
import { flag, bool, positionals, out, fail, optionalVault } from '../args'
import {
    checkpointDelta,
    advanceCheckpoint,
    checkpointRef,
    snapshotMessage,
} from '../../../core/src/backup'
import { agentChannel, agentDenyEntries } from '../../../core/src/visibilityFilter'
import { agentDeltaFiles, knownArea } from '../../../core/src/daemonRuns/hiddenFiles'

/** The repo to operate on: --dir wins, then --vault, then BISMUTH_VAULT. */
function repoDir(args: string[]): string {
    const d = flag(args, 'dir') ?? optionalVault(args)
    if (!d) fail('no dir — pass --dir <path> (the vault or memory repo)')
    return d
}

/** A daemon run's pin (core/src/daemonRuns/store.ts) shares the namespace. It is not a checkpoint: a
 *  diff against it lists the ids of old file contents, and advancing it drops them from the repo. */
const RUN_PIN = /^run-[0-9a-z]{9}-[0-9a-z]+$/i

function refName(args: string[], cmd: string): string {
    const ref = positionals(args)[0]
    if (!ref) fail(`usage: checkpoint ${cmd} <ref> --dir <path>`)
    if (RUN_PIN.test(ref)) fail(`${ref} holds what a daemon run changed; see \`bismuth daemon changes\``)
    return ref
}

// Commit pending changes before the op unless --no-commit (so the delta/advance reflects
// the latest on-disk state even when nothing else is autosaving the repo).
const commitMsg = (args: string[]): string | undefined =>
    bool(args, 'no-commit')
        ? undefined
        : snapshotMessage(new Date(), 'checkpoint')

/** An agent names only a vault this machine knows, or its memory folder, each with a git history of
 *  its own: any other folder can answer from a vault's repo under its own rules, or gain a repo. */
async function agentArea(dir: string): Promise<{ vault: string; prefix: string }> {
    const area = await knownArea(dir)
    if (!area)
        fail(
            'an agent may use checkpoints only in a vault Bismuth knows, or its .daemon/memory folder; ask the person to run it',
        )
    return area
}

export const commands: CommandMap = {
    'checkpoint diff': {
        summary:
            'List files changed in a repo since a checkpoint ref (refs/bismuth/<ref>)',
        usage: '<ref> --dir <path> [--no-commit]',
        run: async args => {
            const dir = repoDir(args)
            const ref = refName(args, 'diff')
            const channel = agentChannel()
            if (!channel) {
                // The owner's own hand gets every path.
                out(await checkpointDelta(dir, ref, commitMsg(args)), args)
                return
            }
            const area = await agentArea(dir)
            const entries = await agentDenyEntries(area.vault)
            const delta = await checkpointDelta(dir, ref, commitMsg(args))
            // The delta is paths only, filtered per file like `tree`, and a file gone from disk is
            // judged by what it was: the deny list knows only the files that are there now.
            const { files, unchecked } = await agentDeltaFiles(dir, area, delta, entries, channel)
            out(
                {
                    ...delta,
                    files,
                    ...(unchecked && {
                        note: 'the hidden notes cannot be opened here, so files gone from disk are left out; run this through the bismuth_cli tool',
                    }),
                },
                args,
            )
        },
    },
    'checkpoint advance': {
        summary:
            'Advance a checkpoint ref to HEAD (after processing its delta)',
        usage: '<ref> --dir <path> [--no-commit]',
        run: async args => {
            const ref = refName(args, 'advance')
            if (agentChannel()) await agentArea(repoDir(args))
            const head = await advanceCheckpoint(
                repoDir(args),
                ref,
                commitMsg(args),
            )
            out({ ref, head }, args)
        },
    },
    'checkpoint ref': {
        summary: "Print a checkpoint ref's current SHA (null if unset)",
        usage: '<ref> --dir <path>',
        run: async args => {
            const ref = refName(args, 'ref')
            if (agentChannel()) await agentArea(repoDir(args))
            out({ ref, sha: await checkpointRef(repoDir(args), ref) }, args)
        },
    },
}
