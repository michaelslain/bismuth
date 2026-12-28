// Universal `export` — note / base / sheet / drawing → md | html | png | pdf.
// Reuses the app's own exporter (app/src/export/exporters.ts) so CLI output matches
// the in-app export exactly, injecting headless deps. Every format is fully headless:
// pdf/png of notes/bases/sheets drive real headless Chrome over CDP
// (core/src/render/htmlRaster.ts) against the exact HTML the browser exporter itself
// produces, so there is no fidelity gap against what the app shows. Drawings go straight
// through the headless core renderer (core/src/drawing/export.ts). PROSE LEADING and the
// HEADING SCALE both track the vault's own editor.lineHeight/appearance.editorFontSize (see
// buildPaletteOverride below), so a note's typography matches the app; colour and body font
// still fall back to DEFAULT_PALETTE, since there is no DOM here to resolve the live theme from.
import { isAbsolute } from 'node:path'
import type { CommandMap } from '../types'
import { flag, bool, positionals, requireVault, fail, out } from '../args'
import { isRealISODate, todayISO } from '../../../core/src/dates'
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
import {
    DEFAULT_PALETTE,
    PROSE_SCALE,
    CODE_SCALE,
    chromeScale,
} from '../../../app/src/export/exportTheme'
import { readSettings } from '../../../core/src/settings'
import { writeChecked } from '../../../core/src/checkedWrite'
import { checkOutsideWrite } from '../../../core/src/outsideWrite'
import { followTextSize, rowPx, textSizeOf } from '../../../core/src/theme/textSize'
import {
    FONT_STACKS,
    PROSE_SCALES,
    DEFAULT_PROSE_SCALE,
    CODE_SCALES,
    DEFAULT_CODE_SCALE,
} from '../../../app/src/settings'
import type {
    ExportFormat,
    ExportDeps,
    ExportOptions,
    RenderMode,
    CalSpan,
    ThemePalette,
} from '../../../app/src/export/types'

// The schema default (core/src/schema/settingsSchema.ts) for a vault with no .settings, or with
// this key unset. Not imported from DEFAULTS there: it's derived as a generic
// Record<string, unknown>, so every field read off it is untyped — a literal fallback here is
// both simpler and doesn't need widening back to number at every use.
const DEFAULT_LINE_HEIGHT = 1.25 // editor.lineHeight

// Read the vault's editor.lineHeight + effective appearance.editorFontSize (its own, else the one
// appearance.textSize gives, as the app's settings feed resolves it) and turn them into the
// same proseLeading RATIO the live app computes in resolvePalette.ts's DOM probe. Colour and body
// font are NOT resolved here — there is no DOM headlessly, so those fields keep DEFAULT_PALETTE's
// values and the fidelity gap there remains (see this file's header comment).
async function buildPaletteOverride(
    vault: string,
    theme: 'dark' | 'light',
): Promise<ThemePalette> {
    const settings = await readSettings(vault)
    const data = (settings?.data ?? {}) as {
        editor?: { lineHeight?: number }
        appearance?: {
            editorFontSize?: number
            uiFont?: string
            proseFont?: string
            monoScale?: number
        }
    }
    const lineHeight = data.editor?.lineHeight ?? DEFAULT_LINE_HEIGHT
    const sizes: Record<string, unknown> = { ...data.appearance }
    followTextSize(data.appearance, sizes)
    const editorFontSize = sizes.editorFontSize as number
    const proseFont = data.appearance?.proseFont
    // The face's own optical scale, as settingsCssVars.ts projects it for the app; PROSE_SCALE
    // (the default face's) when the vault leaves proseFont unset.
    const proseScale = proseFont
        ? (PROSE_SCALES[proseFont] ?? DEFAULT_PROSE_SCALE)
        : PROSE_SCALE
    const percent = textSizeOf(data.appearance)
    const proseLeading = (rowPx(percent) * lineHeight) / (editorFontSize * proseScale)
    // The vault's own FACES, resolved the same way settingsCssVars.ts resolves them for the app:
    // a name out of FONT_STACKS, or the raw string when the user named a face the map does not
    // carry. appearance.uiFont is the one mono face — both the chrome face a base/calendar
    // export uses and the face everything outside prose returns to. Reading it is the point of
    // the exercise — an export should follow the vault rather than a constant chosen here.
    const stack = (name: string | undefined, dflt: string): string =>
        name ? (FONT_STACKS[name] ?? name) : dflt
    // The heading SCALE needs no vault input: it is the app's fixed design steps, and the ramp is
    // applied to the document's own body size inside the template.
    return {
        ...DEFAULT_PALETTE[theme],
        proseLeading,
        chrome: chromeScale(percent, sizes.uiFontSize as number, proseScale),
        // the face's --code-scale times appearance.monoScale, as settingsCssVars.ts projects it;
        // CODE_SCALE (the default face's) when the vault leaves proseFont unset.
        codeScale:
            (proseFont ? (CODE_SCALES[proseFont] ?? DEFAULT_CODE_SCALE) : CODE_SCALE) *
            (data.appearance?.monoScale ?? 1),
        monoFont: stack(
            data.appearance?.uiFont,
            DEFAULT_PALETTE[theme].monoFont,
        ),
        font: stack(data.appearance?.uiFont, DEFAULT_PALETTE[theme].font),
        proseFont: stack(proseFont, DEFAULT_PALETTE[theme].proseFont),
    }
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

    // Drawings: headless core renderer (both png + pdf work without a browser).
    if (file.endsWith('.draw')) {
        if (fmt !== 'png' && fmt !== 'pdf')
            fail('a .draw file exports to png or pdf')
        // A drawing needs no vault, but a named `--vault` is what its path is relative to.
        const named = flag(args, 'vault')
        await renderDrawFile(named && !isAbsolute(file) ? resolveInVault(named, file) : file, args, fmt === 'pdf')
        return
    }

    // Notes / bases / sheets: reuse the app exporter with headless deps.
    const vault = requireVault(args)
    const deps: ExportDeps = {
        read: p => readNote(vault, p),
        resolveRows: spec =>
            resolveSource(spec, {
                root: vault,
                today: todayISO(),
                aiDeny: () => aiDenyEntries(vault),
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
    options.palette = await buildPaletteOverride(vault, theme)
    const res = await renderExport(file, fmt, deps, theme, options)
    // A `<!-- pagebreak -->`-split PNG note (see app/src/export/pageBreaks.ts) yields several
    // files, one per page — `--out` (a single path) doesn't apply, so each writes to its own
    // computed name. Unreachable today for the app-only png/pdf-of-notes paths above (they throw
    // before producing bytes), kept for when a headless PNG rasterizer lands.
    if (res.files && res.files.length > 1) {
        checkOutsideWrite(res.files.map(f => f.filename), { ahead: true })
        for (const f of res.files) writeChecked(f.filename, f.bytes)
        out(`wrote ${res.files.map(f => f.filename).join(', ')}`, args)
        return
    }
    const outPath = flag(args, 'out') ?? res.filename
    writeChecked(outPath, res.bytes)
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
