// app/src/Editor.tsx
import {
    createEffect,
    createMemo,
    createResource,
    createSignal,
    getOwner,
    on,
    onCleanup,
    onMount,
    runWithOwner,
    Show,
    untrack,
} from 'solid-js'
import { emitNoteEvent } from './mods/noteEvents'
import { EditorView, keymap, lineNumbers } from '@codemirror/view'
import { EditorState, Compartment, Text, type Extension, type Line } from '@codemirror/state'
import {
    defaultKeymap,
    history,
    historyKeymap,
} from '@codemirror/commands'
import {
    startCompletion,
    acceptCompletion,
    closeBracketsKeymap,
} from '@codemirror/autocomplete'
import { openSearchPanel, searchPanelOpen } from '@codemirror/search'
import { yaml } from '@codemirror/lang-yaml'
import {
    syntaxHighlighting,
    HighlightStyle,
    indentUnit,
} from '@codemirror/language'
import { tags as t } from '@lezer/highlight'
import { api, apiBase } from './api'
import { vaultTree } from './treeStore'
import { vaultRoot } from './vaultRoot'
import { attachmentTarget } from './attachmentPath'
import { lastChange, onServerChange } from './serverVersion'
import { touchesPath } from './movedPath'
import { isUnder } from './fileTreeOps'
import { beforeMove, peekNoteCache, primeNoteCache, readNoteCached } from './noteCache'
// The shared markdown reading+writing stack (live preview + markdown + autocomplete + math +
// bold/italic), also mounted inside table cells — see cellEditorExtensions.ts.
import { markdownEditingExtensions } from './editor/cellEditorExtensions'
import { requestRelint } from './editor/relint'
import {
    notePathFacet,
    noteNamesFacet,
    tagNamesFacet,
} from './editor/tableState'
import { foldBlocks } from './editor/foldBlocks'
import { queryBlock, queryScrollPinActive } from './editor/queryBlock'
import { BaseView } from './bases/BaseView'
import { blockHeightRecorder } from './editor/blockHeightRecorder'
import { graphBlock } from './editor/graphBlock'
import { liveGraphBlock } from './editor/liveGraphBlock'
import { pageWidth } from './editor/pageWidth'
import { diagramBlock } from './editor/diagramBlock'
import { buttonBlock } from './editor/buttonBlock'
import { drawBlockExtension } from './editor/drawBlock'
import {
    CONTENT_PAD_BOTTOM,
    SCROLL_PAD_VAR,
    drawScrollSpace,
} from './editor/drawScrollSpace'
import { taskFold, reorderAroundLine } from './editor/taskFold'
import { embedBlock, type MountNote } from './editor/embedBlock'
import { imageClicks } from './editor/imageClicks'
import { openDrawnImage } from './ui/openImage'
import { openExternalUrl } from './appWindow'
import { mountSolidSoon } from './editor/solidWidget'
import { wikilinkOpenPath } from './editor/wikilink'
import { isBaseText } from '../../core/src/bases/baseFile'
import type { QueryBlock } from '../../core/src/bases/types'
import { embedPlaceFacet, type EmbedPlace } from './editor/embedPlace'
import {
    embeddedNotePath,
    embedKey,
    embedProblem,
    intakePaths,
    markupFor,
} from './editor/embedSpec'
import { createFileGone } from './editor/fileGone'
import { absentNoteLine } from './editor/absentNote'
import { isMissingLink } from './editor/missingLink'
import { partGone, sectionAt, shownPart, showPart, showPartInColumn } from './editor/showPart'
import { openNote } from './ui/openNote'
import NoteEmbed from './editor/NoteEmbed'
import { completionTheme } from './editor/completionDisplay'
import { datePropertyPicker } from './editor/datePickerExtension'
import { completionIconNames } from './icons/iconLibrary'
import { settingsCompletion, type VaultPath } from './editor/settingsComplete'
import { aiLines, aiLinesInColumn } from './editor/aiLines'
import { HEAD_CHARS, headingRepeatingTitle, showsTitle } from './editor/titleHeading'
import { deriveTitle } from './noteTitleOps'
import { editorContextMenu } from './editor/contextMenu'
import { addCommentCommand, noteComments } from './editor/comments'
import CommentMargin from './editor/CommentMargin'
import { render } from 'solid-js/web'
import { harperSpellcheck } from './editor/harper'
import { yamlSchema, isInFrontmatter } from './editor/yamlSchema'
import { frontmatterBodyRange } from './editor/frontmatterUtils'
import { hideFrontmatter } from './editor/hideFrontmatter'
import { minimalChange, normalizeFrontmatterSpacing } from './editor/normalizeFrontmatter'
import { isConfigBuffer, isSettingsBuffer } from './editor/settingsBuffer'
import { useTabStop } from './ui/tabScopeContext'
import { configHelp, configLanguage, indentIn } from './editor/configHelp'
import type { ConfigFormat } from './editor/configText'
import type { JsonSchema } from './editor/jsonSchema'
import { InkOverlay } from './editor/InkOverlay'
import { settingsSchemaFor } from '../../core/src/schema/themedSettingsSchema'
import { customThemes, customThemeOverrides } from './customThemes'
import { propertySchemas, noteSchemaForText } from './propertyRegistry'
import { findHeadingLineIndex, knownBasePaths, pickBasePath, type NoteCandidate } from './editor/wikilink'
import { findBlockLines } from '../../core/src/noteSection'
import type { MemoryCandidate } from '../../core/src/memoryRef'
import { takePendingAnchor, clearPendingAnchor } from './pendingAnchor'
import { clampLineAnchor, parseInkAnchor, parseLineAnchor } from './editor/lineAnchor'
import { placeBesideInk } from './editor/ink/inkBlocks'
import { takePendingCursor } from './pendingCursor'
import { awaitedCaret, holdsCaret, leaveCaret, restoreCaret } from './editor/caretCarry'
import { pointInDropRect, type NativeDragDetail } from './nativeDrop'
import {
    basename,
    filePathsFromTransfer,
    isHeicName,
    jpegNameFor,
} from './fileIntake'
import { claimNativeDrop } from './nativeDropRouting'
import {
    planDrop,
    pasteboardFromTransfer,
    bytesFromBase64,
    type DragPasteboard,
    type DropAction,
} from './dropIntake'
import { settings } from './settings'
import { themeOfFile } from './fileTheme'
import { matchesKeybinding } from './keybindings'
import { findExtension } from './editor/findPanel'
import { settingsFind } from './editor/settingsFind'
import FindHint from './editor/FindHint'
import {
    settingsKeymapCompartment,
    type SettingsBinding,
} from './editor/settingsKeymap'
import { wrapSelection } from './editor/wrapSelection'
import { pushToast, pushFailureToast } from './ui/ToastHost'
import {
    registerEditor,
    trackEditor,
    unregisterEditor,
    setEditorFlush,
} from './editorRegistry'
import {
    saveScroll,
    saveScrollSnapshot,
    loadScroll,
    loadScrollSnapshot,
} from './scrollMemory'
import { loadPaneScroll, savePaneScroll } from './paneScrollMemory'
import { usePaneChrome } from './ui/paneChrome'
import {
    anchorSpot,
    isNoteScrollSpot,
    snapshotOfSpot,
    spotOfSnapshot,
} from './editor/scrollSpot'
import { noteTitleWidget } from './editor/noteTitleWidget'
import { wholeText } from './editor/noteTitleField'
import {
    insertEmbedsInTableCell,
    tableCellDropTargetAtPoint,
    tableFindHighlight,
    tableSelectionGuard,
    tableUndoSelectionGuard,
    tableMergeUndo,
    hasActiveCellEdit,
} from './editor/tableWidget'
import { baseAfterSave, threeWayMerge } from './editor/saveReconcile'
import { createBufferSaver } from './editor/bufferSaver'
import { deletedSince, followMoves, moveMark, renamedSince } from './editor/moveTrail'
import { originOf } from './fileOrigin'
import {
    clearPendingEdit,
    createStashLedger,
    landStash,
    pendingEditKey,
    planRecovery,
    readPendingEdit,
    stashPendingEdit,
    sweepPendingEdits,
} from './editor/pendingEdit'
import { flushForUnload } from './editor/unloadFlush'
import { rebuildSeed } from './editor/rebuildSeed'
import { listUntilChange } from './editor/listUntilChange'
import { holdScrollTop, overFrames } from './editor/holdScroll'
import {
    ExternalReload,
    externalReconcileSpec,
} from './editor/reconcileDispatch'
import { decideSseReconcile } from './editor/sseReconcile'
import { mapReaderAnchor } from './editor/readerAnchor'
import { noteLinkClicks } from './editor/linkClicks'
import {
    fitContentTheme,
    hideTrailingBlankLineTheme,
    insetTheme,
    noteProseTheme,
    panelTheme,
} from './editor/noteProseTheme'
import { autoCloseBrackets } from './editor/autoCloseBrackets'
import { MATH_FIELD_KEYBINDINGS } from './editor/mathFields'
import { indentLines, outdentLines } from './editor/listIndent'
import { cursor } from './editor/cursorTheme'
import { noteEditorAt, noteViewOf, stillThere, takesEdits, takesParts } from './editor/columnHost'
import { moveText } from './editor/moveText'
import { dictationSpot } from './editor/dictationSpot'
import { stopOnDismiss } from './voice/dictationKeys'
import { recordError } from './recordError'
import { glideScroll, instantScroll } from './editor/glideScroll'

// ExternalReload + externalReconcileSpec live in editor/reconcileDispatch.ts (shared,
// unit-tested): the annotation lets the autosave listener skip disk-pulled reloads, and
// the spec builder also marks them addToHistory:false so undo never restores a disk
// snapshot (#46 — that was the "file autoreverts on cmd+z" data loss).

// Prose font/size and selection tint come from CSS variables (set by App.tsx from
// the Appearance settings), so they update live without rebuilding the editor.
const editorTheme = EditorView.theme({
    // Prose reads in the mono prose font near --fg with a soft tone (design: color-mix(hi 86%, lo)),
    // centered in the redesign's --note-column prose column. The editor's own ground is --editor (a
    // dedicated paper tone, distinct from the app's --bg chrome), not a transparent pass-through.
    // Prose ink, face, size and row come from noteProseTheme (shared with read-only note views).
    '&': {
        // the theme's paper, if it has one, on the editor's ground (ui/Paper)
        background: 'var(--clear-ground, var(--paper-layer) var(--editor))',
        height: '100%',
    },
    // Center the gutter + content TOGETHER (justify-content on the flex scroller) rather
    // than centering .cm-content alone — otherwise the line-number gutter stays pinned to
    // the far left while the text floats to the middle, leaving a huge empty indent.
    // `overflowAnchor: none` stops the browser's scroll-anchoring from bumping scrollTop when
    // live-preview widgets above the viewport change height (reveal/fold) — that drift is what
    // could nudge a restored position toward the bottom on a tab return; our scroll-restore owns it.
    // Line-height is --prose-row (global.css :root): a multiple of the app's row unit (--row-h), NOT
    // of the font size — editor.lineHeight (--prose-line-height) defaults to 1.25, so prose lines land
    // on a 1.25x multiple of --row-h (18px). Chat messages and the terminal read the same token.
    '.cm-scroller': {
        // The prose face, size and row are noteProseTheme's (editor/noteProseTheme.ts).
        overflow: 'auto',
        overflowAnchor: 'none',
        justifyContent: 'center',
        padding: '0 40px',
    },
    // The horizontal reading-column inset lives on the SCROLLER (padding), NOT on
    // .cm-content. If it were content padding, CodeMirror's drawSelection would paint
    // multi-line selection across that padding too — a "phantom indent" left of the
    // text. Keeping .cm-content flush to the text column means the selection box IS the
    // text column. (Don't set position:relative here — it corrupts CM's selection-rect
    // geometry.) Code line numbers hang at -2.7em into the scroller padding.
    // The trailing 80px is CONTENT_PAD_BOTTOM, read through a custom property so DRAW MODE can
    // lengthen it without a second, competing `.cm-content` rule (editor/drawScrollSpace.ts —
    // which is also where the reasoning for padding-vs-anything-else lives). Outside draw mode
    // nothing sets the property, so this resolves to exactly the 80px it always was.
    '.cm-content': {
        padding: `8px 0 var(${SCROLL_PAD_VAR}, ${CONTENT_PAD_BOTTOM}px)`,
        maxWidth: 'var(--note-column)',
        width: '100%',
        boxSizing: 'border-box',
    },
    '.cm-content ::selection': {
        backgroundColor: 'var(--selection)',
    },
    // CodeMirror's baseTheme paints the drawSelection layer (`.cm-selectionBackground`) with
    // high-specificity selectors: the UNFOCUSED range via `&light .cm-selectionBackground`
    // (#d9d9d9 — a near-invisible pale gray on light themes) and the FOCUSED range via
    // `&.cm-focused > .cm-scroller > .cm-selectionLayer .cm-selectionBackground` (pale lavender),
    // both at (0,2,0)/higher specificity. A plain ".cm-selectionBackground" (also (0,2,0)) only
    // wins the UNFOCUSED tie by source order — fragile — so raise our specificity to reliably keep
    // the accent tint whether or not the editor holds focus. This matters for Cmd+F: while the find
    // input has focus the editor is UNFOCUSED, so the match's "selection" must not fall back to the
    // invisible gray. (Match the exact focused selector too so the accent tint wins while focused.)
    '.cm-selectionLayer .cm-selectionBackground': {
        backgroundColor: 'var(--selection)',
    },
    '&.cm-focused > .cm-scroller > .cm-selectionLayer .cm-selectionBackground':
        {
            backgroundColor: 'var(--selection)',
        },
    '.cm-gutters': {
        backgroundColor: 'transparent',
        border: 'none',
        color: 'color-mix(in srgb, var(--fg) 35%, transparent)',
    },
    // The autocomplete popup styling lives in the shared `completionTheme` (editor/completionDisplay.ts)
    // so the note editor and the card editor render an identical popup. It's added in `base` below.
})

// Config buffers (.settings, settings.yaml) are CODE, not prose: monospace, at the MONO size, on
// the same row rhythm a note uses. !important so it beats editorTheme's prose font (CM facet
// precedence is earlier-wins, and editorTheme comes first in the array).
//
// THE SIZE RESET IS THE POINT AND WAS MISSING. This theme used to override only the family and the
// line-height, so a config buffer kept editorTheme's `--prose-font-size` — which is
// `--editor-font-size * --prose-scale`, and --prose-scale is an OPTICAL COMPENSATION FOR THE
// SERIF (per face: Lora needs ~4% more nominal px to read the same size as the mono — 1.04 —
// IBM Plex Serif none, Libron 0.97). Applied to Monaspace it is not a compensation, it is just too big, so
// under Lora `.settings` rendered at 14.04px
// (17.28px under the previous 1.28 scale) against 13.5px mono everywhere else in the app. A
// pull-back has to move the size with the family or it only half-lands.
//
// Row rhythm, not a bare ratio: `1.55` on the old oversized text happened to land near a note's
// 27px row, so shrinking the text to 13.5px would have taken the leading down to ~21px with it and
// made the file MORE cramped, not less. Sharing the note's expression keeps the row height put
// while the text comes down to size.
const codeFontTheme = EditorView.theme({
    '.cm-scroller': {
        fontFamily: 'var(--ui-font-stack) !important',
        fontSize: 'var(--editor-font-size) !important',
        lineHeight: 'var(--prose-row)',
    },
})

// YAML syntax colors pulled from the app theme so config files (settings.yaml)
// read as part of the app, not a generic code editor. Tints follow the Bismuth
// redesign: keys = accent, strings = green, numbers = gold, booleans = violet,
// comments = faint italic, structural punctuation = faint.
const yamlHighlight = HighlightStyle.define([
    {
        tag: [t.comment, t.lineComment, t.blockComment],
        color: 'var(--faint)',
        fontStyle: 'italic',
    },
    {
        tag: [t.propertyName, t.definition(t.propertyName)],
        color: 'var(--accent)',
    },
    { tag: [t.bool, t.atom, t.keyword], color: 'var(--violet)' },
    { tag: [t.number, t.integer, t.float], color: 'var(--gold)' },
    { tag: [t.string, t.special(t.string)], color: 'var(--green)' },
    {
        tag: [t.separator, t.punctuation, t.bracket, t.brace],
        color: 'var(--faint)',
    },
])

// Whether a drag currently in flight started somewhere inside this app (any pane, any editor,
// a calendar chip) rather than outside the window. Module-level: a drag can start in one editor
// instance and be dropped on another, or on a non-editor pane, so this can't live per-Editor.
let internalAppDrag = false

// What a stashed buffer's key is scoped by: the vault's root path, which is the same on every launch
// (a backend address is not: the desktop sidecar picks a new port each time). Fetched once; until it
// arrives, or where the backend cannot say, the backend address stands in.
let stashScope: string | undefined
let stashScopeReady: Promise<void> | undefined
function ensureStashScope(): Promise<void> {
    stashScopeReady ??= vaultRoot()
        .then(root => {
            if (root) stashScope = root
            else stashScopeReady = undefined // the backend could not say: ask again next time
        })
        .then(() => {
            // Stashes of notes nobody reopened go once they are old; the scan runs once per launch.
            sweepPendingEdits(typeof localStorage === 'undefined' ? undefined : localStorage)
        })
    return stashScopeReady
}

// Vault template paths, for the settings.yaml `template:` autocomplete.
const templatePaths = listUntilChange(
    () => api.templates().then(ts => ts.map(t => t.path)),
    onServerChange,
)

// Vault paths (folders + files) for the settings.yaml `path`-typed value autocomplete
// (e.g. dailyNotes `folder:`). Maps /tree entries to the {path, kind} shape rankPaths wants.
const vaultPaths = listUntilChange<VaultPath>(
    () => api.tree().then(entries => entries.map(e => ({ path: e.path, kind: e.kind }))),
    onServerChange,
)

// Filesystem paths for `scope:"fs"` value autocomplete (e.g. daemon `home:`). Unlike
// the vault tree, the candidate set depends on the partial path being typed, so this
// queries the backend per keystroke (it must readdir the real filesystem) rather than
// caching a fixed list. The completion source awaits the returned promise.
function fsPaths(value: string, only?: 'dir' | 'file'): Promise<VaultPath[]> {
    return api.listDir(value, only).catch(() => [])
}

// --- Attachment intake (paste / drag-drop) ----------------------------------
// Pasted clipboard images and dropped media files are COPIED into the vault's
// attachment folder (the default; ⌥-drop or attachments.onDrop:"reference" inserts a
// bare name instead) and an `![[basename]]` embed is inserted at the cursor. Resolution
// is filename-first server-side, so inserting the basename keeps the link portable.
const MIME_EXT: Record<string, string> = {
    'image/png': 'png',
    'image/jpeg': 'jpg',
    'image/gif': 'gif',
    'image/webp': 'webp',
    'image/svg+xml': 'svg',
    'image/avif': 'avif',
    'image/bmp': 'bmp',
}
const extFromMime = (mime: string): string =>
    MIME_EXT[mime] ?? (mime.split('/')[1] || 'bin')

// Every dropped file is accepted; `markupFor` decides which markup it gets. HEIC is a plain link:
// Chromium can't decode it, so a copy is transcoded to JPEG on the way in.

/** Filename for a pasted clipboard image from the naming template (e.g. "Pasted image 20260603143012.png"). */
function pastedImageName(ext: string): string {
    const d = new Date()
    const p = (n: number) => String(n).padStart(2, '0')
    const stamp = `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`
    const tmpl = settings.attachments.naming || 'Pasted image {timestamp}'
    return `${tmpl.replace('{timestamp}', stamp)}.${ext}`
}

/** Insert an `![[..]]` / `![](..)` embed on its OWN line and drop the caret on the new line
 *  BELOW it. embedBlock reveals raw source while the caret is on the embed's line, so leaving
 *  the caret on the embed (the default for a plain insert) flashes the raw `![[name]]` until you
 *  click away (B15). Inserting a trailing newline + parking the caret past it renders the widget
 *  immediately, and keeping the embed alone on its line keeps it standalone (→ resizable, B16/B18).
 *  A leading newline is prepended when the caret isn't already at the start of an empty line. */
function insertEmbedStandalone(view: EditorView, embed: string): void {
    const { from, to } = view.state.selection.main
    const line = view.state.doc.lineAt(from)
    // Need a fresh line for the embed unless the caret is at the very start of an empty line.
    const atLineStart = from === line.from
    const lineEmptyBefore = view.state.sliceDoc(line.from, from).trim() === ''
    const lead = atLineStart && lineEmptyBefore ? '' : '\n'
    const insert = lead + embed + '\n'
    view.dispatch({
        changes: { from, to, insert },
        selection: { anchor: from + insert.length },
    })
}

/** Where the caret should land after a task-block reorder replaces [ch.from, ch.to] with
 *  `ch.insert`: on the SAME logical line it was on, at the same column. reorderTaskBlocks is a
 *  STABLE partition (open tasks keep order, then resolved keep order), so the caret's line text
 *  reappears in the reordered block — we match it by text + occurrence index to handle duplicate
 *  lines. Without this, CodeMirror maps an inside-block caret to the block start, yanking it away
 *  from the line the user just typed/checked (B12). */
function caretAfterReorder(
    state: EditorState,
    head: number,
    caretLine: Line,
    ch: { from: number; to: number; insert: string },
): number {
    if (head < ch.from || head > ch.to) return head // caret outside the reordered block — CM maps it fine
    const col = head - caretLine.from
    const origLines = state.doc.sliceString(ch.from, ch.to).split('\n')
    const caretIdx = caretLine.number - state.doc.lineAt(ch.from).number
    // Which occurrence of this line's text is the caret on (1-based), counting within the block.
    let occ = 0
    for (let i = 0; i <= caretIdx && i < origLines.length; i++)
        if (origLines[i] === caretLine.text) occ++
    const newLines = ch.insert.split('\n')
    let seen = 0,
        newIdx = -1
    for (let i = 0; i < newLines.length; i++)
        if (newLines[i] === caretLine.text && ++seen === occ) {
            newIdx = i
            break
        }
    if (newIdx < 0) return ch.from // shouldn't happen for a stable partition; fall back to block start
    let off = 0
    for (let i = 0; i < newIdx; i++) off += newLines[i].length + 1 // +1 for each rejoined "\n"
    return ch.from + off + Math.min(col, newLines[newIdx].length)
}

/** Read a file's bytes, copy them into the attachment folder, and return the `![[basename]]`
 *  embed to insert (or null on failure — toasts instead of escaping as an unhandled
 *  rejection). The arrayBuffer() read is INSIDE the try so an unreadable blob is handled too.
 *  Shared by the note-body insert and the table-cell insert (#30) so both use one upload path. */
async function uploadEmbed(
    file: Blob,
    fileName: string,
    notePath: string | null,
): Promise<string | null> {
    try {
        let bytes = await file.arrayBuffer()
        let name = fileName
        // A photo out of Finder is almost always HEIC, which Chromium cannot decode — store the
        // JPEG instead so the note renders it on every platform. Backend-side (POST /convert/heic).
        // A failed transcode keeps the original bytes: the file still lands in the vault as a
        // linkable attachment rather than the drop being lost.
        if (isHeicName(name)) {
            try {
                bytes = await api.convertHeic(bytes)
                name = jpegNameFor(name)
            } catch (e) {
                pushFailureToast(`Couldn't convert ${basename(fileName)} to JPEG — saved as-is`)
                console.error('heic conversion failed', e)
                recordError('heic conversion failed', e)
            }
        }
        const finalPath = await api.uploadAsset(
            attachmentTarget(
                settings.attachments.folder,
                basename(name),
                notePath,
            ),
            bytes,
        )
        return markupFor(finalPath)
    } catch (e) {
        pushFailureToast(`Couldn't save attachment: ${(e as Error).message}`, e)
        return null
    }
}

/** Upload a file into the attachment folder, then insert its embed at the cursor. */
async function uploadAndInsert(
    view: EditorView,
    file: Blob,
    fileName: string,
    notePath: string | null,
): Promise<void> {
    const embed = await uploadEmbed(file, fileName, notePath)
    // Insert on its own line with the caret BELOW so the embed renders immediately (no raw flash,
    // B15) and stays standalone (→ resizable, B16/B18).
    if (embed) insertEmbedStandalone(stillThere(view), embed)
}

/** Put `embeds` in the table cell a drop landed on, or in the note's body when the table is gone. A
 *  note that stopped taking edits while the files were saved gets nothing, and is told so. */
function placeInCell(view: EditorView, target: { from: number; r: number; c: number }, embeds: string[]): void {
    if (view.dom.isConnected && !takesEdits(view.state)) {
        pushToast(`Saved, but not put in the table: ${embeds.join(', ')}`)
        return
    }
    if (!view.dom.isConnected || !insertEmbedsInTableCell(view, target.from, target.r, target.c, embeds))
        for (const embed of embeds) insertEmbedStandalone(stillThere(view), embed)
}

/** Embed dropped files into a table cell (#30): upload each (unless `reference`, which keeps a
 *  bare `![[name]]`), then place all resulting embeds into the cell the drop landed on. Uploads
 *  are batched into ONE table edit so a multi-file drop never re-shifts the block mid-insert. If
 *  the table/cell has vanished by insert time, fall back to a note-body insert so the drop isn't
 *  lost. `target` (cell coordinate + block anchor) is captured SYNCHRONOUSLY in the drop handler. */
async function dropFilesIntoCell(
    view: EditorView,
    files: File[],
    notePath: string | null,
    reference: boolean,
    target: { from: number; r: number; c: number },
): Promise<void> {
    const embeds: string[] = []
    for (const f of files) {
        if (reference) embeds.push(markupFor(f.name))
        else {
            const embed = await uploadEmbed(f, f.name, notePath)
            if (embed) embeds.push(embed)
        }
    }
    if (embeds.length === 0) return
    placeInCell(view, target, embeds)
}

/** Native (Tauri) path drop INTO a table cell (#30): read each file's bytes, upload (unless
 *  `reference`, which keeps a bare `![[name]]`), and place the resulting embeds into the dropped-on
 *  cell — the native-path analog of `dropFilesIntoCell` (which takes browser `File`s). In the
 *  packaged app an OS drop reaches us ONLY via `bismuth-native-drag` (Tauri intercepts the DOM
 *  drop), so the table widget's own capture-phase drop handler never runs for a real file drag —
 *  this is the path that makes "drag an image into a cell" work in the real app. Uploads are batched
 *  into ONE table edit. Falls back to a note-body insert if the table/cell has vanished by insert
 *  time. Desktop-only (the fs-plugin import is never reached in a browser). */
async function embedNativePathsIntoCell(
    view: EditorView,
    paths: string[],
    notePath: string | null,
    reference: boolean,
    target: { from: number; r: number; c: number },
): Promise<void> {
    const embeds: string[] = []
    if (reference) {
        for (const p of paths) embeds.push(markupFor(p))
    } else {
        await readNativeFiles(paths, async (blob, name) => {
            const embed = await uploadEmbed(blob, name, notePath)
            if (embed) embeds.push(embed)
        })
    }
    if (embeds.length === 0) return
    // Same as dropFilesIntoCell: if the table/cell is gone by insert time, don't lose the drop.
    placeInCell(view, target, embeds)
}

/** Read each dragged OS file's bytes (Tauri fs plugin — paths are real on-disk paths from the
 *  native drag-drop handler) and hand it to `embed`, one at a time. Only reached under Tauri (the
 *  `bismuth-native-drag` event never fires in a browser), so the dynamic fs-plugin import is
 *  desktop-only. */
async function readNativeFiles(
    paths: string[],
    embed: (blob: Blob, name: string) => Promise<void>,
): Promise<void> {
    let readFile: (p: string) => Promise<Uint8Array>
    try {
        ;({ readFile } = await import('@tauri-apps/plugin-fs'))
    } catch (e) {
        pushFailureToast("Couldn't read dropped file — see console", e)
        console.error('fs plugin import failed', e)
        recordError('fs plugin import failed', e)
        return
    }
    for (const p of paths) {
        try {
            const bytes = await readFile(p)
            await embed(new Blob([bytes as BlobPart]), basename(p))
        } catch (e) {
            pushFailureToast(`Couldn't read ${basename(p)}`)
            console.error('native drop read failed', e)
            recordError('native drop read failed', e)
        }
    }
}

/** Embed dragged OS files through the SAME copy-into-attachments + insert flow as an HTML5 image
 *  drop; `reference` inserts their markup and copies nothing. */
async function embedNativePaths(
    view: EditorView,
    paths: string[],
    notePath: string | null,
    reference: boolean,
): Promise<void> {
    await intakePaths(paths, reference, {
        insert: markup => insertEmbedStandalone(stillThere(view), markup),
        copy: toCopy =>
            readNativeFiles(toCopy, (blob, name) =>
                uploadAndInsert(view, blob, name, notePath),
            ),
    })
}

/** Insert plain text at the current selection (used for a dropped link or dropped text — neither
 *  is an attachment, so no embed/upload path applies). */
function insertTextAtSelection(target: EditorView, text: string): void {
    const view = stillThere(target)
    const { from, to } = view.state.selection.main
    view.dispatch({
        changes: { from, to, insert: text },
        selection: { anchor: from + text.length },
        userEvent: 'input.drop',
    })
}

/** Carry out the `DropAction[]` a `planDrop` plan produced — the single funnel both the native
 *  (Tauri pasteboard) and DOM (browser `drop`) paths route a drag through once no OS file path is
 *  available. An empty plan means the drag carried nothing `planDrop` could read at all — toast
 *  rather than doing nothing silently. */
async function runDropActions(
    view: EditorView,
    actions: DropAction[],
    notePath: string | null,
): Promise<void> {
    if (actions.length === 0) {
        pushFailureToast("Couldn't read that drop")
        return
    }
    for (const action of actions) {
        switch (action.kind) {
            case 'paths':
                await embedNativePaths(
                    view,
                    action.paths,
                    notePath,
                    settings.attachments.onDrop === 'reference',
                )
                break
            case 'bytes':
                await uploadAndInsert(
                    view,
                    new Blob([bytesFromBase64(action.base64)]),
                    action.name,
                    notePath,
                )
                break
            case 'url-image':
                try {
                    const finalPath = await api.fetchAsset(
                        action.url,
                        attachmentTarget(
                            settings.attachments.folder,
                            basename(action.name),
                            notePath,
                        ),
                    )
                    insertEmbedStandalone(stillThere(view), markupFor(finalPath))
                } catch (e) {
                    pushFailureToast(`Couldn't download ${action.name}`)
                    console.error('asset fetch failed', e)
                    recordError('asset fetch failed', e)
                }
                break
            case 'link':
                insertTextAtSelection(view, action.url)
                break
            case 'text':
                insertTextAtSelection(view, action.text)
                break
        }
    }
}

/** Scroll a CodeMirror view to the ATX heading whose text matches `heading` (the anchor of a
 *  `[[File#Heading]]` link), placing the caret at its line start; a `^id` anchor selects that
 *  block instead. Reuses the same dispatch +
 *  EditorView.scrollIntoView primitive the find bar (findPanel.revealFrom) uses. Returns false
 *  when no heading matches, so the caller can fall through to the normal scroll-restore. The
 *  scroll glides (editor/glideScroll.ts) unless `instant`: a note opening at a heading lands
 *  there at once. */
function revealHeading(
    view: EditorView,
    heading: string,
    instant = false,
): boolean {
    const now = instant ? [instantScroll.of(null)] : []
    // Ink found by search shows the text it is drawn beside, with a caret only: a selected table turns into its
    // source. Untracked: this runs in the effect that builds the view, and a tracked read there builds it again
    // without the anchor.
    const fence = parseInkAnchor(heading)
    const beside = fence === null ? null : untrack(() => placeBesideInk(view, fence))
    if (beside !== null) {
        view.dispatch({
            selection: { anchor: beside },
            effects: [EditorView.scrollIntoView(beside, { y: 'center' }), ...now],
        })
        return true
    }
    // A line anchor (`[[Note#L12-L18]]`, lineAnchor.ts) selects those lines instead of a heading.
    const lines = parseLineAnchor(heading)
    if (lines) {
        const r = clampLineAnchor(lines, view.state.doc.lines)
        if (!r) return false
        const from = view.state.doc.line(r.from).from
        view.dispatch({
            selection: { anchor: from, head: view.state.doc.line(r.to).to },
            effects: [EditorView.scrollIntoView(from, { y: 'center' }), ...now],
        })
        return true
    }
    // A block anchor (`[[Note#^id]]`) selects the block marked `^id` (noteSection.ts).
    if (heading.startsWith('^')) {
        const r = findBlockLines(view.state.doc.toString().split('\n'), heading)
        if (!r) return false
        const from = view.state.doc.line(r.from + 1).from
        view.dispatch({
            selection: { anchor: from, head: view.state.doc.line(r.to).to },
            effects: [EditorView.scrollIntoView(from, { y: 'center' }), ...now],
        })
        return true
    }
    const plain = findHeadingLineIndex(
        view.state.doc.toString().split('\n'),
        heading,
    )
    // `Parent#Child` names a heading inside another's section (noteSection.ts).
    const nested = plain < 0 ? sectionAt(view.state.doc, heading) : null
    const idx = nested ? view.state.doc.lineAt(nested.from).number - 1 : plain
    if (idx < 0) return false
    const pos = view.state.doc.line(idx + 1).from
    view.dispatch({
        selection: { anchor: pos },
        effects: [
            EditorView.scrollIntoView(pos, { y: 'start', yMargin: 8 }),
            ...now,
        ],
    })
    return true
}

// open-completion / accept-completion / indent / outdent: rebindable via
// .settings (settings.keybindings), through editor/settingsKeymap.ts. Order
// matters — acceptCompletion returns false when no popup is open and the math field
// moves return false outside a formula, so both are tried before indent's Tab and a
// plain Tab still falls through to indenting.
const EDITOR_KEYBINDINGS: SettingsBinding[] = [
    { id: 'open-completion', run: startCompletion },
    { id: 'accept-completion', run: acceptCompletion },
    ...MATH_FIELD_KEYBINDINGS,
    { id: 'indent', run: indentLines },
    { id: 'outdent', run: outdentLines },
    // Config buffers carry no comments extension; the command returns false there.
    { id: 'add-comment', run: addCommentCommand },
    // Before the editor's own Escape, which would spend the key on dropping a selection. A completion
    // list still closes first.
    { id: 'ui-dismiss', run: stopOnDismiss },
]

export function Editor(props: {
    path: string | null
    initialText?: string
    onSaved: () => void
    noteNames: () => NoteCandidate[]
    memoryNames: () => MemoryCandidate[]
    tagNames: () => string[]
    /** Heading shown in place of the filename-derived note title. An ACCESSOR — the title widget
     *  is built once per path, so a value that settles later (a daemon page's subject arrives
     *  from a poll) would otherwise never reach the heading. Pairs with `titleReadOnly`: a title
     *  the file does not own must not rename the file when edited. */
    title?: () => string | undefined
    /** Render the note title display-only (no rename on commit, not editable, not tab-focusable). */
    titleReadOnly?: boolean
    /** Hide the YAML frontmatter (display only — the text is kept and saved). For buffers whose
     *  frontmatter belongs to a machine, e.g. a daemon page. Read once at view creation. */
    hideFrontmatter?: boolean
    /** Leave out the note title widget, for a host that shows the title itself (a daemon page's
     *  subject heads its whole thread, not just this body). Read once at view creation. */
    hideTitle?: boolean
    /** Grow to the document's height instead of filling the parent and scrolling inside, so the
     *  host can scroll the editor together with what follows it (a daemon page's reply thread).
     *  Read once at view creation. */
    fitContent?: boolean
    /** Set for a note shown inside another (`![[Name]]`), with `fitContent`: the notes around it
     *  (`embedKey`), outermost first, where it sits in the nearest one, and the part of it to show
     *  when not all of it (`![[Name#Heading]]`, `![[Name#^id]]`). Here the editor takes the width it is given without the page's own margins, and the
     *  pane's scroll spot, heading jumps and Tab landing stay with the outermost note. Read once at
     *  view creation. `onPartGone`: the part was taken out of the note while it showed. */
    within?: {
        notes: readonly string[]
        place: () => EmbedPlace | null
        section?: string
        onPartGone?: () => void
    }
    /** Display only: the user cannot type into the buffer, while programmatic updates (an
     *  external rewrite arriving over SSE) still land. For a buffer someone else writes, e.g. a
     *  daemon page's draft, which changes by replying, not by editing. Read once at view creation. */
    readOnly?: boolean
    /** Set for a config file that is not in the vault, edited as a draft: it is colored and helped like
     *  `.settings`, every edit goes to `onInput`, and nothing is read, saved or watched here. `path` only
     *  names it, and `initialText` is its text. The host saves it. Read once at view creation, but for
     *  `schema`, which may arrive later. */
    draft?: { format: ConfigFormat; schema: () => JsonSchema | null; onInput: (text: string) => void; label: string }
}) {
    let host!: HTMLDivElement
    let wrapper!: HTMLDivElement
    // The pane this editor sits in: its scroll spot is remembered per pane and across restarts
    // (paneScrollMemory.ts). Undefined outside a pane (a story, the inbox page).
    const paneChrome = usePaneChrome()
    const paneLeafId = props.draft ? undefined : paneChrome?.leafId
    const tabStop = useTabStop()
    const isConfig = (p: string | null): boolean => !!props.draft || isConfigBuffer(p)
    let view: EditorView | undefined
    let saveTimer: ReturnType<typeof setTimeout> | undefined
    // Debounce timer for the "sink a checked task below a newly-typed open one" reorder (B12).
    // Separate from the save timer so reordering and saving stay independent.
    let reorderTimer: ReturnType<typeof setTimeout> | undefined
    // The text of our most recent write to the current buffer. Used to recognize the
    // SSE echo of our own save even after we've typed further, so we don't reload the
    // (now-stale) on-disk content over in-flight edits. Reset when the buffer switches.
    let lastSavedText: string | undefined
    // True while the editor has local edits not yet flushed to disk (autosave is debounced).
    // The external-reload reconcile must NOT revert to disk during this window — disk is
    // stale and the pending save is about to overwrite it (this is what made table edits
    // "disappear on click-off, reappear on reload").
    let pendingSave = false
    // Saves asked for and not yet landed, whichever note they write. The reconcile below holds off
    // while one is running: until it lands, the file is older than the buffer, and a change event
    // for it (the echo of an earlier write, the notice of a rename) would read that older text
    // back over the buffer. Unlike `pendingSave`, which a flush clears the moment it asks for its
    // write, and a note switch or rename resets, this follows the write itself and never the path.
    let savesInFlight = 0
    // Bumped when the last of them lands, so the reconcile runs again against the latest change.
    const [savesLanded, setSavesLanded] = createSignal(0)
    // A change that touches this note arrived while a save was in flight; the reconcile reads the
    // file for it once the save lands, whichever change is the latest by then.
    let reloadHeldBack = false
    // Owns the on-disk content this buffer's local edits are a DELTA from (the merge anchor for a
    // save's three-way reconcile) and runs every save of the buffer, so a save started for a note
    // that has since been switched away from finishes against its own anchor and leaves the new
    // note's alone. The anchor is set on load and after every successful write/reconcile;
    // deliberately distinct from lastSavedText, which tracks what we last WROTE rather than what the
    // buffer started from. See bufferSaver.ts and saveReconcile.ts.
    const saver = createBufferSaver({
        read: path => api.read(path),
        write: (path, contents) => api.write(path, contents),
        writeChecked: (path, contents, baseText, from) => api.writeChecked(path, contents, baseText, { from }),
    })
    // The moves a save of this buffer follows are those made since it opened (editor/moveTrail.ts):
    // a save still writing when its note moves lands where the note went, not at the old path.
    let bufferMoveMark = moveMark()
    // Which stash a finished save may clear: only one made before the save was asked for.
    const stashes = createStashLedger()
    // #46: a disk pull (SSE reconcile or save-merge residue) arrived while a table cell was
    // mid-edit — reconciling then would rebuild the widget (eq() is serialize-based) and
    // destroy the cell's un-committed keystrokes, which live only in the cell's DOM until
    // the blur commit. The pull is deferred instead; the view's focusout listener releases
    // it (via cellBlurTick) the moment the cell stops being edited.
    let reloadDeferred = false
    const [cellBlurTick, setCellBlurTick] = createSignal(0)

    // Value-dedupe the path. props.path is read through a chain (active tab → pane tree →
    // leaf content) that re-emits whenever the tab object changes — e.g. on every pane
    // focus change. Without this memo the view effect below would re-run and rebuild the
    // CodeMirror view on each focus change, stealing focus mid-edit. The memo only emits
    // when the path string itself changes, so the view is rebuilt only on a real file switch.
    const currentPath = createMemo(() => props.path)

    // ── Draw mode (note ink) ──────────────────────────────────────────────────────────────
    // Toggled by the toggle-draw-mode keybinding (Escape also exits): the InkOverlay's live
    // canvas goes interactive over the text, and CodeMirror's user interaction is switched off
    // via an `editable` Compartment (NOT readOnly — programmatic dispatches like the SSE
    // external-reconcile and autosave-normalize must keep working). Owned at component scope,
    // outside the per-path view effect, so toggling never rebuilds the view; the view signal
    // lets the (Solid) overlay react to view rebuilds without living inside a CM extension.
    // Line wrapping switches in place: a rebuild would drop the undo history, of `.settings` most of all,
    // where the setting is changed.
    const wrapCompartment = new Compartment()
    const lineWrap = () => (settings.editor.lineWrapping ? EditorView.lineWrapping : [])
    createEffect(on(lineWrap, wrap => view?.dispatch({ effects: wrapCompartment.reconfigure(wrap) }), { defer: true }))
    const editableCompartment = new Compartment()
    // The second half of what draw mode reconfigures: endless scroll space below the end of the
    // note, so there is always fresh page to draw on. Empty outside draw mode — see
    // editor/drawScrollSpace.ts for why the space is content padding and not an overlay, a
    // spacer element or a scroll-margin. It rides the SAME dispatch as `editableCompartment`
    // below, for the same reason that one is owned here: toggling must not rebuild the view.
    const drawSpaceCompartment = new Compartment()
    const [drawMode, setDrawMode] = createSignal(false)
    const [cmView, setCmView] = createSignal<EditorView | undefined>(undefined)
    const isInkable = (p: string | null): p is string =>
        !!p && p.endsWith('.md') && !isSettingsBuffer(p)
    const setDraw = (on: boolean): void => {
        // `untrack`, and it is load-bearing rather than tidiness — this one read is what made
        // the comment above FALSE. `setDraw` is called from INSIDE the view-building effect
        // (`if (pathChanged) setDraw(false)`), so reading its own signal here reactively made
        // `drawMode` a DEPENDENCY of that effect: the user's first draw-mode toggle on a
        // freshly-opened note re-ran it, which destroys the CodeMirror view and builds a new
        // one. Measured in the running app — the view identity changed 7ms after the toggle,
        // once per note open (the subscription is only re-taken on a run where the path
        // changed), which is why it read as intermittent rather than as a rule.
        //
        // The rebuild was silent DATA LOSS, not a flicker: the new view was seeded from
        // `props.initialText`, the note as it stood when it was OPENED. A drawing dragged to a
        // new slot jumped back and the reorder was written off disk by the next commit; typed
        // text vanished the same way. `editor/rebuildSeed.ts` now makes that seed impossible to
        // be stale — this line is why the rebuild has no business happening at all.
        //
        // A setter comparing against its own current value must never subscribe its caller.
        if (untrack(drawMode) === on) return
        setDrawMode(on)
        const v = view
        if (!v) return
        v.dispatch({
            effects: [
                editableCompartment.reconfigure(EditorView.editable.of(!on && !props.readOnly)),
                drawSpaceCompartment.reconfigure(on ? [drawScrollSpace, wholeText.of(true)] : []),
            ],
            // Entering draw mode drops whatever text was selected: the pen owns the page, and a
            // highlighted range left under the ink reads as something the drawing will act on.
            // Collapsed to the main cursor so exiting puts the caret back where it was.
            ...(on ? { selection: { anchor: v.state.selection.main.head } } : {}),
        })
        if (on) {
            // The toggle usually fires while the editor has focus — drop it so keystrokes can't
            // leak into the (now non-editable) buffer while drawing. The InkOverlay then focuses
            // its own host, which keeps ALL draw-mode keys (toggle/Escape/undo) scoped to this
            // pane's wrapper — no global listeners.
            v.contentDOM.blur()
            // The native selection outlives the blur (a drag across a widget, a rendered table),
            // so clear it too — but only one that sits in this pane.
            const sel = window.getSelection()
            if (sel && sel.rangeCount && wrapper.contains(sel.anchorNode)) {
                sel.removeAllRanges()
            }
        } else {
            const ae = document.activeElement
            // Exiting: focus went to the ink host (or fell to body). Give it back to the editor so
            // the user can type — and re-toggle — immediately. Guarded so we never steal focus if
            // the user has since clicked into another pane or input.
            if (ae === document.body || wrapper.contains(ae))
                v.contentDOM.focus()
        }
    }
    const onDrawKey = (e: KeyboardEvent): void => {
        if (e.repeat) return
        // New ink is laid over the whole page, so a part of a note shows what it has and takes none.
        if (!isInkable(currentPath()) || props.within?.section) return
        if (!matchesKeybinding(e, settings.keybindings['toggle-draw-mode']))
            return
        e.preventDefault()
        e.stopPropagation()
        setDraw(!drawMode())
    }
    onMount(() => {
        // Catches both directions: entering (focus in the editor) AND exiting — the InkOverlay
        // focuses its host (inside this wrapper) while drawing, so the toggle keystroke still
        // lands here. Scoping is automatic per pane; no window-level listener.
        wrapper.addEventListener('keydown', onDrawKey, true)
        onCleanup(() => wrapper.removeEventListener('keydown', onDrawKey, true))
    })

    // A save reads the TRUE current disk content right before writing, three-way-merges it against
    // the buffer's merge anchor (what its edits are a delta from) and `text` (the buffer), and uses
    // the server's `baseText` optimistic-concurrency check as a guard against a writer racing the
    // read→write gap itself (#46). A disjoint external edit merges in (and gets reconciled into the
    // live buffer below); an overlapping one keeps the user's text and toasts, so neither side is
    // lost silently. The anchor is captured when the save is asked for, so a save started by a note
    // switch still merges against the note it belongs to. See editor/bufferSaver.ts and
    // editor/saveReconcile.ts.
    /** Resolves with the text that reached disk: `text`, plus whatever the merge took from there. */
    const save = async (path: string, text: string): Promise<string> => {
        savesInFlight++
        try {
            return await saveNow(path, text)
        } finally {
            // A task later, so the caller's own bookkeeping after the save (an autosave clearing
            // `pendingSave`) has run before the reconcile looks at the flag.
            if (--savesInFlight === 0) setTimeout(() => savesInFlight === 0 && setSavesLanded(n => n + 1))
        }
    }
    /** A note renamed outside the app: told like any other move, so the open tabs and the trail follow it. */
    const renamedOutside = (from: string, to: string): void =>
        void window.dispatchEvent(new CustomEvent('bismuth-moved', { detail: { from, to, outside: true } }))
    const saveNow = async (path: string, text: string): Promise<string> => {
        const stashMark = stashes.mark() // a stash made after this point holds a newer buffer than `text`
        const [base, file] = [saver.base(), saver.baseFile()]
        const movesFrom = bufferMoveMark // read now: a note switch moves the mark on before this save lands
        const { path: landed, finalText, conflicted, live, dropped } = await saver.save(path, text, {
            where: p => followMoves(p, movesFrom),
            deleted: () => deletedSince(path, movesFrom),
            onRenamed: renamedOutside,
            onMerged: merged => {
                lastSavedText = merged // record before the write so a fast SSE echo still matches
            },
            nextBase: (saved, written) => {
                if (!view) return written
                const buffer = view.state.doc.toString()
                // A table cell is mid-edit: the buffer stays one step behind disk (see below), so
                // the anchor rewinds to `saved` and the next save re-applies the external hunk.
                if (written !== saved && buffer === saved && hasActiveCellEdit(view)) return saved
                return baseAfterSave(saved, written, buffer)
            },
        })
        if (conflicted) {
            pushToast(
                'This note changed elsewhere while you were editing — your edits were kept, but check nearby content for an overwritten external change.',
            )
        }
        if (dropped) {
            // Typed too late for the trash to hold it: kept for the note, should the delete be undone.
            if (live) stashBuffer(path, text, saver.base() ?? text, true)
            else stashBuffer(path, text, base ?? text, true, { file }) // another note is open by now
            return finalText
        }
        // What was stashed before this save is on disk now.
        stashes.clearCovered(editStore(), pendingKeyFor(path), stashMark)
        primeNoteCache(landed, finalText) // keep the body cache warm so a reopen is instant
        // The merge may have pulled in a disjoint external edit the visible buffer doesn't show yet
        // (e.g. the live-evidence typo fix) — reconcile it into the view so the screen matches disk.
        // Only for the buffer that asked: after a note switch the view is another note's. Only when
        // the buffer hasn't moved on since `text` was captured; if the user kept typing, the anchor
        // stayed at `text`, so the next autosave merges the edit in again.
        if (live && view && finalText !== text && view.state.doc.toString() === text) {
            if (hasActiveCellEdit(view)) {
                // Reconciling now would rebuild the widget and destroy the cell's un-committed
                // keystrokes (#46). The blur release (cellBlurTick) pulls the buffer up to disk the
                // moment the cell commits.
                reloadDeferred = true
            } else {
                view.dispatch(
                    externalReconcileSpec(text, finalText, view.state.selection),
                )
            }
        }
        if (!isConfigBuffer(landed)) emitNoteEvent({ kind: 'note-save', path: landed, text: finalText })
        props.onSaved()
        if (settings.vault.backupOnSave) api.backup() // local-git snapshot; no-op when nothing changed
        return finalText
    }

    // Where a note's unsaved buffer is stashed when the page may go away before the write finishes
    // (editor/pendingEdit.ts): one slot per note, scoped to this vault.
    const editStore = () => (typeof localStorage === 'undefined' ? undefined : localStorage)
    const pendingKeyFor = (path: string) => pendingEditKey(stashScope ?? apiBase(), path)
    const stashBuffer = (path: string, text: string, base: string, deleted = false, of: { file?: string } = { file: saver.baseFile() }): void => {
        const key = pendingKeyFor(path)
        stashes.stamp(key)
        stashPendingEdit(editStore(), key, { path, text, base, file: of.file, at: Date.now(), ...(deleted ? { deleted } : {}) })
    }
    void ensureStashScope()

    const RECOVERY_OVERLAP =
        'Typing from before the window reloaded overlaps a change made to this note meanwhile — your typing was kept, but check nearby content.'

    // Opens the stash of `path`, if any, into the live `v` that was built from `opened`.
    const recoverStash = async (path: string, opened: string, v: EditorView): Promise<void> => {
        await ensureStashScope()
        const key = pendingKeyFor(path)
        const stash = readPendingEdit(editStore(), key)
        if (!stash) return
        let disk: string
        try {
            disk = await api.read(path)
        } catch {
            return // the file cannot be read now: the stash stays for the next open
        }
        const diskFile = originOf(path, disk)
        // Another file is at the name now, or none: ask core whether the note the typing is for was renamed
        // outside the app. The save is checked against the text the typing started from, so it changes nothing.
        if (!stash.deleted && stash.file && stash.file !== diskFile && disk !== stash.text) {
            const probe = await api.writeChecked(path, stash.base, stash.base, { from: stash.file }).catch(() => null)
            if (probe?.conflict && probe.movedTo !== undefined) {
                const done = await landStash(stash, probe.movedTo, {
                    read: api.read,
                    write: (p, text, base) => api.writeChecked(p, text, base, { from: stash.file }),
                })
                if (!done) {
                    pushToast(
                        `Typing from before the window closed belongs to ${probe.movedTo} and could not be saved there. Open this note again to retry.`,
                    )
                    return
                }
                clearPendingEdit(editStore(), key)
                if (done.conflict) pushToast(RECOVERY_OVERLAP)
                return renamedOutside(path, done.path) // the tab follows its note
            }
        }
        if (view !== v) return // the buffer went away while the file was read: the stash stays
        const plan = planRecovery(stash, disk, diskFile)
        if (plan.action === 'drop') {
            clearPendingEdit(editStore(), key)
            return
        }
        const doc = v.state.doc.toString()
        // The merge anchor becomes the file as it is, so the recovered edit is a delta from it.
        if (saver.base() === opened) saver.setBase(disk, diskFile)
        // Typing since the note opened is a local change too: merge it with the recovered text.
        const merged = doc === opened ? null : threeWayMerge(opened, doc, plan.text)
        const target = merged ? merged.text : plan.text
        stashes.stamp(key) // a save asked for from here on carries the recovered edit
        if (target !== doc) v.dispatch({ changes: minimalChange(doc, target) }) // not an ExternalReload: the autosave must write it
        if (plan.conflict || merged?.conflict) {
            pushToast(RECOVERY_OVERLAP)
        }
    }

    // The current buffer's path, tracked at component scope so the unload handler (added
    // once) can flush whatever buffer is open.
    let activePath: string | null = null
    // The path whose note-open was last emitted, so a rebuild of the same note does not re-emit.
    let openEmittedFor: string | null = null
    // The path the view was last BUILT for — distinguishes a real note switch from a
    // settings-driven same-path rebuild inside the view effect (see pathChanged there).
    let prevBuiltPath: string | null = null
    // Counts the runs of the view effect: one that waited for text while a later one started builds nothing.
    let runs = 0
    // `props.initialText` as it stood at that build, so the rebuild can tell "the caller handed
    // me new content" from "the caller handed me the same stale snapshot it always does".
    let builtInitialText: string | undefined
    // The document of the view the effect is about to replace, tagged with the buffer it came
    // from. THE VIEW IS THE AUTHORITY ON ITS OWN TEXT: `props.initialText` is a `createResource`
    // FileView keyed on the path and never refreshes, so a rebuild seeded from it reverts every
    // edit made since the note opened. Captured in the effect's cleanup, spent by the next run.
    // See editor/rebuildSeed.ts for the rule and the measurement.
    let carriedDoc: { path: string; text: string; part: { from: number; to: number } | null } | null = null

    // The note, or a folder it is in, moves: the editor built at the new path opens on the text that is on
    // screen, typing that is not saved yet included, since the file is not there yet.
    onCleanup(
        beforeMove(from => {
            if (!view || !activePath || !isUnder(activePath, from)) return
            // the same note in another pane may hold the newer text: a buffer with nothing unsaved gives way
            if (pendingSave || peekNoteCache(activePath) === undefined) primeNoteCache(activePath, view.state.doc.toString())
        }),
    )

    // A drag that STARTED inside this app (anywhere — another pane, an embed, a calendar chip,
    // or this editor's own selection). Under wry the native drop bridge also intercepts these —
    // not just drags from outside the window — and delivers them with empty `paths`, which used
    // to reach the native empty-paths branch below and do nothing useful (or, for a CM text
    // drag, insert a copy instead of moving the selection). `internalAppDrag` distinguishes "this
    // drag never left the app" from "this really is an external paths-less drop (browser image,
    // link, text)"; `internalDrag` additionally remembers THIS editor's own text-selection drag so
    // the native branch can perform the move itself (the DOM `drop` event never fires under wry).
    let internalDrag: { view: EditorView; from: number; to: number } | null = null

    onMount(() => {
        const onDragStart = (): void => {
            internalAppDrag = true
        }
        const onDragEnd = (): void => {
            internalAppDrag = false
            internalDrag = null
        }
        document.addEventListener('dragstart', onDragStart, true)
        document.addEventListener('dragend', onDragEnd, true)
        onCleanup(() => {
            document.removeEventListener('dragstart', onDragStart, true)
            document.removeEventListener('dragend', onDragEnd, true)
        })
    })

    // Flush the debounced autosave NOW, so a reload / file-switch can't drop an edit still
    // sitting in the 800ms timer (e.g. a table cell committed on click-off right before you
    // reload). The buffer is stashed in storage first (synchronous, so it outlives anything the
    // page does next), then written; a successful save clears the stash.
    const flushSave = (unloading: boolean): void => {
        if (!pendingSave || !view || !activePath) return
        const path = activePath
        const text = view.state.doc.toString()
        const base = saver.base() ?? text
        if (unloading) {
            // The page is going away: whatever starts now may never finish. The keep-alive PUT
            // writes only while the file still holds `base`, so lines another writer added since
            // the last save are never written over; the stash is merged in on the next open. The
            // timer and the pending flag stay as they are, so a page that turns out to survive (a
            // cancelled unload) saves through the normal merge path.
            const key = pendingKeyFor(path)
            stashes.stamp(key)
            flushForUnload(
                {
                    store: editStore(),
                    key,
                    fetch: (url, init) => fetch(url, init),
                    url: `${apiBase()}/file`,
                },
                { path, text, base, file: saver.baseFile(), at: Date.now() },
            )
            return
        }
        clearTimeout(saveTimer)
        pendingSave = false
        lastSavedText = text
        // In-app navigation: a normal async write completes fine. `save` merges against the anchor
        // this buffer has right now, even though the editor is about to show another note. Stashed
        // first so a failed or interrupted write is recovered on the next open.
        stashBuffer(path, text, base)
        void save(path, text).catch((e: unknown) => {
            pushFailureToast(`Couldn't save ${basename(path)}`, e)
        })
    }

    // The save of the buffer that stays on screen: the autosave timer's body (set by the view effect),
    // run now. Unlike `flushSave(false)` it leaves `pendingSave` and the save-text record alone until
    // the write lands, so the reconcile guard holds during the write and a failed write stays pending.
    let autosaveNow: (() => Promise<void>) | undefined
    const saveInPlace = (): void => {
        if (!pendingSave || !view || !activePath || !autosaveNow) return
        clearTimeout(saveTimer)
        const text = view.state.doc.toString()
        stashBuffer(activePath, text, saver.base() ?? text)
        const path = activePath
        void autosaveNow().catch((e: unknown) => {
            pushFailureToast(`Couldn't save ${basename(path)}`, e)
        })
    }

    // Awaitable flush, for the rename flows: callers (NoteTitle / file-tree rename) await this so the
    // current buffer is on disk at the OLD path BEFORE the move runs — otherwise the path-change
    // cleanup below would write it to the old path AFTER the move and re-create it as an orphan (B6).
    // One asked for while another is still writing waits for it, and tries again what it could not save.
    let flushing: Promise<void> | undefined
    const flushSaveAsync = async (): Promise<void> => {
        while (flushing) await flushing.catch(() => {})
        const mine = flushPending()
        flushing = mine
        try {
            await mine
        } finally {
            if (flushing === mine) flushing = undefined
        }
    }
    const flushPending = async (): Promise<void> => {
        if (!pendingSave || !view || !activePath) return
        clearTimeout(saveTimer)
        const path = activePath
        const text = view.state.doc.toString()
        const savedBefore = lastSavedText
        pendingSave = false
        lastSavedText = text
        stashBuffer(path, text, saver.base() ?? text)
        try {
            await save(path, text)
        } catch (e) {
            // Still not on disk, so the next try is refused too instead of leaving the typing behind.
            if (path === activePath) {
                pendingSave = true
                if (lastSavedText === text) lastSavedText = savedBefore
            }
            throw e
        }
    }

    // A reload, a quit and a window close all end in one of these; each flushes what is pending.
    // `beforeunload` alone is skipped for some navigations (WebKit runs it only for a page the
    // person has interacted with), `pagehide` is not, and a page hidden by the OS may never be
    // shown again.
    const onBeforeUnload = (): void => flushSave(true)
    // A page kept in the back/forward cache is frozen, not closed: it keeps running when shown again.
    const onPageHide = (e: PageTransitionEvent): void => (e.persisted ? saveInPlace() : flushSave(true))
    const onVisibilityHidden = (): void => {
        if (document.visibilityState === 'hidden') saveInPlace()
    }
    if (typeof window !== 'undefined') {
        window.addEventListener('beforeunload', onBeforeUnload)
        window.addEventListener('pagehide', onPageHide)
        document.addEventListener('visibilitychange', onVisibilityHidden)
    }
    onCleanup(() => {
        if (typeof window !== 'undefined') {
            window.removeEventListener('beforeunload', onBeforeUnload)
            window.removeEventListener('pagehide', onPageHide)
            document.removeEventListener('visibilitychange', onVisibilityHidden)
        }
    })

    // Enter in the find bar on a query with no literal match asks it as a question about this note,
    // while editor.findAsksAi is on; the bar shows the answer under itself and marks the passages it
    // rests on (editor/findPanel.ts).
    const askFromFind = (question: string, text: string) => {
        const notePath = currentPath()
        if (!notePath) return Promise.reject(new Error('save this note to ask ai about it'))
        return api.findAi(notePath, question, text, true)
    }

    // Find-in-note (default Cmd/Ctrl+F, rebindable via settings.keybindings.find). Handled
    // here rather than in App.tsx's global handler so it only fires for the focused editor
    // and never collides with the browser's native find. Capture phase + stopPropagation so
    // it wins before CodeMirror's own keymap and App.tsx's window-level shortcut handler.
    // Find in `.settings` finds settings (editor/settingsFind.tsx). One for the editor's life, so the bar
    // reopens on what it last searched.
    let settingsFinder: ReturnType<typeof settingsFind> | undefined
    const finderFor = (path: string) =>
        isSettingsBuffer(path)
            ? (settingsFinder ??= settingsFind(() => settingsSchemaFor(Object.keys(customThemes()))))
            : undefined
    const onFindKey = (e: KeyboardEvent): void => {
        if (!view || e.repeat) return
        if (!matchesKeybinding(e, settings.keybindings.find)) return
        e.preventDefault()
        e.stopPropagation()
        if (searchPanelOpen(view.state)) {
            const inp = view.dom.querySelector<HTMLInputElement>(
                '.bismuth-find-input',
            )
            inp?.focus()
            inp?.select()
        } else {
            openSearchPanel(view)
        }
    }
    onMount(() => {
        wrapper.addEventListener('keydown', onFindKey, true)
        // Opened from the sidebar, `.settings` leaves the keys with the row that was clicked: the shown,
        // focused pane takes find from there too, since finding a setting is what the file is opened for.
        const onFindKeyOutside = (e: KeyboardEvent): void => {
            const path = currentPath()
            if (e.defaultPrevented || !path || !isSettingsBuffer(path)) return
            if (!paneChrome?.focused() || wrapper.getClientRects().length === 0) return
            const at = e.target instanceof HTMLElement ? e.target : null
            if (at && (at.isContentEditable || at.closest('input, textarea, [role="dialog"]'))) return
            onFindKey(e)
        }
        window.addEventListener('keydown', onFindKeyOutside)
        onCleanup(() => {
            wrapper.removeEventListener('keydown', onFindKey, true)
            window.removeEventListener('keydown', onFindKeyOutside)
        })
    })

    // File dropped INTO a rendered table cell (#30). The table widget (an atomic block whose
    // contenteditable cells reroute the browser's native drop) intercepts the drop with capture-phase
    // listeners and forwards the File list + resolved cell here — CM's own `drop` handler below never
    // sees a cell drop. Gated to THIS editor's `view` (the widget stamps it on the event) so a drop in
    // one split pane's table never lands in another's. Reuses the exact same upload+embed flow as a
    // note-body drop (dropFilesIntoCell → uploadEmbed → insertEmbedsInTableCell).
    onMount(() => {
        const onTableDrop = (e: Event): void => {
            const d = (e as CustomEvent).detail as {
                view: EditorView
                files: File[]
                target: { from: number; r: number; c: number }
                altKey: boolean
            }
            if (!view || props.readOnly || !d?.files?.length || noteViewOf(d.view) !== view) return
            const reference =
                d.altKey || settings.attachments.onDrop === 'reference'
            void dropFilesIntoCell(
                d.view,
                d.files,
                activePath,
                reference,
                d.target,
            )
        }
        window.addEventListener('bismuth-table-drop', onTableDrop)
        onCleanup(() =>
            window.removeEventListener('bismuth-table-drop', onTableDrop),
        )
    })

    // Scroll to a heading when a `[[File#Heading]]` link targets a note THIS editor already
    // shows (App early-returns from openFile without rebuilding the view, so the creation-time
    // anchor never fires — this event is the live path). Gated to our current buffer.
    onMount(() => {
        const onReveal = (e: Event): void => {
            const d = (e as CustomEvent).detail as {
                path: string
                heading: string
            }
            if (!view || props.within || !d?.heading || d.path !== activePath) return
            // Already-open note: the view isn't rebuilt, so consume the pending anchor here too — else a
            // later unrelated rebuild (e.g. a settings toggle) would re-fire this scroll out of nowhere.
            clearPendingAnchor(d.path)
            revealHeading(view, d.heading)
        }
        window.addEventListener('bismuth-reveal-heading', onReveal)
        onCleanup(() =>
            window.removeEventListener('bismuth-reveal-heading', onReveal),
        )
    })

    // Tauri native OS file drop onto the editor. Under the native drag-drop handler the CM `drop`
    // event no longer fires for external files (and a browser File only ever exposes a basename), so
    // we embed from the REAL path nativeDrop.ts forwards — handled only when the cursor is over THIS
    // editor's scroller. No-op in the browser (the event never fires; the CM `drop` handler serves it).
    //
    // Coordinates arrive already in page CSS px — the bridge measures the raw→CSS scale once for
    // every surface (nativeDropRouting.ts's nativeDragScale explains the per-engine units).
    // DOUBLE INSERT (#30) — one drop event fans out to every live listener; if a duplicated
    // subscription ever exists (an editor rebuild / stacked panes), each would insert once.
    // claimNativeDrop marks the shared detail object so exactly ONE handler processes a drop.
    onMount(() => {
        const handleNativeDrop = async (d: NativeDragDetail): Promise<void> => {
            if (!view) return
            const { x, y } = d
            // Pane routing: the SAME shared predicate the chat hit-test uses — incl. its
            // 0×0-rect guard for hidden panes.
            if (!pointInDropRect(view.scrollDOM.getBoundingClientRect(), x, y))
                return
            // A note shown inside this one takes the drops that land on it.
            const over = document.elementFromPoint(x, y)?.closest('[data-note-editor]')
            if (over && over !== wrapper) return
            const v = noteEditorAt(view, x, y)
            // Every dropped path is taken. This used to filter to isEmbeddablePath and `return`
            // silently on an empty result, so dragging a document (or a HEIC photo — the format an
            // iPhone actually produces) out of Finder looked like a broken feature.
            const embeddable = d.paths
            // No OS file path at all (a browser image, a Photos/Messages file promise wry couldn't
            // receive, a link, plain text) — read the drag pasteboard directly instead of giving up.
            // Same claim/routing gates as the path case, just no cell-drop or zoom-scaled cell target.
            if (embeddable.length === 0) {
                // wry intercepts a drag that STARTED inside this app too, not only one dragged in
                // from outside the window — and delivers it here with empty paths, same as a real
                // external paths-less drop. Before this branch existed all three of these did
                // nothing: a CM text-selection drag inserted a copy nowhere (the DOM `drop` event
                // CodeMirror relies on never fires under wry), dragging a rendered embed re-uploaded
                // it as a new file, and a calendar chip toasted "Couldn't read that drop". Only the
                // first of those is something we can usefully do ourselves — perform the move.
                if (internalAppDrag) {
                    const drag = internalDrag
                    if (!drag) {
                        internalAppDrag = false
                        internalDrag = null
                        return
                    }
                    if (!claimNativeDrop(d)) {
                        internalAppDrag = false
                        internalDrag = null
                        return
                    }
                    const pos = v.posAtCoords({ x, y })
                    internalAppDrag = false
                    internalDrag = null
                    if (pos != null) moveText(drag, v, pos)
                    return
                }
                if (!claimNativeDrop(d)) return
                const pos = v.posAtCoords({ x, y })
                if (pos != null) v.dispatch({ selection: { anchor: pos } })
                let pb: DragPasteboard
                try {
                    const { invoke } = await import('@tauri-apps/api/core')
                    pb = await invoke<DragPasteboard>('read_drag_pasteboard')
                } catch (e) {
                    pushFailureToast("Couldn't read that drop")
                    console.error('read_drag_pasteboard failed', e)
                    recordError('read_drag_pasteboard failed', e)
                    return
                }
                await runDropActions(v, planDrop(pb), activePath)
                return
            }
            // This editor owns the drop — claim it so a duplicated listener can't insert a second copy.
            if (!claimNativeDrop(d)) return
            // If the drop targets a table cell while ANOTHER edit is still uncommitted in a cell (the
            // user deleted the previous embed and dropped without clicking away), flush it FIRST: the
            // insert dispatches a doc change that rebuilds the widget, which would discard the
            // in-progress edit — resurrecting the deleted embed next to the new one ("two at once").
            if (tableCellDropTargetAtPoint(v, x, y) && hasActiveCellEdit(v)) {
                ;(document.activeElement as HTMLElement | null)?.blur() // focusout → commit
                await new Promise(r => setTimeout(r, 0)) // let the commit dispatch + widget rebuild settle
            }
            // Resolve the cell AFTER the flush (the commit may have rebuilt the widget DOM). If the
            // drop landed ON a rendered table cell, embed INTO that cell — the packaged app never fires
            // a DOM drop, so the widget's own capture-phase drop handler can't do this; this native path
            // is what makes an image-drop-into-a-cell work in the real app. A rendered table is an
            // atomic block widget, so `posAtCoords` below would otherwise map the drop to the block
            // BOUNDARY and land the image beside the table. The native drag carries no modifier keys,
            // so reference-vs-copy comes only from the attachment setting here.
            // A table takes no edits in draw mode: the file then goes into the text beside it.
            const cellTarget = takesEdits(v.state) ? tableCellDropTargetAtPoint(v, x, y) : null
            if (cellTarget) {
                await embedNativePathsIntoCell(
                    v,
                    embeddable,
                    activePath,
                    settings.attachments.onDrop === 'reference',
                    cellTarget,
                )
                return
            }
            const pos = v.posAtCoords({ x, y })
            if (pos != null) v.dispatch({ selection: { anchor: pos } })
            await embedNativePaths(
                v,
                embeddable,
                activePath,
                settings.attachments.onDrop === 'reference',
            )
        }
        const onNativeDrag = (e: Event): void => {
            const d = (e as CustomEvent<NativeDragDetail>).detail
            if (!d || props.draft || props.readOnly) return
            // `leave` is a window-level "the drag ended without dropping on us" signal (it carries
            // no position/paths) — reset the in-app-drag tracking here too, in case `dragend` isn't
            // fired under wry for a drag that got reinterpreted as a native one partway through.
            if (d.type === 'leave') {
                internalAppDrag = false
                internalDrag = null
                return
            }
            // Empty `paths` no longer disqualifies the drag — handleNativeDrop falls back to
            // reading the drag pasteboard directly for the paths-less case (browser image, Photos
            // file promise, link, text).
            if (!view || d.type !== 'drop') return
            void handleNativeDrop(d)
        }
        window.addEventListener('bismuth-native-drag', onNativeDrag)
        onCleanup(() =>
            window.removeEventListener('bismuth-native-drag', onNativeDrag),
        )
    })

    // Re-validate the open buffer when the property registry changes — e.g. you add
    // a property to settings.yaml's `properties:` section. CM linters only re-run on
    // doc changes, so an external registry update needs an explicit re-lint or the
    // note would keep showing stale "unknown property" marks.
    createEffect(() => {
        propertySchemas() // track: re-run whenever the registry or a named schema changes
        customThemes() // track: a theme file edit changes the settings schema's theme enum
        props.draft?.schema() // track: a config file's schema arrives after the file
        if (view) requestRelint(view) // forceLinting alone no-ops on a settled linter
    })

    createEffect(async () => {
        // Captured synchronously, before any `await` below: Solid only tracks "current
        // owner" during an effect's synchronous run, so a nested createEffect registered
        // after an await (e.g. inside settingsKeymapCompartment's attach, called once the
        // view exists) would otherwise attach to whatever owner happens to be active at
        // that point — or none — instead of THIS effect. runWithOwner near the bottom
        // re-establishes it explicitly so that nested effect is torn down with everything
        // else when this effect's own onCleanup runs.
        const owner = getOwner()
        const path = currentPath()
        activePath = path
        // This run's pane, read once and untracked: the leaf id resolves through the pane tree's
        // split accessors, so a tracked read would rebuild the view on every divider drag, and a
        // read from the cleanup below can throw once a closed split has disposed them. A pane
        // reused for another tab's note re-runs this effect (the path changes), so the cleanup
        // saves under the pane this run showed, never the next one.
        const runLeaf = untrack(() => paneLeafId?.())
        // Saves this pane's spot after a text change; the built view sets it (see `saveSpotSoon`).
        let onSpotDocChanged: (() => void) | undefined
        // The editor settings the view is built from, read here and never past an `await` below:
        // Solid tracks reads only until the effect's first `await`, and an editor mounted without
        // `initialText` awaits the file's text. A leaf read after that point would not rebuild the
        // view when it changes. The build takes these leaves from this snapshot, so a setting it
        // consumes is tracked by construction.
        const ed = {
            // A config file is built from none of these, so changing one there, from the file itself most of
            // all, must not rebuild it and drop its undo history.
            lineNumbers: isConfig(path) || settings.editor.lineNumbers,
            livePreview: !isConfig(path) && settings.editor.livePreview,
            spellcheck: !isConfig(path) && settings.editor.spellcheck,
            grammarCheck: !isConfig(path) && settings.editor.grammarCheck,
        }
        // This note's effective property schema: the vault registry plus the named schemas its
        // folder binds and its own `schema:` key names, re-resolved from the live frontmatter.
        const noteSchema = () =>
            noteSchemaForText(path ?? '', view?.state.doc.toString() ?? '')
        // Flush a pending save, then destroy the previous view when this effect re-runs
        // (path changed or cleanup) — so switching files can't drop an unsaved edit.
        // Snapshot scrollTop first so a tab switch (which destroys this view) can restore
        // the reader's position when the buffer's editor is recreated. `path` is this run's
        // buffer; during cleanup it still names the view being torn down.
        onCleanup(() => {
            if (view && path && !props.within && !props.draft) {
                // Save BOTH a CodeMirror scroll SNAPSHOT (position-anchored — the reliable restore for a
                // recreated CM view; a raw pixel offset lands at the bottom on a fresh view whose off-screen
                // line heights aren't measured yet) AND a raw pixel offset (the fallback restore below —
                // loadScroll(path) — for a buffer that has no snapshot yet).
                const snap = view.scrollSnapshot()
                saveScrollSnapshot(path, snap)
                saveScroll(path, view.scrollDOM.scrollTop)
                const spot = spotOfSnapshot(snap)
                if (runLeaf && spot)
                    savePaneScroll(runLeaf, 'note', path, anchorSpot(spot, view.state.doc))
            }
            // Carry this buffer's LIVE document to whatever the effect builds next. Read before
            // the destroy, tagged with `path` so another note's text can never seed this one.
            carriedDoc =
                view && path ? { path, text: view.state.doc.toString(), part: partGone(view.state) ? null : shownPart(view.state) } : null
            const [carriedBase, carriedFile] = [saver.base(), saver.baseFile()]
            flushSave(false)
            // Renamed in Finder under the caret: the editor built at the note's new path takes it over.
            const now = path ? renamedSince(path, bufferMoveMark) : null
            if (view && now && holdsCaret(view))
                leaveCaret(now, {
                    pane: runLeaf,
                    text: view.state.doc.toString(),
                    base: carriedBase,
                    file: carriedFile,
                    selection: view.state.selection,
                    saved: saver.idle(),
                })
            autosaveNow = undefined
            clearTimeout(reorderTimer) // drop any pending B12 reorder for the buffer being torn down
            if (view) unregisterEditor(view)
            view?.destroy()
            if (!view) prevBuiltPath = null // still waiting for its text: the next run opens the note afresh
            // Null it after destroy so any in-flight rAF closures (e.g. the heading-reveal re-assert,
            // which dispatches) become no-ops on full unmount — `view === v` would otherwise still hold
            // for the destroyed instance and dispatch on a destroyed view throws.
            view = undefined
            setCmView(undefined)
        })
        // Switching NOTES always lands in text mode — but this effect also re-runs on any
        // settings.editor change (it reads those leaves to build the extensions), and a
        // settings-driven same-path rebuild must NOT silently kick the user out of draw mode
        // (the compartment seed below preserves the non-editable state instead).
        const run = ++runs
        const pathChanged = path !== prevBuiltPath
        prevBuiltPath = path
        // Claimed and SPENT here, before any of the early returns below: a snapshot that
        // outlives the run it was captured for is the same defect one layer down. Tagged with
        // `path`, so another note's text can never seed this one.
        const carried =
            carriedDoc && carriedDoc.path === path ? carriedDoc.text : null
        const carriedPart = carried === null ? undefined : (carriedDoc?.part ?? undefined)
        carriedDoc = null
        if (pathChanged) {
            // A DIFFERENT buffer, and the only case any of this belongs to. A rebuild of the same
            // buffer keeps its merge anchor and its pending flag: resetting them hands an in-flight
            // save an anchor equal to the buffer it is writing, which reads as "no local change" and
            // reverts the buffer to disk (measured: a 106-char buffer written down to the 87 chars on
            // disk, one frame after the rebuild). A save the old buffer started keeps the anchor it
            // had (bufferSaver.ts), and the cleanup above has already started it.
            lastSavedText = undefined // forget the prior file's save text
            pendingSave = false
            reloadHeldBack = false
            saver.switchBuffer() // the merge anchor is set once the fresh text loads below
            bufferMoveMark = moveMark()
            setDraw(false)
        }
        if (!path) return

        // Where the new view's document comes from. A rebuild of the SAME buffer takes the
        // document off the view it just replaced; only a note switch, or a caller genuinely
        // handing down different content, falls back to `props.initialText` (the body FileView
        // already fetched — no second HTTP round-trip on open). `api.read` is the last resort,
        // for an Editor used without FileView; a missing file reads as an empty note. The rule
        // and the data loss that forced it are in editor/rebuildSeed.ts.
        const seed = rebuildSeed(carried, props.initialText, builtInitialText)
        builtInitialText = props.initialText
        let text = ''
        // A note renamed while it was typed in: the body handed down may be older than the typing,
        // whose save lands about now.
        const waited = pathChanged ? awaitedCaret(path, runLeaf) : null
        if (waited) onCleanup(waited.release)
        const caret = waited && (await waited.ready) ? waited : null // no await without one: the build is synchronous
        if (!caret && seed.from !== 'fetch') {
            text = seed.text
        } else {
            try {
                text = await api.read(path)
            } catch {
                text = ''
            }
            // Gone again already: what was typed stays on screen, and the next look at the disk follows it.
            const gone = !!caret && !text
            if (gone && path === currentPath() && run === runs) {
                text = caret.text
                saver.setBase(caret.base, caret.file)
            }
        }
        // Guard: if the path changed, or another run started, while we were awaiting, discard this run.
        if (path !== currentPath() || run !== runs) return
        // A note's text is in: tell the mods that hook note-open. Once per opened note, not per
        // rebuild (a settings change rebuilds the view of the same note).
        if (openEmittedFor !== path) {
            openEmittedFor = path
            if (!isConfig(path) && !props.within) emitNoteEvent({ kind: 'note-open', path, text })
        }

        // The autosave write: the timer runs it once typing pauses, and `saveInPlace` runs it when the
        // page is hidden. `fallbackText` stands in for the buffer's text when the view is gone.
        const autosaveRun = async (fallbackText?: string): Promise<void> => {
            // Auto-format on save: enforce one blank line between frontmatter and body. Apply
            // it to the LIVE editor via a minimal diff (so the cursor stays put and the fix is
            // visible immediately, not only after a reload). Annotated ExternalReload so this
            // programmatic edit doesn't re-trigger autosave. Notes only — not config buffers.
            const isMd = !isConfig(path)
            if (isMd && view) {
                const cur = view.state.doc.toString()
                const normalized = normalizeFrontmatterSpacing(cur)
                if (normalized !== cur) {
                    view.dispatch(externalReconcileSpec(cur, normalized))
                }
            }
            const text = view ? view.state.doc.toString() : fallbackText
            if (text === undefined) return
            const written = await save(path, text)
            // Clear only if nothing was typed during the write — else a newer edit is pending.
            // `written` counts too: save() just brought the buffer up to what it merged in.
            const now = view?.state.doc.toString()
            // Only while the buffer that asked is still the one shown: after a note switch or a
            // rename the flag belongs to the next buffer.
            if (path === activePath && (now === text || now === written)) pendingSave = false
        }
        autosaveNow = () => autosaveRun()

        // Autosave: skip disk-pulled reloads so we don't loop against externally
        // rewritten files (e.g. DAEMON.md).
        // Every text change (an external reload included) re-saves this pane's scroll spot, set
        // once the view exists (below).
        const paneSpotOnEdit = EditorView.updateListener.of(u => {
            if (u.docChanged) onSpotDocChanged?.()
        })
        const autosave = EditorView.updateListener.of(u => {
            if (!u.docChanged) return
            if (u.transactions.some(tr => tr.annotation(ExternalReload))) return
            if (props.draft) return props.draft.onInput(u.state.doc.toString())
            pendingSave = true // local change not yet on disk → block reconcile-revert

            // B12: sink a checked task below a newly-typed UNCHECKED one (reorder-on-type, mirroring
            // what the toggle path already does via the backend). DEBOUNCED so it only runs once the
            // user stops typing. reorderAroundLine replaces the caret's WHOLE task block, so we must
            // re-anchor the caret onto its moved line ourselves (caretAfterReorder) — CodeMirror's
            // default mapping would collapse an inside-block caret to the block start, yanking it away
            // from where the user just typed. We deliberately do NOT annotate ExternalReload: the
            // reorder is a real content change that must be persisted, so we let it re-enter this
            // listener (which reschedules the save). The re-entry is a no-op for reordering — the block
            // is now sorted, so reorderAroundLine returns null — so there's no loop. Notes only.
            if (view && !isConfig(path)) {
                clearTimeout(reorderTimer)
                reorderTimer = setTimeout(() => {
                    if (!view) return
                    const state = view.state
                    const caretLine = state.doc.lineAt(
                        state.selection.main.head,
                    )
                    const spec = reorderAroundLine(state, caretLine.number) // null when already sorted
                    if (!spec) return
                    const ch = spec.changes as {
                        from: number
                        to: number
                        insert: string
                    }
                    const newHead = caretAfterReorder(
                        state,
                        state.selection.main.head,
                        caretLine,
                        ch,
                    )
                    queueMicrotask(() => {
                        if (!view) return
                        view.dispatch({
                            changes: ch,
                            selection: { anchor: newHead },
                        })
                    })
                }, 400)
            }
            clearTimeout(saveTimer)
            saveTimer = setTimeout(
                () =>
                    void autosaveRun(u.state.doc.toString()).catch((e: unknown) => {
                        pushFailureToast(`Couldn't save ${basename(path)}`, e)
                    }),
                // First edit of a buffer that's never been saved this session (lastSavedText === undefined):
                // use a short floor so a brand-new note persists fast instead of waiting the full debounce
                // (B1 — new-file first edits felt lost for ~800ms). Subsequent edits use the normal delay.
                lastSavedText === undefined
                    ? Math.min(settings.editor.autoSaveDelay, 150)
                    : settings.editor.autoSaveDelay,
            )
        })

        // Undo/redo can revert an edit whose block widget (a table, an embed, …) must remount at a
        // different height — e.g. undoing a table-cell edit rebuilds that TableWidget. CM's own
        // scrollIntoView (part of every undo/redo transaction, see @codemirror/commands'
        // historyKeymap) already lands the viewport at the right spot SYNCHRONOUSLY, but the
        // widget's async re-measure (a frame or two later, once its real height is known) can still
        // nudge scrollTop afterward — the same settle race `dispatchKeepScroll` (tableWidget.ts) and
        // the settings-typography guard below already harden other paths against. Re-assert the
        // (already correct) post-undo position across a couple of measure cycles so that settle
        // can't drag the viewport away from the undone edit (#44).
        const undoRedoScrollGuard = EditorView.updateListener.of(u => {
            if (
                !u.transactions.some(
                    tr => tr.isUserEvent('undo') || tr.isUserEvent('redo'),
                )
            )
                return
            const v = u.view
            holdScrollTop(v, v.scrollDOM.scrollTop, () => view === v)
        })

        // Rebindable keymap for open-completion/accept-completion/indent/outdent — a fresh
        // compartment per rebuild (one per EditorView). `attach(view)` is called once below,
        // after the view exists, so a later rebind reconfigures this compartment IN PLACE
        // instead of re-running this whole effect and rebuilding the view.
        const keybindingsCompartment =
            settingsKeymapCompartment(EDITOR_KEYBINDINGS)

        // Shared base for every buffer: editing, theme, gutters, autosave.
        const finder = finderFor(path)
        const base = [
            // Draw mode switches USER editing off (contenteditable/IME/tab order) without touching
            // programmatic dispatch — see setDraw. Seeded from the CURRENT draw state (untracked —
            // drawMode must not be a dependency of this effect): a real note switch reset it to
            // false above, while a settings-driven same-path rebuild preserves an active draw mode
            // instead of leaving an interactive ink overlay over a silently editable buffer.
            editableCompartment.of(
                EditorView.editable.of(!untrack(drawMode) && !props.readOnly),
            ),
            // Seeded from the CURRENT draw state for the same reason as the line above: a
            // settings-driven same-path rebuild must not drop the scroll space out from under an
            // active drawing session.
            drawSpaceCompartment.of(untrack(drawMode) ? [drawScrollSpace, wholeText.of(true)] : []),
            history(),
            cursor,
            // Going to a heading, a find match or a page glides there (smoothScroll.ts).
            glideScroll,
            // Indent unit is set per-buffer below (4 spaces for markdown notes, 2 for YAML
            // config) — not here in the shared base. Markdown wants a 4-space Tab so a single
            // indent clears any list marker (`1. ` is 3 cols wide) and nests uniformly; YAML
            // keeps the conventional 2-space step. List nesting depth is read from the parse
            // tree (livePreview/foldBlocks), so it stays correct across mixed 2-/4-space notes.
            autoCloseBrackets,
            // Wrap a selection in a formatting char (`*text*`, etc.) instead of replacing
            // it. Disjoint from the closeBrackets set above so the two never fight; read
            // lazily so the live `settings.editor.wrapSelectionChars` set always applies.
            wrapSelection(() => (settings.editor.wrapSelection ? settings.editor.wrapSelectionChars : [])),
            // open-completion (default Ctrl+Space, Alt+Space, Mod+Shift+Space — the last two dodge macOS
            // stealing Ctrl+Space whenever more than one input source is enabled),
            // accept-completion (Tab; acceptCompletion returns false when no popup is open, so
            // it falls through to indent), indent and outdent (Tab/Shift-Tab by default — which
            // is how list items nest/un-nest, e.g. `- foo` → `  - foo`) all live in
            // keybindingsCompartment above, rebindable via .settings without rebuilding this
            // view. Sits at Prec.high (inside settingsKeymapCompartment), ahead of the upstream
            // keymaps below, so a rebind always wins over them.
            keybindingsCompartment.extension,
            keymap.of([
                // Backspace deletes a bracket pair when the cursor sits between an empty one;
                // falls through to defaultKeymap's deleteCharBackward otherwise. Must precede it.
                ...closeBracketsKeymap,
                // List continuation (Enter) and list-marker delete (Backspace) live in the shared
                // stack's enterKeymap (editor/enterKeymap.ts), at Prec.high ahead of these.
                ...defaultKeymap,
                ...historyKeymap,
            ]),
            editorTheme,
            noteProseTheme,
            completionTheme, // shared autocomplete-popup styling (also used by the card editor)
            wrapCompartment.of(untrack(lineWrap)),
            // In-editor find (Cmd/Ctrl+F by default) — custom bar, see editor/findPanel.ts.
            // The keybinding is wired below (host capture handler) so it stays rebindable. Enter on
            // a query with no literal match asks it as a question (askFromFind).
            findExtension(() => (settings.editor.findAsksAi && !props.draft ? askFromFind : undefined), finder?.guide),
            ...(finder ? [finder.extension] : []),
            // Highlight find matches IN PLACE inside rendered table widgets (#31) — the find bar never
            // flips a table to raw source. No-op in buffers without tables (e.g. config YAML).
            tableFindHighlight,
            // No widget-height "big cursor" beside a table (#59): user selections landing on a table
            // block's replaced range are remapped to the nearest outside line. Whole-table deletion
            // lives in the cell context menu instead.
            tableSelectionGuard,
            // Same guard for undo/redo (#59 follow-up): history transactions bypass transactionFilter
            // entirely (dispatched with `filter: false`), so a Cmd+Z that restores a selection into a
            // table needs its own updateListener-based fixup — see tableUndoSelectionGuard's doc comment.
            tableUndoSelectionGuard,
            // Make shift-click cell merge / unmerge undoable (#71): a merge dispatches a no-doc-change
            // effect that CM's history records (via invertedEffects), so Cmd+Z reverts it + Cmd+Shift+Z
            // redoes it, restyling the table DOM in place. No-op in buffers without tables.
            tableMergeUndo,
            autosave,
            paneSpotOnEdit,
            undoRedoScrollGuard,
            // Right-click a spelling / grammar / property mark → the shared app menu.
            editorContextMenu(),
        ]

        // Config buffers render as YAML CODE — monospace, syntax-highlighted, NO
        // markdown rendering and NO spell/grammar check. settings.yaml additionally
        // validates the whole document against the fixed app-settings schema.
        const isYaml = isConfig(path)
        // Auto-format on open: keep exactly one blank line between a note's frontmatter and
        // its body. Normalize the loaded text (so the editor shows it) and, if that changed
        // anything, write the reformat back so the file self-heals on disk. The editor doc
        // equals what we write, so the reconcile effect sees `current === onDisk` and the SSE
        // echo is a clean no-op. Notes only — config buffers (settings.yaml) aren't markdown.
        // A note shown inside another waits for its first edit: looking at a page writes nothing.
        const file = originOf(path, text)
        if (!isYaml && !props.within) {
            const normalized = normalizeFrontmatterSpacing(text)
            if (normalized !== text) {
                const seeded = text
                text = normalized
                lastSavedText = normalized // recognize the SSE echo of this write as our own
                const notWritten = () => {
                    if (lastSavedText === normalized) lastSavedText = undefined
                }
                // Only while the file still holds the seed: a seed older than the file (a cached
                // body, an edit not yet announced) must not be written over it.
                void api.writeChecked(path, normalized, seeded, { from: file }).then(
                    res => {
                        if (res.conflict) notWritten()
                    },
                    (e: unknown) => {
                        notWritten()
                        pushFailureToast(`Couldn't save ${basename(path)}`, e)
                    },
                )
            }
        }
        // The merge anchor for save()'s three-way reconcile (#46) — what this buffer's edits are
        // a delta FROM. Only stamped for a buffer that has none, which after the pathChanged
        // block above means exactly a freshly-opened one. A same-path rebuild must keep the
        // anchor it already had: `text` is that buffer's LIVE document, local edits included, so
        // claiming it as the base is what tells the merge those edits were never made.
        // A blank page opened on this name: whatever note had it before, what is typed here is not that one's.
        if (saver.base() === undefined && text === '' && !props.draft) void api.read(path, { fresh: true }).catch(() => {})
        if (saver.base() === undefined) saver.setBase(text, file)
        // Warm the path/template completion caches on settings open (async fetch) so the
        // FIRST `path`-typed popup has data instead of an empty list while it loads.
        if (isYaml && isSettingsBuffer(path)) {
            void vaultPaths()
            void templatePaths()
        }
        // Files pasted or dropped into the text, and clicks on its links.
        const pointerExtensions = (): Extension[] => [
            EditorView.domEventHandlers({
                // Paste an image from the clipboard (e.g. a screenshot) → copy it into the
                // attachment folder and insert an embed. Non-image pastes fall through to
                // CodeMirror's normal text paste.
                paste: (e, view) => {
                    if (props.readOnly) return false
                    const ce = e as ClipboardEvent
                    // A file COPIED IN FINDER arrives as a `text/uri-list` file URL, never as a
                    // `kind:"file"` item — so the items-only loop below found nothing and a
                    // paste-from-Finder did nothing at all. Real paths come first (and, under Tauri,
                    // let us read the bytes and copy the file in properly).
                    const paths = filePathsFromTransfer(
                        ce.clipboardData,
                    )
                    if (paths.length) {
                        e.preventDefault()
                        // Same intake as a native drop: read each real path's bytes and copy it into the
                        // attachment folder. A paste always COPIES (unlike a drop, `attachments.onDrop`
                        // /⌥ don't apply — there is no modifier on a paste to express the choice).
                        void embedNativePaths(view, paths, path, false)
                        return true
                    }
                    const items = ce.clipboardData?.items
                    if (!items) return false
                    const files: File[] = []
                    for (const it of items) {
                        if (it.kind !== 'file') continue
                        const f = it.getAsFile()
                        if (f) files.push(f)
                    }
                    if (!files.length) return false // plain text — CodeMirror's normal paste
                    e.preventDefault()
                    for (const f of files) {
                        // A clipboard BITMAP (screenshot) has no filename, so it gets the configured
                        // "Pasted image …" name; a real file keeps its own.
                        const name =
                            f.name ||
                            pastedImageName(extFromMime(f.type))
                        void uploadAndInsert(view, f, name, path)
                    }
                    return true
                },
                // Remember an internal text-selection drag started FROM this editor, so the native
                // empty-paths drop branch (wry intercepts in-app drags too, delivering them with no
                // paths) can perform the move itself — the DOM `drop` event this normally relies on
                // never fires under wry.
                dragstart: (_e, v) => {
                    internalDrag = {
                        view: v,
                        from: v.state.selection.main.from,
                        to: v.state.selection.main.to,
                    }
                    return false
                },
                dragend: () => {
                    internalDrag = null
                    return false
                },
                // Allow dropping files onto the editor (the default would navigate away). Accept both
                // the `Files` type flag AND a non-empty `items` list — some drag sources populate
                // `items` but not `types` during dragover, which made image drops silently fall through.
                dragover: e => {
                    const dt = (e as DragEvent).dataTransfer
                    if (
                        dt?.types?.includes('Files') ||
                        dt?.items?.length
                    )
                        e.preventDefault()
                    return false
                },
                // Drop an image/audio/video/PDF from outside → copy into the attachment folder
                // (default) and embed it. ⌥-drop or attachments.onDrop:"reference" inserts a bare
                // `![[name]]` reference instead (no copy). Move/reference-by-absolute-path are
                // desktop-only refinements (the browser can't read a dropped file's real path).
                drop: (e, view) => {
                    // preventDefault is NOT unconditional here — CM's own runHandlers stops
                    // (defaultPrevented) the moment we call it, which would swallow CM's built-in
                    // dropText (an internal text drag that MOVES the selection) and turn it into a
                    // copy. So we compute what the drop actually is first, and only preventDefault
                    // on the paths we're about to handle ourselves — still before any embed/insert
                    // side effect, so the browser never navigates to a dropped file we do act on.
                    const de = e as DragEvent
                    const dt = de.dataTransfer
                    // A page only shown takes nothing, and the browser must not open the file.
                    if (props.readOnly) {
                        e.preventDefault()
                        return true
                    }
                    // Accept EVERY dropped file, not just the renderable ones. Filtering by
                    // isEmbeddableFile here is what made a .txt/.csv/.zip drop vanish without a trace;
                    // markupFor decides embed-vs-link per file at insert time instead.
                    const files = dt ? [...dt.files] : []
                    if (files.length === 0) {
                        // No browser File at all. filePathsFromTransfer reads a real on-disk
                        // path (e.g. a Finder-copied file's text/uri-list) — that path should have
                        // been claimed already by the handler that reads real paths; if it wasn't,
                        // there's nothing else we can do with it, so say so rather than silently
                        // no-op'ing.
                        if (filePathsFromTransfer(dt).length > 0) {
                            e.preventDefault()
                            pushFailureToast("Couldn't read that drop — drag the file itself")
                            return true
                        }
                        // Paths-less case (a browser image, a link, plain text). If this is a plain
                        // internal text drag, let CodeMirror's own drop handler run it — it moves
                        // the selection rather than copying it, which our planner can't do.
                        const actions = planDrop(
                            pasteboardFromTransfer(dt),
                        )
                        if (
                            actions.length === 1 &&
                            actions[0].kind === 'text'
                        )
                            return false
                        e.preventDefault()
                        const pos = view.posAtCoords({
                            x: de.clientX,
                            y: de.clientY,
                        })
                        if (pos != null)
                            view.dispatch({
                                selection: { anchor: pos },
                            })
                        void runDropActions(view, actions, path)
                        return true
                    }
                    e.preventDefault()
                    const reference =
                        de.altKey ||
                        settings.attachments.onDrop === 'reference'
                    // A drop onto a rendered table CELL is handled by the table widget's own capture-phase
                    // listeners (which forward it to the `bismuth-table-drop` handler above, #30) and never
                    // reaches here — the widget stops propagation. So this path only serves note-body drops.
                    const pos = view.posAtCoords({
                        x: de.clientX,
                        y: de.clientY,
                    })
                    if (pos != null)
                        view.dispatch({ selection: { anchor: pos } })
                    for (const f of files) {
                        if (reference) {
                            // Off-line standalone insert (like paste) so it renders immediately + resizable
                            // (B15/B16/B18); best-effort — resolves only if the file is already in-vault.
                            insertEmbedStandalone(
                                view,
                                markupFor(f.name),
                            )
                        } else {
                            void uploadAndInsert(view, f, f.name, path)
                        }
                    }
                    return true
                },
            }),
            noteLinkClicks({
                noteNames: () => props.noteNames(),
                memoryNames: () => props.memoryNames(),
            }),
        ]
        // A column adds what the note's own base gives the text around it.
        const columnExtras = (): Extension[] => [
            showPartInColumn(),
            keybindingsCompartment.extension,
            tableSelectionGuard,
            editorContextMenu(),
            noteComments(),
            aiLinesInColumn(),
            ...noteBlocks(),
            ...pointerExtensions(),
            EditorView.domEventHandlers({
                focus: (_e, v) => {
                    registerEditor(noteViewOf(v))
                    return false
                },
            }),
        ]
        // A note shown inside this one is an editor of its own file, so it works and saves as it does
        // in a pane of its own; a part of one is that editor with the rest of the note out of view. A
        // base draws as a query block over it does.
        const mountNote: MountNote = (el, target, place, section) =>
            mountSolidSoon(el, () => {
                const around = [...(props.within?.notes ?? []), embedKey(path, props.within?.section)]
                const found = createMemo(() => embeddedNotePath(target, props.noteNames()))
                const gone = createFileGone(found)
                const [again, setAgain] = createSignal(0)
                // Not among the names (they are still loading, the note is that new, or it was just
                // deleted): read again as a path, past the cache, so a deleted note is seen to be gone
                // and typing cannot bring its file back.
                const wanted = createMemo(
                    () => ({ path: found() ?? target.replace(/(\.md)?$/i, '.md'), listed: !!found(), again: again() }),
                    undefined,
                    { equals: (a, b) => a.path === b.path && a.listed === b.listed && a.again === b.again },
                )
                const [read] = createResource(wanted, async ({ path, listed, again }) => ({
                    path,
                    listed,
                    text: await Promise.resolve(listed && !again ? readNoteCached(path) : api.read(path, { fresh: true })).catch(() => ''),
                }))
                const file = () =>
                    gone() ? null : (found() ?? (read.latest?.text && !read.latest.listed ? read.latest.path : null))
                const base = () => {
                    if (file()) return isBaseText(read.latest?.text ?? '') ? file() : null
                    const named = pickBasePath(target, knownBasePaths())
                    return !gone() && named && knownBasePaths().includes(named) ? named : null
                }
                const baseView = createMemo<QueryBlock | undefined>(() => {
                    const ref = base()
                    return ref ? { source: { kind: 'base', ref }, as: 'table' } : undefined
                })
                const noSection = () =>
                    !!section && !!read.latest?.text && !sectionAt(Text.of(read.latest.text.split(/\r\n?|\n/)), section)
                const problem = () =>
                    base()
                        ? undefined
                        : embedProblem({
                              target,
                              section,
                              file: file(),
                              around,
                              known: gone() || (props.noteNames().length > 0 && !read.loading),
                              noSection: noSection(),
                          })
                // The part may be written later: look again when the vault changes.
                onCleanup(onServerChange(() => noSection() && setAgain(n => n + 1)))
                const reveal = () => {
                    const at = place()
                    if (!at) return
                    at.view.dispatch({ selection: { anchor: at.pos } })
                    at.view.focus()
                }
                const name = target.split('/').pop()!.replace(/\.md$/i, '').replace(/\.base\.jsonl$/i, '')
                return (
                    <NoteEmbed
                        name={section && !base() ? `${name} // ${section.replaceAll('#', ' // ')}` : name}
                        onOpen={() => openNote(base() ?? file() ?? wikilinkOpenPath(target, null), base() ? undefined : section)}
                        problem={problem()}
                        look={settings.editor.noteEmbed}
                    >
                        <Show when={baseView()}>
                            {view => (
                                <div class="bismuth-query-block">
                                    <BaseView
                                        view={view()}
                                        hostPath={path}
                                        embeddedSource={{ onReveal: reveal, named: true }}
                                    />
                                </div>
                            )}
                        </Show>
                        {/* built anew when its part went and the name stands for another, so nothing
                            typed on goes into that one unseen */}
                        <Show when={again() + 1} keyed>
                            {_ => (
                                <Show when={read.latest && !base() && !problem() && file()}>
                                    {found => (
                                        <Editor
                                            path={found()}
                                            onSaved={props.onSaved}
                                            noteNames={props.noteNames}
                                            memoryNames={props.memoryNames}
                                            tagNames={props.tagNames}
                                            readOnly={props.readOnly}
                                            hideTitle
                                            hideFrontmatter
                                            fitContent
                                            within={{ notes: around, place, section, onPartGone: () => setAgain(n => n + 1) }}
                                        />
                                    )}
                                </Show>
                            )}
                        </Show>
                    </NoteEmbed>
                )
            })
        // What a note runs beside the shared markdown stack: its block widgets, folds and spell
        // check. The note itself takes these, and so does each side by side column in it.
        const noteBlocks = (): Extension[] => [
            takesParts.of(true),
            queryBlock(() => path),
            // Remembers each block widget's measured height so an external write that
            // re-creates blocks off-screen keeps the scroller's extent right (blockHeights.ts).
            blockHeightRecorder,
            graphBlock(),
            liveGraphBlock(() => path),
            buttonBlock(),
            diagramBlock(),
            drawBlockExtension(),
            embedBlock(props.noteNames, undefined, { revealOnFocus: true, mountNote }),
            imageClicks(openDrawnImage, url => void openExternalUrl(url)),
            notePathFacet.of(path),
            dictationSpot,
            // Note candidates so a wikilink clicked inside a table cell resolves to its real vault
            // path and opens (#33). A getter, not a snapshot, so it never goes stale.
            noteNamesFacet.of(props.noteNames),
            // Tag candidates so a `#tag` typed inside a table cell completes against the SAME list the
            // note body uses (#49) — read by the in-cell editor via this facet.
            tagNamesFacet.of(props.tagNames),
            // livePreview + math come from markdownEditingExtensions above (gated the same way);
            // task-fold + block-fold stay note-only (a cell has no code blocks / long tasks to fold).
            // hasGutter tracks ed.lineNumbers so depth-0 chevrons clear the gutter when it's on;
            // safe to read here since this effect rebuilds the whole view when settings.editor changes.
            ...(ed.livePreview
                ? [
                      taskFold(),
                      foldBlocks(() => path, 'markdown', {
                          hasGutter: ed.lineNumbers,
                      }),
                  ]
                : []),
            // Harper spell + grammar check. Always mounted, because a note's own
            // `spellcheck:` frontmatter key overrides editor.spellcheck either way; it
            // filters lints by kind so spelling and editor.grammarCheck toggle
            // independently (default: spelling on, grammar off), and lints nothing when
            // both are off for this note.
            harperSpellcheck({
                getBodyRange: frontmatterBodyRange,
                spelling: ed.spellcheck,
                grammar: ed.grammarCheck,
            }),
        ]
        const extensions = isYaml
            ? [
                  ...base,
                  // YAML config keeps the conventional 2-space indent step.
                  indentUnit.of(props.draft ? indentIn(text) : '  '),
                  EditorState.tabSize.of(2),
                  // Code files (settings.yaml etc.) always show a line-number gutter — they
                  // are code, so numbering is useful regardless of the prose-note toggle.
                  lineNumbers(),
                  props.draft ? configLanguage(props.draft.format) : yaml(),
                  syntaxHighlighting(yamlHighlight),
                  codeFontTheme,
                  ...(props.draft
                      ? [
                            panelTheme,
                            configHelp(props.draft.format, () => props.draft!.schema()),
                            EditorView.contentAttributes.of({
                                'aria-label': props.draft.label,
                                tabindex: String(tabStop()),
                            }),
                        ]
                      : [foldBlocks(() => path, 'yaml', { hasGutter: true })]),
                  ...(isSettingsBuffer(path)
                      ? [
                            yamlSchema({
                                getSchema: () => settingsSchemaFor(Object.keys(customThemes())),
                                mode: 'settings' as const,
                                resolveLink: () => true,
                            }),
                            settingsCompletion(
                                () => settingsSchemaFor(Object.keys(customThemes())),
                                completionIconNames,
                                templatePaths,
                                vaultPaths,
                                fsPaths,
                            ),
                        ]
                      : []),
              ]
            : [
                  // Note buffers: markdown + live preview, autocomplete, frontmatter
                  // validation, and spell/grammar checking. The whole-note gutter stays
                  // opt-in (prose), while fenced code blocks number themselves inline.
                  ...base,
                  // One Tab = 4 spaces in prose, so an indent is uniform whether you nest a
                  // bullet, a numbered item's child (clears the wider `1. ` marker → renumber
                  // survives), or a plain paragraph. `remove: ["IndentedCode"]` keeps a 4-space
                  // paragraph a paragraph instead of a markdown indented code block.
                  indentUnit.of('    '),
                  EditorState.tabSize.of(4),
                  ...(ed.lineNumbers ? [lineNumbers()] : []),
                  // The note title (`# <title>`) renders as a block widget at the very top of
                  // the document, so it lives inside the scroller and scrolls away with the
                  // content instead of staying pinned. Only real `.md` notes get a title.
                  ...(path.endsWith('.md') && !props.hideTitle
                      ? [
                            noteTitleWidget(path, {
                                title: props.title,
                                readOnly: props.titleReadOnly,
                                source: !ed.livePreview,
                            }),
                        ]
                      : []),
                  // The markdown reading+writing stack shared with the in-cell table editor
                  // (cellEditorExtensions.ts): Cmd/Ctrl-B/I bold/italic, the markdown language + code-block
                  // syntax highlighting, Enter list/blockquote continuation, vault autocomplete (wikilinks /
                  // tags / emoji) + its themed popup, and — gated on ed.livePreview — per-token live preview
                  // + math. ONE factory, so the note body and a table cell render + complete identically —
                  // the core of #15 (per-token reveal in a cell) and #49 (identical emoji popup).
                  ...markdownEditingExtensions({
                      completion: {
                          getNotes: props.noteNames,
                          getEntries: vaultTree,
                          getMemories: props.memoryNames,
                          getTags: props.tagNames,
                          getSchema: noteSchema,
                          getIconNames: completionIconNames,
                          inFrontmatter: isInFrontmatter,
                          // `[[Note#heading]]` completion fetches the target note's body to list its headings.
                          readNote: async p => readNoteCached(p),
                          // Gates the `/` menu's "Query builder" item (queryBuilderEdit.ts /
                          // openQueryBuilder.tsx) — same getter queryBlock(() => path) below gets.
                          getHostPath: () => path,
                      },
                      livePreview: ed.livePreview,
                      columns: { extras: columnExtras },
                  }),
                  // Comments (`%%…%%`, `==words==%%…%%`): glyphs, underlines and their cards.
                  noteComments({
                      path: props.within ? null : path,
                      mountLayer: (host, controller) =>
                          render(() => <CommentMargin {...{ controller }} />, host),
                  }),
                  // The iridescent line under what ai wrote, for a note that is a file of its own.
                  ...(path.endsWith('.md') && !props.draft
                      ? [
                            aiLines({
                                path,
                                isPart: props.within?.section !== undefined,
                                titled: state =>
                                    !props.hideTitle && showsTitle(headingRepeatingTitle(state.doc.sliceString(0, HEAD_CHARS), props.title?.() || deriveTitle(path))),
                            }),
                        ]
                      : []),
                  ...noteBlocks(),
                  // A note that is not on disk says so in its empty body.
                  ...(props.readOnly || props.fitContent || props.draft ? [] : [absentNoteLine(path)]),
                  pageWidth(),
                  yamlSchema({
                      getSchema: noteSchema,
                      mode: 'frontmatter',
                      // A [[Target]] resolves when a note has that name, or when a click on it opens something.
                      resolveLink: target =>
                          props.noteNames().some(n => n.label === target) || !isMissingLink(target),
                  }),
                  // Calendar popover for `date`/`datetime` frontmatter properties (registered in
                  // this note's schema): native date/time inputs + relative-date quick options.
                  datePropertyPicker(noteSchema),
                  // A machine-owned note (a daemon page) hides its frontmatter; display only.
                  ...(props.hideFrontmatter && !props.within?.section ? [hideFrontmatter()] : []),
                  ...(props.fitContent ? [fitContentTheme] : []),
                  ...(props.within ? [insetTheme, embedPlaceFacet.of(props.within.place)] : []),
                  ...(props.within?.section ? [
                            showPart(props.within.section, carriedPart),
                            EditorView.updateListener.of(u => {
                                // after this change is done with: the answer takes this editor down
                                if (partGone(u.state) && !partGone(u.startState))
                                    queueMicrotask(() => props.within?.onPartGone?.())
                            }),
                        ]
                      : []),
                  ...(props.fitContent && props.readOnly ? [hideTrailingBlankLineTheme] : []),
              ]

        // Decide the initial scroll BEFORE creating the view so it can be applied via CodeMirror's
        // `scrollTo` config (the reliable path — CodeMirror applies it during the FIRST measure,
        // before paint, so there's no flash of the top):
        //   • a pending `[[File#Heading]]` anchor wins (applied after creation via revealHeading);
        //   • otherwise restore the saved scroll SNAPSHOT for this buffer. The snapshot is anchored to
        //     a DOCUMENT POSITION, so CodeMirror re-scrolls to it as it measures off-screen line heights
        //     — unlike a raw pixel scrollTop, which on a fresh view clamps against the not-yet-measured
        //     scrollHeight and lands at the BOTTOM (the bug this fixes). Take-and-clear the anchor here
        //     (one-shot) so an unrelated later rebuild — e.g. flipping an editor setting — can't re-fire it.
        const anchor = props.within ? null : takePendingAnchor(path)
        // This pane's own spot (kept across a restart) first, then the note's last spot in any pane.
        const paneSpot = (() => {
            const s = runLeaf ? loadPaneScroll(runLeaf, 'note', path) : undefined
            return isNoteScrollSpot(s) ? s : undefined
        })()
        const snapEffect = anchor
            ? undefined
            : paneSpot
              ? snapshotOfSpot(paneSpot, Text.of(text.split(/\r\n?|\n/)))
              : props.within
                ? undefined
                : loadScrollSnapshot(path)
        // A brand-new note created from a template (settings.templates.newNote) records where its
        // {{cursor}} token landed; seed the initial selection there so the caret starts in the right
        // spot instead of at doc start. One-shot + clamped to the (possibly since-edited) doc length.
        const pendingCursor = props.within ? null : takePendingCursor(path)
        // A part of a note starts with the caret in it: the rest takes none.
        const part = props.within?.section
            ? (carriedPart ?? sectionAt(Text.of(text.split(/\r\n?|\n/)), props.within.section))
            : null
        const initialSelection =
            pendingCursor != null
                ? { anchor: Math.min(pendingCursor, text.length) }
                : part
                  ? { anchor: part.from }
                  : undefined

        // #46: release a deferred disk pull the moment a table cell stops being edited. Bubble
        // order guarantees the widget root's own focusout commit runs first (deeper ancestor),
        // so by the time this fires the cell's content is either committed (pendingSave then
        // gates the reconcile until the save's own merge lands) or unchanged (the reconcile
        // effect pulls disk in immediately). A cell→cell hop inside a table keeps the deferral.
        const releaseCellReload = (e: FocusEvent) => {
            const t = e.target as HTMLElement | null
            if (!t?.closest?.('[data-cell]')) return
            const rt = e.relatedTarget as HTMLElement | null
            if (rt?.closest?.('[data-cell]')) return // still editing the table
            if (!reloadDeferred) return
            reloadDeferred = false
            lastIgnoredVersion = -1 // force a fresh disk check even for an already-seen version
            setCellBlurTick(n => n + 1)
        }

        view = new EditorView({
            parent: host,
            // Restore the exact prior scroll position at construction. Undefined → no initial scroll
            // (fresh buffer / first open / heading anchor, which reveals itself just below).
            scrollTo: snapEffect,
            state: EditorState.create({
                doc: text,
                selection: initialSelection,
                extensions: [
                    ...extensions,
                    // Where Tab lands from outside the pane (tabRouter.ts).
                    ...(props.within ? [] : [EditorView.contentAttributes.of({ 'data-tab-home': '' })]),
                    EditorView.domEventHandlers({
                        focus: (_e, v) => {
                            if (!props.draft) registerEditor(v)
                            return false
                        },
                    }),
                    ...(props.draft ? [] : pointerExtensions()),
                ],
            }),
        })
        // Track every mounted editor (not just the focused one), so a custom-dictionary
        // edit can re-lint all open notes — without touching the last-focused view that
        // the template picker targets. unregisterEditor runs in the onCleanup above.
        // A file from outside the vault is never what an ai chat hears is selected, nor where a template goes.
        if (!props.draft) trackEditor(view)
        // Typing a previous page left behind (the page went away before the write finished, see
        // editor/pendingEdit.ts): merged into the file as it is now, as an ordinary local change that
        // the autosave writes through the same merge as any other edit. Only a freshly-opened note: a
        // same-note rebuild already holds its own live edits. It runs once the view stands, outside
        // this effect's tracking: Solid tracks only up to the first await.
        if (pathChanged && !props.draft) void recoverStash(path, text, view)
        if (caret) restoreCaret(view, caret)
        setEditorFlush(view, flushSaveAsync) // so a rename can persist this buffer before moving (B6)
        setCmView(view) // the ink overlay (Solid-side) reacts to view rebuilds through this
        // #46 blur release (defined above the constructor); dies with the view's DOM on rebuild.
        view.dom.addEventListener('focusout', releaseCellReload)
        // Remember this pane's spot as the reader scrolls and whenever the text changes, not only on
        // teardown: a quit or a crash never tears the view down, and the spot must be stored by
        // then; an edit above the spot moves the text under it. One frame per burst.
        const scrolledView = view
        const scrolledPath = path
        let spotFrame = 0
        const saveSpotSoon = () => {
            if (spotFrame) return
            spotFrame = requestAnimationFrame(() => {
                spotFrame = 0
                if (view !== scrolledView) return
                const spot = spotOfSnapshot(scrolledView.scrollSnapshot())
                if (runLeaf && spot)
                    savePaneScroll(
                        runLeaf,
                        'note',
                        scrolledPath,
                        anchorSpot(spot, scrolledView.state.doc),
                    )
            })
        }
        onSpotDocChanged = saveSpotSoon
        scrolledView.scrollDOM.addEventListener('scroll', saveSpotSoon, {
            passive: true,
        })
        // Wire the rebindable keymap to THIS view — see the `owner` comment above for why
        // runWithOwner (rather than a bare call) is needed here.
        const builtView = view
        runWithOwner(owner, () => keybindingsCompartment.attach(builtView))

        // A pending `[[File#Heading]]` anchor (set by App when this buffer was opened via a
        // heading link) wins over the saved scroll position: jump to the heading instead of
        // restoring the last reader position (`anchor` was taken above, before view creation, so
        // `scrollTo` didn't also apply a saved snapshot). Re-assert across a couple of frames because
        // the same async line-height measure that resets scrollTop can also undo a scrollIntoView.
        // revealHeading returns false when the heading isn't in the doc (renamed / typo / stale
        // autocomplete); only a SUCCESSFUL reveal suppresses the scroll-restore below — otherwise we'd
        // strand the reader at the top instead of returning them to their saved position.
        let revealed = false
        if (anchor && view) {
            const v = view
            revealed = revealHeading(v, anchor, true)
            if (revealed) {
                // Re-assert across the next several frames: CM's async line-height measure (block widgets,
                // wrapping) can scroll back to the top after the initial reveal — the same race the
                // scroll-restore below hardens against. rAF (not requestMeasure) so re-dispatch is legal.
                overFrames(
                    () => view === v,
                    () => revealHeading(v, anchor, true),
                )
            }
        }

        // Snapshot restore, re-asserted. The `scrollTo` config above already placed the view at the
        // saved position during its first measure; re-dispatch the SAME position-anchored effect across
        // the next several frames so a LATER async reflow can't drift it. The note-title block widget
        // grows once the Monaspace prose font finishes loading (its ResizeObserver fires well after the initial
        // measure), and live-preview / Harper decorations re-measure too — each re-dispatch re-scrolls
        // to the exact document position. rAF (not requestMeasure) so re-dispatch is legal. Skipped
        // when a heading anchor claimed the scroll.
        if (snapEffect && !revealed) {
            const v = view
            overFrames(
                () => view === v,
                () => v.dispatch({ effects: snapEffect }),
            )
        }

        // Fallback when this buffer has NO CodeMirror snapshot yet (its scroll was saved before a
        // snapshot could be captured — only a raw pixel offset exists). Restore that offset via the
        // legacy requestMeasure re-assert. (The common source→source tab-switch path always has a
        // snapshot and never reaches here.)
        const restore = snapEffect || revealed || props.within ? undefined : loadScroll(path)
        if (restore != null && restore > 0) {
            const v = view
            v.scrollDOM.scrollTop = restore
            holdScrollTop(v, restore, () => view === v, 1)
        }
    })

    // Skip the SSE echo of versions we already reconciled (typically: our own
    // debounced save came back to us with the same content).
    let lastIgnoredVersion = -1

    createEffect(async () => {
        const change = lastChange()
        cellBlurTick() // #46: re-run when a deferred disk pull is released by a cell blur
        savesLanded() // re-run when the last in-flight save lands
        const path = props.path
        if (!path || !view || props.draft) return
        // Skip our own writes: if any of the changed paths is ours AND the doc
        // text already matches what's on disk, do nothing.
        // A move of a folder names only the folder, and the note may have just landed with it.
        const affectsUs = touchesPath(change.paths, path)
        if (!affectsUs && !reloadHeldBack) return
        if (change.version === lastIgnoredVersion && !reloadHeldBack) return
        // A save is writing: the file is older than the buffer until it lands. Hold the change; the
        // landing re-runs this effect.
        if (savesInFlight > 0) {
            reloadHeldBack = true
            return
        }
        reloadHeldBack = false
        // We have un-flushed local edits — don't touch the VISIBLE buffer yet; reverting now would
        // clobber in-progress typing (e.g. a just-committed table cell). This used to also mean the
        // upcoming autosave would blindly overwrite whatever landed on disk during this window (#46)
        // — that's fixed at the source now: save() re-reads disk itself and three-way-merges (see
        // saveReconcile.ts) rather than trusting a possibly-stale merge anchor, so skipping the buffer
        // reconcile here no longer risks losing the external edit once the pending save runs.
        if (pendingSave) return
        // A table cell is actively being edited: its keystrokes exist only in the cell's DOM
        // (not the doc), so pendingSave can't see them. Reconciling now would rebuild the
        // widget and destroy them (#46). Defer; the blur release re-runs this effect.
        if (hasActiveCellEdit(view)) {
            reloadDeferred = true
            return
        }

        // Captured before the read starts: the SSE-driven read below spans an `await`, and this
        // buffer stays live for its whole width (a rename/move/create routinely fires this read).
        // Comparing this to the post-read doc is what catches a keystroke landing DURING the read
        // — `pendingSave` alone only proves the state at the moment the read STARTED. See
        // editor/sseReconcile.ts for the measured data-loss this closes (3/3).
        const docBeforeRead = view.state.doc.toString()
        let onDisk: string
        try {
            onDisk = await api.read(path)
        } catch {
            return // file may have been deleted; another flow handles tab cleanup
        }
        const onDiskFile = originOf(path, onDisk)
        // Nothing there after a change that named only a folder: the folder left and this page has yet to
        // follow it. Its text stays.
        if (onDisk === '' && docBeforeRead !== '' && change.paths.length > 0 && !change.paths.includes(path)) return
        // The note is gone, or was emptied. When it was renamed outside the app, follow it instead of
        // showing a blank page: a save checked against the buffer's own text writes nothing to a note
        // that no longer holds it, and its refusal names where the note went.
        if (onDisk === '' && docBeforeRead !== '') {
            const probe = await api
                .writeChecked(path, docBeforeRead, docBeforeRead, { from: saver.baseFile() })
                .catch(() => null)
            if (probe?.conflict && probe.movedTo !== undefined) {
                renamedOutside(path, probe.movedTo)
                return
            }
        }
        primeNoteCache(path, onDisk) // freshest on-disk truth — keep the body cache warm
        // Guard: path may have changed while awaiting.
        if (path !== currentPath()) return
        if (!view) return // view destroyed while we were awaiting
        // Re-check after the await: the user may have clicked into a cell while we read disk.
        // (Before the merge anchor advances, so the merge anchor still matches what the buffer holds.)
        if (hasActiveCellEdit(view)) {
            reloadDeferred = true
            return
        }
        const current = view.state.doc.toString()
        const decision = decideSseReconcile({
            pendingSaveAfterRead: pendingSave || savesInFlight > 0,
            docBeforeRead,
            docAfterRead: current,
            onDisk,
            lastSavedText,
        })
        if (decision === 'abort') {
            // The buffer moved (typed text, or a save became pending) while we were awaiting the
            // disk read — `onDisk` is stale evidence about a buffer that no longer exists.
            // Applying it would revert the in-flight edit, and the very save that edit triggers
            // would then write the reverted buffer straight over disk (the measured data loss).
            // Touch neither the merge anchor nor lastIgnoredVersion: that save's own echo re-runs this
            // effect against fresh state once it lands.
            return
        }
        saver.setBase(onDisk, onDiskFile) // buffer has no pending edits here, so this IS (or is about to become) its base
        if (decision === 'noop') {
            // No-op refresh (e.g., our own debounced save echoed back). Record so
            // future identical events don't even trigger the read.
            lastIgnoredVersion = change.version
            return
        }
        if (decision === 'own-echo') {
            // The echo of OUR OWN save, but we've typed further since it was written
            // (current is ahead of onDisk). Reloading here would revert those in-flight
            // characters and disturb the viewport — a "random" jump while typing. Skip;
            // the pending autosave will write `current` and reconcile to it shortly.
            lastIgnoredVersion = change.version
            return
        }
        // Reconcile to the on-disk text with the SMALLEST possible change — only the
        // span between the common prefix and suffix — instead of replacing the whole
        // document. A full {from:0,to:len} replace remounts every decoration in the
        // doc: embedded query-block widgets lose their inner BaseView state, ephemeral
        // folds drop, and the viewport jumps to the top. A minimal change lets
        // CodeMirror map every decoration/widget/fold OUTSIDE the edit across it
        // untouched (and map the selection through it), so a checkbox toggle or a
        // one-line external edit no longer "reloads" the note. The dominant
        // single-region edit becomes a tiny change; scattered edits collapse to one
        // wider change — never worse than the old full replace. (Same pattern already
        // used above for live frontmatter normalization.)
        // Keep the reader where they were, by LINE rather than by pixel: the first line whose top
        // is on screen goes back to the same distance from the viewport's top, at its position in
        // the new text (editor/readerAnchor.ts). A pixel scrollTop is the wrong unit — a rewrite
        // changes the heights above the reader — and CodeMirror's own scroll anchor maps through
        // the one wide change to its edge, so either alone throws the reader to the top or
        // bottom of an agent's rewrite. A scrollIntoView target is what CodeMirror's measure loop
        // re-asserts after the async line-height re-measure, so it sticks where a pinned
        // scrollTop got clobbered. Never the caret: that jumps to wherever the cursor was.
        // Back off if a query-block task-toggle pin is currently re-asserting scrollTop (B24): both
        // want to own the scroll during the same toggle round-trip, and fighting it causes a flicker.
        // The query-block pin already holds the user's intended position, so let it win this window.
        // A hidden pane (a background tab, `display: none`) has no geometry to read a line from;
        // it keeps its pixel scrollTop as before. The scroll target goes in its OWN transaction,
        // after the change: CodeMirror clips a scrollIntoView effect against the document the
        // transaction STARTS from, so riding along with the change would clamp a position past
        // the old end to the old length.
        const scrollTop = view.scrollDOM.scrollTop
        const shown = view.scrollDOM.clientHeight > 0
        let anchor: { pos: number; yMargin: number } | null = null
        if (shown && !queryScrollPinActive) {
            const viewTop =
                view.scrollDOM.getBoundingClientRect().top - view.documentTop
            let top = view.lineBlockAtHeight(Math.max(0, viewTop))
            if (top.top < viewTop - 1 && top.to < current.length)
                top = view.lineBlockAt(top.to + 1)
            anchor = {
                pos: mapReaderAnchor(current, onDisk, top.from),
                yMargin: Math.max(0, top.top - viewTop),
            }
        }
        view.dispatch(
            externalReconcileSpec(current, onDisk, view.state.selection),
        )
        if (anchor)
            view.dispatch({
                effects: [
                    EditorView.scrollIntoView(anchor.pos, {
                        y: 'start',
                        yMargin: anchor.yMargin,
                    }),
                    instantScroll.of(null),
                ],
            })
        else if (!shown && !queryScrollPinActive)
            view.scrollDOM.scrollTop = scrollTop
        // The text saved here before is one of the past now: read again, it is a change taken back, not our echo.
        lastSavedText = onDisk
        lastIgnoredVersion = change.version
    })

    // Keep the reader's scroll position when a setting that changes EDITOR TYPOGRAPHY is
    // edited live (the common case: you're in settings.yaml and backspace a digit in
    // editorFontSize / lineHeight). Those leaves feed settingsCssVars → the editor reflows →
    // CodeMirror re-measures and scrolls its caret back into view. Because the typography
    // settings sit at the TOP of settings.yaml, that caret is near the top, so the viewport
    // "teleports to the top". This effect tracks ONLY those geometry-affecting leaves (so it
    // is inert for every other edit) and re-pins scrollTop across the reflow.
    //
    // We correct via CM's own requestMeasure rather than requestAnimationFrame: the write
    // callback runs right AFTER CM's measure-time scroll but BEFORE the browser paints, so the
    // viewport never visibly moves (an rAF correction lands a frame late → a visible up/down
    // bounce). We re-queue across a few measure cycles because the reflow (and CM's scroll)
    // can span more than one cycle after the CSS variables change.
    createEffect(() => {
        const a = settings.appearance
        const e = settings.editor
        void [
            (props.path && themeOfFile(props.path)) || a.theme, // brings its own fonts and row height
            a.proseFont,
            a.uiFont,
            a.editorFontSize,
            a.monoScale,
            a.textSize,
            e.lineHeight,
        ] // tracked deps (CSS-reflow leaves)
        // a token or theme-file override can also move font/size vars: track every value
        void Object.values(a.tokens ?? {})
        void customThemeOverrides()
        const v = view
        if (!v) return
        holdScrollTop(v, v.scrollDOM.scrollTop, () => view === v)
    })

    // The inline note title (`# <title>`) is no longer a sibling above the editor —
    // it's rendered INSIDE the CodeMirror scroller as a block widget at doc-position 0
    // (see noteTitleWidget, wired into the note extensions above) so it scrolls with
    // the content. The host fills the wrapper; the wrapper stays `position: relative`
    // so the absolutely-positioned find bar still anchors to it.
    return (
        <div
            ref={wrapper}
            data-note-editor
            style={
                props.fitContent
                    ? { position: 'relative' }
                    : { height: '100%', overflow: 'hidden', position: 'relative' }
            }
        >
            <div
                ref={host}
                style={props.fitContent ? undefined : { height: '100%', overflow: 'auto' }}
            />
            <Show when={!finderFor(currentPath() ?? '')?.searching() && isSettingsBuffer(currentPath() ?? '')}>
                <FindHint combo={settings.keybindings.find} onOpen={() => view && openSearchPanel(view)} />
            </Show>
            {/* Draw-anywhere note ink: a stroke layer over the text (real .md notes only). Paint-only
          in normal mode; the toggle-draw-mode keybinding makes it interactive + mounts the
          drawing toolbar. Lives here (not in a CM extension) so it's plain Solid over the view. */}
            <Show when={isInkable(currentPath())}>
                <InkOverlay
                    view={cmView}
                    path={currentPath}
                    active={drawMode}
                    onExit={() => setDraw(false)}
                />
            </Show>
        </div>
    )
}
