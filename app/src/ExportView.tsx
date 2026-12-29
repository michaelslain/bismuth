// app/src/ExportView.tsx
import {
    createSignal,
    createResource,
    createEffect,
    on,
    createMemo,
    For,
    Show,
} from 'solid-js'
import { api } from './api'
import { reportFromCaught } from './errorReport'
import { recordError } from './recordError'
import { settings } from './settings'
import { createFileThemeProbe, themeOfFile, useFileTheme } from './fileTheme'
import { vaultRoot } from './vaultRoot'
import ChipToggle from './ui/ChipToggle'
import ViewBar, { Crumb } from './ui/ViewBar'
import BarLabel from './ui/BarLabel'
import Readout from './ui/Readout'
import SegmentedToggle from './ui/SegmentedToggle'
import SettingsField from './ui/SettingsField'
import TabScope from './ui/TabScope'
import Select from './ui/Select'
import Swatch from './ui/Swatch'
import Text from './ui/Text'
import { Loading } from './ui/EmptyState'
import IconTextButton from './ui/IconTextButton'
import DateFieldEditor from './bases/DateFieldEditor'
import PathField from './ui/PathField'
import { pushToast, pushFailureToast } from './ui/ToastHost'
import { isTauri } from './platform'
import { pickFile, pickFolder } from './appWindow'
import {
    formatsForOptions,
    ext,
    defaultFormat,
    exportFilenames,
} from './export/formats'
import { defaultModeForView, PDF_FONT_SIZES } from './export/options'
import { readThemePalette } from './export/resolvePalette'
import { SHEET_PAPER, sheetInkVars } from './export/sheetInk'
import { renderExport, renderPreview } from './export/exporters'
import { pageSections } from './export/pageBreaks'
import { parseExportPrefs, parseExportTabState } from './export/exportPrefs'
import { drawingToPng } from './export/drawingRaster'
import { deliverFile, writeToFolder, type Delivery } from './export/download'
import { readCache, writeCache } from './viewCache'
import { basename } from './fileIntake'
import { htmlToPdfBytes } from './export/pdfPrint'
import PdfPages from './preview/PdfPages'
import PageReadout from './preview/PageReadout'
import PdfZoom from './preview/PdfZoom'
import createPreviewZoom from './preview/createPreviewZoom'
import type { PdfPagesController, PdfPosition } from './preview/annotationTypes'
import type {
    ExportFormat,
    ExportTheme,
    ExportDeps,
    ExportOptions,
    RenderMode,
    CalSpan,
} from './export/types'
import { isBaseText } from '../../core/src/bases/baseFile'
import { parseBaseFile } from '../../core/src/bases/parse'
import styles from './ExportView.module.css'

// Defer jspdf + html2canvas (a few hundred KB) out of the entry/preview path: they
// only load when the user actually exports a PDF. The dynamic import resolves to the
// same `htmlToPng` implementation, code-split into its own chunk (see vite manualChunks).
const htmlToPng = (
    html: string,
): Promise<{ bytes: Uint8Array; dataUrl: string }> =>
    import('./export/htmlToPdf').then(m => m.htmlToPng(html))

// The format's own extension — the toggle names exactly what the summary line says gets written.
const LABEL: Record<ExportFormat, string> = {
    html: 'html',
    pdf: 'pdf',
    md: 'md',
    png: 'png',
    csv: 'csv',
}
const THEMES: ExportTheme[] = ['light', 'dark']
const THEME_LABEL: Record<ExportTheme, string> = {
    dark: 'dark',
    light: 'light',
}
// Light stays print-paper cream — it is not a UI theme. Dark reads the app's OWN active
// scope's --bg (a live CSS var, not a snapshot) so the swatch isn't lying in cathode/riso
// (bismuth-design/ascii-extended PORTING.md §3c2).
const THEME_SWATCH: Record<ExportTheme, string> = {
    light: SHEET_PAPER,
    dark: 'var(--bg)',
}

const MODES: RenderMode[] = ['visual', 'data']
const MODE_LABEL: Record<RenderMode, string> = {
    visual: 'visual',
    data: 'data',
}
const MODE_ICON: Record<RenderMode, string> = {
    visual: 'LayoutGrid',
    data: 'Table',
}
const SPANS: CalSpan[] = ['month', 'week', '3day', 'day']
const SPAN_LABEL: Record<CalSpan, string> = {
    month: 'month',
    week: 'week',
    '3day': '3-day',
    day: 'day',
}

// The vault-relative path of `abs` if it lives under `vaultRoot`, else null (the exporter
// reads vault-relative paths, so a file outside the vault can't be exported).
function toVaultRelative(abs: string, vaultRoot: string): string | null {
    if (!vaultRoot || abs === vaultRoot) return null
    const prefix = vaultRoot + '/'
    return abs.startsWith(prefix) ? abs.slice(prefix.length) : null
}

// Remember the last-chosen output folder + calendar span across sessions (browser
// localStorage; no schema).
const DEST_KEY = 'bismuth.export.destFolder'
const SPAN_KEY = 'bismuth.export.calSpan'
// The formatting options every export pane shares, and one tab's own state keyed by the path
// it was opened for (export/exportPrefs.ts) — so leaving the pane and coming back keeps them.
const PREFS_KEY = 'bismuth.export.prefs'
const TAB_KEY = 'bismuth.export.tab:'
// Thin wrappers over viewCache's readCache/writeCache (JSON-encoded) rather than
// duplicating the try/catch + typeof-guard logic here.
const loadLs = (k: string): string => readCache<string>(k) ?? ''
const saveLs = (k: string, v: string): void => writeCache(k, v)

// Every dep but htmlToPdf: that one is picked per-render from props.htmlToPdf ?? htmlToPdfBytes
// (a Storybook seam, mirroring PdfPages.load) — never destructure props, read it at call time.
const BASE_DEPS: Omit<ExportDeps, 'htmlToPdf' | 'typeTables'> = {
    read: p => api.read(p),
    resolveRows: spec => api.resolveRows(spec),
    htmlToPng,
    drawingToPng,
    // The Vite `?inline`-bundled inline-CSS module (~400KB), dynamic-imported only when an
    // export actually contains math. Lives behind deps so exporters.ts stays bun-compilable.
    katexCss: async () => (await import('./export/katexCss')).katexInlineCss(),
    // Dynamic for the same reason katexCss is: these modules carry ~900 KB of base64 font data
    // between them and must not land in the boot bundle. Without them a standalone export — and
    // the PDF rasterised from it — falls through to Georgia, since a saved document cannot resolve
    // the app's node_modules faces.
    docFontCss: async (fontStack, html) =>
        (await import('./export/docFontCss')).docFontInlineCss(fontStack, html),
    // Dynamic: it loads mermaid and vega, which must not land in the boot bundle.
    drawDiagrams: async (html, palette) =>
        (await import('./export/exportDiagrams')).drawExportDiagrams(html, palette),
}

export function ExportView(props: {
    path: string
    // Storybook-only seam (mirrors PdfPages.load): lets a story feed a pre-built PDF instead of
    // going through the real webkit/canvas print pipeline.
    htmlToPdf?: (html: string, title: string) => Promise<Uint8Array>
}) {
    const deps = (): ExportDeps => ({
        ...BASE_DEPS,
        htmlToPdf: props.htmlToPdf ?? htmlToPdfBytes,
        // A "light" export is print paper under a dark app, so its grid mixes the paper's own inks the
        // way --table-edge mixes the app's (muted over border, readable at 3:1 on the sheet); a "dark"
        // one mirrors the app chrome and keeps the app's --table-edge.
        typeTables: async (html, palette) =>
            (await import('./ui/table/exportTables')).typeExportTables(
                html,
                palette.scheme === 'light'
                    ? `color-mix(in srgb, ${palette.muted} 70%, ${palette.border})`
                    : undefined,
                inks,
            ),
    })
    // The "input path" — which file to export. Defaults to the file the tab was opened for,
    // but can be re-pointed at any other vault file via the picker / text field.
    //
    // `srcPath` is the COMMITTED source that drives the preview resource; `srcDraft` is the
    // live text-field value. They're separate so typing doesn't refetch the preview on every
    // keystroke — refetching would re-run the resource under the <Suspense> in PaneContent,
    // detaching this subtree and dropping the input's focus mid-word. We commit the draft on
    // blur / Enter (and immediately when chosen via the native picker).
    const prefs = parseExportPrefs(readCache(PREFS_KEY))
    const tab = parseExportTabState(readCache(TAB_KEY + props.path))
    const [srcPath, setSrcPath] = createSignal(tab.src ?? props.path)
    // The export page wears the theme of the file it is set to export, and exports in it.
    let root!: HTMLDivElement
    useFileTheme(() => root, srcPath)
    const inks = createFileThemeProbe(srcPath)
    const [srcDraft, setSrcDraft] = createSignal(srcPath())
    const commitSrc = () => {
        const v = srcDraft().trim()
        if (v && v !== srcPath()) setSrcPath(v)
    }
    // The "output path" — destination folder. Empty = Downloads (the previous behavior).
    const [destFolder, setDestFolder] = createSignal(loadLs(DEST_KEY))

    // Base-export options (ignored for non-base files). `mode` defaults per view kind but is
    // user-overridable; the calendar controls
    // anchor + size the grid.
    const [mode, setMode] = createSignal<RenderMode>(tab.mode ?? 'data')
    const [userSetMode, setUserSetMode] = createSignal(!!tab.mode)
    const [calSpan, setCalSpan] = createSignal<CalSpan>(
        (loadLs(SPAN_KEY) as CalSpan) || 'month',
    )
    const [calStart, setCalStart] = createSignal(tab.calStart) // "" = today

    const [theme, setTheme] = createSignal<ExportTheme>(prefs.theme)
    const [busy, setBusy] = createSignal(false)

    // PDF-only: the body font size (pt). Default 12 (a standard document body size). Bigger sizes
    // render larger text and repaginate (taller content overflows onto more Letter pages).
    const [pdfFontSize, setPdfFontSize] = createSignal(prefs.pdfFontSize)

    // Non-base `.md` only: whether the note's leading YAML frontmatter is included in the
    // export. Default true (the historical behavior — a base's own frontmatter is config, never
    // rendered as content, so the control only makes sense for a plain note).
    const [includeFrontmatter, setIncludeFrontmatter] = createSignal(
        prefs.includeFrontmatter,
    )

    // Non-base `.md` only, same scope as includeFrontmatter above: whether the "## "/"### "/…
    // markdown marker is rendered before h2-h6 headings (mirrors the app's own editor aesthetic).
    // Default false — clean formatting, no markdown syntax showing (GitHub issue: an export
    // literally rendered "## Problem 1" as visible text).
    const [showMarkdownSyntax, setShowMarkdownSyntax] = createSignal(
        prefs.showMarkdownSyntax,
    )

    // Read the source file once per path: if it's a `type: base` md, expose its view kind so we
    // can offer the visual/data toggle. null for any non-base file (prose md /
    // sheet / draw) — none of the base controls render then.
    const [baseInfo] = createResource(srcPath, async p => {
        try {
            const text = await api.read(p)
            if (!isBaseText(text)) return null
            const { config } = parseBaseFile(text, {
                name: basename(p),
                path: p,
            })
            return { viewType: config.view.type }
        } catch {
            return null
        }
    })

    const isBase = () => !!baseInfo()
    const showCalendar = () =>
        isBase() && mode() === 'visual' && baseInfo()?.viewType === 'calendar'

    // How many `<!-- pagebreak -->`-delimited pages a plain note has — only meaningful for a
    // non-base `.md` file. A PNG export of a multi-page note writes ONE file per page (see
    // export/pageBreaks.ts); this just powers a small heads-up in the panel so the user isn't
    // surprised by getting back several files instead of one.
    const [pageCount] = createResource(
        () => (!isBase() && ext(srcPath()) === 'md' ? srcPath() : null),
        async p => {
            try {
                return pageSections(await api.read(p)).length
            } catch {
                return 1
            }
        },
    )

    // Reset per-file selections when the source changes (the mode default should re-derive from
    // the new file's view kind).
    // Deferred: the first run would wipe a mode restored from this tab's saved state.
    createEffect(
        on(
            srcPath,
            () => {
                setUserSetMode(false)
            },
            { defer: true },
        ),
    )

    // Default the render mode from the base's view kind (calendar/cards/kanban/list →
    // "visual"), until the user manually picks a mode this session.
    createEffect(() => {
        const info = baseInfo()
        if (!info || userSetMode()) return
        setMode(defaultModeForView(info.viewType))
    })

    const buildOptions = (): ExportOptions => ({
        mode: mode(),
        calSpan: calSpan(),
        calStart: calStart(),
        weekStartsOnMonday: settings.calendar.weekStartsOnMonday,
        militaryTime: settings.calendar.militaryTime,
        pdfFontSize: pdfFontSize(),
        // Resolve the live app theme (colors + font) so the export matches the app. Keyed into
        // the preview resource below via theme()/settings so it re-resolves on theme changes.
        palette: readThemePalette(theme(), inks),
        includeFrontmatter: includeFrontmatter(),
        showMarkdownSyntax: showMarkdownSyntax(),
    })

    const formats = () => formatsForOptions(srcPath(), isBase(), mode())
    const [format, setFormat] = createSignal<ExportFormat>(defaultFormat(formats()))
    // The format last picked by hand. Kept apart from format() because the available set is
    // only known once the file's base info loads: a saved `csv` has to survive the first,
    // not-yet-a-base pass of the validity effect below.
    const [wantedFormat, setWantedFormat] = createSignal(prefs.format)
    const pickFormat = (f: ExportFormat) => {
        setWantedFormat(f)
        setFormat(f)
    }

    // Preview only — cheap, no byte/PDF generation, so switching source/format/options is
    // instant. Keyed on every option so the preview tracks the controls.
    const [result] = createResource(
        () =>
            [
                srcPath(),
                format(),
                theme(),
                mode(),
                calSpan(),
                calStart(),
                settings.calendar.weekStartsOnMonday,
                settings.calendar.militaryTime,
                includeFrontmatter(),
                showMarkdownSyntax(),
                pdfFontSize(),
                themeOfFile(srcPath()),
            ] as const,
        async ([path, fmt, thm]) => {
            // a turn later, when `inks` wears the theme of the file it was set to
            await Promise.resolve()
            return renderPreview(path, fmt, deps(), thm, buildOptions())
        },
    )

    // A failed preview is caught by the resource and only drawn, so it never reaches the window's
    // error listeners (index.tsx): record each new failure to the app error log (`bismuth errors`)
    // here, and show its description, which names a non-Error rejection's cause instead of Solid's
    // bare "Unknown error".
    const previewFailure = createMemo(() =>
        result.error ? reportFromCaught('export preview', result.error) : null,
    )
    createEffect(
        on(
            () => result.error,
            err => {
                if (err) recordError('export preview', err)
            },
        ),
    )

    // PdfPages reports its page count once it has rendered the real bytes (onPageCount below);
    // reset to 0 while a new preview is loading so a stale "N pages" readout never lingers.
    // The preview on screen: the LAST finished render, kept up while the next one is in flight.
    // `latest` never suspends once a value exists, so an option change neither blanks the desk nor
    // trips the pane's Suspense boundary (PaneSuspense), which would swap the whole tab — rail
    // included — for its placeholder on every click.
    const shown = () => (result.error ? undefined : result.latest)
    const rendering = () => result.loading && !!result.latest

    // The PDF preview is the PDF tab's own viewer: PdfPages with the same zoom (‹ / › / fit, pinch,
    // ctrl/cmd+wheel anchored at the pointer — createPreviewZoom) and the same `N/M` readout.
    // ONE PdfPages stays mounted across re-renders; a new render only hands it a new `load`, and
    // the reader's last position is handed back as `initialPosition` so they stay on their page.
    let pdfController: PdfPagesController | undefined
    const pdfZoom = createPreviewZoom({
        min: 0.25,
        max: 4,
        anchor: (apply, x, y) =>
            pdfController ? pdfController.zoomAt(apply, x, y) : apply(),
    })
    const [pdfPageCount, setPdfPageCount] = createSignal(0)
    const [pdfPage, setPdfPage] = createSignal(0)
    const [pdfPosition, setPdfPosition] = createSignal<PdfPosition>()
    // Memoised on the bytes, so PdfPages reloads only when a render produced a new PDF. pdf.js's
    // getDocument DETACHES the buffer it is handed, so `load` hands back a fresh copy every call.
    const pdfLoad = createMemo(() => {
        const bytes = shown()?.previewPdf
        return bytes
            ? () => Promise.resolve(bytes.slice().buffer as ArrayBuffer)
            : undefined
    })
    const showsPdf = () => !!pdfLoad()

    // A page-broken note's PNG export writes one file per page; every other export writes one.
    const pngPages = () =>
        format() === 'png' && !isBase() ? (pageCount() ?? 1) : 1
    const outputFiles = () => exportFilenames(srcPath(), format(), pngPages())
    // What the export will write, named the way the toast will name it afterwards. A multi-file
    // export names its first and last file; the bar's readout already gives the count.
    const writes = () => {
        const files = outputFiles()
        return files.length > 1 ? [files[0], files[files.length - 1]] : [files[0]]
    }
    const destLabel = () => destFolder().trim() || 'Downloads'
    // The bar's readout: the page count wherever it is known, and the file count when it differs.
    const readouts = () => {
        const parts: string[] = []
        if (pngPages() > 1) parts.push(`${pngPages()} pages`, `${pngPages()} files`)
        return parts
    }


    // Keep the chosen format valid as the available set changes (mode flip adds/removes
    // md+csv; a different file changes the matrix entirely).
    createEffect(() => {
        const f = formats()
        const want = wantedFormat()
        if (want && f.includes(want)) setFormat(want)
        else if (!f.includes(format())) setFormat(defaultFormat(f))
    })

    createEffect(() =>
        writeCache(PREFS_KEY, {
            format: wantedFormat(),
            theme: theme(),
            pdfFontSize: pdfFontSize(),
            includeFrontmatter: includeFrontmatter(),
            showMarkdownSyntax: showMarkdownSyntax(),
        }),
    )
    createEffect(() =>
        writeCache(TAB_KEY + props.path, {
            src: srcPath() === props.path ? undefined : srcPath(),
            mode: userSetMode() ? mode() : undefined,
            calStart: calStart(),
        }),
    )

    const browseSource = async () => {
        if (!isTauri()) {
            pushToast(
                'Browsing for a file needs the desktop app — type a vault path here in the browser',
            )
            return
        }
        // Absolute, to seed the picker and map the picked path back to a vault path.
        const root = await vaultRoot()
        const abs = await pickFile({
            defaultPath: root || undefined,
            title: 'Choose file to export',
            filters: [
                {
                    name: 'Notes & docs',
                    extensions: ['md', 'jsonl', 'sheet', 'draw'],
                },
            ],
        })
        if (!abs) return
        const rel = toVaultRelative(abs, root)
        if (!rel) {
            pushToast('Pick a file inside your vault')
            return
        }
        setSrcDraft(rel)
        setSrcPath(rel)
    }

    const browseDest = async () => {
        if (!isTauri()) {
            pushToast(
                'Choosing a folder needs the desktop app — browser exports go to Downloads',
            )
            return
        }
        const picked = await pickFolder()
        if (picked.status === 'error') {
            pushFailureToast(`Couldn't open the folder picker: ${picked.message}`)
            return
        }
        if (picked.status !== 'picked') return
        const folder = picked.path
        setDestFolder(folder)
        saveLs(DEST_KEY, folder)
    }

    const pickMode = (m: RenderMode) => {
        setUserSetMode(true)
        setMode(m)
    }
    const pickSpan = (s: CalSpan) => {
        setCalSpan(s)
        saveLs(SPAN_KEY, s)
    }

    const doExport = async () => {
        commitSrc() // flush an un-blurred edit so we export exactly what's in the field
        setBusy(true)
        try {
            const r = await renderExport(
                srcPath(),
                format(),
                deps(),
                theme(),
                buildOptions(),
            )
            // A page-break-split PNG export (see export/pageBreaks.ts) produces several files —
            // `files` carries the full set; every other export is the single-result shape (`bytes`
            // + `filename` alone), so wrap it the same way for one write/download loop below.
            const files = r.files ?? [{ filename: r.filename, bytes: r.bytes }]
            const dest = destFolder().trim()
            if (dest && isTauri()) {
                // writeToFolder verifies each file exists after writing — a resolved-but-missing
                // write throws into the catch below instead of toasting a lie. Reveal only the FIRST
                // file in Finder so a multi-page export opens one window, not one per page.
                const written: string[] = []
                for (let i = 0; i < files.length; i++) {
                    written.push(
                        await writeToFolder(
                            dest,
                            files[i].filename,
                            files[i].bytes,
                            undefined,
                            i === 0,
                        ),
                    )
                }
                pushToast(
                    files.length > 1
                        ? `Exported ${files.length} pages → ${dest}`
                        : `Exported ${r.filename} → ${written[0]}`,
                )
            } else {
                // deliverFile: desktop = VERIFIED write into the OS Downloads dir (native Save
                // dialog as fallback; throws when nothing provably landed), resolving the real
                // absolute path AND revealing it in Finder; browser = anchor download. Toast the
                // verified path, not a guess. Reveal only the FIRST file so a multi-page export
                // opens a single Finder window with page 1 selected.
                const results: Delivery[] = []
                for (let i = 0; i < files.length; i++) {
                    results.push(
                        await deliverFile(
                            files[i].filename,
                            files[i].bytes,
                            r.mime,
                            undefined,
                            undefined,
                            i === 0,
                        ),
                    )
                }
                const first = results[0]
                if (first.via === 'tauri') {
                    const dir =
                        first.path.slice(0, first.path.lastIndexOf('/')) ||
                        first.path
                    pushToast(
                        files.length > 1
                            ? `Exported ${files.length} pages → ${dir}`
                            : `Exported → ${first.path}`,
                    )
                } else {
                    pushToast(
                        files.length > 1
                            ? `Exported ${files.length} pages to Downloads`
                            : `Exported ${r.filename} to Downloads`,
                    )
                }
            }
        } catch (e) {
            pushFailureToast(`Export failed: ${(e as Error).message}`, e)
        } finally {
            setBusy(false)
        }
    }

    const formatToggle = () => (
        <SegmentedToggle
            options={formats().map(f => ({
                id: f,
                label: LABEL[f],
                title: `Export as ${LABEL[f]}`,
            }))}
            value={format()}
            onChange={pickFormat}
        />
    )
    const exportButton = () => (
        <IconTextButton
            icon="Download"
            primary
            disabled={busy()}
            onClick={doExport}
        >
            export
        </IconTextButton>
    )

    return (
        <div ref={root} class={styles.exp}>
            <ViewBar
                identity={
                    <Crumb icon="Share">
                        <BarLabel long="export" />
                    </Crumb>
                }
                locus={
                    // The first thing the bar sheds: the rail's "from" field names the file too.
                    <div data-bar-drop="4" data-bar-menu-label="source">
                        <Readout parts={[srcPath()]} />
                    </div>
                }
                facet={formatToggle()}
                readouts={
                    <>
                        <Show when={rendering()}>
                            <Readout parts={['rendering…']} />
                        </Show>
                        <Show when={showsPdf() && pdfPageCount() > 0}>
                            <PageReadout
                                current={pdfPage}
                                count={pdfPageCount}
                                onGo={i => pdfController?.scrollToPage(i)}
                            />
                        </Show>
                        <Show when={readouts().length > 0}>
                            <Readout parts={readouts()} />
                        </Show>
                    </>
                }
                config={
                    <Show when={showsPdf()}>
                        <PdfZoom
                            zoom={pdfZoom.zoom}
                            onZoomBy={pdfZoom.stepBy}
                            onFit={pdfZoom.fit}
                        />
                    </Show>
                }
                actions={exportButton()}
            />

            <div class={styles['exp-body']}>
                <div
                    class={styles['exp-desk']}
                    classList={{ [styles['desk-pdf']]: showsPdf() }}
                >
                    <Show
                        when={!result.error}
                        fallback={
                            <Text
                                as="div"
                                inherit
                                class={styles['export-empty']}
                            >
                                Preview failed:{' '}
                                {previewFailure()?.message}
                            </Text>
                        }
                    >
                        <Show
                            when={shown()}
                            fallback={
                                <div class={styles['export-empty']}>
                                    <Loading>Rendering preview…</Loading>
                                </div>
                            }
                        >
                            {r => (
                                <Show
                                    when={pdfLoad()}
                                    fallback={
                                        <div
                                            class={styles['exp-paper']}
                                            classList={{
                                                [styles['paper-wide']]:
                                                    isBase() &&
                                                    mode() === 'visual',
                                            }}
                                            data-export-sheet
                                            // The sheet's fill follows the CHOSEN export theme, not
                                            // the app's live scope: print-paper cream for "light", the
                                            // app's active --bg for "dark" — same source as
                                            // THEME_SWATCH.dark above. On the cream the app's ink
                                            // tokens are re-scoped from the export palette
                                            // (sheetInk.ts): the app's own --fg is 1.18:1 on it in
                                            // ink. Dark IS the app's scope, so it sets none.
                                            style={{
                                                '--paper-bg':
                                                    theme() === 'dark'
                                                        ? 'var(--bg)'
                                                        : SHEET_PAPER,
                                                ...(theme() === 'light'
                                                    ? sheetInkVars(
                                                          readThemePalette(
                                                              'light',
                                                              inks,
                                                          ),
                                                      )
                                                    : {}),
                                            }}
                                        >
                                            <Show
                                                when={r().previewImg}
                                                fallback={
                                                    <iframe
                                                        class={
                                                            styles[
                                                                'export-frame'
                                                            ]
                                                        }
                                                        sandbox="allow-same-origin"
                                                        srcdoc={
                                                            r().previewHtml ??
                                                            ''
                                                        }
                                                    />
                                                }
                                            >
                                                <img
                                                    class={styles['export-img']}
                                                    src={r().previewImg}
                                                    alt="preview"
                                                />
                                            </Show>
                                        </div>
                                    }
                                >
                                    {load => (
                                        <div
                                            class={styles['export-pdf']}
                                            data-export-pdf
                                            ref={pdfZoom.attach}
                                        >
                                            <PdfPages
                                                load={load()}
                                                zoom={pdfZoom.zoom()}
                                                initialPosition={pdfPosition()}
                                                onPosition={setPdfPosition}
                                                onPageCount={setPdfPageCount}
                                                onCurrentPage={setPdfPage}
                                                controller={c => (pdfController = c)}
                                            />
                                        </div>
                                    )}
                                </Show>
                            )}
                        </Show>
                    </Show>
                </div>

                <div class={styles.exppanel}>
                    <TabScope>
                        {/* How it looks: the format's own options first, then the theme every
                            format shares. */}
                        <div class={styles['opt-group']}>
                            <Show when={format() === 'pdf'}>
                                <SettingsField label="font size">
                                    <Select
                                        class={styles['size-select']}
                                        value={String(pdfFontSize())}
                                        options={PDF_FONT_SIZES.map(sz => ({
                                            value: String(sz),
                                            label: `${sz}pt`,
                                        }))}
                                        onChange={v => setPdfFontSize(Number(v))}
                                    />
                                </SettingsField>
                            </Show>
                            <SettingsField label="theme">
                                <div class={styles.fopts}>
                                    <For each={THEMES}>
                                        {t => (
                                            <ChipToggle
                                                selected={theme() === t}
                                                onToggle={() => setTheme(t)}
                                            >
                                                <Swatch
                                                    static
                                                    color={THEME_SWATCH[t]}
                                                    class={styles['theme-swatch']}
                                                />
                                                {THEME_LABEL[t]}
                                            </ChipToggle>
                                        )}
                                    </For>
                                </div>
                            </SettingsField>
                        </div>

                        {/* What goes in: a base's rendered view or its flat table (and the calendar's
                            window), or a plain note's frontmatter and markdown markers. A base's own
                            frontmatter is config, never content, so a base never gets those two. */}
                        <Show
                            when={isBase() || ext(srcPath()) === 'md'}
                        >
                            <div class={styles['opt-group']}>
                                <Show when={isBase()}>
                                    <SettingsField label="content">
                                        <div class={styles.fopts}>
                                            <For each={MODES}>
                                                {m => (
                                                    <ChipToggle
                                                        selected={mode() === m}
                                                        icon={MODE_ICON[m]}
                                                        onToggle={() => pickMode(m)}
                                                    >
                                                        {MODE_LABEL[m]}
                                                    </ChipToggle>
                                                )}
                                            </For>
                                        </div>
                                    </SettingsField>
                                </Show>
                                <Show when={showCalendar()}>
                                    <SettingsField label="span">
                                        <div class={styles.fopts}>
                                            <For each={SPANS}>
                                                {s => (
                                                    <ChipToggle
                                                        selected={calSpan() === s}
                                                        onToggle={() => pickSpan(s)}
                                                    >
                                                        {SPAN_LABEL[s]}
                                                    </ChipToggle>
                                                )}
                                            </For>
                                        </div>
                                    </SettingsField>
                                    <SettingsField label="starts">
                                        <div class={styles['path-row']}>
                                            <DateFieldEditor
                                                className={styles['path-input']}
                                                value={calStart()}
                                                placeholder="today"
                                                onCommit={v => setCalStart(v ? String(v) : '')}
                                            />
                                            <Show when={calStart()}>
                                                <IconTextButton
                                                    icon="RotateCcw"
                                                    onClick={() => setCalStart('')}
                                                >
                                                    today
                                                </IconTextButton>
                                            </Show>
                                        </div>
                                    </SettingsField>
                                </Show>
                                <Show when={!isBase()}>
                                    <SettingsField label="include">
                                        <div class={styles.fopts}>
                                            <ChipToggle
                                                selected={includeFrontmatter()}
                                                onToggle={() =>
                                                    setIncludeFrontmatter(
                                                        !includeFrontmatter(),
                                                    )
                                                }
                                            >
                                                frontmatter
                                            </ChipToggle>
                                            <ChipToggle
                                                selected={showMarkdownSyntax()}
                                                onToggle={() =>
                                                    setShowMarkdownSyntax(
                                                        !showMarkdownSyntax(),
                                                    )
                                                }
                                            >
                                                markdown syntax
                                            </ChipToggle>
                                        </div>
                                    </SettingsField>
                                </Show>
                            </div>
                        </Show>

                        {/* Where it goes: source and destination, then exactly what lands there, then
                            the action that writes it. */}
                        <div class={styles['exp-files']}>
                            <SettingsField label="from">
                                <PathField
                                    value={srcDraft()}
                                    onInput={setSrcDraft}
                                    onCommit={commitSrc}
                                    onBrowse={browseSource}
                                    placeholder="vault path, e.g. notes/idea.md"
                                    label="Export from"
                                />
                            </SettingsField>
                            <SettingsField label="to">
                                <PathField
                                    value={destFolder()}
                                    onInput={v => {
                                        setDestFolder(v)
                                        saveLs(DEST_KEY, v.trim())
                                    }}
                                    onBrowse={browseDest}
                                    placeholder="Downloads"
                                    label="Export to"
                                />
                            </SettingsField>
                            <div class={styles['exp-commit']}>
                                {/* Wraps rather than truncates: the file names are the point of the line. */}
                                <Text as="div" size="ui" class={styles['exp-writes']}>
                                    writes{' '}
                                    <For each={writes()}>
                                        {(f, i) => (
                                            <>
                                                {i() > 0 ? ' … ' : ''}
                                                <Text as="span" inherit class={styles.fname}>
                                                    {f}
                                                </Text>
                                            </>
                                        )}
                                    </For>{' '}
                                    → {destLabel()}
                                </Text>
                                {exportButton()}
                            </div>
                        </div>
                    </TabScope>
                </div>
            </div>
        </div>
    )
}
