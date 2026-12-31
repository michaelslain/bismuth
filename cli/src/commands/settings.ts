// Settings + folder-icon command group for the `bismuth` CLI.
// Reads the merged settings feed and the validation schema; mutates settings.yaml
// and the per-folder icon map in place via core (preserving comments/key order).
// Mutating commands call core directly — the app's file watcher picks up writes live.
import type { CommandMap } from '../types'
import {
    out,
    flag,
    bool,
    fail,
    parseValue,
    positionals,
    requireVault,
} from '../args'
import {
    serializeSettingsForFrontend,
    setSettingInFile,
    unsetSettingInFile,
    getVaultSchema,
    setFolderIcon,
    setFolderVisibility,
    readSettings,
} from '../../../core/src/settings'
import { listCustomThemes } from '../../../core/src/theme/themeFiles'
import { settingsSchemaFor } from '../../../core/src/schema/themedSettingsSchema'
import {
    findSettings,
    settingsIndex,
} from '../../../core/src/schema/settingsIndex'
import {
    hidesAnything,
    resolveDenyPlan,
    type VisibilityChannel,
} from '../../../core/src/visibility'
import { FULL_AUTO_KEY, fullAutoOf, noteSettingSet, turnsOnFullAuto } from '../../../core/src/fullAuto'
import { noteLockSet } from '../../../core/src/settingsGuard'
import { withoutSecrets } from '../../../core/src/settingsSecrets'
import { noteModSet } from '../../../core/src/mods/modConsent'
import { cliIsAgentHand } from '../../../core/src/visibilityCliGate'
import { writtenByApp } from '../settingsByApp'
import { listTree } from '../../../core/src/files'
import { normalizeStatusBar } from '../../../core/src/statusBarItems'
import { evaluateStatusBar, countTree } from '../../../core/src/statusBarEval'
import { aiDenyEntries } from '../../../core/src/linkFix/rows'
import { agentChannel, agentDenyEntries, filterTree, folderRestricted, hiddenBy } from '../../../core/src/visibilityFilter'
import { createStatusRunner } from '../../../core/src/statusBarRun'
import { isCommandTrusted } from '../../../core/src/statusBarTrust'

/** The settings feed as the caller may see it: an AI session is told of a key only that it is set. */
async function feedOf(vault: string): Promise<Record<string, unknown>> {
    const feed = await serializeSettingsForFrontend(vault)
    return cliIsAgentHand() ? withoutSecrets(feed) : feed
}

/** Walk a dotted path (or its segments) into a value; returns undefined if any segment is missing. */
function walkPath(obj: unknown, path: string | readonly string[]): unknown {
    let cur = obj
    for (const seg of typeof path === 'string' ? path.split('.') : path) {
        if (cur === null || typeof cur !== 'object') return undefined
        cur = (cur as Record<string, unknown>)[seg]
    }
    return cur
}

export const commands: CommandMap = {
    'settings get': {
        summary:
            'Print the merged settings feed (defaults filled in), or the value at one dotted path',
        usage: '[<key.path> | --key <key.path>]',
        run: async args => {
            const vault = requireVault(args)
            const all = await feedOf(vault)
            const [positional, extra] = positionals(args)
            const keyFlag = flag(args, 'key')
            if (extra !== undefined || (positional && keyFlag))
                fail('usage: settings get [<key.path> | --key <key.path>]')
            const key = positional ?? keyFlag
            if (!key) {
                out(all, args)
                return
            }
            const value = walkPath(all, key)
            if (value === undefined) fail(`no setting "${key}"`)
            out(value, args)
        },
    },
    'settings find': {
        summary:
            'Print the settings that answer some words, best first, with what each does, its value and what it takes',
        usage: '<words>',
        run: async args => {
            const vault = requireVault(args)
            const query = positionals(args).join(' ')
            if (!query.trim()) fail('usage: settings find <words>')
            const themes = (await listCustomThemes(vault))
                .filter(t => t.theme)
                .map(t => t.name)
            const hits = findSettings(
                settingsIndex(settingsSchemaFor(themes)),
                query,
            )
            if (!hits.length) fail(`no setting matches "${query}"`)
            const all = await feedOf(vault)
            out(
                hits.map(s => ({
                    key: s.id,
                    about: s.about,
                    // a design token the file does not override is absent from the feed
                    value: walkPath(all, s.path) ?? s.default,
                    default: s.default,
                    values: s.values.length ? s.values : undefined,
                    min: s.min,
                    max: s.max,
                })),
                args,
            )
        },
    },
    'settings set': {
        summary:
            'Set a settings.yaml value at a dotted path (value parsed as JSON, else raw string)',
        usage: '<key.path> <value>',
        run: async args => {
            const vault = requireVault(args)
            const [keyPath, value] = positionals(args)
            if (!keyPath) fail('usage: settings set <key.path> <value>')
            if (value === undefined)
                fail('usage: settings set <key.path> <value>')
            const path = keyPath.split('.')
            const parsed = parseValue(value)
            if (cliIsAgentHand() && turnsOnFullAuto(path, parsed))
                fail(`only the person can turn ${FULL_AUTO_KEY} on: they do it in Bismuth, in their settings, or run this command themselves`)
            if (!(await writtenByApp(vault, { path, value: parsed }))) {
                await setSettingInFile(vault, path, parsed)
                if (cliIsAgentHand()) fullAutoOf(vault)
                else {
                    noteSettingSet(vault, path, parsed)
                    noteLockSet(vault, path, parsed)
                    noteModSet(vault, path, parsed)
                }
            }
            out({ ok: true }, args)
        },
    },
    'settings unset': {
        summary: 'Take the value at a dotted path out of settings.yaml, so that its default holds',
        usage: '<key.path>',
        run: async args => {
            const vault = requireVault(args)
            const [keyPath, extra] = positionals(args)
            if (!keyPath || extra !== undefined) fail('usage: settings unset <key.path>')
            const path = keyPath.split('.')
            if (!(await writtenByApp(vault, { path, unset: true }))) {
                const removed = await unsetSettingInFile(vault, path)
                if (cliIsAgentHand()) fullAutoOf(vault)
                else {
                    noteSettingSet(vault, path, undefined)
                    if (removed) noteLockSet(vault, path, undefined)
                    noteModSet(vault, path, undefined)
                }
            }
            out({ ok: true }, args)
        },
    },
    'settings schema': {
        summary: "Print the vault's property/validation schema",
        run: async args => {
            const vault = requireVault(args)
            out(await getVaultSchema(vault), args)
        },
    },
    'settings deny-list': {
        summary:
            "This vault's visibility deny plan for a channel (see docs/vault/visibility.md). SECURITY: this must never become an enumeration oracle — " +
            'the OWNER (BISMUTH_AGENT_CHANNEL unset) gets the full path list; any AGENT channel (chat/daemon) gets a COUNT ONLY, never paths, ' +
            "the same 'a count, not names' rule visibilityRefusalMessage already uses for the chat-refusal panel",
        usage: '[--channel chat|daemon]  (default: daemon, the stricter channel)',
        run: async args => {
            const vault = requireVault(args)
            const channelFlag = flag(args, 'channel')
            if (
                channelFlag !== undefined &&
                channelFlag !== 'chat' &&
                channelFlag !== 'daemon'
            ) {
                fail('usage: settings deny-list [--channel chat|daemon]')
            }
            const channel: VisibilityChannel =
                channelFlag === 'chat' ? 'chat' : 'daemon'
            const plan = await resolveDenyPlan(vault, channel)
            if (!plan.determined) {
                // Undetermined is itself safe to report in full: it's a REASON the walk failed (an
                // unreadable subtree, a bad .settings), never a path list.
                out({ channel, determined: false, reason: plan.reason }, args)
                return
            }
            const isOwner = !cliIsAgentHand()
            // the folder of run records is denied beside the notes, and is not one of them
            const entries = plan.entries.filter(e => e.kind !== 'runs')
            out(
                isOwner
                    ? {
                          channel,
                          determined: true,
                          count: entries.length,
                          entries: entries.map(e => e.rel),
                      }
                    : { channel, determined: true, count: entries.length },
                args,
            )
        },
    },
    'settings status-bar': {
        summary:
            'Preview the bottom status bar: the evaluated segments of `statusBar:` as JSON. Runs only shell commands the owner already approved; never approves one',
        run: async args => {
            const vault = requireVault(args)
            const settings = await readSettings(vault)
            const items = normalizeStatusBar(settings?.data.statusBar)
            const denied = await agentDenyEntries(vault)
            const channel = agentChannel()
            const isShut = channel ? await folderRestricted(vault, channel) : () => false
            // a shell command runs outside the sandbox, and what it prints cannot be checked for a hidden note
            const isWithheld = hidesAnything(denied.filter(e => e.kind !== 'runs'))
            const segments = await evaluateStatusBar(items, {
                root: vault,
                aiDeny: () => aiDenyEntries(vault),
                hidden: hiddenBy(denied),
                countFiles: async () => countTree(filterTree(await listTree(vault), denied, isShut)),
                run: isWithheld ? async () => ({ output: 'withheld' }) : createStatusRunner({ vault }),
                isTrusted: command => isCommandTrusted(vault, command),
            })
            out({ segments }, args)
        },
    },
    'folder-icon': {
        summary: "Set (or --clear) a folder's icon in settings.yaml",
        usage: '<folder> <icon> [--clear]',
        run: async args => {
            const vault = requireVault(args)
            const [folder, icon] = positionals(args)
            const clear = bool(args, 'clear')
            if (!folder) fail('usage: folder-icon <folder> <icon> [--clear]')
            if (!clear && !icon)
                fail('usage: folder-icon <folder> <icon> [--clear]')
            const next = clear ? null : icon!
            if (!(await writtenByApp(vault, { folderIcon: { folder, icon: next } }))) await setFolderIcon(vault, folder, next)
            out({ ok: true }, args)
        },
    },
    'folder-visibility': {
        summary:
            "Set (or --clear) a folder's AI visibility (chat-only|hidden) in settings.yaml",
        usage: '<folder> <chat-only|hidden> [--clear]',
        run: async args => {
            const vault = requireVault(args)
            const [folder, visibility] = positionals(args)
            const clear = bool(args, 'clear')
            if (!folder)
                fail(
                    'usage: folder-visibility <folder> <chat-only|hidden> [--clear]',
                )
            if (
                !clear &&
                visibility !== 'chat-only' &&
                visibility !== 'hidden'
            ) {
                fail(
                    'usage: folder-visibility <folder> <chat-only|hidden> [--clear]',
                )
            }
            const level = clear ? null : (visibility as 'chat-only' | 'hidden')
            if (!(await writtenByApp(vault, { folderVisibility: { folder, level } })))
                await setFolderVisibility(vault, folder, level)
            out({ ok: true }, args)
        },
    },
}
