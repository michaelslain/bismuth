// core/src/sampleVault/write.ts
// Makes the sample vault's folder: whole or not at all. It gets its settings last or is renamed into its
// place whole, so a stop halfway leaves nothing the app takes for a vault. A folder that holds anything is never written to.
import { closeSync, existsSync, lstatSync, mkdirSync, openSync, readdirSync, rmSync, rmdirSync, statSync, unlinkSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { todayISO } from '../dates'
import { AppError } from '../error'
import { LEGACY_SETTINGS_FILE, SETTINGS_FILE } from '../settings'
import type { ThemeName } from '../theme/tokens'
import { tellWrite } from '../outsideWrite'
import { renameWithRetrySync, tmpPath } from '../tmpFile'
import { chartPdf } from './chartPdf'
import { CHART_PDF, sampleVaultFiles } from './content'

/** What the system puts in a folder by itself. */
const NOT_THEIRS = new Set(['.DS_Store', 'desktop.ini'])

type SampleVaultOptions = { theme?: ThemeName; today?: string }

const isVault = (folder: string) => [SETTINGS_FILE, LEGACY_SETTINGS_FILE].some(f => existsSync(join(folder, f)))
const isFolder = (path: string) => {
    try {
        return statSync(path).isDirectory()
    } catch {
        return false
    }
}
const refuse = (why: string) => new AppError('EEXIST', `${why}, then try again`, 409)

/** Makes the sample vault at `folder`. `kept`: there is a vault already, such as this one with the person's changes,
 *  and it stays as it is. Throws for a folder that holds other files. */
export async function writeSampleVault(folder: string, opts: SampleVaultOptions = {}): Promise<'made' | 'kept'> {
    const at = resolve(folder)
    try {
        return await make(at, opts)
    } catch (e) {
        throw inWords(at, e)
    }
}

/** The reason in a sentence, for the setup to show: the system's own names a call and a path nobody knows. */
export function inWords(at: string, e: unknown): Error {
    if (e instanceof AppError) return e
    const { code, message } = e as NodeJS.ErrnoException
    if (code === 'ENOSPC' || code === 'EDQUOT') return new AppError('ENOSPC', `there is no room left on the disk for ${at}`, 507)
    if (code === 'EACCES' || code === 'EPERM' || code === 'EROFS') return new AppError('EACCES', `Bismuth may not write to ${at}. Pick another folder`, 403)
    return new Error(`${at} could not be made (${code ?? message}). Pick another folder`)
}

async function make(at: string, opts: SampleVaultOptions): Promise<'made' | 'kept'> {
    if (isVault(at)) return 'kept'
    // a link that leads nowhere is there too
    const there = lstatSync(at, { throwIfNoEntry: false }) !== undefined
    if (there && !isFolder(at)) throw refuse(`${at} is not a folder. Move or rename it`)
    if (there && readdirSync(at).some(n => !NOT_THEIRS.has(n))) throw refuse(`${at} already holds other files. Move or rename that folder`)

    const { pdf, ink } = await chartPdf()
    const files: Files = {
        ...sampleVaultFiles(opts.today ?? todayISO(), { theme: opts.theme, mac: process.platform === 'darwin' }),
        [CHART_PDF]: pdf,
        [`${CHART_PDF}.draw`]: ink,
    }
    try {
        // an empty folder is filled, not replaced: it may be a mount, hold rights of its own, or be where a shell stands
        if (there) fillFolder(at, files)
        else buildFolder(at, files)
    } catch (e) {
        // another run made it meanwhile
        if (isVault(at)) return 'kept'
        throw e
    }
    return 'made'
}

type Files = Record<string, string | Uint8Array>

function buildFolder(at: string, files: Files): void {
    const building = tmpPath(at)
    tellWrite(building, at)
    try {
        for (const [rel, data] of Object.entries(files)) {
            const file = join(building, rel)
            mkdirSync(dirname(file), { recursive: true })
            writeFileSync(file, data)
        }
        renameWithRetrySync(building, at)
    } finally {
        rmSync(building, { recursive: true, force: true })
    }
}

/** Writes `files` into a folder that is there. Folders come first, so of two runs only one gets past the first, and
 *  the settings last: they are what makes it a vault. Every step fails on a name that is taken, and a failure takes
 *  back what this run made and nothing else. */
export function fillFolder(at: string, files: Files): void {
    const folders = [...new Set(Object.keys(files).map(dirname).filter(d => d !== '.'))]
    const names = Object.keys(files).sort((a, b) => Number(a === SETTINGS_FILE) - Number(b === SETTINGS_FILE))
    const made: (() => void)[] = []
    tellWrite(at)
    try {
        for (const folder of folders) {
            mkdirSync(join(at, folder))
            made.push(() => rmdirSync(join(at, folder)))
        }
        for (const name of names) {
            const fd = openSync(join(at, name), 'wx')
            made.push(() => unlinkSync(join(at, name)))
            try {
                writeFileSync(fd, files[name]!)
            } finally {
                closeSync(fd)
            }
        }
    } catch (e) {
        for (const undo of made.reverse())
            try {
                undo()
            } catch {
                // a folder that got a file meanwhile stays, with the file
            }
        if ((e as NodeJS.ErrnoException).code === 'EEXIST') throw refuse(`${at} already holds other files. Move or rename that folder`)
        throw e
    }
}
