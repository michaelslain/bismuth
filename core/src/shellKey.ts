// core/src/shellKey.ts
// The key that the shell of an agent has in place of the owner token (ownerToken.ts), in a vault that hides nothing while
// another vault does. The token would give a script there all that the person has, a terminal with no sandbox included, so
// the folder of the run records is shut to that shell and it reads records of its own (runRegistry.ts), which carry this.
// Imports nothing of core, so that the registry, the gate and the CLI can.
import { createHmac } from 'node:crypto'

/** Set for a shell that is kept from what other vaults hide and from nothing else (closedShell.ts), to `1` and then the
 *  numbers of the files there with a second name, with a space between them. */
export const OTHERS_SHUT = 'BISMUTH_OTHER_VAULTS_SHUT'

const MARK = 'shell-'

/** The key for `token`, which tells what it is by its first letters. A key stays as it is. */
export const shellKey = (token: string): string => (token === '' || isShellKey(token) ? token : `${MARK}${createHmac('sha256', token).update('agent-shell').digest('hex')}`)

export const isShellKey = (presented: string | null): boolean => presented?.startsWith(MARK) ?? false

/** The routes that the key opens as the person's own, as `<METHOD> <path>`: those that a command of the CLI asks as such,
 *  which an agent may run and which holds the agent to its rules itself. On any other route it asks as an agent. */
const SHELL_ROUTES: ReadonlySet<string> = new Set([
    'GET /chat/sessions',
    'GET /chat/session-messages',
    'POST /chat/search',
    'POST /chat/visibility',
    'POST /chat/delete',
    'POST /chat/restore',
    'POST /gcal/credentials',
    'POST /gcal/auth/start',
    'POST /gcal/sync',
    'POST /gcal/disconnect',
    'POST /search/semantic',
    'POST /search/hybrid',
    'GET /relay/snapshot',
    'GET /ui/windows',
    'POST /ui/command',
    // each puts a question in front of the person
    'POST /outside-write',
    'POST /process-change',
    'POST /transcribe/running',
])

export const isShellRoute = (method: string, pathname: string): boolean => SHELL_ROUTES.has(`${method} ${pathname}`)
