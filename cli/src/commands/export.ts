// Universal `export` — note / base / sheet / drawing → md | html | png | pdf.
// Reuses the app's own exporter (app/src/export/exporters.ts) so CLI output matches
// the in-app export exactly, injecting headless deps. Every format is fully headless:
// pdf/png of notes/bases/sheets drive real headless Chrome over CDP
// (core/src/render/htmlRaster.ts) against the exact HTML the browser exporter itself
// produces, so there is no fidelity gap against what the app shows. Drawings go straight
// through the headless core renderer (core/src/drawing/export.ts). The type
// (faces, leading, heading scale) is the vault's own, theme and settings both (see
// buildPaletteOverride below), so a note's typography matches the app; colour
// still falls back to DEFAULT_PALETTE, since there is no DOM here to resolve the live theme from.
import { isAbsolute, resolve } from 'node:path'
import type { CommandMap } from '../types'
import { flag, bool, positionals, requireVault, fail, out } from '../args'
import { isRealISODate, todayISO } from '../../../core/src/dates'
import { readDeniedIn } from '../../../core/src/readDenied'
import { leadsTo } from '../../../core/src/visibility'
import { agentVaults, cliGateChannel, closedPlaceCheck } from '../../../core/src/visibilityCliGate'
import { agentDenyEntries } from '../../../core/src/visibilityFilter'
import { themeFilePath } from '../../../core/src/theme/customTheme'
import { readNote, resolveInVault } from '../../../core/src/files'
import { resolveSource } from '../../../core/src/bases/source'
import { aiDenyEntries } from '../../../core/src/linkFix/rows'
import { parseDocOrEmpty } from '../../../core/src/drawing/model'
import { renderDrawFile } from './draw'
import {
    htmlToPdfHeadless,
    htmlToPngHeadless,
} from '../../../core/src/render/htmlRaster'
import { katexInlineCss } from '../katexCss'
import { docFontInlineCss } from '../docFontCss'
import { renderExport } from '../../../app/src/export/exporters'
import { defaultExportOptions } from '../../../app/src/export/options'
import { DEFAULT_PALETTE } from '../../../app/src/export/exportTheme'
import { paletteOfSettings } from '../../../app/src/export/settingsPalette'
import { settingsOf } from '../../../app/src/settingsOfFile'
import { setCustomThemesFeed } from '../../../app/src/customThemes'
import { readSettings } from '../../../core/src/settings'
import { writeOut } from '../writeOut'
import { buildThemesFeed } from '../../../core/src/theme/customTheme'
import { readCustomTheme } from '../../../core/src/theme/themeFiles'
import { isBuiltinTheme } from '../../../core/src/theme/tokens'
import { checkOutsideWrite } from '../../../core/src/outsideWrite'
import type {
    ExportFormat,
    ExportDeps,
    ExportOptions,
    RenderMode,
    CalSpan,
    ThemePalette,
} from '../../../app/src/export/types'

// The document's own colours in the vault's type: its theme's fonts and sizes (a custom theme's own ones
// included), then what its settings and tokens change. Colour is NOT resolved here, so those fields keep
// DEFAULT_PALETTE's values and the fidelity gap there remains (see this file's header comment).
async function buildPaletteOverride(
    vault: string,
    theme: 'dark' | 'light',
    unseen: (path: string) => boolean,
): Promise<ThemePalette> {
    const settings = settingsOf((await readSettings(vault))?.data ?? {})
    const custom = isBuiltinTheme(settings.appearance.theme) || unseen(themeFilePath(settings.appearance.theme))
        ? null
        : await readCustomTheme(vault, settings.appearance.theme)
    setCustomThemesFeed(buildThemesFeed(custom ? [custom] : []))
    return paletteOfSettings(settings, DEFAULT_PALETTE[theme])
}

/** What reading a file that is not there throws: what an agent gets for one that is hidden from it. */
const missing = (path: string): Error =>
    Object.assign(new Error(`ENOENT: no such file or directory, open '${path}'`), { code: 'ENOENT', errno: -2, syscall: 'open', path })

/** Whether the path on disk `path` is, or leads to, a place closed to the agent running this in one of its
 *  vaults. Nothing is for the owner. */
async function closedToAgent(args: string[]): Promise<(path: string) => boolean> {
    const channel = cliGateChannel()
    if (!channel) return () => false
    const checks = await Promise.all(agentVaults(['export', ...args]).map(v => closedPlaceCheck(v, channel)))
    // a new file outside every vault is the outside-write check's to ask about
    return path => checks.some(isClosed => isClosed(leadsTo(resolve(path)), false))
}

/** The name an export writes may be taken from the source, in any folder: it must not land on a hidden note. */
function refuseClosedOutput(closed: (path: string) => boolean, paths: string[]): void {
    const hit = paths.find(closed)
    if (hit !== undefined) fail(`cannot write ${hit}: it is off-limits to AI sessions. Pass another --out`)
}

const RENDER_MODES: readonly RenderMode[] = ['data', 'visual']
const CAL_SPANS: readonly CalSpan[] = ['month', 'week', '3day', 'day']

/** The value of `--<name>`, one of `values`; undefined when the flag is absent. Any other value,
 *  and a flag with none, fails the run. */
function choice<T extends string>(args: string[], name: string, values: readonly T[]): T | undefined {
    // optional: a flag after it is not its value, so the refusal below names the values
    const value = flag(args, name, { optional: true })
    if (value === undefined && !bool(args, name)) return undefined
    if (!values.includes(value as T)) {
        const quoted = values.map(v => `"${v}"`)
        const named = `${quoted.slice(0, -1).join(', ')} or ${quoted.at(-1)}`
        fail(`--${name} must be ${named}${value === undefined ? '' : `: ${value}`}`)
    }
    return value as T
}

// Base-export options from flags (no-ops for non-base files). `--mode data|visual` is
// flat-table vs rendered view, `--cal-start`/`--cal-span` the calendar grid anchor + span.
// A value it cannot take fails the run.
function optionsFrom(args: string[]): ExportOptions {
    const o = defaultExportOptions()
    const mode = choice(args, 'mode', RENDER_MODES)
    if (mode) o.mode = mode
    const start = flag(args, 'cal-start', { optional: true })
    if (start !== undefined || bool(args, 'cal-start')) {
        if (!start || !/^\d{4}-\d{2}-\d{2}$/.test(start) || !isRealISODate(start))
            fail(`--cal-start must be a date, YYYY-MM-DD${start === undefined ? '' : `: ${start}`}`)
        o.calStart = start
    }
    const span = choice(args, 'cal-span', CAL_SPANS)
    if (span) o.calSpan = span
    if (bool(args, 'no-frontmatter')) o.includeFrontmatter = false
    // Default is now off (clean formatting) — this flag turns markdown-syntax markers ON.
    if (bool(args, 'markdown-syntax')) o.showMarkdownSyntax = true
    return o
}

async function run(args: string[]): Promise<void> {
    const [file] = positionals(args)
    if (!file)
        fail(
            'usage: bismuth export <file> [--format md|html|png|pdf|csv] [--out FILE] [--mode data|visual] [--cal-start YYYY-MM-DD] [--cal-span month|week|3day|day] [--no-frontmatter] [--markdown-syntax] [--theme dark|light]',
        )
    const fmt = (flag(args, 'format') ??
        (file.endsWith('.draw') ? 'png' : 'md')) as ExportFormat
    const themeArg = flag(args, 'theme') ?? 'dark'
    if (themeArg !== 'dark' && themeArg !== 'light')
        fail(`--theme must be "dark" or "light": ${themeArg}`)
    const theme = themeArg as 'dark' | 'light'
    // Read first: a refused flag stops every file kind before anything is read or written.
    const options = optionsFrom(args)

    const closed = await closedToAgent(args)

    // Drawings: headless core renderer (both png + pdf work without a browser).
    if (file.endsWith('.draw')) {
        if (fmt !== 'png' && fmt !== 'pdf')
            fail('a .draw file exports to png or pdf')
        // A drawing needs no vault, but a named `--vault` is what its path is relative to.
        const named = flag(args, 'vault')
        const source = named && !isAbsolute(file) ? resolveInVault(named, file) : file
        if (closed(source)) throw missing(resolve(source))
        refuseClosedOutput(closed, [flag(args, 'out') ?? `${source}.${fmt}`])
        await renderDrawFile(source, args, fmt === 'pdf')
        return
    }

    // Notes / bases / sheets: reuse the app exporter with headless deps.
    const vault = requireVault(args)
    // what is hidden from an agent reads as a file that is not there, a link that leads to it included
    const deny = await agentDenyEntries(vault)
    const unseen = (p: string) => readDeniedIn(vault, deny, p)
    const deps: ExportDeps = {
        read: async p => {
            if (unseen(p)) throw missing(resolveInVault(vault, p))
            return readNote(vault, p)
        },
        resolveRows: spec =>
            resolveSource(spec, {
                root: vault,
                today: todayISO(),
                aiDeny: () => aiDenyEntries(vault),
                ...(deny.length ? { hidden: unseen } : {}),
            }),
        // Headless: drives real Chrome over CDP (core/src/render/htmlRaster.ts) against the
        // exact HTML the browser exporter itself produces — no running Bismuth, no fidelity
        // gap against the app's own export.
        htmlToPdf: (html, _title) => htmlToPdfHeadless(html),
        htmlToPng: htmlToPngHeadless,
        // Inline KaTeX stylesheet + fonts read straight off the resolved `katex` package at
        // katexCss.ts — fonts embedded into the binary at COMPILE time via Bun's own
        // `with { type: 'file' }` asset imports, not looked up on disk at run time (see that
        // module's header for why require.resolve() cannot work here).
        katexCss: katexInlineCss,
        // The note faces themselves, inlined — without these the headless Chrome that rasterises
        // the pdf has no prose serif or Monaspace and silently falls through to Georgia.
        docFontCss: docFontInlineCss,
        // `box` (the note-ink shape) renders ONE page of strokes at that logical size on a
        // transparent ground, for compositing over the exported page's own text; without it
        // this is the historical full-sheet `.draw` render. See ExportDeps.drawingToPng.
        drawingToPng: async (docText, theme, box) => {
            // Loaded on use: the renderer adds ~0.1s to every CLI start.
            const { renderDocToPng } = await import('../../../core/src/drawing/export')
            const bytes = await renderDocToPng(parseDocOrEmpty(docText), theme, box)
            return {
                bytes,
                dataUrl: `data:image/png;base64,${Buffer.from(bytes).toString('base64')}`,
            }
        },
    }
    options.palette = await buildPaletteOverride(vault, theme, unseen)
    const res = await renderExport(file, fmt, deps, theme, options)
    // A `<!-- pagebreak -->`-split PNG note (see app/src/export/pageBreaks.ts) yields several
    // files, one per page — `--out` (a single path) doesn't apply, so each writes to its own
    // computed name. Unreachable today for the app-only png/pdf-of-notes paths above (they throw
    // before producing bytes), kept for when a headless PNG rasterizer lands.
    if (res.files && res.files.length > 1) {
        refuseClosedOutput(closed, res.files.map(f => f.filename))
        checkOutsideWrite(res.files.map(f => f.filename), { ahead: true })
        for (const f of res.files) await writeOut(f.filename, f.bytes)
        out(`wrote ${res.files.map(f => f.filename).join(', ')}`, args)
        return
    }
    const outPath = flag(args, 'out') ?? res.filename
    refuseClosedOutput(closed, [outPath])
    await writeOut(outPath, res.bytes)
    out(`wrote ${outPath}`, args)
}

export const commands: CommandMap = {
    export: {
        summary:
            'Export a note/base/sheet/drawing to md|html|png|pdf|csv',
        usage: '<file> [--format md|html|png|pdf|csv] [--out FILE] [--mode data|visual] [--cal-start YYYY-MM-DD] [--cal-span month|week|3day|day] [--no-frontmatter] [--markdown-syntax] [--theme dark|light] [--vault <dir>]',
        run,
    },
}
