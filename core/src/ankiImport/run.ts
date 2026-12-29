// The Anki import, behind `bismuth import anki` and the app's import dialog: read an .apkg or
// .colpkg, convert every deck to a flashcards base and copy the media its cards use into the vault's
// attachments folder. Everything is converted and checked in memory first; the writes come last,
// media before bases, each by temp-then-rename, and a write that fails removes what this run
// created. The converter is pure (convert.ts).
import { createHash } from 'node:crypto'
import {
    existsSync,
    lstatSync,
    readFileSync,
    realpathSync,
    statSync,
} from 'node:fs'
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { attachmentTarget } from '../../../app/src/attachmentPath'
import { writeFileAtomicSync } from '../atomicWrite'
import { checkedMove } from '../noteWriteLock'
import { checkOutsideWrite } from '../outsideWrite'
import { todayISO } from '../dates'
import { whyStopped } from '../diskError'
import { AppError } from '../error'
import { resolveInVault } from '../files'
import { readSettings } from '../settings'
import { WrittenFiles, type Written } from '../writtenFiles'
import { agentChannel, agentDenyEntries, folderRestricted, isDeniedPath } from '../visibilityFilter'

export type AnkiImportResult = {
    /** Vault-relative folder the decks landed in. */
    into: string
    decks: { path: string; cards: number; due: number }[]
    cards: number
    reviews: number
    media: { copied: number; reused: number; missing: string[] }
    skipped: Record<string, number>
}

const DEFAULT_INTO = 'Anki'

/** The import folder as a vault-relative path of plain segments, or a refusal. */
function intoFolder(given: string | undefined, where: string): string {
    const raw = (given ?? '').trim().replace(/\\/g, '/').replace(/^\/+|\/+$/g, '')
    if (raw === '') return DEFAULT_INTO
    const segs = raw.split('/')
    if (
        isAbsolute(given!.trim()) ||
        segs.some(s => s === '' || s === '.' || s === '..' || s.startsWith('.'))
    )
        throw new Error(
            `the import folder must be a plain folder inside the vault (got "${given}"), for example "Anki". ${where}`,
        )
    return segs.join('/')
}

const sha256 = (bytes: Uint8Array): string => createHash('sha256').update(bytes).digest('hex')

/** Inflated bytes that may pile up before a collection is forced. */
const RECLAIM_EVERY_BYTES = 64 * 1024 * 1024
let inflatedSince = 0

/** Each media file is inflated, hashed and dropped; once enough bytes have been inflated, collect so
 * a big collection never piles up the inflated copies until the collector gets around to them. */
const reclaim = (bytes: number): void => {
    inflatedSince += bytes
    if (inflatedSince < RECLAIM_EVERY_BYTES) return
    inflatedSince = 0
    if (typeof Bun !== 'undefined') Bun.gc(true)
}

/** True when the file at `path` holds exactly `size` bytes hashing to `hash`; sizes differ cheaply first. */
const sameFile = (path: string, size: number, hash: string): boolean => {
    try {
        const st = statSync(path)
        return st.isFile() && st.size === size && sha256(readFileSync(path)) === hash
    } catch {
        return false
    }
}

/** True when `abs` (or its nearest existing parent) really sits inside the vault, symlinks resolved. */
function insideVault(rootReal: string, abs: string): boolean {
    let cur = abs
    while (!existsSync(cur)) {
        const up = dirname(cur)
        if (up === cur) return false
        cur = up
    }
    const real = realpathSync.native(cur)
    return real === rootReal || real.startsWith(rootReal + sep)
}

export async function importAnki(
    file: string,
    opts: {
        vault: string
        into?: string
        dryRun?: boolean
        /** What a refusal tells the caller to do about the folder, in the words of its own surface. */
        elsewhere?: string
        /** Every vault path about to be written, told once, right before the first write. */
        onWrite?: (paths: string[]) => void
        /** Takes back what a failed import wrote, as `WrittenFiles.undo` does, in place of this thread. */
        takeBack?: (written: Written) => Promise<string[]>
    },
): Promise<AnkiImportResult> {
    const name = basename(file)
    const refuse = (why: string): never => {
        throw new Error(`${name}: ${why}`)
    }
    const vault = resolve(opts.vault)
    const elsewhere = opts.elsewhere ?? 'Choose another folder.'
    const into = intoFolder(opts.into, elsewhere)

    let bytes: Uint8Array
    try {
        if (!statSync(file).isFile()) refuse('not a file; give the path of an .apkg or .colpkg')
        bytes = readFileSync(file)
    } catch (e) {
        if ((e as Error).message.startsWith(`${name}:`)) throw e
        return refuse(`file not found or unreadable; check the path (${(e as NodeJS.ErrnoException).code ?? 'error'})`)
    }

    // Loaded here, not at the top, so every other command starts without SQLite or the converter.
    const { readAnkiPackage } = await import('./package')
    const { convertAnkiPackage, cleanName, nameKey, numbered, serializeConvertedBase } = await import(
        './convert'
    )
    let pkg
    try {
        pkg = readAnkiPackage(bytes)
    } catch (e) {
        return refuse((e as Error).message)
    }

    const settings = await readSettings(vault)
    const attachments = (settings?.data as any)?.attachments?.folder
    const attachDir = attachmentTarget(typeof attachments === 'string' ? attachments : 'attachments', '', `${into}/x`)
        .replace(/\/+$/, '')
    const rootReal = realpathSync.native(vault)

    // Media: decide each file's vault path now, write nothing yet.
    // nameKey(rel) -> write; holds a reader, never the bytes, so a big collection stays out of memory
    const planned = new Map<string, { rel: string; size: number; hash: string; read: () => Uint8Array }>()
    // every vault path this run will write, bases and media together, by nameKey
    const taken = new Set<string>()
    const resolved = new Map<string, string | null>() // package name -> vault path
    let reused = 0
    const mediaPath = (mediaName: string): string | null => {
        if (resolved.has(mediaName)) return resolved.get(mediaName)!
        const get = pkg.media.get(mediaName)
        let out: string | null = null
        if (get) {
            let data: Uint8Array | null = null
            try {
                data = get()
            } catch {
                // a damaged or oversize file costs the picture, not the card: it is listed as missing
            }
            if (data) {
                const size = data.length
                const hash = sha256(data)
                reclaim(size)
                const clean = cleanName(mediaName, 'file')
                for (let n = 1; ; n++) {
                    const rel = (attachDir ? `${attachDir}/` : '') + (n === 1 ? clean : numbered(clean, n))
                    const key = nameKey(rel)
                    const mine = planned.get(key)
                    if (mine) {
                        if (mine.size === size && mine.hash === hash) {
                            out = rel
                            break
                        }
                        continue
                    }
                    if (taken.has(key)) continue // a base of this import holds the name
                    const abs = join(vault, rel)
                    if (existsSync(abs)) {
                        if (sameFile(abs, size, hash)) {
                            reused++
                            taken.add(key)
                            out = rel
                            break
                        }
                        continue
                    }
                    taken.add(key)
                    planned.set(key, { rel, size, hash, read: get })
                    out = rel
                    break
                }
            }
        }
        resolved.set(mediaName, out)
        return out
    }

    const converted = convertAnkiPackage(pkg, {
        mediaPath,
        reserve: path => {
            const key = nameKey(`${into}/${path}`)
            if (taken.has(key)) return false
            taken.add(key)
            return true
        },
    })
    if (converted.cards === 0) {
        const why = Object.entries(converted.skipped)
            .map(([k, n]) => `${n} ${k}`)
            .join(', ')
        return refuse(`no cards to import${why ? ` (skipped: ${why})` : ''}`)
    }

    const files = converted.bases.map(b => ({
        rel: `${into}/${b.path}`,
        text: serializeConvertedBase(b),
        base: b,
    }))

    // Hidden from agents: refuse before anything is written.
    const channel = agentChannel()
    if (channel) {
        const denied = await agentDenyEntries(vault)
        const folderHidden = await folderRestricted(vault, channel)
        const hidden = (rel: string): boolean =>
            isDeniedPath(denied, rel) || folderHidden(rel) || folderHidden(rel.includes('/') ? dirname(rel) : '')
        const targets = [into, attachDir, ...files.map(f => f.rel), ...[...planned.values()].map(m => m.rel)]
        const src = relative(vault, resolve(file))
        if (!src.startsWith('..') && !isAbsolute(src)) targets.push(src)
        // A symlinked folder reaches a hidden one: test the real path of each target's nearest existing parent too.
        const realHidden = (rel: string): boolean => {
            let cur = resolveInVault(vault, rel)
            while (!existsSync(cur)) {
                const up = dirname(cur)
                if (up === cur) return false
                cur = up
            }
            const real = relative(rootReal, realpathSync.native(cur)).split(sep).join('/')
            if (real.startsWith('..') || isAbsolute(real)) return false
            return hidden(real === '' ? 'x' : `${real}/x`)
        }
        const hit = targets.find(t => hidden(t) || realHidden(t))
        if (hit !== undefined)
            throw new Error(`${hit || 'the vault root'} is hidden from agents, so the import will not read or write it`)
    }

    // Nothing existing is overwritten: refuse the whole import before the first write.
    const done = new Set<string>()
    for (const f of files) {
        const abs = resolveInVault(vault, f.rel)
        if (!insideVault(rootReal, abs))
            throw new Error(`${f.rel} would land outside the vault (a symlink). ${elsewhere}`)
        let blocker: string | null = null
        for (let dir = dirname(abs); dir.length > vault.length && !blocker; dir = dirname(dir)) {
            if (existsSync(dir) && !statSync(dir).isDirectory()) blocker = relative(vault, dir)
        }
        if (blocker)
            throw new Error(`${blocker} is a file, so ${f.rel} cannot be written and nothing was. ${elsewhere}`)
        if (existsSync(abs)) {
            if (sameFile(abs, Buffer.byteLength(f.text), sha256(Buffer.from(f.text)))) done.add(f.rel)
            else
                throw new Error(
                    `${f.rel} already exists with different content, so nothing was written. ${elsewhere}`,
                )
        }
    }
    for (const m of planned.values()) {
        const abs = resolveInVault(vault, m.rel)
        if (!insideVault(rootReal, abs))
            throw new Error(`${m.rel} would land outside the vault (a symlink); change attachments.folder`)
    }

    const today = todayISO()
    const result: AnkiImportResult = {
        into,
        decks: files.map(f => ({
            path: f.rel,
            cards: f.base.rows.length,
            due: f.base.rows.filter(r => typeof r.due !== 'string' || r.due <= today).length,
        })),
        cards: converted.cards,
        reviews: converted.reviews,
        media: { copied: planned.size, reused, missing: converted.mediaMissing },
        skipped: converted.skipped,
    }
    if (opts.dryRun) return result

    opts.onWrite?.([...[...planned.values()].map(m => m.rel), ...files.filter(f => !done.has(f.rel)).map(f => f.rel)])

    // Write: media first, then bases. Each file lands whole or not at all; a failure removes
    // what this run created.
    const written = new WrittenFiles()
    let count = 0
    const put = (rel: string, data: () => string | Uint8Array) =>
        // held to where it leads now: a script can lead a folder to a hidden one after the check of the plan
        checkedMove(vault, [rel], () => {
            const abs = resolveInVault(vault, rel)
            // lstat, not exists: a dangling symlink or a file that appeared since the plan is not ours to replace
            if (lstatSync(abs, { throwIfNoEntry: false }) !== undefined)
                throw new Error(`${rel} appeared since the import was planned and was left alone`)
            checkOutsideWrite(abs)
            written.makeDirFor(abs, { replaces: true })
            const done = written.start(abs)
            writeFileAtomicSync(abs, data(), { check: { replaces: true } })
            done()
            count++
        }, { moves: false })
    try {
        for (const m of planned.values()) {
            await put(m.rel, () => m.read())
            reclaim(m.size)
        }
        for (const f of files) if (!done.has(f.rel)) await put(f.rel, () => f.text)
    } catch (e) {
        const left = (await (opts.takeBack ?? (w => WrittenFiles.of(w).undo()))(written.written)).map(p => relative(vault, p))
        const rest = left.length === 0 ? 'and nothing else changed' : `except for ${left.join(', ')}`
        throw new AppError(
            'ANKI_IMPORT_STOPPED',
            `${name}: import stopped (${whyStopped(e)}); the ${count} files it had written were removed ${rest}`,
            500,
        )
    }
    return result
}
