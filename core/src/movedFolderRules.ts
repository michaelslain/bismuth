// core/src/movedFolderRules.ts
// A folder's AI visibility rule, its icon and its property set are entries of `.settings` keyed by the
// folder's path (`folderVisibility`, `folderIcons`, `folderSchemas`), so a folder that moves takes them along: its own entries and
// those of every folder under it.
//
// The order keeps a hidden folder hidden at every moment. The entries are written under the new path
// before the folder moves and taken off the old path after it has, so a crash in between leaves a rule
// too many, never one too few. A rule that cannot be written stops the move.
import { lstatSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'
import { parse, Pair, YAMLMap, isAlias, isCollection, isMap, isNode, isScalar, parseDocument, type Document, type Node } from 'yaml'
import { lostSettingsLink, readVaultSettingsDoc, SETTINGS_SHAPES, readPlainSync, readPlain } from '@bismuth/memory'
import { areApart, foldCase, joiningFold, meet, nameFoldFor, type NameFold } from './diskNames'
import { AppError } from './error'
import { readNote, resolveInVault, writeNote } from './files'
import { movedThemePaths } from './fileThemes'
import { normalizeFolderKey, readFolderVisibilityFrom } from './folderVisibility'
import { holdNote } from './noteWriteLock'
import { vaultRealRel } from './readDenied'
import { schemaNames } from './schema/namedSchemas'
import { initializeSettings, SETTINGS_FILE } from './settings'
import { readFileThemesFrom } from './settingsSerialize'
import { normalizeVaultRel } from './writeGate'
import { isVisibleToChannel, resolveFolderVisibility, type Visibility, type VisibilityChannel } from './visibility'

const FOLDER_MAPS = ['folderVisibility', 'folderIcons', 'folderSchemas'] as const
type FolderMap = (typeof FOLDER_MAPS)[number]
type Settings = Record<string, unknown>

const STRICTNESS: Record<string, number> = { all: 0, 'chat-only': 1, hidden: 2 }
const strictness = (v: unknown): number => STRICTNESS[String(v)] ?? 0

/** Where the entry `key` belongs once `from` has moved to `to`, or null when it names neither `from` nor
 *  a folder under it. Names match the way the disk matches them (`fold`). */
export function movedFolderKey(key: string, from: string, to: string, fold: NameFold): string | null {
    const segs = normalizeFolderKey(key).split('/')
    const head = normalizeFolderKey(from).split('/')
    if (segs.length < head.length || head.some((s, i) => fold(s) !== fold(segs[i]))) return null
    return [normalizeFolderKey(to), ...segs.slice(head.length)].join('/')
}

/** Entry values are words, or a list of them (a folder's property sets). */
const sameValue = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b)

const parentOf = (path: string): string => (path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : '')

const entriesOf = (map: unknown): [string, unknown][] =>
    map && typeof map === 'object' && !Array.isArray(map) ? Object.entries(map) : []

/** A folder that moves: the spellings its entries may be written in, and its new path. `apart` tells a path
 *  and a key that lead to two folders of the disk though the fold holds them for one (`Maße` and `Masse` on some). */
export type FolderMove = { from: string[]; to: string; apart?: (path: string, key: string) => boolean }

/** `from` and `to` as the disk has them, links along the way followed. The spelling given stays beside
 *  the disk's own, so an entry written either way is found. */
export function folderMove(vault: string, from: string, to: string): FolderMove {
    const itself = (rel: string): string => {
        const parent = vaultRealRel(vault, dirname(rel))
        return parent === null ? rel : join(parent, basename(rel)).replace(/\\/g, '/')
    }
    const isLink = lstatSync(resolveInVault(vault, from), { throwIfNoEntry: false })?.isSymbolicLink()
    const real = isLink ? itself(from) : (vaultRealRel(vault, from) ?? from)
    return { from: [...new Set([from, real])], to: itself(to) }
}

/** What moves in one map: the entries to write under the new path, those already there to change (as
 *  the entry `source` is written, when it takes that one's place), and the old keys to take off. */
type Plan = {
    add: { key: string; value: unknown; source: string }[]
    raise: { key: string; value: unknown; source?: string }[]
    drop: { key: string; value: unknown }[]
}

const changes = (plan: Plan): boolean => plan.drop.length > 0 || plan.raise.length > 0

function planMap(name: FolderMap, all: [string, unknown][], move: FolderMove, fold: NameFold): Plan {
    const { from, to, apart = () => false } = move
    /** Whether the key names another folder than each one of the move that it is spelled like. */
    const isOther = (key: string): boolean => {
        const path = normalizeFolderKey(pathOf(key))
        const near = [...from, to].filter(p => meet(p, path))
        return near.length > 0 && near.every(p => apart(p, path))
    }
    const one = joiningFold(fold)
    const plan: Plan = { add: [], raise: [], drop: [] }
    const kept: [string, unknown][] = []
    /** Entries of the moving folder already spelled as they will be: a rename that only changes case. */
    const inPlace: [string, unknown][] = []
    const isRule = name === 'folderVisibility'
    // a property set also reads a path that starts with `./` or `/` (schema/namedSchemas.ts)
    const pathOf = (key: string): string => (name === 'folderSchemas' ? key.replace(/^(\.?\/)+/, '') : key)
    const entries = all.filter(([key]) => !isOther(key))
    const rules = isRule ? readFolderVisibilityFrom({ folderVisibility: Object.fromEntries(entries) }) : {}
    const level = (path: string): Visibility =>
        path ? resolveFolderVisibility(path, Object.fromEntries(Object.entries(rules).filter(([k]) => !apart(path, k))), fold) : 'all'
    // A folder moved under a stricter one takes that level, as one without a rule does.
    const landing = level(parentOf(to))
    const floor = strictness(landing) > strictness(level(parentOf(from[from.length - 1]))) ? landing : 'all'

    /** What two entries for one folder say together. */
    const joined = (a: unknown, b: unknown): unknown => {
        if (isRule) return strictness(b) > strictness(a) ? b : a
        return name === 'folderSchemas' ? [...new Set([...schemaNames(a), ...schemaNames(b)])] : b
    }

    for (const [key, value] of entries) {
        const target = from.map(f => movedFolderKey(pathOf(key), f, to, fold)).find(k => k !== null)
        if (target === undefined) kept.push([key, value])
        if (target === key) inPlace.push([key, value])
        if (target === undefined || target === key) continue
        plan.drop.push({ key, value })
        const lifted = isRule && strictness(value) > 0 && strictness(value) < strictness(floor) ? floor : value
        // two spellings of one folder become one entry: the stricter rule, or every property set
        const same = plan.add.find(a => one(a.key) === one(target))
        if (!same) plan.add.push({ key: target, value: lifted, source: key })
        else same.value = joined(same.value, lifted)
    }
    // Nothing is at the new path yet, so an entry there is left over from a folder that is gone. It never
    // loosens what moves in: it takes the level the folder there has without it, from a rule that moves in
    // or from the folder it lands in. A folder coming back from the trash finds its own rule there, which
    // stays as it is.
    const inherited = move.from.some(f => f.startsWith('.trash/')) ? 'all' : landing
    const arriving = isRule
        ? readFolderVisibilityFrom({ folderVisibility: Object.fromEntries(plan.add.map(a => [a.key, a.value])) })
        : {}
    const nearestArriving = (at: string): Visibility | null => {
        const v = resolveFolderVisibility(at, arriving, fold)
        return v === 'all' ? null : v
    }
    const arrival = (at: string) => plan.add.find(a => one(a.key) === one(at))
    for (const [key, value] of kept) {
        const at = movedFolderKey(pathOf(key), to, to, fold)
        if (at === null) continue
        const want = isRule
            ? (nearestArriving(at) ?? inherited)
            : arrival(at)?.value
        if (isRule ? strictness(want) > strictness(value) : want !== undefined && !sameValue(want, value))
            plan.raise.push({ key, value: want, source: isRule ? undefined : arrival(at)?.source })
    }
    for (const [key, value] of inPlace) {
        const twin = arrival(normalizeFolderKey(key))
        const both = twin && name !== 'folderIcons' ? joined(value, twin.value) : value
        if (twin && !sameValue(both, value)) plan.raise.push({ key, value: both })
    }
    plan.add = plan.add.filter(a => ![...kept, ...inPlace].some(([k]) => one(normalizeFolderKey(pathOf(k))) === one(a.key)))
    return plan
}

/** The move, with the disk's answer on two names that are spelled almost alike. It is asked once for each pair:
 *  when the folder has moved, the answer from before still holds. */
function diskMove(vault: string, from: string, to: string): FolderMove {
    const move = folderMove(vault, from, to)
    if (nameFoldFor(vault) !== foldCase) return move
    const known = new Map<string, boolean>()
    const apart = (path: string, key: string): boolean => {
        const pair = JSON.stringify([path, key])
        let two = known.get(pair)
        if (two === undefined) known.set(pair, (two = areApart(vault, path, key)))
        return two
    }
    return { ...move, apart }
}

/** Whether moving `from` to `to` writes the vault's settings. */
export function moveWritesSettings(vault: string, from: string, to: string): boolean {
    return themeEntryFollows(vault, from) || inSettings(vault, config => hasFolderRules(config, diskMove(vault, from, to), nameFoldFor(vault)))
}

/** Whether a move or delete of `path` takes an entry of `fileThemes` along (carryFileThemes). */
export const themeEntryFollows = (vault: string, path: string): boolean =>
    inSettings(vault, config => movedThemePaths(readFileThemesFrom(config), normalizeVaultRel(path), '').length > 0)

function inSettings(vault: string, holds: (config: Settings) => boolean): boolean {
    try {
        const config = parse(readPlainSync(join(vault, SETTINGS_FILE)))
        return !!config && typeof config === 'object' && holds(config)
    } catch {
        return false // no settings, none that parse, or a path the move itself refuses
    }
}

/** Whether moving the folder changes an entry of `config` (parsed settings). */
export function hasFolderRules(config: Settings, move: FolderMove, fold: NameFold): boolean {
    return FOLDER_MAPS.some(name => changes(planMap(name, entriesOf(config[name]), move, fold)))
}

/** Whether the folder `from`, or one under it, holds a rule that hides it from `channel`: a move would
 *  take the rule off its path. */
export function holdsRuleFor(config: Settings, move: FolderMove, fold: NameFold, channel: VisibilityChannel): boolean {
    return Object.entries(readFolderVisibilityFrom(config)).some(
        ([k, v]) => !isVisibleToChannel(v, channel) && move.from.some(f => movedFolderKey(k, f, f, fold) !== null),
    )
}

/** `config` with the entries of the moved folder, and of the folders under it, on their new path. */
export function withMovedFolderRules<T extends Settings>(config: T, move: FolderMove, fold: NameFold): T {
    const out: Settings = { ...config }
    for (const name of FOLDER_MAPS) {
        const entries = entriesOf(config[name])
        const plan = planMap(name, entries, move, fold)
        if (!changes(plan)) continue
        const map = new Map(entries)
        for (const { key } of plan.drop) map.delete(key)
        for (const { key, value } of [...plan.raise, ...plan.add]) map.set(key, value)
        out[name] = Object.fromEntries(map)
    }
    return out as T
}

const keyText = (item: Pair): string => String(isScalar(item.key) ? item.key.value : item.key)
const valueOf = (doc: Document, item: Pair): unknown => (isNode(item.value) ? item.value.toJS(doc) : item.value)

const copyOf = (node: unknown): unknown => (isNode(node) ? node.clone() : node)

function keepComments(was: Node, now: Node): void {
    now.commentBefore = was.commentBefore
    now.comment = was.comment
}

/** `value` as a node written the way `item` is: its comments, and a list in the same form. */
function written(doc: Document, value: unknown, item: Pair): Node {
    const was = item.value
    const now = doc.createNode(value) as Node
    if (!isNode(was)) return now
    if (isCollection(was) && isCollection(now)) now.flow = was.flow
    keepComments(was, now)
    return now
}

/** The map `name` of the settings, for editing: a YAML alias, for the map or for a value in it, is
 *  replaced by what it stands for, so taking an entry off never breaks another one. */
function editableMap(doc: Document, name: FolderMap): YAMLMap | null {
    const node = doc.get(name, true)
    if (isAlias(node)) doc.set(name, doc.createNode(node.toJS(doc)))
    const map = doc.get(name, true)
    if (!isMap(map)) return null
    for (const item of map.items as Pair[]) if (isAlias(item.value)) item.value = doc.createNode(item.value.toJS(doc))
    return map as YAMLMap
}

/** Edit `.settings` in place under its hold. */
function editSettings(vault: string, edit: (doc: Document) => void): Promise<void> {
    return holdNote(vault, SETTINGS_FILE, async () => {
        await initializeSettings(vault)
        const doc = parseDocument(await readNote(vault, SETTINGS_FILE)) as Document
        if (doc.errors.length) throw new Error(`${SETTINGS_FILE} is not valid YAML`)
        edit(doc)
        const text = doc.toString({ flowCollectionPadding: false })
        // two entries spelled the same would leave settings nothing can read
        if (parseDocument(text).errors.length) throw new Error('the entries could not be written')
        await writeNote(vault, SETTINGS_FILE, text)
    })
}

/** The parsed settings, or null when there are none, or none that name a folder rule. Settings that
 *  cannot be read while they do name one, or may, as a link that leads to none, throw: what the folder's rule is
 *  cannot be told. */
async function readSettingsToCarry(vault: string): Promise<Settings | null> {
    try {
        const doc = await readVaultSettingsDoc(vault, { strict: true })
        if (doc === null || doc === undefined) return null
        if (typeof doc !== 'object' || Array.isArray(doc)) throw new Error(`${SETTINGS_FILE} holds a list or a single value`)
        return doc as Settings
    } catch (e) {
        if (lostSettingsLink(vault)) throw notCarried(e)
        for (const shape of SETTINGS_SHAPES) {
            const text = await readPlain(join(vault, shape)).catch(err =>
                ['ENOENT', 'ENOTDIR', 'EISDIR'].includes(err?.code) ? '' : null,
            )
            if (text === null || text.includes('folderVisibility')) throw notCarried(e)
        }
        return null
    }
}

const notCarried = (e: unknown): AppError =>
    new AppError(
        'RULE_NOT_MOVED',
        `The folder was not moved: its AI visibility rule in ${SETTINGS_FILE} could not move with it ` +
            `(${e instanceof Error ? e.message : String(e)})`,
        409,
    )

export type CarriedFolderRules = {
    /** The settings in memory, changed as the file was. */
    apply: <T extends Settings>(config: T) => T
    /** The folder has moved: take the entries off its old path. */
    done: () => Promise<void>
    /** The folder did not move: take back what was written under the new path. */
    undo: () => Promise<void>
}

/** Write the entries of the folder `from`, and of every folder under it, under `to`. Null when there is
 *  nothing to carry. Throws when a visibility rule cannot be written: the folder must not move then. An
 *  icon or a property set that cannot be written (an agent's sandbox closes the settings) stays behind. */
export async function carryFolderRules(vault: string, from: string, to: string): Promise<CarriedFolderRules | null> {
    const fold = nameFoldFor(vault)
    const move = diskMove(vault, from, to)
    const inside = move.from.some(f => movedFolderKey(move.to, f, f, fold) !== null && fold(f) !== fold(move.to) && !areApart(vault, f, move.to))
    if (inside) throw new AppError('EINVAL', 'cannot move an entry into itself', 400)
    const settings = await readSettingsToCarry(vault)
    if (!settings || !hasFolderRules(settings, move, fold)) return null

    const plans = new Map<FolderMap, Plan>()
    /** Each entry as it was written before. */
    const before = new Map<FolderMap, Map<string, unknown>>()
    try {
        await editSettings(vault, doc => {
            for (const name of FOLDER_MAPS) {
                const map = editableMap(doc, name)
                const expected = changes(planMap(name, entriesOf(settings[name]), move, fold))
                if (!map && expected) throw new Error('another settings file holds it')
                if (!map) continue
                const items = [...map.items] as Pair[]
                const entries = items.map((it): [string, unknown] => [keyText(it), valueOf(doc, it)])
                const plan = planMap(name, entries, move, fold)
                if (expected && !changes(plan)) throw new Error('another settings file holds it')
                plans.set(name, plan)
                before.set(name, new Map(items.map(it => [keyText(it), copyOf(it.value)])))
                for (const { key, value, source } of plan.raise)
                    for (const it of items)
                        if (keyText(it) === key) it.value = written(doc, value, items.find(i => keyText(i) === source) ?? it)
                for (const { key, value, source } of plan.add) {
                    const item = items.find(it => keyText(it) === source)!
                    const pair = doc.createPair(key, value) as Pair
                    pair.value = written(doc, value, item)
                    if (isNode(item.key) && isNode(pair.key)) keepComments(item.key, pair.key)
                    map.items.splice(map.items.indexOf(item) + 1, 0, pair)
                }
            }
        })
    } catch (e) {
        if (changes(planMap('folderVisibility', entriesOf(settings.folderVisibility), move, fold)))
            throw notCarried(e)
        console.error('[move] the folder icon and property set stay on the old path', e)
        return null
    }

    /** Change each map; an entry someone has changed since is left as it is. */
    const settle = (edit: (doc: Document, map: YAMLMap, name: FolderMap, plan: Plan) => void) =>
        editSettings(vault, doc => {
            for (const [name, plan] of plans) {
                const map = editableMap(doc, name)
                if (map) edit(doc, map, name, plan)
            }
        })
    const remove = (doc: Document, map: YAMLMap, gone: { key: string; value: unknown }[]) => {
        map.items = (map.items as Pair[]).filter(
            it => !gone.some(g => g.key === keyText(it) && sameValue(g.value, valueOf(doc, it))),
        )
    }
    return {
        apply: config => withMovedFolderRules(config, move, fold),
        done: () => settle((doc, map, _name, plan) => remove(doc, map, plan.drop)),
        undo: () =>
            settle((doc, map, name, plan) => {
                remove(doc, map, plan.add)
                for (const { key, value } of plan.raise)
                    for (const it of map.items as Pair[])
                        if (keyText(it) === key && sameValue(valueOf(doc, it), value))
                            it.value = copyOf(before.get(name)!.get(key))
            }),
    }
}
