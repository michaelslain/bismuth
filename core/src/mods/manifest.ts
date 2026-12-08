// core/src/mods/manifest.ts: strict validation of a mod's mod.json, and the words describing what
// it adds. Pure: no I/O, no framework imports.
import {
    MOD_HOOKS,
    MOD_ID_RE,
    MOD_PERMISSIONS,
    type ModManifest,
    type ModProblem,
} from './types'

const isObject = (v: unknown): v is Record<string, unknown> =>
    typeof v === 'object' && v !== null && !Array.isArray(v)

const ID_RULE = 'must be lowercase words joined by -'

/** Reports an unknown key of `obj` at `base` (`adds.commands[0]`, or `` for the top level). */
function checkKeys(
    obj: Record<string, unknown>,
    allowed: readonly string[],
    base: string,
    problems: ModProblem[],
): void {
    for (const k of Object.keys(obj))
        if (!allowed.includes(k))
            problems.push({
                path: base ? `${base}.${k}` : k,
                message: 'unknown key',
            })
}

function checkString(
    obj: Record<string, unknown>,
    key: string,
    base: string,
    problems: ModProblem[],
    required: boolean,
): string | null {
    const path = base ? `${base}.${key}` : key
    const v = obj[key]
    if (v === undefined) {
        if (required) problems.push({ path, message: 'is required' })
        return null
    }
    if (typeof v !== 'string' || !v.trim()) {
        problems.push({ path, message: 'must be a non-empty string' })
        return null
    }
    return v
}

/** An entry is a `.js` file directly in the folder's listing and never leaves the folder. */
function checkEntry(
    entry: string,
    files: readonly string[],
    problems: ModProblem[],
): void {
    const leaves =
        entry.startsWith('/') ||
        entry.includes('\\') ||
        entry.split('/').some(s => s === '..')
    if (leaves) {
        problems.push({ path: 'entry', message: 'must stay inside the mod folder' })
        return
    }
    if (!entry.endsWith('.js')) {
        problems.push({ path: 'entry', message: 'must be a .js file' })
        return
    }
    if (!files.includes(entry))
        problems.push({
            path: 'entry',
            message: `${entry} is not in the mod folder`,
        })
}

/** Reads `adds.<key>` as an array of objects, reporting a wrong shape. */
function declList(
    adds: Record<string, unknown>,
    key: string,
    problems: ModProblem[],
): Record<string, unknown>[] {
    const v = adds[key]
    if (v === undefined) return []
    if (!Array.isArray(v)) {
        problems.push({ path: `adds.${key}`, message: 'must be a list' })
        return []
    }
    const out: Record<string, unknown>[] = []
    v.forEach((item, i) => {
        if (isObject(item)) out.push(item)
        else
            problems.push({
                path: `adds.${key}[${i}]`,
                message: 'must be an object',
            })
    })
    return out
}

/**
 * Validates a parsed mod.json against the folder it sits in. Reports every problem, never only the
 * first. `manifest` is null whenever there is a problem.
 * @param raw the parsed JSON
 * @param folderId the mod's folder name, which `id` must equal
 * @param files the names directly inside the mod folder
 */
export function validateManifest(
    raw: unknown,
    folderId: string,
    files: readonly string[],
): { manifest: ModManifest | null; problems: ModProblem[] } {
    const problems: ModProblem[] = []
    if (!isObject(raw))
        return {
            manifest: null,
            problems: [{ path: 'mod.json', message: 'must be a json object' }],
        }
    checkKeys(
        raw,
        ['id', 'name', 'description', 'version', 'entry', 'permissions', 'adds'],
        '',
        problems,
    )
    const id = checkString(raw, 'id', '', problems, true)
    if (id !== null) {
        if (!MOD_ID_RE.test(id)) problems.push({ path: 'id', message: ID_RULE })
        else if (id !== folderId)
            problems.push({
                path: 'id',
                message: `must match the folder name ${folderId}`,
            })
    }
    checkString(raw, 'name', '', problems, true)
    checkString(raw, 'description', '', problems, true)
    checkString(raw, 'version', '', problems, true)
    const entry = checkString(raw, 'entry', '', problems, true)
    if (entry !== null) checkEntry(entry, files, problems)

    // permissions
    if (raw.permissions === undefined)
        problems.push({ path: 'permissions', message: 'is required' })
    else if (!Array.isArray(raw.permissions))
        problems.push({ path: 'permissions', message: 'must be a list' })
    else
        raw.permissions.forEach((p, i) => {
            if (!(MOD_PERMISSIONS as readonly unknown[]).includes(p))
                problems.push({
                    path: `permissions[${i}]`,
                    message: `must be one of ${MOD_PERMISSIONS.join(', ')}`,
                })
        })

    // adds
    const used = new Set<string>()
    const commandIds = new Set<string>()
    const checkId = (path: string, v: unknown, isCommand = false) => {
        if (typeof v !== 'string' || !MOD_ID_RE.test(v)) {
            problems.push({
                path,
                message: typeof v === 'string' ? ID_RULE : 'must be a string',
            })
            return
        }
        if (used.has(v))
            problems.push({
                path,
                message: `${v} is used twice, ids are shared by commands, pages and widgets`,
            })
        used.add(v)
        if (isCommand) commandIds.add(v)
    }
    if (raw.adds === undefined)
        problems.push({ path: 'adds', message: 'is required' })
    else if (!isObject(raw.adds))
        problems.push({ path: 'adds', message: 'must be an object' })
    else {
        const adds = raw.adds
        checkKeys(
            adds,
            ['commands', 'toolbar', 'pages', 'widgets', 'hooks'],
            'adds',
            problems,
        )
        declList(adds, 'commands', problems).forEach((c, i) => {
            const base = `adds.commands[${i}]`
            checkKeys(c, ['id', 'label', 'icon'], base, problems)
            if (c.id === undefined)
                problems.push({ path: `${base}.id`, message: 'is required' })
            else checkId(`${base}.id`, c.id, true)
            checkString(c, 'label', base, problems, true)
            checkString(c, 'icon', base, problems, false)
        })
        const pages = declList(adds, 'pages', problems)
        pages.forEach((p, i) => {
            const base = `adds.pages[${i}]`
            checkKeys(p, ['id', 'title', 'icon', 'actions'], base, problems)
            if (p.id === undefined)
                problems.push({ path: `${base}.id`, message: 'is required' })
            else checkId(`${base}.id`, p.id)
            checkString(p, 'title', base, problems, true)
            checkString(p, 'icon', base, problems, false)
        })
        declList(adds, 'widgets', problems).forEach((w, i) => {
            const base = `adds.widgets[${i}]`
            checkKeys(w, ['id', 'title', 'rows'], base, problems)
            if (w.id === undefined)
                problems.push({ path: `${base}.id`, message: 'is required' })
            else checkId(`${base}.id`, w.id)
            checkString(w, 'title', base, problems, true)
            if (w.rows === undefined)
                problems.push({ path: `${base}.rows`, message: 'is required' })
            else if (!Number.isInteger(w.rows) || (w.rows as number) < 1)
                problems.push({
                    path: `${base}.rows`,
                    message: 'must be a whole number of at least 1',
                })
        })
        // Commands are all declared above; toolbar and page actions refer to them.
        declList(adds, 'toolbar', problems).forEach((t, i) => {
            const base = `adds.toolbar[${i}]`
            checkKeys(t, ['command', 'bar', 'icon', 'tooltip'], base, problems)
            if (t.command === undefined)
                problems.push({ path: `${base}.command`, message: 'is required' })
            else if (typeof t.command !== 'string')
                problems.push({ path: `${base}.command`, message: 'must be a string' })
            else if (!commandIds.has(t.command))
                problems.push({
                    path: `${base}.command`,
                    message: `${t.command} is not a declared command`,
                })
            if (t.bar !== 'sidebar' && t.bar !== 'tab-rail')
                problems.push({
                    path: `${base}.bar`,
                    message: 'must be sidebar or tab-rail',
                })
            checkString(t, 'icon', base, problems, false)
            checkString(t, 'tooltip', base, problems, false)
        })
        pages.forEach((p, i) => {
            if (p.actions === undefined) return
            const base = `adds.pages[${i}].actions`
            if (!Array.isArray(p.actions))
                return void problems.push({ path: base, message: 'must be a list' })
            p.actions.forEach((a, j) => {
                if (typeof a !== 'string')
                    problems.push({ path: `${base}[${j}]`, message: 'must be a string' })
                else if (!commandIds.has(a))
                    problems.push({
                        path: `${base}[${j}]`,
                        message: `${a} is not a declared command`,
                    })
            })
        })
        if (adds.hooks !== undefined) {
            if (!Array.isArray(adds.hooks))
                problems.push({ path: 'adds.hooks', message: 'must be a list' })
            else
                adds.hooks.forEach((h, i) => {
                    if (!(MOD_HOOKS as readonly unknown[]).includes(h))
                        problems.push({
                            path: `adds.hooks[${i}]`,
                            message: `must be one of ${MOD_HOOKS.join(', ')}`,
                        })
                })
        }
    }
    return problems.length
        ? { manifest: null, problems }
        : { manifest: raw as unknown as ModManifest, problems }
}

const count = (n: number, one: string, many = `${one}s`) =>
    `${n} ${n === 1 ? one : many}`

/** What a mod adds, in display words and this order, with zero counts left out. */
export function addsSummary(m: ModManifest): string[] {
    const a = m.adds ?? {}
    const out: string[] = []
    if (a.commands?.length) out.push(count(a.commands.length, 'command'))
    if (a.toolbar?.length) out.push(count(a.toolbar.length, 'toolbar control'))
    if (a.pages?.length) out.push(count(a.pages.length, 'page'))
    if (a.widgets?.length) out.push(count(a.widgets.length, 'widget'))
    for (const h of new Set(a.hooks ?? [])) out.push(`${h} hook`)
    return out
}
