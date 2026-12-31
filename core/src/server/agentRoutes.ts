// core/src/server/agentRoutes.ts
// What every GET of this server may answer an ai session (the chat or daemon channel). A route says what it is
// here before an agent gets its answer: one missing from the table is refused while the vault hides anything,
// and core/test/agentRoutes.test.ts fails for a registered GET route that is not in it.
//  - open: the answer cannot carry a vault note's text or name, or holds only what `bismuth settings get` prints.
//  - filtered: the handler leaves out what is hidden from the caller's channel.
//  - owner: the person's alone; refused to every agent channel.
import type { RequestChannel } from '../ownerToken'
import { error } from '../routes/context'
import { vaultHidesFrom } from '../visibilityFilter'

export type AgentRouteClass = 'open' | 'filtered' | 'owner'

/** Every GET path the server answers, the three socket upgrades among them. */
export const AGENT_GET_ROUTES: Readonly<Record<string, AgentRouteClass>> = {
    '/abs-path': 'filtered',
    '/agents/free': 'owner',
    '/agents/provider': 'owner',
    '/agents/provider/config': 'owner',
    '/agents/provider/schema': 'owner',
    '/ai-lines': 'owner',
    '/asset': 'filtered',
    '/base': 'filtered',
    '/bismuth/install': 'open',
    '/cards/all': 'filtered',
    '/cards/decks': 'filtered',
    '/cards/due': 'filtered',
    '/cards/note': 'filtered',
    '/chat': 'owner',
    '/chat/session-messages': 'owner',
    '/chat/sessions': 'owner',
    '/chat/visibility': 'owner',
    // the folders this server was started on
    '/config': 'open',
    // ids and labels of this machine's devices
    '/daemon/devices': 'open',
    '/daemon/install': 'open',
    '/daemon/logs': 'filtered',
    '/daemon/pages': 'filtered',
    '/daemon/run': 'owner',
    '/daemon/snapshot': 'filtered',
    '/daemon/status': 'filtered',
    '/doctor': 'owner',
    '/epub/info': 'filtered',
    '/epub/resource': 'filtered',
    '/events': 'filtered',
    '/feedback/errors': 'owner',
    '/file': 'filtered',
    // Google's redirect, which carries its own state
    '/gcal/callback': 'open',
    '/gcal/status': 'open',
    '/graph': 'filtered',
    '/graph/views': 'filtered',
    '/meta': 'filtered',
    '/mods': 'owner',
    '/mods/file': 'owner',
    '/mods/note': 'owner',
    '/mods/notes': 'owner',
    '/opencode/providers': 'owner',
    '/pdf/highlights': 'filtered',
    '/pdf/pages': 'filtered',
    '/property-schemas': 'filtered',
    '/relay/snapshot': 'filtered',
    // the `properties` registry of `.settings`
    '/schema': 'open',
    // the feed `bismuth settings get` prints: folder rules and the other paths `.settings` holds are in it,
    // and of a key only that it is set
    '/settings': 'open',
    '/status-bar': 'owner',
    '/tasks': 'filtered',
    '/tasks/migration': 'filtered',
    '/templates': 'filtered',
    '/terminal': 'owner',
    // the vault's own folder
    '/terminal/info': 'open',
    '/themes': 'filtered',
    '/transcribe/job': 'filtered',
    '/transcribe/jobs': 'filtered',
    '/transcribe/setup': 'owner',
    '/transcript': 'filtered',
    '/tree': 'filtered',
    '/ui': 'owner',
    '/ui/windows': 'filtered',
    '/update/progress': 'open',
    '/update/status': 'open',
    '/vault-data': 'filtered',
    '/version': 'open',
    '/voice/speech': 'owner',
}

/** The refusal of a GET of `path` for `channel`, or undefined when its handler may answer. */
export async function refuseAgentGet(vault: string, path: string, channel: RequestChannel): Promise<Response | undefined> {
    if (channel === 'owner') return undefined
    const known = Object.hasOwn(AGENT_GET_ROUTES, path) ? AGENT_GET_ROUTES[path] : undefined
    // an owner route's handler refuses it itself (ownerOnly.ts, and the socket upgrades in websocket.ts)
    if (known) return undefined
    // what cannot be told counts as hiding, and its words may name the file that could not be read
    const hides = await vaultHidesFrom(vault, channel).catch(() => true)
    return hides ? error('This route is not classified for AI sessions', 403) : undefined
}
