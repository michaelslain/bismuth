// The vault section of `bismuth doctor`: migrations a vault is still waiting on, and the leftovers
// older Bismuth versions wrote into it. Every repair reuses the function boot already runs
// (migrateSettingsLocation, reconcileSettings, runTaskMigration, flattenBaseViews) — nothing here
// re-implements a migration, it only decides whether one is pending.
import {
    existsSync,
    lstatSync,
    readdirSync,
    rmdirSync,
    statSync,
    unlinkSync,
} from 'node:fs'
import { basename, join } from 'node:path'
import { isLink, lostSettingsLink, readPlainSync } from '@bismuth/memory'
import { baseFormatOf, readBaseConfigRaw } from '../../bases/baseFile'
import { writeChecked } from '../../checkedWrite'
import { chatsNotReadFile } from '../../chatsRead'
import { checkOutsideWrite, mayWriteAt } from '../../outsideWrite'
import { flattenBaseViews } from '../../bases/flattenViews'
import { allowCommand, fixOf, foldersLedOut, ledTo, stopsWithout } from '../../daemonFolders'
import { listBases, listMarkdown } from '../../files'
import { readPageFiles, unjudgedPages } from '../../daemonPages'
import { isKeptUnknown } from '../../keptFolder'
import { daemonPlaceKind, isStrayLink } from '../../strayLink'
import { leadsTo } from '../../visibility'
import { holdNote } from '../../noteWriteLock'
import { toPosix } from '../../posixPath'
import { FRONTMATTER_REGEX, parseFrontmatterData } from '../../frontmatter'
import {
    LEGACY_SETTINGS_FILE,
    SETTINGS_FILE,
    migrateSettingsLocation,
    reconcileSettings,
    retiredKeysPresent,
} from '../../settings'
import { itemLines } from '../format'
import { pruneExclude, staleExcludeLines } from '../../backup'
import { hasLegacySignifier } from '../../taskLegacy'
import { migrateContent } from '../../taskMigrate'
import { runTaskMigration } from '../../taskMigrateRun'
import type { DoctorContext, DoctorSection, Finding } from '../types'

const DAY_MS = 24 * 60 * 60 * 1000
const PROFILE_MAX_AGE_MS = 7 * DAY_MS

const message = (err: unknown): string =>
    err instanceof Error ? err.message : String(err)

/** Run a repair body so it never throws: a failure becomes a warning. */
async function guarded(body: () => Promise<string[]> | string[]): Promise<string[]> {
    try {
        return await body()
    } catch (err) {
        return [message(err)]
    }
}

// ── settings location ────────────────────────────────────────────────────────────────

/** Mirrors migrateSettingsLocation's own gate: nothing is pending once a `.settings` FILE exists. */
function checkSettingsLocation(vault: string): Finding[] {
    const next = join(vault, SETTINGS_FILE)
    const lost = lostSettingsLink(vault)
    if (lost)
        return [
            {
                id: 'vault.settings-link',
                severity: 'error',
                title: `The settings are a link that ${lost.problem}`,
                detail: `${toPosix(lost.rel)} ${lost.problem}, so the app runs on defaults and agents are refused: what the vault hides cannot be told. Put the settings back where it leads, or remove the link to start with empty settings`,
            },
        ]
    try {
        if (existsSync(next) && statSync(next).isFile()) return []
    } catch {
        /* fall through */
    }
    const legacyRoot = existsSync(join(vault, LEGACY_SETTINGS_FILE))
    const interim = existsSync(join(vault, SETTINGS_FILE, LEGACY_SETTINGS_FILE))
    if (!legacyRoot && !interim) return []
    return [
        {
            id: 'vault.settings-location',
            severity: 'warn',
            title: 'Settings are in an old location',
            detail: legacyRoot
                ? `${LEGACY_SETTINGS_FILE} sits at the vault root; settings now live in the ${SETTINGS_FILE} file`
                : `${SETTINGS_FILE}/${LEGACY_SETTINGS_FILE} is an interim folder layout; settings now live in the ${SETTINGS_FILE} file`,
            repair: {
                risk: 'safe',
                description: `move the old settings file to ${SETTINGS_FILE}`,
                apply: () =>
                    guarded(() => {
                        migrateSettingsLocation(vault)
                        return []
                    }),
            },
        },
    ]
}

function checkChatsRead(vault: string): Finding[] {
    if (!existsSync(chatsNotReadFile(vault))) return []
    return [
        {
            id: 'vault.chats-not-read',
            severity: 'warn',
            title: 'The daemon has stopped learning from chats',
            detail: `At its last run it could not tell which chats hold a hidden note, so it read none. A hidden note or folder, ${SETTINGS_FILE}, the list of vaults or ~/.bismuth/private-chats cannot be read, or a hidden folder is gone. \`bismuth settings deny-list\` names what is hidden; repair it and the next run reads the chats again`,
        },
    ]
}

function checkPagesFolder(vault: string): Finding[] {
    if (readPageFiles(vault) !== null) {
        const unjudged = unjudgedPages(vault)
        if (unjudged.length === 0) return []
        return [
            {
                id: 'vault.pages-second-name',
                severity: 'warn',
                title: 'The inbox leaves out pages with a second name on the disk',
                detail: `${unjudged.join(', ')}: Bismuth cannot tell whether this is a hidden note, because ${SETTINGS_FILE} or a hidden folder, of this vault or of another on this computer, cannot be read. The files are kept; repair what cannot be read to have them back`,
            },
        ]
    }
    // a `.daemon` that the person keeps elsewhere stays, and only the link in it is to blame
    const isWhole = isLink(join(vault, '.daemon')) && (!isLink(join(vault, '.daemon/pages')) || daemonPlaceKind(vault, leadsTo(join(vault, '.daemon'))) !== 'own')
    const link = isWhole ? '.daemon' : '.daemon/pages'
    if (isKeptUnknown(vault, '.daemon/pages'))
        return [
            {
                id: 'vault.pages-link',
                severity: 'warn',
                title: 'The inbox stays empty until the hidden folders can be told',
                detail: `${link} is a link, and Bismuth cannot tell whether it leads to a hidden folder: ${SETTINGS_FILE} or a hidden folder, of this vault or of another on this computer, cannot be read, or the hidden folders hold too many files to look through. Keep the link; repair what cannot be read, or keep the inbox in the vault`,
            },
        ]
    if (!isStrayLink(vault, '.daemon/pages')) return []
    return [
        {
            id: 'vault.pages-link',
            severity: 'warn',
            title: 'The inbox is a link to a folder of notes',
            detail: `${link} leads to a folder whose files are not inbox pages, so the inbox is empty and the daemon can file nothing in it. Remove the link to have an inbox again`,
        },
    ]
}

function checkDaemonFolders(vault: string): Finding[] {
    return foldersLedOut(vault).map(rel => {
        const to = ledTo(vault, rel)
        const fix = fixOf(to)
        const place = to === 'notes' || to === 'kept' ? 'to another folder of the vault' : rel === '.daemon' ? 'to a hidden folder, or to one that Bismuth cannot tell of' : 'out of the vault'
        return {
            id: 'vault.daemon-folder-link',
            severity: 'warn' as const,
            title: `${rel} is a link that leads ${to === 'hidden' ? 'to a folder of the vault that is hidden, or may be while Bismuth cannot read what a vault hides' : place}, so the daemon waits. ${fix ?? `To allow it, run in the vault: ${allowCommand(rel)}`}`,
            detail: fix ? stopsWithout(rel) : `${stopsWithout(rel)} If the link is not yours, delete it`,
        }
    })
}

function checkRetiredKeys(vault: string): Finding[] {
    const keys = retiredKeysPresent(vault)
    if (keys.length === 0) return []
    return [
        {
            id: 'vault.settings-retired-keys',
            severity: 'info',
            title: 'Settings carry keys Bismuth no longer reads',
            detail: keys.join(', '),
            repair: {
                risk: 'safe',
                description: `remove ${keys.join(', ')} from ${SETTINGS_FILE}, keeping comments and every other key`,
                apply: () =>
                    guarded(async () => {
                        await reconcileSettings(vault)
                        return []
                    }),
            },
        },
    ]
}

// ── notes: task syntax + bases ───────────────────────────────────────────────────────
// listMarkdown skips dot entries, so .git, .daemon, .trash and .ink are never walked.

async function readNotes(vault: string): Promise<Array<{ rel: string; text: string }>> {
    let rels: string[]
    try {
        rels = await listMarkdown(vault)
    } catch {
        return []
    }
    const out: Array<{ rel: string; text: string }> = []
    let n = 0
    for (const rel of rels.sort()) {
        // yield to the event loop so a big vault never stalls core's request handling
        if (++n % 200 === 0) await new Promise(r => setImmediate(r))
        try {
            out.push({ rel, text: readPlainSync(join(vault, rel)) })
        } catch {
            /* unreadable note — not this section's problem */
        }
    }
    return out
}

function checkTaskSyntax(
    vault: string,
    notes: Array<{ rel: string; text: string }>,
): Finding[] {
    let files = 0
    let lines = 0
    for (const { text } of notes) {
        if (!hasLegacySignifier(text)) continue
        const { changed } = migrateContent(text)
        if (changed === 0) continue
        files++
        lines += changed
    }
    if (files === 0) return []
    return [
        {
            id: 'vault.task-syntax',
            severity: 'warn',
            title: 'Notes still use the old emoji task syntax',
            detail: `${files} ${files === 1 ? 'note' : 'notes'}, ${lines} task ${lines === 1 ? 'line' : 'lines'} — the app no longer reads dates or priorities written as emoji`,
            repair: {
                risk: 'safe',
                description:
                    'convert task lines to bracket fields (a git snapshot of the vault is committed first)',
                apply: () =>
                    guarded(async () => {
                        const r = await runTaskMigration(vault)
                        const warnings: string[] = []
                        if (r.blocked)
                            warnings.push(
                                `vault snapshot failed, nothing was rewritten${r.snapshotError ? `: ${r.snapshotError}` : ''}`,
                            )
                        for (const s of r.skipped)
                            warnings.push(
                                `${s.file} left as is (${s.reason}${s.error ? `: ${s.error}` : ''})`,
                            )
                        for (const f of r.flagged)
                            warnings.push(`${f.file}:${f.line + 1} needs a look: ${f.text}`)
                        return warnings
                    }),
            },
        },
    ]
}

/** The `views` entry count of a `type: base` note whose frontmatter still has the legacy list. */
function legacyViewCount(text: string): number | null {
    // JSON Lines bases are always flat — there is no views: list to find
    if (baseFormatOf(text) === 'jsonl') return null
    const m = text.match(FRONTMATTER_REGEX)
    if (!m) return null
    // cheap pre-check: only a frontmatter with a top-level `views:` key can be a legacy base
    if (!/^views\s*:/m.test(m[1] ?? '')) return null
    const data = parseFrontmatterData(m[1] ?? '')
    if (!data) return null
    if (data.type !== 'base' || !('views' in data)) return null
    return Array.isArray(data.views) ? data.views.length : 0
}

function checkBaseViews(
    vault: string,
    notes: Array<{ rel: string; text: string }>,
): Finding[] {
    const single: string[] = []
    const multi: string[] = []
    for (const { rel, text } of notes) {
        const count = legacyViewCount(text)
        if (count === null) continue
        if (count > 1) multi.push(rel)
        else single.push(rel)
    }
    const out: Finding[] = []
    if (multi.length > 0) {
        const n = multi.length
        out.push({
            id: 'vault.base-views-multi',
            severity: 'warn',
            title: `${n} ${n === 1 ? 'base declares' : 'bases declare'} more than one view, so writes to ${n === 1 ? 'it' : 'them'} fail`,
            detail: itemLines(multi),
        })
    }
    if (single.length > 0) {
        const n = single.length
        out.push({
            id: 'vault.base-views-list',
            severity: 'info',
            title: `${n} ${n === 1 ? 'base uses' : 'bases use'} the legacy views: list`,
            detail: itemLines(single),
            repair: {
                risk: 'destructive',
                description: `rewrite ${n} ${n === 1 ? 'base' : 'bases'} with ${n === 1 ? 'its' : 'their'} single view flattened to top-level keys`,
                touches: single.map(rel => join(vault, rel)),
                apply: async () => {
                    const warnings: string[] = []
                    for (const rel of single) {
                        try {
                            const abs = join(vault, rel)
                            // Read and written under the note's hold, so a jot appended meanwhile is kept.
                            await holdNote(vault, rel, async () => {
                                const current = readPlainSync(abs)
                                const next = flattenBaseViews(current)
                                if (next === current) return
                                writeChecked(abs, next)
                            })
                        } catch (err) {
                            warnings.push(`${rel}: ${message(err)}`)
                        }
                    }
                    return warnings
                },
            },
        })
    }
    return out
}

// ── leftovers ────────────────────────────────────────────────────────────────────────

/** Every file under `dir`, recursively, with its size. */
function filesUnder(dir: string): Array<{ path: string; size: number }> {
    const out: Array<{ path: string; size: number }> = []
    const walk = (d: string) => {
        for (const e of readdirSync(d, { withFileTypes: true })) {
            const p = join(d, e.name)
            if (e.isDirectory()) walk(p)
            else out.push({ path: p, size: statSync(p).size })
        }
    }
    walk(dir)
    return out
}

/** The whole of an ink sidecar with no strokes, as Bismuth wrote it. Compared as text: a parse would
 *  accept a file that names `strokes` twice and keep only the last. */
const EMPTY_INK = '{"v":1,"kind":"ink","strokes":[]}'

/** Whether an ink sidecar holds nothing: a plain file with no bytes, or an ink document with no
 *  strokes. Anything else counts as data, since the repair deletes what this calls empty. */
function holdsNothing(path: string): boolean {
    try {
        const info = lstatSync(path)
        if (!info.isFile()) return false
        if (info.size === 0) return true
        // never read something large to learn it is not an empty document
        if (!path.endsWith('.ink') || info.size > 2 * EMPTY_INK.length) return false
        return readPlainSync(path).trim() === EMPTY_INK
    } catch {
        return false
    }
}

/** The files under `.ink`, Finder's own `.DS_Store` aside, and those of them that hold something. */
function inkFiles(dir: string) {
    const files = filesUnder(dir).filter(f => basename(f.path) !== '.DS_Store')
    return { files, full: files.filter(f => !holdsNothing(f.path)) }
}

/** Deletes the empty sidecars one by one and then their folders, never the tree at once: a drawing
 *  saved meanwhile stays, and the folder that holds it refuses to go. */
function removeEmptyInk(dir: string): void {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
        const p = join(dir, e.name)
        if (e.isDirectory()) removeEmptyInk(p)
        else if (e.name === '.DS_Store' || holdsNothing(p)) unlinkSync(p)
    }
    rmdirSync(dir)
}

function checkInkDir(vault: string): Finding[] {
    const dir = join(vault, '.ink')
    if (!existsSync(dir)) return []
    let found: ReturnType<typeof inkFiles>
    try {
        found = inkFiles(dir)
    } catch {
        return []
    }
    const { files, full } = found
    if (full.length > 0)
        return [
            {
                id: 'vault.ink-dir',
                severity: 'info',
                title: '.ink/ is a retired folder that still holds data',
                detail: `${full.length} of ${files.length} sidecar files are not empty, so it is left alone — ink now lives in fenced blocks inside notes`,
            },
        ]
    return [
        {
            id: 'vault.ink-dir',
            severity: 'info',
            title: '.ink/ is a retired folder of empty sidecars',
            detail: `${files.length} empty ${files.length === 1 ? 'file' : 'files'}; ink now lives in fenced blocks inside notes`,
            repair: {
                risk: 'destructive',
                description: 'delete the .ink folder',
                touches: [dir],
                apply: () =>
                    guarded(() => {
                        // Re-verify at apply time: only ever delete a folder that is still all empty.
                        if (!existsSync(dir)) return []
                        if (inkFiles(dir).full.length > 0)
                            return ['.ink now holds data, left in place']
                        checkOutsideWrite(dir, { replaces: true })
                        // a linked `.ink` loses the link alone: what it leads to is not ours to delete
                        if (lstatSync(dir).isSymbolicLink()) unlinkSync(dir)
                        else removeEmptyInk(dir)
                        return []
                    }),
            },
        },
    ]
}

function checkDaemonMd(vault: string): Finding[] {
    if (!existsSync(join(vault, 'DAEMON.md'))) return []
    return [
        {
            id: 'vault.daemon-md',
            severity: 'info',
            title: 'DAEMON.md is an orphan from the old daemon',
            detail: 'nothing reads it any more; delete it if you do not need what it says',
        },
    ]
}

function oldVisibilityProfiles(vault: string, now: number): string[] {
    const dir = join(vault, '.daemon', 'tmp')
    let names: string[]
    try {
        names = readdirSync(dir)
    } catch {
        return []
    }
    return names
        .filter(n => /^visibility-.+\.sb$/.test(n))
        .map(n => join(dir, n))
        .filter(p => {
            try {
                return now - statSync(p).mtimeMs > PROFILE_MAX_AGE_MS
            } catch {
                return false
            }
        })
}

function checkVisibilityProfiles(vault: string, now: number): Finding[] {
    const old = oldVisibilityProfiles(vault, now)
    if (old.length === 0) return []
    return [
        {
            id: 'vault.visibility-profiles',
            severity: 'info',
            title: 'Old sandbox profiles are piling up in .daemon/tmp',
            detail: `${old.length} visibility-*.sb ${old.length === 1 ? 'file' : 'files'} older than 7 days; they are rewritten on demand`,
            repair: {
                risk: 'safe',
                description: 'delete visibility-*.sb profiles older than 7 days',
                apply: () =>
                    guarded(() => {
                        for (const p of oldVisibilityProfiles(vault, now)) {
                            try {
                                if (mayWriteAt(p)) unlinkSync(p)
                            } catch {
                                /* already gone */
                            }
                        }
                        return []
                    }),
            },
        },
    ]
}

function checkBackupExclude(vault: string): Finding[] {
    const stale = staleExcludeLines(vault)
    if (stale.length === 0) return []
    return [
        {
            id: 'vault.backup-exclude',
            severity: 'info',
            title: '.git/info/exclude holds rules from an older backup',
            detail: `${[...new Set(stale)].join(', ')} would keep ignoring files the snapshot now tracks`,
            repair: {
                risk: 'safe',
                description: 'remove those lines from .git/info/exclude (your own lines stay)',
                apply: () =>
                    guarded(() => {
                        pruneExclude(vault)
                        return []
                    }),
            },
        },
    ]
}

/** JSON Lines bases whose line 1 does not parse as a config object: the base cannot load. */
async function checkJsonlBases(vault: string): Promise<Finding[]> {
    let rels: string[]
    try {
        rels = await listBases(vault)
    } catch {
        return []
    }
    const broken: string[] = []
    for (const rel of rels.sort()) {
        try {
            const text = readPlainSync(join(vault, rel))
            if (readBaseConfigRaw(text) === null) broken.push(rel)
        } catch {
            /* unreadable base — not this check's problem */
        }
    }
    if (broken.length === 0) return []
    const n = broken.length
    return [
        {
            id: 'vault.base-jsonl-config',
            severity: 'warn',
            title: `${n} ${n === 1 ? 'JSON Lines base has' : 'JSON Lines bases have'} an unparseable first line`,
            detail: itemLines(broken),
        },
    ]
}

export const vaultSection: DoctorSection = {
    id: 'vault',
    title: 'vault',
    needsVault: true,
    async check(ctx: DoctorContext): Promise<Finding[]> {
        const vault = ctx.vault
        if (!vault) return []
        const notes = await readNotes(vault)
        return [
            ...checkSettingsLocation(vault),
            ...checkRetiredKeys(vault),
            ...checkPagesFolder(vault),
            ...checkChatsRead(vault),
            ...checkDaemonFolders(vault),
            ...checkTaskSyntax(vault, notes),
            ...checkBaseViews(vault, notes),
            ...(await checkJsonlBases(vault)),
            ...checkInkDir(vault),
            ...checkDaemonMd(vault),
            ...checkVisibilityProfiles(vault, ctx.now),
            ...checkBackupExclude(vault),
        ]
    },
}
