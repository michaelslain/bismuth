// `bismuth import obsidian`: copy an Obsidian vault, apply every fixed rewrite in memory, write the
// result and a conversion report beside it. The converters are pure (core/src/obsidianImport/);
// this file does all the I/O.
import { existsSync, lstatSync, mkdtempSync, readdirSync, realpathSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { fail } from './args'
import { openSource, putCopy, putText, type Kept, type Placing, type Source } from './importCopy'
import { ImportNotes, SEED_ENTRIES, unfinishedIn, type Unfinished } from './unfinishedImport'
import { whyStopped } from '../../core/src/diskError'
import { AppError } from '../../core/src/error'
import { checkOffLimits, checkOutsideWrite, fillFolder, wouldLeave } from '../../core/src/outsideWrite'
import { namesProtected } from '../../core/src/strayLink'
import { cliGateChannel, mayCopyFrom } from '../../core/src/visibilityCliGate'
import { todayISO } from '../../core/src/dates'
import { validateBaseText } from './baseValidate'
import { isBaseText } from '../../core/src/bases/baseFile'
import { setSettingsInFile, settingsRefusal, withSettingsHeld } from '../../core/src/settings'
import { migrateContent } from '../../core/src/taskMigrate'
import { extractTasks } from '../../core/src/taskParse'
import { findQueryFences, migrateQueryBody } from '../../core/src/bases/migrateQueries'
import { convertBases } from '../../core/src/obsidianImport/bases'
import { convertFlashcards } from '../../core/src/obsidianImport/flashcards'
import { inventory } from '../../core/src/obsidianImport/inventory'
import { rewriteLinks, unresolvedLinks } from '../../core/src/obsidianImport/links'
import { renderReport } from '../../core/src/obsidianImport/report'
import { scanUnconverted } from '../../core/src/obsidianImport/scan'
import { mapSettings } from '../../core/src/obsidianImport/settings'
import { collectVaultTags, normalizeTags } from '../../core/src/obsidianImport/tags'
import { convertTasks } from '../../core/src/obsidianImport/tasks'
import { WrittenFiles } from '../../core/src/writtenFiles'
import type {
    FileEdit,
    ImportContext,
    ObsidianConfig,
    ReportItem,
    ReportSection,
    VaultText,
} from '../../core/src/obsidianImport/types'

export type ImportResult = {
    out: string
    reportPath: string | null
    report: string
    counts: Record<ReportSection, number>
    validation: { ok: boolean; failures: number }
}

const SKIP_TOP = new Set(['.obsidian', '.trash', '.git'])
const isText = (p: string) => p.endsWith('.md') || p.endsWith('.base')

/** Real path of `p`, or of its nearest existing parent plus the rest, so a not-yet-created out folder
 *  is compared by where it will really be (symlinks and letter case resolved). */
function realPathOfPlanned(p: string): string {
    const rest: string[] = []
    let cur = p
    while (!existsSync(cur)) {
        const up = dirname(cur)
        if (up === cur) break
        rest.unshift(basename(cur))
        cur = up
    }
    return join(realpathSync.native(cur), ...rest)
}

function walk(source: Source, symlinks: string[], dir = ''): string[] {
    const out: string[] = []
    for (const e of source.list(dir)) {
        const rel = dir ? `${dir}/${e.name}` : e.name
        if (!dir && SKIP_TOP.has(e.name)) continue
        if (e.isSymbolicLink()) symlinks.push(rel)
        else if (e.isDirectory()) out.push(...walk(source, symlinks, rel))
        else if (e.isFile()) out.push(rel)
    }
    return out.sort()
}

/** `opened` gets each place read, which a link may lead anywhere. */
function readObsidianConfig(source: Source, opened: string[]): { config: ObsidianConfig; snippets: string[] } {
    const dir = join(source.root, '.obsidian')
    const snippets = source.namesLinked(join(dir, 'snippets'), opened).filter(f => f.endsWith('.css')).sort()
    const present = existsSync(dir)
    const read = (path: string): unknown => {
        try {
            return JSON.parse(source.readLinked(path, opened))
        } catch {
            return null // absent or malformed
        }
    }
    const readJson = (path: string) => {
        const v = read(path)
        return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null
    }
    const listed = read(join(dir, 'community-plugins.json'))
    const plugins = Array.isArray(listed) ? listed.filter((x): x is string => typeof x === 'string') : []
    const pluginData: Record<string, unknown> = {}
    for (const id of plugins) {
        const d = readJson(join(dir, 'plugins', id, 'data.json'))
        if (d) pluginData[id] = d
    }
    const config = {
        present,
        plugins,
        app: readJson(join(dir, 'app.json')),
        dailyNotes: readJson(join(dir, 'daily-notes.json')),
        templates: readJson(join(dir, 'templates.json')),
        appearance: readJson(join(dir, 'appearance.json')),
        pluginData,
    }
    return { config, snippets }
}

function apply(files: VaultText, edits: FileEdit[]): void {
    for (const e of edits) {
        if (e.text === null) files.delete(e.path)
        else files.set(e.path, e.text)
    }
}

/** The name of the report in the copy at `out`, where the notes of the source keep theirs. */
function freeReportName(out: string, srcFiles: string[]): string {
    const taken = new Set(srcFiles.map(f => f.toLowerCase()))
    for (let i = 0; ; i++) {
        const name = `${basename(out)}.conversion-report${i ? ` ${i}` : ''}.md`
        if (!taken.has(name.toLowerCase()) && !lstatSync(join(out, name), { throwIfNoEntry: false })) return name
    }
}

/** Removes what an import wrote in `target`, while no other writer of the settings there is at work. */
async function takeBack(target: string, written: WrittenFiles): Promise<string[]> {
    let left: string[] | undefined
    const undo = () => (left ??= written.undoFiles())
    // the lock is a file, which a full disk may have no room for
    if (existsSync(join(target, '.settings'))) await withSettingsHeld(target, undo).catch(undo)
    undo()
    written.undoFolders()
    return left ?? []
}

/** Why nothing can be imported into `out`; undefined when it is empty, or holds only what an import that was cut off left. */
function whyTaken(out: string, found: Unfinished, by: 'person' | 'agent'): string | undefined {
    if (found.kind === 'left') return undefined
    if (found.kind === 'running') return `another import into ${out} is still running. Wait for it, or stop it first`
    // a vault Bismuth just seeded (its own `.settings`, `.daemon`, `.git`) counts as empty
    if (!existsSync(out) || !readdirSync(out).some(n => !SEED_ENTRIES.has(n))) return undefined
    const why = found.path && by === 'person' ? ` It holds what an import that was cut off left, and also "${found.path}", which has changed since, or which this import would not write again: it may be the copy of another folder. Nothing was removed.` : ''
    return `output folder ${out} is not empty.${why} Pass a new or empty folder with --out <dir>, or a vault that holds only Bismuth's own .settings and .daemon`
}

/** How long an import works before it looks whether it is to stop. */
const BREATH_MS = 50

/** Waits, now and then, for the signals this process was sent, and throws once one says to stop. */
function breather(signal?: AbortSignal): (isLast?: boolean) => Promise<void> {
    let last = Date.now()
    return async isLast => {
        if (!isLast && Date.now() - last < BREATH_MS) return
        await new Promise(r => setImmediate(r))
        last = Date.now()
        if (signal?.aborted) throw new Error('it was told to stop')
    }
}

const taskCount = (files: VaultText) =>
    [...files].reduce((n, [p, t]) => n + (p.endsWith('.md') ? extractTasks(t, p).length : 0), 0)

export async function importObsidian(
    srcArg: string,
    opts: { out?: string; dryRun?: boolean; todayIso?: string; signal?: AbortSignal } = {},
): Promise<ImportResult> {
    const src = resolve(srcArg)
    if (!existsSync(src) || !statSync(src).isDirectory())
        fail(`source folder not found: ${src}. Pass the Obsidian vault's folder, e.g. \`bismuth import obsidian ~/Documents/MyVault\``)
    const out = resolve(opts.out ?? `${src}-bismuth`)
    const rel = relative(realpathSync.native(src), realPathOfPlanned(out))
    if (rel === '' || (!isAbsolute(rel) && rel !== '..' && !rel.startsWith('..' + sep)))
        fail(`output ${out} is inside the source folder. Pick a --out outside ${src}`)
    const channel = cliGateChannel()
    const by = channel ? 'agent' : 'person'
    const beside = `${out}.conversion-report.md`
    const realOut = realPathOfPlanned(out)
    const from = realpathSync.native(src)
    const taken = whyTaken(out, await unfinishedIn(realOut, { by, from, report: beside }), by)
    if (taken) fail(taken)
    const breathe = breather(opts.signal)

    const items: ReportItem[] = []
    const push = (section: ReportSection, area: ReportItem['area'], path: string, detail: string) =>
        items.push({ section, area, path, detail })

    // read
    const symlinks: string[] = []
    const source = openSource(src, channel !== undefined)
    let srcFiles = walk(source, symlinks)
    const configFiles: string[] = []
    const { config, snippets } = readObsidianConfig(source, configFiles)
    // before anything found there is copied or named, in a dry run too
    if (channel && !(await mayCopyFrom(src, [...srcFiles.map(p => join(src, p)), ...configFiles], channel)))
        fail(`refused: ${src} holds files that are off-limits to AI sessions. Ask the person to run the import themselves`)
    if (channel) {
        // an agent may write none of these: they decide what is hidden, or are commands the daemon runs
        for (const p of srcFiles.filter(namesProtected))
            push('decide', 'settings', p, 'not copied: only the person can bring over a settings file or a process definition. Ask them to copy it by hand')
        srcFiles = srcFiles.filter(p => !namesProtected(p))
    }
    for (const l of symlinks)
        push('decide', 'syntax', l, `symbolic link not copied; copy what it points to into the vault by hand: "${l}"`)
    if (existsSync(join(src, '.git')))
        push('defaults', 'plugins', '.git', "the source's git history is not copied; Bismuth starts its own snapshot history in the new vault")
    push('lossy', 'settings', '', 'file creation dates are the import time; modified dates are kept')
    const files: VaultText = new Map()
    const kept = new Map<string, Kept>()
    for (const p of srcFiles) {
        if (!isText(p)) continue
        await breathe()
        const { text: raw, kept: at } = source.read(p)
        kept.set(p, at)
        const text = raw.includes('\r') ? raw.replace(/\r\n?/g, '\n') : raw
        if (text !== raw) push('defaults', 'syntax', p, 'CRLF line endings converted to LF')
        files.set(p, text)
    }
    const binaries = srcFiles.filter(p => !isText(p))
    const ctxOf = (): ImportContext => ({
        config,
        allPaths: [...binaries, ...files.keys()].sort(),
    })
    const inv = inventory(files, ctxOf())
    const sourceTasks = taskCount(files)
    const unresolvedBefore = new Set(unresolvedLinks(files, ctxOf().allPaths).map(u => `${u.path}\0${u.target}`))

    // settings
    const mapped = mapSettings(config)
    items.push(...mapped.items)
    const obsidianFileOf = (key: string) =>
        key.startsWith('templates') ? 'templates.json' : key.startsWith('dailyNotes') ? 'daily-notes.json' : 'app.json'
    const keyOf = (s: { path: string[] }) => s.path.join('.')
    const carried = [...mapped.settings.map(keyOf), ...mapped.folderIcons.map(f => `the icon of ${f.folder}`)]
    // the older name is read as the settings of the copy only where there is no other
    const names = existsSync(join(out, '.settings')) ? ['.settings'] : ['.settings', 'settings.yaml']
    const own = names.find(p => srcFiles.includes(p))
    const refusal =
        carried.length && own
            ? settingsRefusal(source.read(own).text, mapped.settings, mapped.folderIcons)
            : null
    if (refusal) {
        push('decide', 'settings', own!, `the ${own} of the source is copied as it is, and could not take ${carried.join(', ')}. ${refusal.replaceAll('.settings', own!)}`)
        mapped.settings = []
        mapped.folderIcons = []
    }
    for (const s of mapped.settings) {
        const key = s.path.join('.')
        push('converted', 'settings', '.settings', `${key} = ${JSON.stringify(s.value)} (from .obsidian/${obsidianFileOf(key)})`)
    }
    for (const f of mapped.folderIcons)
        push('converted', 'settings', '.settings', `folder icon ${f.folder} = ${f.icon} (from the icon folder plugin data)`)
    if (existsSync(join(src, '.obsidian', 'hotkeys.json')))
        push('lossy', 'settings', '.obsidian/hotkeys.json', 'hotkeys.json: no automatic mapping to keybindings')
    for (const f of snippets)
        push('lossy', 'settings', `.obsidian/snippets/${f}`, 'css snippet is not imported, port its rules to a theme by hand')

    // converters
    for (const step of [
        () => normalizeTags(files),
        () => rewriteLinks(files, ctxOf()),
        () => convertBases(files, ctxOf(), collectVaultTags(files)),
        () => convertTasks(files, ctxOf(), opts.todayIso ?? todayISO()),
        () => convertFlashcards(files, ctxOf()),
    ]) {
        const r = step()
        apply(files, r.edits)
        items.push(...r.items)
    }
    items.push(...scanUnconverted(files, ctxOf()))

    // write the copy (a dry run writes only the text files and `.settings` to a scratch dir that is
    // deleted after validation)
    // beside the copy, or in it for an agent that may not write beside it unasked: the person says yes to one place
    const reportPath = !opts.dryRun && wouldLeave(beside) ? join(out, freeReportName(out, srcFiles)) : beside
    // the folder as a whole, then each file, which a link already in it could lead elsewhere, and the report
    // a settings write may also turn the dream cron on, in these
    const settings = ['.settings', '.daemon/crons/dream.md', '.daemon/crons/.seed-enabled.json']
    if (!opts.dryRun) {
        checkOffLimits(settings.map(p => join(out, p)))
        checkOutsideWrite(out, { ahead: true })
        fillFolder(out)
        checkOutsideWrite([...[...settings, ...binaries, ...files.keys()].map(p => join(out, p)), reportPath], { ahead: true })
    }
    const target = opts.dryRun ? mkdtempSync(join(tmpdir(), 'bismuth-import-dry-')) : out
    if (opts.dryRun) fillFolder(target)
    // a converted base has the date and the tags of the file it was made from; one with no source file has the import's date
    const keptOf = (p: string) => kept.get(p) ?? kept.get(p.replace(/\.jsonl$/, ''))
    const notes = opts.dryRun ? undefined : await ImportNotes.start(realOut, from, by)
    if (notes) {
        const left = await unfinishedIn(realOut, { by, from, writes: [...binaries, ...files.keys()], report: beside, mine: notes.file })
        let why = whyTaken(out, left, by)
        try {
            if (left.kind === 'left') notes.takeBack(left)
        } catch (e) {
            why = `${out} still holds files of an import that was cut off, and they could not be removed: ${whyStopped(e)}`
        }
        if (why) {
            notes.end()
            fail(why)
        }
    }
    const relIn = (path: string) => relative(out, path).split(sep).join('/')
    const isInside = (rel: string) => rel !== '..' && !rel.startsWith('../')
    const written = new WrittenFiles(dir => {
        if (isInside(relIn(dir))) notes?.folder(relIn(dir))
    })
    const put = (path: string, write: (placing: Placing) => void) => {
        written.makeDir(dirname(path))
        const done = written.start(path)
        const rel = relIn(path)
        write((stat, isPlaced) => {
            if (isInside(rel)) notes?.placing(rel, stat, isPlaced)
        })
        done()
    }
    try {
        written.makeDir(target)
        written.mayMake(['.daemon', '.daemon/locks', '.daemon/crons'].map(p => join(target, p)))
        if (!opts.dryRun) for (const p of binaries) {
            await breathe()
            put(join(target, p), placing => putCopy(source, p, join(target, p), placing))
        }
        for (const [p, text] of files) {
            await breathe()
            put(join(target, p), placing => putText(join(target, p), text, keptOf(p), placing))
        }
        await setSettingsInFile(target, mapped.settings, mapped.folderIcons, () => {
            const settled = settings.map(p => written.start(join(target, p)))
            return () => settled.forEach(done => done())
        })
        // validation, on the in-memory copy that is about to be written
        const failures: string[] = []
        const fail1 = (area: 'validation', path: string, detail: string) => {
            failures.push(path)
            push('decide', area, path, detail)
        }
        for (const [p, text] of [...files].sort(([a], [b]) => a.localeCompare(b))) {
            await breathe()
            const isBaseNote = p.endsWith('.md') && isBaseText(text)
            if (p.endsWith('.base.jsonl') || isBaseNote) {
                const errs = await validateBaseText(target, p, text)
                for (const e of errs) fail1('validation', p, `base validate: ${e}`)
            }
            if (!p.endsWith('.md')) continue
            const m = migrateContent(text)
            if (m.changed > 0) fail1('validation', p, `${m.changed} task line(s) still migrate, the task step missed them`)
            for (const f of findQueryFences(text)) {
                const r = migrateQueryBody(f.body, opts.todayIso ?? todayISO())
                if (r?.changed) fail1('validation', p, 'a query block still holds a legacy tasks DSL line')
            }
        }
        const dangling = new Map<string, string[]>()
        for (const u of unresolvedLinks(files, ctxOf().allPaths)) {
            if (unresolvedBefore.has(`${u.path}\0${u.target}`)) {
                dangling.set(u.path, [...(dangling.get(u.path) ?? []), u.target])
                continue
            }
            fail1('validation', u.path, `unresolved link [[${u.target}]]`)
        }
        for (const [path, targets] of dangling)
            push('left', 'links', path, `unresolved in the source vault too: ${targets.map(t => `[[${t}]]`).join(', ')}`)
        const outTasks = taskCount(files)
        if (outTasks !== sourceTasks)
            fail1('validation', '', `task count changed: ${sourceTasks} checkbox tasks in the source, ${outTasks} in the copy`)
        if (!failures.length) push('left', 'validation', '', 'all checks passed: bases valid, tasks and query blocks migrated, no link the conversion broke, task count equal')

        const counts: Record<ReportSection, number> = { converted: 0, decide: 0, lossy: 0, defaults: 0, left: 0 }
        for (const i of items) if (!(i.area === 'validation' && i.section === 'left')) counts[i.section]++
        const report = renderReport({ source: src, out, inventory: inv, items })
        const validation = { ok: failures.length === 0, failures: failures.length }
        if (opts.dryRun) return { out, reportPath: null, report, counts, validation }
        await breathe(true)
        put(reportPath, placing => putText(reportPath, report, undefined, placing))
        return { out, reportPath, report, counts, validation }
    } catch (e) {
        const left = opts.dryRun ? [] : await takeBack(target, written)
        // a refusal goes on as it is: the person may be asked, and the command run again
        if (e instanceof AppError && left.length === 0) throw e
        const rest = opts.dryRun
            ? ''
            : left.length === 0
              ? '. All it had written was removed again, and nothing else changed'
              : `. What it had written was removed again, except for ${left.join(', ')}`
        throw new AppError('IMPORT_STOPPED', `import stopped: ${whyStopped(e)}${rest}`, 500)
    } finally {
        notes?.end()
        if (opts.dryRun) rmSync(target, { recursive: true, force: true })
    }
}
