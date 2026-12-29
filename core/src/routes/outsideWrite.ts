import { isAbsolute } from 'node:path'
import { chatToAsk } from '../chatProviders'
import { askInChat } from '../chatProviders/outsideAsk'
import { resolveInVault } from '../files'
import { outsideWriteAt } from '../outsideWrite'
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

export default function outsideWriteRoutes(ctx: RouteContext): Record<string, Handler> {
    const { cfg } = ctx
    return {
        // An agent's `bismuth` command asks the person, in its chat, whether it may write outside
        // the vault (core/src/outsideWrite.ts). Where the write lands is worked out here. Owner only: the command
        // asks from outside the agent's sandbox, and an agent that could ask here could fill a chat with cards. Writes
        // nothing in the vault, so it rides the READ table.
        'POST /outside-write': ownerOnly(ctx, async req => {
            const b = (await req.json().catch(() => null)) as Record<string, unknown> | null
            const command = commandIn(b)
            const { path, landing, words } = b ?? {}
            if (!command || typeof path !== 'string' || typeof landing !== 'string' || !Number.isInteger(words))
                return error('missing path/landing/args/cwd/words', 400)
            const write = outsideWriteAt(cfg.vault, isAbsolute(path) ? path : resolveInVault(cfg.vault, path), { replaces: b?.replaces === true })
            // the person is shown this place, so a yes must not count for another
            if (write?.landing !== landing) return ok({ answer: 'moved' })
            if (mayWriteOutside(write.vault, landing)) return ok({ answer: 'allow' })
            const chat = chatToAsk(typeof b?.chat === 'string' ? b.chat : undefined)
            if (!chat) return ok({ answer: 'nobody' })
            return ok({ answer: await askInChat(chat, write, command, commandName(command.args, words as number), { gone: req.signal }) })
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
