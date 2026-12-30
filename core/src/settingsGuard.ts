// core/src/settingsGuard.ts
// What an agent may change of a vault's settings: everything that keeps hidden what is hidden. Four changes are the person's
// alone: one that loosens `folderVisibility` or `chatVisibility`, turning `agents.fullAuto` on, turning
// `daemon.inheritUserMcp` on in a vault that hides something, and any change at all while they have `agents.lockSettings`
// on. Every agent write of the settings is asked here: the writers in settings.ts, and a
// file tool's write through settingsToolVerdict.
//
// The lock is the mirror image of fullAuto.ts: there an agent must not turn a setting on, here it must not turn one off. So
// the person turning it on is noted on this computer (outsideWriteStore.ts), and from then on only their own hand in
// Bismuth or their own `bismuth settings` lifts it, whatever the file says.
import { readdirSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import {
    lostSettingsLink,
    readChatVisibilityFrom,
    readPlainSync,
    resolveChatVisibility,
    SETTINGS_SHAPES,
    type ChatVisibilityRules,
} from '@bismuth/memory'
import { parse } from 'yaml'
import { nameFoldFor } from './diskNames'
import { readFolderVisibilityFrom } from './folderVisibility'
import { FULL_AUTO_KEY, isFullAutoIn } from './fullAuto'
import { agreedMods, modsOn, readingModRefusal } from './mods/modConsent'
import { MANIFEST_FILE, MOD_DIR } from './mods/types'
import { vaultPlace } from './outsideWrite'
import { hasSettingsLock, setSettingsLock } from './outsideWriteStore'
import { textAfter } from './toolEdit'
import { frontmatterVisibility, MAX_WALK_ENTRIES, resolveFolderVisibility } from './visibility'

export const LOCK_KEY = 'agents.lockSettings'

/** What an agent's writer has looked at already: whether the vault hides from the agent a note a mod could read.
 *  `modsChecked` says it does not, `modsHidden` that it does. */
export type Looked = { modsChecked?: boolean; modsHidden?: boolean }

/** Stands for settings that are there and cannot be read: it is no YAML, and it names both rules, so that nothing of what
 *  they may hold counts as unset. */
const UNREADABLE = '[ folderVisibility chatVisibility'

const RULE_KEYS = ['folderVisibility', 'chatVisibility'] as const
const RANK = { all: 0, 'chat-only': 1, hidden: 2 } as const

/** Null for a file that the readers pass over: not there, or a folder. */
function textOf(vault: string, shape: string): string | null {
    try {
        return readPlainSync(join(vault, shape))
    } catch (e) {
        const code = (e as NodeJS.ErrnoException).code
        return code === 'ENOENT' || code === 'ENOTDIR' || code === 'EISDIR' ? null : UNREADABLE
    }
}

/** `text` parsed: null for one that sets nothing, undefined for one that does not say what it sets (no YAML, a list or a
 *  single value). */
function docOf(text: string): Record<string, unknown> | null | undefined {
    try {
        const doc: unknown = parse(text)
        if (doc === null || doc === undefined) return null
        return typeof doc === 'object' && !Array.isArray(doc) ? (doc as Record<string, unknown>) : undefined
    } catch {
        return undefined
    }
}

/** The text that the readers of the vault's rules go by (`readVaultSettingsDoc`), with `written` standing in for what a
 *  file holds: the first that sets anything. */
function readText(vault: string, written: Record<string, string | null> = {}): string {
    for (const shape of SETTINGS_SHAPES) {
        const text = Object.hasOwn(written, shape) ? written[shape]! : textOf(vault, shape)
        if (text !== null && docOf(text) !== null) return text
    }
    return ''
}

/** What the readers go by now. A link that leads to no settings leaves untold what they hid. */
const currentText = (vault: string, written?: Record<string, string | null>): string =>
    lostSettingsLink(vault) ? UNREADABLE : readText(vault, written)

/** What `text` says of the lock: the value there, `absent` where it has none, undefined where that cannot be told. */
function lockIn(text: string): unknown {
    const doc = docOf(text)
    if (doc === undefined) return undefined
    const agents = doc?.agents
    return agents && typeof agents === 'object' && 'lockSettings' in agents ? agents.lockSettings : 'absent'
}

type Rules = { folders: Record<string, 'chat-only' | 'hidden'>; chats: ChatVisibilityRules }

/** The rules of `doc`, or undefined where one of them is not a rule. */
function rulesIn(doc: Record<string, unknown> | null): Rules | undefined {
    const folders = doc?.folderVisibility ?? {}
    if (typeof folders !== 'object' || Array.isArray(folders) || !Object.values(folders).every(v => typeof v === 'string' && Object.hasOwn(RANK, v)))
        return undefined
    const chats = readChatVisibilityFrom(doc)
    return chats.ok ? { folders: readFolderVisibilityFrom(doc ?? {}), chats: chats.rules } : undefined
}

/** The rules under which `after` shows what `before` hid, whatever the channel. Null where nobody can tell. */
function loosened(vault: string, before: string, after: string): string[] | null {
    if (before === after) return []
    const now = docOf(after)
    if (now === undefined) return null
    let was = docOf(before)
    // text that names no rule hid nothing, however broken it is
    if (was === undefined && !RULE_KEYS.some(k => before.includes(k))) was = null
    if (was === undefined) return null
    const [b, a] = [rulesIn(was), rulesIn(now)]
    // an entry that is no rule already, left as it is, shows nothing new
    if (!b || !a) return RULE_KEYS.every(k => Bun.deepEquals(was?.[k], now?.[k])) ? [] : null
    const fold = nameFoldFor(vault)
    const folders = [...Object.keys(b.folders), ...Object.keys(a.folders)]
    const chats = [...Object.keys(b.chats.sessions), ...Object.keys(a.chats.sessions)]
    const shown = {
        folderVisibility: folders.some(f => RANK[resolveFolderVisibility(f, a.folders, fold)] < RANK[resolveFolderVisibility(f, b.folders, fold)]),
        chatVisibility:
            RANK[a.chats.default] < RANK[b.chats.default] ||
            chats.some(id => RANK[resolveChatVisibility(id, a.chats)] < RANK[resolveChatVisibility(id, b.chats)]),
    }
    return RULE_KEYS.filter(k => shown[k])
}

/** The mod that `after` turns on, `before` does not, and that asks to read notes, or does not say what it asks. A mod that
 *  is on reads every note with no further question. */
function readingModTurnedOn(vault: string, before: string, after: string): string | undefined {
    const was = new Set(modsOn(before))
    return modsOn(after).find(id => {
        if (was.has(id)) return false
        const text = textOf(vault, `${MOD_DIR}/${id}/${MANIFEST_FILE}`)
        if (text === null) return false
        try {
            const asked: unknown = JSON.parse(text).permissions
            return asked !== undefined && !(Array.isArray(asked) && !asked.includes('notes:read'))
        } catch {
            return true
        }
    })
}

const inheritsUserMcp = (text: string): boolean => (docOf(text)?.daemon as { inheritUserMcp?: unknown } | null | undefined)?.inheritUserMcp === true

/** Whether the file at `path` hides itself: the `visibility` of its frontmatter, or of the first line of a base. */
function hidesItself(path: string): boolean {
    const text = readPlainSync(path).replace(/^\uFEFF/, '')
    if (!text.trimStart().startsWith('{')) return (frontmatterVisibility(text) ?? 'all') !== 'all'
    const [first = ''] = text.trimStart().split('\n', 1)
    try {
        return ((JSON.parse(first) as { visibility?: unknown }).visibility ?? 'all') !== 'all'
    } catch {
        return /visibility/i.test(first)
    }
}

/** Whether `vault` hides something from agents: by a rule of the settings `text`, or by a note's own word. Looked for in
 *  the call itself, since the check of a file tool does not wait. What cannot be looked at counts as hidden. */
function hidesSomething(vault: string, text: string): boolean {
    const rules = rulesIn(docOf(text) ?? null)
    if (!rules) return true
    if ([...Object.values(rules.folders), rules.chats.default, ...Object.values(rules.chats.sessions)].some(level => level !== 'all')) return true
    const folders = [vault]
    const seen = new Set<string>()
    let left = MAX_WALK_ENTRIES
    try {
        for (let folder = folders.pop(); folder !== undefined; folder = folders.pop()) {
            const { dev, ino } = statSync(folder, { bigint: true })
            if (seen.has(`${dev}:${ino}`)) continue
            seen.add(`${dev}:${ino}`)
            for (const entry of readdirSync(folder, { withFileTypes: true })) {
                if (entry.name === '.git') continue
                if (--left < 0) return true
                const path = join(folder, entry.name)
                const at = entry.isSymbolicLink() ? statSync(path, { throwIfNoEntry: false }) : entry
                if (at?.isDirectory()) folders.push(path)
                else if (at?.isFile() && /\.(md|base\.jsonl)$/i.test(entry.name) && hidesItself(path)) return true
            }
        }
    } catch {
        return true
    }
    return false
}

/** Never names a folder or a chat: the reason reaches the agent the rule keeps it from. */
function refusal(vault: string, before: string, after: string, { modsChecked = false, modsHidden = false }: Looked = {}): string | undefined {
    // the record of the mods that run is made before the change, so that what it turns on is not in it
    agreedMods(vault)
    const saysLocked = lockIn(before) === true
    if (saysLocked || hasSettingsLock(vault)) {
        const unsaid = saysLocked ? '' : ' The file says the lock is off, but that was not done in Bismuth.'
        return `Refused: the person locked their settings against agents (${LOCK_KEY}).${unsaid} Only they can change a setting or turn the lock off: in Bismuth, or with \`bismuth settings set ${LOCK_KEY} false\` in their own terminal.`
    }
    const shown = loosened(vault, before, after)
    if (shown === null)
        return docOf(after) === undefined
            ? 'Refused: after this change the settings would not read, so nothing could tell what the vault hides from AI. Nothing was changed.'
            : 'Refused: the settings do not read, so nothing can tell what the vault hides from AI (folderVisibility, chatVisibility). Only the person can fix them.'
    if (shown.length)
        return `Refused: this change would show what the vault hides from AI (${shown.join(', ')}). Every other setting can be changed. Only the person can loosen it.`
    if (isFullAutoIn(after) === true && isFullAutoIn(before) !== true)
        return `Refused: only the person can turn ${FULL_AUTO_KEY} on: they do it in Bismuth, in their settings, or run the command themselves.`
    if (inheritsUserMcp(after) && !inheritsUserMcp(before) && hidesSomething(vault, before))
        return 'Refused: only the person can turn daemon.inheritUserMcp on while this vault hides notes: they do it in Bismuth, in their settings, or run the command themselves.'
    const mod = modsChecked ? undefined : readingModTurnedOn(vault, before, after)
    if (mod !== undefined && modsHidden) return readingModRefusal(mod)
    if (mod !== undefined) return `Refused: ${mod} is a mod that asks to read notes. Switch it on with \`bismuth mod enable ${mod}\`, which checks that it reads nothing hidden from you.`
    return undefined
}

/** Why an agent may not write `after` over `before` as the `.settings` of `vault`, or undefined when it may. Null is for no
 *  such file. */
export function settingsChangeRefusal(vault: string, before: string | null, after: string, looked: Looked = {}): string | undefined {
    const [file] = SETTINGS_SHAPES as [string]
    return refusal(vault, currentText(vault, { [file]: before }), readText(vault, { [file]: after }), looked)
}

/** Whether no agent may change a setting of `vault`: the person turned the lock on, or the file says it is on. */
export function settingsLocked(vault: string): boolean {
    return hasSettingsLock(vault) || lockIn(readText(vault)) === true
}

/** Never throws: unnoted, the file's own `true` still locks. */
function note(vault: string, isOn: boolean): void {
    try {
        if (isOn || hasSettingsLock(vault)) setSettingsLock(vault, isOn)
    } catch (e) {
        console.error(`[settings] ${LOCK_KEY} was turned ${isOn ? 'on' : 'off'}, but that could not be noted on this computer: ${e instanceof Error ? e.message : String(e)}`)
    }
}

/** The person set the setting at `path` to `value`, or took it out (undefined). */
export function noteLockSet(vault: string, path: readonly string[], value: unknown): void {
    const at = path.join('.')
    if (at === LOCK_KEY) note(vault, value === true)
    else if (at === 'agents') note(vault, (value as { lockSettings?: unknown } | null | undefined)?.lockSettings === true)
}

/** The person saved `saved` as the whole file of the settings, over `before`. It turns the lock off only where they wrote
 *  the `false` or took the `true` out: a `false` that was there already, or a line gone before, may be an agent's. */
export function noteLockSaved(vault: string, before: string | undefined, saved: string): void {
    const [was, now] = [lockIn(before ?? ''), lockIn(saved)]
    if (now === true) note(vault, true)
    else if ((now === false && was !== false) || (now === 'absent' && was === true)) note(vault, false)
}

export type SettingsToolVerdict = { kind: 'other' } | { kind: 'allow' } | { kind: 'refuse'; reason: string }

const UNTOLD =
    'Refused: what this call would leave in the settings cannot be told. Read the file and give the old text exactly as it is there, ' +
    'once (or with replace_all), or use `bismuth settings set`. Nothing was changed.'

/** The file tools whose outcome can be worked out from their input. */
const FILE_TOOLS: ReadonlySet<string> = new Set(['Write', 'Edit', 'MultiEdit'])

function isSameFile(a: string, b: string): boolean {
    try {
        const [x, y] = [statSync(a, { bigint: true }), statSync(b, { bigint: true })]
        return x.dev === y.dev && x.ino === y.ino
    } catch {
        return false
    }
}

/** Which file of the vault's settings a tool that is given `path` writes, links and the disk's name fold followed. */
function shapeAt(path: string, cwd: string, vault: string): string | undefined {
    const fold = nameFoldFor(vault)
    const places = [path, path.trim()].map(p => vaultPlace(resolve(cwd, p === '~' || p.startsWith('~/') ? join(homedir(), p.slice(1)) : p)))
    return SETTINGS_SHAPES.find(shape => {
        const own = vaultPlace(join(vault, shape))
        return places.some(at => fold(at) === fold(own) || isSameFile(at, own))
    })
}

/** What a call of a file tool in `cwd` means for the settings of `vault`: `other` for a call that does not write them. */
export function settingsToolVerdict(tool: string, input: unknown, cwd: string, vault: string): SettingsToolVerdict {
    const call = (input ?? {}) as Record<string, unknown>
    if (!FILE_TOOLS.has(tool) || typeof call.file_path !== 'string') return { kind: 'other' }
    const shape = shapeAt(call.file_path, cwd || vault, vault)
    if (shape === undefined) return { kind: 'other' }
    const text = textAfter(tool, call, textOf(vault, shape) ?? '')
    const now = currentText(vault)
    // untold, only what holds whatever the file would say is asked, which is the lock
    const reason = refusal(vault, now, text === undefined ? now : readText(vault, { [shape]: text })) ?? (text === undefined ? UNTOLD : undefined)
    return reason === undefined ? { kind: 'allow' } : { kind: 'refuse', reason }
}
