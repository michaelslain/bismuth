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

export type HostApiContext = {
    manifest: ModManifest
    deps: Pick<ModHostDeps, 'api' | 'runAppCommand' | 'openPath' | 'toast'>
    /** `views.refresh`: draw this mod's view again (every view when no id). */
    refresh(viewId?: string): void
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
            return api.read(checkNotePath(method, args[0]))
        case 'notes.write': {
            const path = checkNotePath(method, args[0])
            await api.write(path, str(method, 'text', args[1]))
            return undefined
        }
        case 'notes.list': {
            const folder = args[0] === undefined ? '' : str(method, 'a folder', args[0])
            const prefix = folder.replace(/\/+$/, '')
            if (prefix !== '' && (prefix.startsWith('/') || !isPlainPath(prefix))) {
                throw new Error(`${method} needs a plain folder inside the vault`)
            }
            const tree = await api.tree()
            return tree
                .filter(
                    e =>
                        e.kind === 'file' &&
                        e.path.endsWith('.md') &&
                        isPlainPath(e.path) &&
                        (prefix === '' || e.path.startsWith(`${prefix}/`)),
                )
                .map(e => e.path)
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
            return api.readModFile(ctx.manifest.id, str(method, 'a path', args[0]))
        case 'views.refresh':
            ctx.refresh(args[0] === undefined ? undefined : str(method, 'a view id', args[0]))
            return undefined
    }
}
