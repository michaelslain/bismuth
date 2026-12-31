import { listCustomThemes, themesFeed } from '../theme/themeFiles'
import { buildThemesFeed, themeFilePath, THEME_NAME_RE } from '../theme/customTheme'
import { folderRestricted } from '../visibilityFilter'
import { realpathSync } from 'node:fs'
import { resolve } from 'node:path'
import {
    setSettingInFile,
    unsetSettingInFile,
    setFolderIcon,
    setFolderVisibility,
    setFileTheme,
    getVaultSchema,
    getPropertySchemaSet,
    serializeSettingsForFrontend,
    SETTINGS_FILE,
} from '../settings'
import { evaluateStatusBar, countTree } from '../statusBarEval'
import {
    hasHiddenChars,
    isCommandTrusted,
    trustCommand,
} from '../statusBarTrust'
import { keepLastGood } from '../settingsSerialize'
import { withoutSecrets } from '../settingsSecrets'
import { fullAutoOf, noteSettingSet } from '../fullAuto'
import { noteLockSet, type Looked } from '../settingsGuard'
import { noteModSet } from '../mods/modConsent'
import { hidesFromMods } from '../mods/modGate'
import { buildDenyPaths, type VisibilityChannel } from '../visibility'
import { ok, error, type Handler, type RouteContext } from './context'
import { ownerOnly } from './ownerOnly'
import { aiDenyEntries } from '../linkFix/rows'

export default function settingsRoutes(
    ctx: RouteContext,
): Record<string, Handler> {
    const {
        bootReconcile,
        rowsCache,
        statusItems,
        statusRunner,
        tasksCache,
        treeCache,
        cfg,
    } = ctx
    const lastGood = keepLastGood()
    return {
        'GET /config': async (_, __) => {
            // Read-only view of how core was launched — surfaced in the settings page.
            return ok({ vault: cfg.vault, memory: cfg.memory ?? null })
        },

        // Every custom theme in <vault>/.themes (valid + invalid with diagnostics). Uncached: the
        // folder is tiny and the app refetches on a `.themes/*.yaml` SSE path.
        'GET /themes': async (req, __) => {
            if (ctx.requestChannel(req) === 'owner') return ok(await themesFeed(cfg.vault))
            const themes = await listCustomThemes(cfg.vault)
            // what a theme file fails to parse is quoted in its diagnostics
            const hidden = await Promise.all(themes.map(t => ctx.hiddenNow(req, themeFilePath(t.name))))
            return ok(buildThemesFeed(themes.filter((_, i) => !hidden[i])))
        },

        'GET /settings': async (req, __) => {
            // Parsed app settings (file merged over defaults) for frontend hydration.
            await bootReconcile
            const feed = await serializeSettingsForFrontend(cfg.vault, lastGood)
            return ok(ctx.requestChannel(req) === 'owner' ? feed : withoutSecrets(feed))
        },

        // Owner-only: a `run:` segment's output is arbitrary shell output and a query segment's count
        // is derived from the whole vault (hidden notes included), neither filterable per path.
        'GET /status-bar': ownerOnly(ctx, async () => {
            const segments = await evaluateStatusBar(await statusItems(), {
                root: cfg.vault,
                vaultRows: () => rowsCache.get(),
                vaultTasks: () => tasksCache.get(),
                aiDeny: () => aiDenyEntries(cfg.vault),
                countFiles: async () => countTree(await treeCache.get()),
                run: statusRunner,
                isTrusted: command => isCommandTrusted(cfg.vault, command),
            })
            return ok({ segments })
        }),

        // Owner-only approval of a `run:` command. The command must equal a `run` in the vault's
        // CURRENT statusBar, so an owner click can only ever approve what .settings actually holds.
        'POST /status-bar/trust': ownerOnly(ctx, async req => {
            const body = (await req.json().catch(() => ({}))) as {
                command?: unknown
            }
            const command = body.command
            if (typeof command !== 'string' || !command)
                return error('missing command', 400)
            if (!(await statusItems()).some(i => i.run === command))
                return error('command is not in the vault statusBar', 400)
            if (hasHiddenChars(command))
                return error(
                    'command contains newlines or bidi control characters and cannot be approved',
                    400,
                )
            trustCommand(cfg.vault, command)
            return ok({ ok: true })
        }),

        'GET /schema': async (_, __) => {
            // Property registry (from settings.yaml `properties:`) for note validation + autocomplete.
            return ok(await getVaultSchema(cfg.vault))
        },

        'GET /property-schemas': async (req, __) => {
            // The registry + named `schemas:` + `folderSchemas:`, so the editor resolves each
            // note's effective schema live (core/src/schema/namedSchemas.ts).
            const set = await getPropertySchemaSet(cfg.vault)
            const channel = ctx.requestChannel(req)
            if (channel === 'owner') return ok(set)
            const isRestricted = await folderRestricted(cfg.vault, channel)
            return ok({
                ...set,
                folderSchemas: Object.fromEntries(Object.entries(set.folderSchemas).filter(([dir]) => !isRestricted(dir))),
            })
        },
    }
}

/** One change of the settings that an agent's `bismuth` asks the app to write, since its sandbox closes the file. */
type AgentChange =
    | { path: string[]; value: unknown }
    | { path: string[]; unset: true }
    | { folderVisibility: { folder: string; level: 'chat-only' | 'hidden' | null } }
    | { folderIcon: { folder: string; icon: string | null } }
    | { fileTheme: { file: string; theme: string | null } }

const isRecord = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)
const hasOnly = (v: Record<string, unknown>, ...keys: string[]) =>
    Object.keys(v).length === keys.length && keys.every(k => Object.hasOwn(v, k))
const isName = (v: unknown): v is string => typeof v === 'string' && v !== ''
const isVaultFile = (v: unknown): v is string => isName(v) && !v.split('/').some(s => s === '' || s === '.' || s === '..')

/** The change in `body`, without the `vault` it names, or undefined when it is none. */
function agentChangeOf(body: Record<string, unknown>): AgentChange | undefined {
    const { vault: _, ...change } = body
    const { path, folderVisibility: rule, folderIcon: icon, fileTheme: themed } = change
    if (Array.isArray(path) && path.length > 0 && path.every(isName)) {
        if (hasOnly(change, 'path', 'value')) return { path, value: change.value }
        return hasOnly(change, 'path', 'unset') && change.unset === true ? { path, unset: true } : undefined
    }
    if (hasOnly(change, 'folderVisibility') && isRecord(rule) && hasOnly(rule, 'folder', 'level') && isName(rule.folder)) {
        const { folder, level } = rule
        return level === 'chat-only' || level === 'hidden' || level === null ? { folderVisibility: { folder, level } } : undefined
    }
    if (hasOnly(change, 'folderIcon') && isRecord(icon) && hasOnly(icon, 'folder', 'icon') && isName(icon.folder))
        return icon.icon === null || isName(icon.icon) ? { folderIcon: { folder: icon.folder, icon: icon.icon } } : undefined
    if (hasOnly(change, 'fileTheme') && isRecord(themed) && hasOnly(themed, 'file', 'theme') && isVaultFile(themed.file)) {
        const { file, theme } = themed
        return theme === null || (isName(theme) && THEME_NAME_RE.test(theme)) ? { fileTheme: { file, theme } } : undefined
    }
    return undefined
}

const realOf = (path: string): string => {
    try {
        return realpathSync(path)
    } catch {
        return resolve(path)
    }
}

/** For a change of `mods`: whether the vault hides from `channel` a note that a mod could read, which is the check that
 *  `bismuth mod enable` makes. One that cannot be told counts as hidden. */
async function lookedAtMods(vault: string, change: AgentChange, channel: VisibilityChannel): Promise<Looked> {
    if (!('path' in change) || change.path[0] !== 'mods') return {}
    try {
        const hidden = hidesFromMods(await buildDenyPaths(vault, channel))
        return { modsChecked: !hidden, modsHidden: hidden }
    } catch {
        return { modsHidden: true }
    }
}

/** Writes `change` as an agent's: what it may not change, the writer refuses. */
async function writeForAgent(vault: string, change: AgentChange, looked: Looked): Promise<void> {
    const agent = { asAgent: true, ...looked }
    if ('folderVisibility' in change) await setFolderVisibility(vault, change.folderVisibility.folder, change.folderVisibility.level, agent)
    else if ('folderIcon' in change) await setFolderIcon(vault, change.folderIcon.folder, change.folderIcon.icon, agent)
    else if ('fileTheme' in change) await setFileTheme(vault, change.fileTheme.file, change.fileTheme.theme, agent)
    else if ('unset' in change) await unsetSettingInFile(vault, change.path, agent)
    else await setSettingInFile(vault, change.path, change.value, agent)
    // turned off by an agent, it takes the person to turn it on again (fullAuto.ts)
    fullAutoOf(vault)
}

export function settingsMutatingRoutes(
    ctx: RouteContext,
): Record<string, Handler> {
    const { mutatingHandler, cfg } = ctx
    return {
        // Open to an agent's key (ownerToken.ts): the writer refuses what is the person's alone (settingsGuard.ts), for
        // whoever asks here. `vault` keeps a command meant for another vault from changing this one.
        'POST /agent/settings': mutatingHandler(
            async req => {
                const body: unknown = await req.json().catch(() => undefined)
                const change = isRecord(body) ? agentChangeOf(body) : undefined
                if (!isRecord(body) || !change) return error('bad change', 400)
                if (body.vault !== undefined && (!isName(body.vault) || realOf(body.vault) !== realOf(cfg.vault)))
                    return error('this app serves another vault', 409)
                // the owner is held to what an agent may, and the daemon is kept from all that a chat is
                const channel = ctx.requestChannel(req)
                await writeForAgent(cfg.vault, change, await lookedAtMods(cfg.vault, change, channel === 'owner' ? 'daemon' : channel))
                return ok({ ok: true })
            },
            () => SETTINGS_FILE,
            // nothing of the path is the caller's to name, and an agent is otherwise refused `.settings`
            () => [],
        ),
        // Owner-only: `.settings` holds the visibility rules that decide what an agent may read,
        // so an agent channel must never rewrite it (PUT /file refuses `.settings` the same way).
        'POST /set-setting': ownerOnly(
            ctx,
            mutatingHandler(
                async req => {
                    // The single backend write path for settings.yaml: merge one value at `path`
                    // in place (preserving comments + the properties registry + unknown keys).
                    // Frontend toggles call this instead of rewriting the whole file.
                    const body = (await req.json()) as {
                        path?: unknown
                        value?: unknown
                    }
                    if (
                        !Array.isArray(body.path) ||
                        body.path.length === 0 ||
                        !body.path.every(s => typeof s === 'string')
                    ) {
                        return error('bad path', 400)
                    }
                    // the person's own hand, however this process was started
                    await setSettingInFile(
                        cfg.vault,
                        body.path as string[],
                        body.value,
                        { asAgent: false },
                    )
                    noteSettingSet(cfg.vault, body.path as string[], body.value)
                    noteLockSet(cfg.vault, body.path as string[], body.value)
                    noteModSet(cfg.vault, body.path as string[], body.value)
                    return ok({ ok: true })
                },
                () => SETTINGS_FILE, // invalidate settings.yaml so subscribers re-hydrate
            ),
        ),
    }
}
