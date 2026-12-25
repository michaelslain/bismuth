// app/src/editor/cellEditorExtensions.ts
//
// The SHARED markdown reading+writing stack, factored out so the note editor (Editor.tsx) and the
// in-cell table editor (cellEditor.ts, mounted by tableWidget.ts) render from the SAME code — the
// crux of #15 and #49. Both surfaces call `markdownEditingExtensions`, so the cell's edit face gets:
//   • per-token LIVE PREVIEW as literally the same `livePreview` extension the note body uses, so a
//     cell reveals only the token under the caret (bold shows bold, `- ` shows a bullet, a heading
//     renders, math renders) exactly like the outside editor — permanent parity, not a copy (#15);
//   • the EXACT SAME `:emoji:` / `[[wikilink]]` / `#tag` autocomplete popup (`vaultCompletion` +
//     `completionTheme`), with the full emoji library — same source, same styling (#49).
//
// "Same code, not copied" is the whole point: whenever the note editor's live-preview or completion
// behavior changes, the cell's changes with it, because they are one extension array.
//
// NOTE: this module transitively imports `livePreview`, which pulls in Solid `.tsx` that bun's test
// transform can't compile — so it must only ever be reached from a `.tsx` (Editor.tsx) or via a
// DYNAMIC import (cellEditor.ts is dynamically imported by tableWidget.ts), never statically from a
// headless-tested `.ts`.
import type { Extension } from '@codemirror/state'
import { markdown } from '@codemirror/lang-markdown'
import { syntaxHighlighting } from '@codemirror/language'
import { styleTags, tags as t } from '@lezer/highlight'
import type { CompletionContext } from '@codemirror/autocomplete'
import { toggleBold, toggleItalic } from './markdownFormat'
import { livePreview } from './livePreview'
import { enterKeymap } from './enterKeymap'
import { mathBlock } from './mathBlock'
import { latexHighlightTheme } from './latexHighlight'
import { mathResultTheme } from './mathResult'
import { mathClick } from './mathClick'
import { mathBox } from './mathBoxHost'
import { vaultCompletion } from './autocomplete'
import { columnsBlock } from './columnsBlock'
import { columnStart } from './columnStart'
import { takesColumns } from './columnHost'
import { completionTheme } from './completionDisplay'
import { codeHighlightStyle } from './codeHighlight'
import { codeLanguages } from './codeLanguages'
import { buildSettingsKeymap } from './settingsKeymap'
import type { NoteCandidate } from './wikilink'
import type { MemoryCandidate } from '../../../core/src/memoryRef'
import type { FileCandidate } from './atMention'
import type { Schema } from '../../../core/src/schema/types'

/** The vault-aware autocomplete inputs `vaultCompletion` needs — supplied by whichever host mounts
 *  the stack (the note editor from its props / registry; the table cell from the outer view's
 *  facets). Identical shape either way, so the popup is byte-for-byte the same (#49). */
export interface CellCompletionOptions {
    getNotes: () => NoteCandidate[]
    /** The 3rd brain's memory notes, powering the `~slug` reference picker. Supplied by the note
     *  editor + the chat composer; absent in a table cell. Empty when the daemon is disabled — then
     *  the `~` popup simply never opens. */
    getMemories?: () => MemoryCandidate[]
    getTags: () => string[]
    /** Note-editor-only: every file in the vault, for the base a query block names. */
    getEntries?: () => { path: string }[]
    getSchema: () => Schema
    getIconNames: () => string[]
    inFrontmatter: (ctx: CompletionContext) => boolean
    readNote: (path: string) => Promise<string>
    /** Composer-only (Row 79a): the full vault file list for the `@file` mention switcher, plus a
     *  callback fired with the picked file's path so the chat wires it into its context. Absent
     *  everywhere else (note editor, table cell) — then the at-mention source isn't added. */
    getFiles?: () => FileCandidate[]
    onFileMention?: (path: string) => void
    /** Note-editor-only: the current note's path, gating the `/` menu's "Query builder" item
     *  (see autocomplete.ts's `vaultCompletion`). Absent for the chat composer and table cells. */
    getHostPath?: () => string | null
    /** Composer-only opt-out: passed straight through to `vaultCompletion` — see its own doc
     *  comment. Absent (or `true`) keeps the note editor + table cell `/` menu unchanged. */
    slashMenu?: boolean
}

export interface MarkdownStackOptions {
    completion: CellCompletionOptions
    /** Include the live-preview + math layer (default true). Mirrors `settings.editor.livePreview`,
     *  so a cell renders raw (like the note editor with live preview off) when the user turns it off. */
    livePreview?: boolean
    /** Draw side by side columns blocks, part of the live preview. `false` leaves them as source (a
     *  table cell, the chat composer). `extras` are the host's own extensions a column runs beside
     *  this stack, such as its block widgets. */
    columns?: false | { extras: () => Extension[] }
}

/** The markdown editing stack shared by the note editor and the in-cell table editor: bold/italic
 *  toggles, the markdown language + code-block syntax highlighting, Enter list/blockquote
 *  continuation, vault autocomplete (wikilinks / tags / emoji) + its themed popup, and — gated —
 *  per-token live preview + math. Returned as an extension array both callers spread into their own
 *  config (each adds its own history/theme/keymaps around it). */
export function markdownEditingExtensions(
    opts: MarkdownStackOptions,
): Extension[] {
    const { columns } = opts
    return [
        // toggle-bold / toggle-italic are settings-driven (core/src/keybindings.ts; default
        // Mod-B / Mod-I), via `buildSettingsKeymap` — read once, when this array is built. Every
        // current caller rebuilds this whole stack at a point that already reflects the current
        // setting: cellEditor.ts on every cell activation (transient by design), and the note
        // editor / MarkdownField once at mount. Neither wires a LIVE (no-rebuild) reconfigure for
        // this pair — a caller that needs a rebind to take effect on an already-mounted, long-lived
        // view without rebuilding it would need its own `settingsKeymapCompartment` layered in front
        // of this, the same way it already owns its own Tab/indent bindings (see MarkdownField.tsx).
        // KNOWN ASYMMETRY: unlike every other rebindable editor key (open-completion,
        // accept-completion, indent, outdent, plus everything MarkdownField/CardEditor wire through
        // their own compartments), a rebind of toggle-bold/toggle-italic on Editor.tsx's note editor
        // or on MarkdownField.tsx does NOT take effect until that view remounts (a file switch or
        // reload) — because both spread this shared, once-built array rather than reconfiguring it
        // live. Converting this pair to a compartment is a real change (touches every caller) and is
        // deliberately out of scope here; this comment exists so the next reader does not have to
        // rediscover the gap by testing a rebind and finding it silently does nothing.
        buildSettingsKeymap([
            { id: 'toggle-bold', run: toggleBold },
            { id: 'toggle-italic', run: toggleItalic },
        ]),
        // `remove: ["IndentedCode"]` keeps a 4-space-indented line prose, not a code block.
        // A markdown `\$` / `\#` escape is prose, not a code escape: retag it as plain content so
        // codeHighlightStyle's `t.escape` teal (meant for `\n` in fenced code) never tints a
        // literal dollar or hash. livePreview hides the backslash off the caret.
        // addKeymap: false — enterKeymap below owns Enter and Backspace (see its header).
        markdown({
            codeLanguages,
            addKeymap: false,
            extensions: [
                { remove: ['IndentedCode'] },
                { props: [styleTags({ Escape: t.content })] },
            ],
        }),
        // Enter continues list/blockquote markup, else a plain newline (no stray auto-indent).
        enterKeymap,
        syntaxHighlighting(codeHighlightStyle),
        // The vault autocomplete — wikilinks, tags, `:emoji:` (full library), etc. — plus its themed
        // popup, so the note editor and the cell pop the identical menu (#49).
        vaultCompletion(opts.completion),
        completionTheme,
        // Per-token live preview (the same code that drives the note body's reveal, #15) + math.
        ...(opts.livePreview !== false
            ? [livePreview, mathBlock(), latexHighlightTheme, mathResultTheme, mathBox, mathClick]
            : []),
        takesColumns.of(columns !== false),
        ...(opts.livePreview !== false && columns !== false
            ? [
                  columnsBlock(() => [...markdownEditingExtensions(opts), ...(columns?.extras() ?? [])]),
                  ...(columns ? columnStart : []),
              ]
            : []),
    ]
}
