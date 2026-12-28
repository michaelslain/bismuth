import { isAbsolute } from 'node:path'
import { chatToAsk } from '../chatProviders'
import { askInChat } from '../chatProviders/outsideAsk'
import { resolveInVault } from '../files'
import { outsideWriteAt } from '../outsideWrite'
import { isAlwaysAllowed } from '../outsideWriteStore'
import { commandName } from '../outsideWritePage'
import { error, ok, type Handler, type RouteContext } from './context'
import { ownerOnly } from './ownerOnly'

export default function outsideWriteRoutes(ctx: RouteContext): Record<string, Handler> {
    const { cfg } = ctx
    return {
        // An agent's `bismuth` command asks the person, in its chat, whether it may write outside
        // the vault (core/src/outsideWrite.ts). Where the write lands is worked out here. Owner only: the command
        // asks from outside the agent's sandbox, and an agent that could ask here could fill a chat with cards. Writes
        // nothing in the vault, so it rides the READ table.
        'POST /outside-write': ownerOnly(ctx, async req => {
            const b = (await req.json().catch(() => null)) as Record<string, unknown> | null
            const { path, landing, words, args, cwd, piped } = b ?? {}
            if (
                typeof path !== 'string' || typeof landing !== 'string' || !Number.isInteger(words) || typeof cwd !== 'string' ||
                !Array.isArray(args) || !args.every(a => typeof a === 'string') || (piped !== undefined && typeof piped !== 'string')
            )
                return error('missing path/landing/args/cwd/words', 400)
            const write = outsideWriteAt(cfg.vault, isAbsolute(path) ? path : resolveInVault(cfg.vault, path), { replaces: b?.replaces === true })
            // the person is shown this place, so a yes must not count for another
            if (write?.landing !== landing) return ok({ answer: 'moved' })
            if (isAlwaysAllowed(write.vault, landing)) return ok({ answer: 'allow' })
            const chat = chatToAsk(typeof b?.chat === 'string' ? b.chat : undefined)
            if (!chat) return ok({ answer: 'nobody' })
            const command = { args, cwd, ...(piped === undefined ? {} : { piped }) }
            return ok({ answer: await askInChat(chat, write, command, commandName(args, words as number), { gone: req.signal }) })
        }),
    }
}
