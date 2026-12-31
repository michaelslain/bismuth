// app/src/mods/hostApi.ts: the host side of `bismuth.*`. A worker asks, this answers, after
// checking the manifest's permissions. A refusal rejects the mod's call; it is not a fault, so
// the mod may catch it. No JSX.
import {
    METHOD_PERMISSION,
    type HostMethod,
    type ModManifest,
} from '../../../core/src/mods/types'
import { isModOpenPath, isPlainPath } from './modOpenPath'
import type { ModHostDeps } from './modRuntime'
import { keepCommand } from '../outsideCommand'

export type HostApiContext = {
    manifest: ModManifest
    /** It reads and changes only the notes that are not hidden from ai. */
    limited: boolean
    /** The notes whose text a limited mod asked for and did not get: it writes over none of them until it has read it. */
    blank: Set<string>
    deps: Pick<ModHostDeps, 'api' | 'runAppCommand' | 'openPath' | 'toast'>
    /** `views.refresh`: draw this mod's view again (every view when no id). */
    refresh(viewId?: string): void
}

/** What a limited mod asked for and is not given. Its text goes on to the mod, and back as what a handler threw. */
export class LeftOutError extends Error {
    /** `unsaved`: something the mod would have written is not saved. */
    constructor(text: string, readonly unsaved: boolean) {
        super(text)
    }
}

const untold = 'it cannot be told now which notes are hidden from ai'

async function limitedRead({ deps, blank }: HostApiContext, path: string): Promise<string> {
    // core's own words can name a hidden folder
    const note = await deps.api.openNote(path).catch(() => {
        blank.add(path)
        throw new LeftOutError(`${path} was not read: ${untold}`, false)
    })
    if (note.hidden) blank.add(path)
    else blank.delete(path)
    return note.text ?? ''
}

async function checkLimitedWrite({ deps, blank }: HostApiContext, path: string): Promise<void> {
    const no = (why: string) => new LeftOutError(`${path} was not changed: ${why}`, true)
    const note = await deps.api.openNote(path).catch(() => { throw no(untold) })
    if (note.hidden) throw no('it is hidden from ai, and so from this mod')
    if (blank.has(path)) throw no('this mod asked for its text while it was hidden from ai, and has not read it since')
}

function str(method: string, what: string, v: unknown): string {
    if (typeof v !== 'string') throw new Error(`${method} needs ${what} as a string`)
    return v
}

/** A plain vault path: no empty, `.` or `..` segment and no segment starting with `.`. That keeps
 *  a mod out of `.settings`, `.mods/` and `.daemon/` (whose crons run as agent sessions). */
function checkNotePath(method: string, v: unknown): string {
    const path = str(method, 'a path', v)
    if (path.startsWith('/') || path.split('/').includes('..')) {
        throw new Error(`${method} needs a path inside the vault`)
    }
    if (!path.endsWith('.md')) throw new Error(`${method} only works on .md notes`)
    if (!isPlainPath(path)) throw new Error(`${method} cannot touch dot paths or empty path segments`)
    return path
}

export async function callHost(
    ctx: HostApiContext,
    method: HostMethod,
    args: readonly unknown[],
): Promise<unknown> {
    const permission = METHOD_PERMISSION[method]
    if (permission === undefined) throw new Error(`unknown method ${String(method)}`)
    if (permission && !ctx.manifest.permissions.includes(permission)) {
        throw new Error(`${method} needs the "${permission}" permission in mod.json`)
    }
    const { api } = ctx.deps
    switch (method) {
        case 'notes.read':
            return ctx.limited ? limitedRead(ctx, checkNotePath(method, args[0])) : api.read(checkNotePath(method, args[0]))
        case 'notes.write': {
            const path = checkNotePath(method, args[0])
            const text = str(method, 'text', args[1])
            // the check is an await, and the save is still of the command that this began for
            const forIt = keepCommand()
            if (ctx.limited) await checkLimitedWrite(ctx, path)
            await forIt(() => api.write(path, text))
            return undefined
        }
        case 'notes.list': {
            const folder = args[0] === undefined ? '' : str(method, 'a folder', args[0])
            const prefix = folder.replace(/\/+$/, '')
            if (prefix !== '' && (prefix.startsWith('/') || !isPlainPath(prefix))) {
                throw new Error(`${method} needs a plain folder inside the vault`)
            }
            const notes = ctx.limited
                ? await api.openNotes().catch(() => { throw new LeftOutError(`the notes were not listed: ${untold}`, false) })
                : (await api.tree()).filter(e => e.kind === 'file' && e.path.endsWith('.md')).map(e => e.path)
            return notes.filter(p => isPlainPath(p) && (prefix === '' || p.startsWith(`${prefix}/`)))
        }
        case 'net.fetch': {
            const url = str(method, 'a url', args[0])
            const init = (args[1] ?? {}) as Record<string, unknown>
            return api.modFetch({
                method: typeof init.method === 'string' ? init.method : undefined,
                headers: (init.headers ?? undefined) as Record<string, string> | undefined,
                body: typeof init.body === 'string' ? init.body : undefined,
                id: ctx.manifest.id,
                url,
            })
        }
        case 'app.run':
            ctx.deps.runAppCommand(str(method, 'a command id', args[0]))
            return undefined
        case 'app.open':
            if (!isModOpenPath(args[0])) throw new Error('app.open needs a vault path')
            ctx.deps.openPath(args[0])
            return undefined
        case 'ui.toast':
            ctx.deps.toast(`${ctx.manifest.name} // ${str(method, 'a message', args[0])}`)
            return undefined
        case 'mod.readFile':
            return api.readModFile(
                ctx.manifest.id,
                str(method, 'a path', args[0]),
                ctx.manifest.permissions.includes('notes:read') && !ctx.limited,
            )
        case 'views.refresh':
            ctx.refresh(args[0] === undefined ? undefined : str(method, 'a view id', args[0]))
            return undefined
    }
}
