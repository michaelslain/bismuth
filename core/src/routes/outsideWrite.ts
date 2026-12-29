import { isAbsolute } from 'node:path'
import { chatToAsk } from '../chatProviders'
import { askInChat } from '../chatProviders/outsideAsk'
import { resolveInVault } from '../files'
import { outsideWriteAt, type OutsideWrite } from '../outsideWrite'
import { fullAutoOf, mayWriteOutside } from '../fullAuto'
import type { Command } from '../outsideWriteStore'
import { processChangeAt } from '../definitionFiles'
import { isProcessAction } from '../processChange'
import { asMayBeShown, commandName } from '../outsideWritePage'
import { error, ok, type Handler, type RouteContext } from './context'
import { ownerOnly } from './ownerOnly'

/** The command that waits, as the body gives it. */
function commandIn(b: Record<string, unknown> | null): Command | undefined {
    const { args, cwd, piped } = b ?? {}
    if (typeof cwd !== 'string' || !Array.isArray(args) || !args.every(a => typeof a === 'string') || (piped !== undefined && typeof piped !== 'string')) return undefined
    return { args, cwd, ...(piped === undefined ? {} : { piped }) }
}

type PlaceAsked = { path: string; landing: string; replaces: boolean }

/** The places that one command asks for, one or more, as the body gives them. */
function placesIn(b: Record<string, unknown> | null): PlaceAsked[] | undefined {
    const places = b?.places
    if (!Array.isArray(places) || places.length === 0) return undefined
    const read = places.map((p: Record<string, unknown> | null) => ({ path: p?.path, landing: p?.landing, replaces: p?.replaces === true }))
    return read.every((p): p is PlaceAsked => typeof p.path === 'string' && typeof p.landing === 'string') ? read : undefined
}

export default function outsideWriteRoutes(ctx: RouteContext): Record<string, Handler> {
    const { cfg } = ctx
    return {
        // An agent's `bismuth` command asks the person, in its chat, whether it may write outside
        // the vault (core/src/outsideWrite.ts), at every place it needs at once. Where each write lands is worked out here. Owner only: the command
        // asks from outside the agent's sandbox, and an agent that could ask here could fill a chat with cards. Writes
        // nothing in the vault, so it rides the READ table.
        'POST /outside-write': ownerOnly(ctx, async req => {
            const b = (await req.json().catch(() => null)) as Record<string, unknown> | null
            const command = commandIn(b)
            const { words } = b ?? {}
            const places = placesIn(b)
            if (!command || !places || !Number.isInteger(words)) return error('missing places/args/cwd/words', 400)
            const writes: OutsideWrite[] = []
            for (const { path, landing, replaces } of places) {
                const write = outsideWriteAt(cfg.vault, isAbsolute(path) ? path : resolveInVault(cfg.vault, path), { replaces })
                // the person is shown this place, so a yes must not count for another
                if (write?.landing !== landing) return ok({ answer: 'moved' })
                if (!mayWriteOutside(write.vault, landing)) writes.push(write)
            }
            const [first] = writes
            if (!first) return ok({ answer: 'allow' })
            const chat = chatToAsk(typeof b?.chat === 'string' ? b.chat : undefined)
            if (!chat) return ok({ answer: 'nobody' })
            return ok({ answer: await askInChat(chat, { vault: first.vault, writes }, command, commandName(command.args, words as number), { gone: req.signal }) })
        }),

        // The same for a change of a background process (core/src/processChange.ts): what it runs is read here.
        'POST /process-change': ownerOnly(ctx, async req => {
            const b = (await req.json().catch(() => null)) as Record<string, unknown> | null
            const command = commandIn(b)
            const { action, name, landing, words } = b ?? {}
            if (!command || !isProcessAction(action) || typeof name !== 'string' || typeof landing !== 'string' || !Number.isInteger(words))
                return error('missing action/name/landing/args/cwd/words', 400)
            const change = processChangeAt(cfg.vault, action, name)
            if (change.landing !== landing) return ok({ answer: 'moved' })
            if (fullAutoOf(change.vault) === 'on') return ok({ answer: 'allow' })
            const chat = chatToAsk(typeof b?.chat === 'string' ? b.chat : undefined)
            if (!chat) return ok({ answer: 'nobody' })
            return ok({ answer: await askInChat(chat, await asMayBeShown(change, 'chat'), command, commandName(command.args, words as number), { gone: req.signal }) })
        }),
    }
}
