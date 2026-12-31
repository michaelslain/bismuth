// core/src/mods/modConsent.ts: which of a vault's mods the person has agreed to, by switching a mod on themselves: the
// permissions it asked for and the files it was made of. A mod that reads notes is given those hidden from agents only
// with all it asks agreed to and its files as they were (modGate.ts). The record is in the machine folder,
// where an agent cannot write: one file for each vault, changed by one process at a time.
import { createHash } from 'node:crypto'
import { mkdirSync, readdirSync, realpathSync, statSync } from 'node:fs'
import { join, posix, relative, resolve } from 'node:path'
import { readPlainBytesSync, readPlainSync } from '@bismuth/memory'
import { parse } from 'yaml'
import { writeFileAtomicSync } from '../atomicWrite'
import { bismuthHome, vaultCacheKey } from '../bismuthHome'
import { withFileLock } from '../fileLock'
import { toPosix } from '../posixPath'
import { isWithin } from '../visibility'
import { normalizeVaultRel } from '../writeGate'
import { MANIFEST_FILE, MOD_DIR, MOD_ID_RE } from './types'

/** `paths`, which were changed in the vault, as files of the mods that are links to the folders they are in. */
export function asModFiles(vault: string, paths: readonly string[]): string[] {
    if (paths.length === 0) return []
    try {
        const top = realpathSync(vault)
        const at = join(vault, MOD_DIR)
        const isElsewhere = realpathSync(at) !== join(top, MOD_DIR)
        const linked = readdirSync(at, { withFileTypes: true }).filter(d => MOD_ID_RE.test(d.name) && (isElsewhere || d.isSymbolicLink()))
        const real = linked.length > 0 ? paths.map(p => join(top, p)) : []
        return linked.flatMap(({ name }) => {
            try {
                const dir = realpathSync(join(at, name))
                return real.filter(p => p === dir || isWithin(p, dir)).map(p => posix.join(MOD_DIR, name, toPosix(relative(dir, p))))
            } catch {
                return []
            }
        })
    } catch {
        return []
    }
}

/** What the person agreed to of one mod: its permissions, and a hash of the text of each of its files by path. */
export type Agreed = { permissions: string[]; files: Record<string, string> }
/** By mod id. */
export type AgreedMods = Record<string, Agreed>

/** Where the hashes are in the record, beside `<mod id>: [permissions]`: no mod has such an id. */
const FILES = '$files'

export const modConsentDir = (): string => bismuthHome('mods-agreed')

function fileOf(vault: string): string {
    let real = resolve(vault)
    try {
        real = realpathSync(real)
    } catch {
        /* a vault that is not there has no mods */
    }
    return join(modConsentDir(), `${vaultCacheKey(real)}.json`)
}

const isRecord = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)

/** The ids that the value of `mods` switches on or, for `is` false, off. */
const switched = (mods: unknown, is = true): string[] =>
    isRecord(mods) ? Object.entries(mods).filter(([id, on]) => on === is && MOD_ID_RE.test(id)).map(([id]) => id) : []

/** The ids that the settings `text` switches on and off, or undefined for text that is no YAML. */
function modsIn(text: string): { on: string[]; off: string[] } | undefined {
    try {
        const mods: unknown = (parse(text) as { mods?: unknown } | null)?.mods
        return { on: switched(mods), off: switched(mods, false) }
    } catch {
        return undefined
    }
}

/** The ids that the settings `text` switches on. */
export const modsOn = (text: string): string[] => modsIn(text)?.on ?? []

/** What the mod's manifest asks; nothing where there is no manifest that says. */
function permissionsAt(vault: string, id: string): string[] {
    try {
        const asked: unknown = JSON.parse(readPlainSync(join(vault, MOD_DIR, id, MANIFEST_FILE))).permissions
        return Array.isArray(asked) ? asked.filter(p => typeof p === 'string') : []
    } catch {
        return []
    }
}

/** The path of a file in a mod's folder as the record spells it. */
const nameOf = (rel: string): string => posix.normalize(rel).normalize('NFC')

/** A byte order mark is no part of the text a mod gets. */
const print = (text: string): string => createHash('sha256').update(text.replace(/^\uFEFF/, '')).digest('hex')

/** The text of a file as `readModFile` gives it: UTF-16 by its mark, else UTF-8. */
function textAt(path: string): string {
    const bytes = readPlainBytesSync(path)
    return bytes[0] === 0xff && bytes[1] === 0xfe ? new TextDecoder('utf-16le').decode(bytes) : bytes.toString('utf8')
}

/** Stands for what holds no text to agree to: a link to a folder elsewhere, or what cannot be read. */
const NO_TEXT = 'no text'

/** The files of the mod `id` as they are now, all but its git history. A link to a folder of the mod is followed. */
export function modFiles(vault: string, id: string): Record<string, string> {
    const found: [string, string][] = []
    const top = join(vault, MOD_DIR, id)
    /** `above`: the real places of the folder and of those it is in, so that a link to one of them ends there. */
    const look = (folder: string, under: string, above: string[]): void => {
        let entries: string[]
        let real: string
        try {
            real = realpathSync(folder)
            if (above.includes(real) || (above.length > 0 && !isWithin(real, above[0]!))) return void found.push([nameOf(under), NO_TEXT])
            entries = readdirSync(folder)
        } catch {
            return void found.push([nameOf(under || '.'), NO_TEXT])
        }
        for (const name of entries) {
            if (name === '.git') continue
            const at = join(folder, name)
            try {
                if (statSync(at).isDirectory()) look(at, `${under}${name}/`, [...above, real])
                else found.push([nameOf(under + name), print(textAt(at))])
            } catch {
                found.push([nameOf(under + name), NO_TEXT])
            }
        }
    }
    look(top, '', [])
    return Object.fromEntries(found)
}

const agreeTo = (vault: string, id: string): Agreed => ({ permissions: permissionsAt(vault, id), files: modFiles(vault, id) })

/** What a Mac writes in a folder by itself. */
const isLitter = (rel: string): boolean => /^(\.DS_Store|\._.*)$/.test(posix.basename(rel))

const counted = (files: Record<string, string>): string[] => Object.keys(files).filter(rel => !isLitter(rel))

const hashOf = ({ permissions, files }: Agreed): string =>
    print(JSON.stringify([[...permissions].sort(), counted(files).sort().map(rel => [rel, files[rel]])]))

/** What a yes to the mod `id` would agree to now, as one hash: the same for as long as the mod is as it was shown. */
export const madeOf = (vault: string, id: string): string => hashOf(agreeTo(vault, id))

/** Whether the mod is made of the files that were agreed to, and of no other. */
export function hasAgreedFiles(vault: string, id: string, { files }: Agreed): boolean {
    const now = modFiles(vault, id)
    const names = counted(now)
    return names.length === counted(files).length && names.every(rel => Object.hasOwn(files, rel) && files[rel] === now[rel])
}

/** Whether `text`, read as the file `rel` of the mod, is what was agreed to. */
export const isAgreedText = ({ files }: Agreed, rel: string, text: string): boolean =>
    Object.hasOwn(files, nameOf(rel)) && files[nameOf(rel)] === print(text)

const isTexts = (v: unknown): v is Record<string, string> => isRecord(v) && Object.values(v).every(t => typeof t === 'string')

/** The record as it is kept: null when there is none yet, undefined when it cannot be read. A mod agreed to by a Bismuth
 *  that kept no hashes has no `files`. */
function kept(vault: string): Record<string, { permissions: string[]; files?: Record<string, string> }> | null | undefined {
    let doc: unknown
    try {
        doc = JSON.parse(readPlainSync(fileOf(vault)))
    } catch (e) {
        if (e instanceof SyntaxError) return {}
        return (e as NodeJS.ErrnoException).code === 'ENOENT' ? null : undefined
    }
    if (!isRecord(doc)) return {}
    const files = isRecord(doc[FILES]) ? doc[FILES] : {}
    return Object.fromEntries(
        Object.entries(doc)
            .filter((e): e is [string, unknown[]] => MOD_ID_RE.test(e[0]) && Array.isArray(e[1]))
            .map(([id, asked]) => {
                const of = Object.hasOwn(files, id) ? files[id] : undefined
                return [id, { permissions: asked.filter((p): p is string => typeof p === 'string'), ...(isTexts(of) && { files: of }) }]
            }),
    )
}

type Kept = NonNullable<ReturnType<typeof kept>>

const isWhole = (record: Kept): record is AgreedMods => Object.values(record).every(a => a.files !== undefined)

/** `record` with what it does not say yet, which is as it is now: of a vault first looked at, the mods that are on. */
function completed(vault: string, record: Kept | null): AgreedMods {
    if (record) return Object.fromEntries(Object.entries(record).map(([id, a]) => [id, { permissions: a.permissions, files: a.files ?? modFiles(vault, id) }]))
    let settings = ''
    try {
        settings = readPlainSync(join(vault, '.settings'))
    } catch {
        /* no settings, so no mod is on */
    }
    return Object.fromEntries(modsOn(settings).map(id => [id, agreeTo(vault, id)]))
}

function write(vault: string, agreed: AgreedMods): void {
    const all = Object.entries(agreed)
    const doc = { ...Object.fromEntries(all.map(([id, a]) => [id, a.permissions])), [FILES]: Object.fromEntries(all.map(([id, a]) => [id, a.files])) }
    mkdirSync(modConsentDir(), { recursive: true, mode: 0o700 })
    writeFileAtomicSync(fileOf(vault), `${JSON.stringify(doc)}\n`, { mode: 0o600 })
}

/** Has `work` change the record, as the only one that does, in any process. Never throws: what is not recorded is not
 *  agreed to, and one that cannot be read now still holds what was. */
function change(vault: string, work: (agreed: AgreedMods) => void): void {
    try {
        withFileLock(fileOf(vault), 'another process holds the record', () => {
            const record = kept(vault)
            if (record === undefined) throw new Error('the record cannot be read')
            const agreed = completed(vault, record)
            const was = record && isWhole(record) ? JSON.stringify(agreed) : undefined
            work(agreed)
            if (JSON.stringify(agreed) !== was) write(vault, agreed)
        })
    } catch (e) {
        console.error(`[mods] what you agreed to could not be recorded on this computer: ${e instanceof Error ? e.message : String(e)}`)
    }
}

/** The record of `vault`, or undefined when it cannot be read. The first look makes it: the mods that are on then count
 *  as agreed to, as they are then. */
export function agreedMods(vault: string): AgreedMods | undefined {
    const record = kept(vault)
    if (record === undefined || (record && isWhole(record))) return record
    change(vault, () => {})
    const made = kept(vault)
    return made && isWhole(made) ? made : completed(vault, record)
}

/** By vault, what was agreed to of the mods that a save of the settings left out without switching them off, null for
 *  nothing: a line that is cut, or half typed, and is there again in a later save says nothing new. */
const leftOut = new Map<string, Map<string, Agreed | null>>()

/** The person switched `id` on: they agree to what it asks and what it is made of now. With `made`, the {@link madeOf} of
 *  the mod as they saw it, one that changed since is on with none of its files agreed to. */
export function agreeToMod(vault: string, id: string, made?: string): void {
    if (!MOD_ID_RE.test(id)) return
    leftOut.get(vault)?.delete(id)
    change(vault, agreed => {
        const now = agreeTo(vault, id)
        if (made === undefined) return void (agreed[id] = now)
        // no more than `made` tells of
        const seen = made === hashOf(now) ? counted(now.files) : []
        agreed[id] = { ...now, files: Object.fromEntries(seen.map(rel => [rel, now.files[rel]!])) }
    })
}

/** The person switched `id` off: it takes them to have it run again. */
export function withdrawMod(vault: string, id: string): void {
    if (!MOD_ID_RE.test(id)) return
    leftOut.get(vault)?.delete(id)
    change(vault, agreed => void delete agreed[id])
}

/** The person set the setting at `path` to `value`, or took it out (undefined). */
export function noteModSet(vault: string, path: readonly string[], value: unknown, made?: string): void {
    const [section, id, ...deeper] = path
    if (section !== 'mods' || deeper.length > 0) return
    if (id !== undefined) return value === true ? agreeToMod(vault, id, made) : withdrawMod(vault, id)
    // the whole section names each mod: one agreed to already stays agreed to as it was
    const on = switched(value)
    leftOut.delete(vault)
    change(vault, agreed => {
        for (const had of Object.keys(agreed)) if (!on.includes(had)) delete agreed[had]
        for (const now of on) agreed[now] ??= agreeTo(vault, now)
    })
}

/** By vault, the mods that were on before the saves of half a line, which say nothing of any mod. */
const onBefore = new Map<string, string[]>()

/** The person saved `saved` as the settings, over `before`: they agree to each mod that the save switches on, and no more
 *  to one that it switches off. A save that does not say what it was over switches none on. */
export function agreeToModsSaved(vault: string, before: string | undefined, saved: string): void {
    const was = before === undefined ? undefined : (modsIn(before)?.on ?? onBefore.get(vault))
    const now = modsIn(saved)
    onBefore.delete(vault)
    if (!now) {
        if (was) onBefore.set(vault, was)
        return
    }
    const out = leftOut.get(vault) ?? new Map<string, Agreed | null>()
    leftOut.set(vault, out)
    for (const id of now.off) out.delete(id)
    const added = was ? now.on.filter(id => !was.includes(id)) : []
    const gone = (id: string) => !now.on.includes(id)
    if (added.length === 0 && now.off.length === 0 && was && !was.some(gone)) return
    change(vault, agreed => {
        for (const id of new Set([...(was ?? []), ...Object.keys(agreed)].filter(gone))) {
            if (now.off.includes(id)) out.delete(id)
            else if (Object.hasOwn(agreed, id)) out.set(id, agreed[id]!)
            else if (!out.has(id)) out.set(id, null)
            delete agreed[id]
        }
        for (const id of added) {
            const had = out.get(id)
            // a yes that another process recorded since stands
            if (had) agreed[id] ??= had
            else if (had === undefined) agreed[id] = agreeTo(vault, id)
            out.delete(id)
        }
    })
}

/** The person saved `saved` over `before` as the file `path` of the vault. One of a mod they agreed to stays agreed to,
 *  where `before` is what they agreed to: a save over the change of another keeps that change. A file they make is
 *  agreed to as well. */
export function agreeToModFileSaved(vault: string, path: string, before: string | undefined, saved: string): void {
    const [folder, id, ...rest] = normalizeVaultRel(path).split('/')
    if (before === undefined || folder !== MOD_DIR || !id || rest.length === 0) return
    const rel = nameOf(rest.join('/'))
    change(vault, agreed => {
        if (!Object.hasOwn(agreed, id)) return
        const { files } = agreed[id]!
        if (isAgreedText(agreed[id]!, rel, before) || (before === '' && !Object.hasOwn(files, rel))) files[rel] = print(saved)
    })
}
