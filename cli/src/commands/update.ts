// The `update` command group: thin wrappers over core's git-based self-update routes
// (core/src/selfUpdate.ts, wired at `GET /update/status` / `POST /update/apply` in
// core/src/server.ts). Only a person starts or cancels an update; `status` answers an agent too.
//
// Self-update applies to two kinds of bundled build. A SOURCE build (BISMUTH_INSTALL_SRC +
// BISMUTH_APP_PATH set on the running core) pulls origin/main and rebuilds; a RELEASE build (a
// download from GitHub Releases) downloads the newest release, verifies its signature and swaps
// the app. Anywhere else `status` reports `{available:false, reason:"not-a-source-build"}` and
// `apply` reports `{phase:"error", message:"self-update unavailable …"}`. A release build's status
// carries a `release` object (current, latest, page, and `manual` when the copy cannot replace
// itself). `switch` replaces a source build with the newest release. All are read/trigger-only: `apply` starts in the BACKGROUND and returns
// immediately (poll `bismuth api GET /update/progress` for the phase).
// API base resolution is `resolveCore` (http.ts, already shared by app.ts/chat.ts/gcal.ts/
// relay.ts): --api <url> → BISMUTH_API → CLAUDE_RELAY_URL → the run registry → localhost:4321.
import type { CommandMap } from '../types'
import { fail, out } from '../args'
import { call, resolveCore } from '../http'
import { cliIsAgentHand } from '../../../core/src/visibilityCliGate'

/** The routes refuse a non-owner channel, but an agent's CLI can carry the owner token (it reads
 *  ~/.bismuth/run), so the hand is checked here as well. */
function personOnly(command: string, instead: string): void {
    if (cliIsAgentHand()) fail(`${command} is owner-only: ask the person to ${instead}`)
}

export const commands: CommandMap = {
    'update status': {
        summary:
            'Check for an update: a source build against origin/main, a release build against the newest GitHub release (always asks fresh)',
        usage: '[--api <url>] [--pretty]',
        run: async args =>
            out(
                await call(
                    resolveCore(args),
                    'GET',
                    '/update/status?fresh=1',
                    undefined,
                ),
                args,
            ),
    },
    'update apply': {
        summary:
            'Update and relaunch: pull + rebuild (source build) or download + install (release build); returns immediately, poll `bismuth api GET /update/progress` for the phase; owner only',
        usage: '[--api <url>] [--pretty]',
        run: async args => {
            personOnly('update apply', 'run "Update Bismuth…" from the command palette')
            out(
                await call(
                    resolveCore(args),
                    'POST',
                    '/update/apply',
                    undefined,
                ),
                args,
            )
        },
    },
    'update switch': {
        summary:
            'Switch a build from source to downloaded releases: installs the newest GitHub release in its place and relaunches, once the clone shows that release holds every commit of this build; owner only; poll `bismuth api GET /update/progress` for the phase',
        usage: '[--api <url>] [--pretty]',
        run: async args => {
            personOnly('update switch', 'run "Switch to release updates…" from the command palette')
            out(
                await call(
                    resolveCore(args),
                    'POST',
                    '/update/apply',
                    { toRelease: true },
                ),
                args,
            )
        },
    },
    'update cancel': {
        summary:
            'Cancel a running update (answers once it has stopped: phase `cancelled`, or `ready` if too late; a download can be cancelled until it starts installing); owner only',
        usage: '[--api <url>] [--pretty]',
        run: async args => {
            personOnly('update cancel', 'click cancel on the update')
            out(
                await call(
                    resolveCore(args),
                    'POST',
                    '/update/cancel',
                    undefined,
                ),
                args,
            )
        },
    },
}
