// core/src/mods/modStore.ts: the mods in a vault's `.mods/` folder, their on/off switch (`mods:` in
// `.settings`) and their last fault (`.mods/.faults.json`). FileAccess only: no static Bun or
// node:fs import, so the in-process mobile backend loads it too.
import { parse as parseYaml } from 'yaml'
import { getFileAccess } from '../fileAccess'
import { AppError } from '../error'
import { addsSummary, validateManifest } from './manifest'
import {
    FAULTS_FILE,
    MANIFEST_FILE,
    MOD_DIR,
    MOD_ID_RE,
    type ModFault,
    type ModListEntry,
    type ModManifest,
    type ModProblem,
} from './types'

export type WriteSetting = (path: string[], value: unknown) => Promise<void>

/** Turning on a mod whose manifest has problems: the problems ride along for the response body. */
export class ModInvalidError extends AppError {
    readonly problems: ModProblem[]
    constructor(id: string, problems: ModProblem[]) {
        super('EINVAL', `${id} has problems in mod.json and cannot be turned on`, 400)
        this.name = 'ModInvalidError'
        this.problems = problems
        Object.setPrototypeOf(this, ModInvalidError.prototype)
    }
}

const isObject = (v: unknown): v is Record<string, unknown> =>
    typeof v === 'object' && v !== null && !Array.isArray(v)

const modDir = (id: string) => `${MOD_DIR}/${id}`

/** The `mods:` map of `.settings`, read raw: only `true` counts as on. A missing or corrupt file means none. */
async function readEnabled(vault: string): Promise<Record<string, unknown>> {
    try {
        const text = await (await getFileAccess()).readNote(vault, '.settings')
        const doc = parseYaml(text) as unknown
        const mods = isObject(doc) ? doc.mods : undefined
        return isObject(mods) ? mods : {}
    } catch {
        return {}
    }
}

async function readFaults(vault: string): Promise<Record<string, ModFault>> {
    try {
        const text = await (await getFileAccess()).readNote(vault, FAULTS_FILE)
        const doc = JSON.parse(text) as unknown
        return isObject(doc) ? (doc as Record<string, ModFault>) : {}
    } catch {
        return {}
    }
}

async function writeFaults(
    vault: string,
    faults: Record<string, ModFault>,
): Promise<void> {
    await (await getFileAccess()).writeNote(
        vault,
        FAULTS_FILE,
        JSON.stringify(faults, null, 2) + '\n',
    )
}

const str = (v: unknown) => (typeof v === 'string' ? v : '')

async function readEntry(
    vault: string,
    id: string,
    enabledMap: Record<string, unknown>,
    faults: Record<string, ModFault>,
): Promise<ModListEntry> {
    const fa = await getFileAccess()
    const files = await fa.listDir(vault, modDir(id))
    let raw: unknown = undefined
    let problems: ModProblem[]
    let manifest: ModManifest | null = null
    let valid = false
    if (!files.includes(MANIFEST_FILE)) {
        problems = [{ path: MANIFEST_FILE, message: 'is missing' }]
    } else {
        try {
            raw = JSON.parse(await fa.readNote(vault, `${modDir(id)}/${MANIFEST_FILE}`))
            const r = validateManifest(raw, id, files)
            problems = r.problems
            valid = r.manifest !== null
        } catch {
            raw = undefined
            problems = [{ path: MANIFEST_FILE, message: 'is not valid json' }]
        }
        if (isObject(raw)) manifest = raw as unknown as ModManifest
    }
    const enabled = enabledMap[id] === true
    const lastFault = Object.hasOwn(faults, id) ? faults[id] : null
    const perms = isObject(raw) && Array.isArray(raw.permissions) ? raw.permissions : []
    return {
        id,
        dir: modDir(id),
        name: isObject(raw) ? str(raw.name) || id : id,
        description: isObject(raw) ? str(raw.description) : '',
        version: isObject(raw) ? str(raw.version) : '',
        enabled,
        valid,
        state: !valid ? 'invalid' : lastFault ? 'crashed' : enabled ? 'on' : 'off',
        problems,
        lastFault,
        permissions: valid ? (perms as ModListEntry['permissions']) : [],
        adds: valid && manifest ? addsSummary(manifest) : [],
        manifest,
    }
}

/** Every mod in `.mods/`, sorted by id. A mod is a non-dot entry that is a non-empty folder. */
export async function listMods(vault: string): Promise<ModListEntry[]> {
    const fa = await getFileAccess()
    const names = (await fa.listDir(vault, MOD_DIR))
        .filter(n => !n.startsWith('.'))
        .sort()
    if (!names.length) return []
    const [enabledMap, faults] = await Promise.all([readEnabled(vault), readFaults(vault)])
    const out: ModListEntry[] = []
    for (const id of names) {
        if (!(await fa.listDir(vault, modDir(id))).length) continue
        out.push(await readEntry(vault, id, enabledMap, faults))
    }
    return out
}

export async function getMod(vault: string, id: string): Promise<ModListEntry | null> {
    if (!id || id.startsWith('.') || id.includes('/') || id.includes('\\')) return null
    const fa = await getFileAccess()
    if (!(await fa.listDir(vault, modDir(id))).length) return null
    return readEntry(vault, id, await readEnabled(vault), await readFaults(vault))
}

async function mustGet(vault: string, id: string): Promise<ModListEntry> {
    const mod = await getMod(vault, id)
    if (!mod) throw new AppError('ENOENT', `no mod ${id}`, 404)
    return mod
}

/** Text of a file inside `.mods/<id>/`. Refuses `..`, absolute paths and anything resolving outside. */
export async function readModFile(vault: string, id: string, rel: string): Promise<string> {
    const bad = () => new AppError('EINVAL', 'path must stay inside the mod folder', 400)
    if (!MOD_ID_RE.test(id)) throw bad()
    if (
        !rel ||
        rel.startsWith('/') ||
        rel.includes('\\') ||
        rel.includes('\0') ||
        rel.split('/').some(s => s === '..' || s === '')
    )
        throw bad()
    const fa = await getFileAccess()
    const root = vault.replace(/\/+$/, '')
    const rawFolder = `${root}/${modDir(id)}`
    const folder = await fa.realPath(rawFolder)
    const target = await fa.realPath(`${rawFolder}/${rel}`)
    // realPath returns its input unchanged for a path that does not exist, so a missing file is
    // compared against the unresolved folder too and falls through to the 404 below.
    const inside = (dir: string) => target.startsWith(dir.replace(/\/+$/, '') + '/')
    if (!inside(folder) && !inside(rawFolder)) throw bad()
    try {
        return await fa.readNote(vault, `${modDir(id)}/${rel}`)
    } catch {
        throw new AppError('ENOENT', `${rel} is not in ${id}`, 404)
    }
}

/** Turns a mod on or off. Refuses an invalid mod (400, problems attached) and an unknown id (404); turning on clears the fault. */
export async function setModEnabled(
    vault: string,
    id: string,
    on: boolean,
    write: WriteSetting,
): Promise<ModListEntry> {
    const mod = await mustGet(vault, id)
    if (on && !mod.valid) throw new ModInvalidError(id, mod.problems)
    await write(['mods', id], on)
    const after = await mustGet(vault, id)
    if (after.enabled !== on)
        throw new AppError('EIO', '.settings could not be edited; fix its YAML first', 500)
    if (on) {
        const faults = await readFaults(vault)
        if (Object.hasOwn(faults, id)) {
            delete faults[id]
            await writeFaults(vault, faults)
        }
    }
    return mustGet(vault, id)
}

/** Records the last fault of a mod; also switches it off in `.settings` when `write` is given. */
export async function recordFault(
    vault: string,
    id: string,
    f: Omit<ModFault, 'at'>,
    write?: WriteSetting,
): Promise<ModListEntry> {
    await mustGet(vault, id)
    const faults = await readFaults(vault)
    faults[id] = { kind: f.kind, message: f.message, during: f.during, at: new Date().toISOString() }
    await writeFaults(vault, faults)
    if (write) await write(['mods', id], false)
    return mustGet(vault, id)
}
