// app/src/chatEditorContext.ts
// Pure "what should the <editor-context> preamble say" logic, split out of ChatView.tsx
// (like fileTreeRefresh.ts's decideTreeRefresh) so it's unit-testable headlessly without
// importing the component tree. Drops any file whose RESOLVED AI visibility is "hidden" —
// a hidden note's path/content must never reach the model via this channel, even though
// the user can see it fine in their own editor. "chat-only" files stay IN; that's the
// whole point of that tier. See docs/vault/visibility.md.

import {
    formatCommentsForAgent,
    parseComments,
} from '../../../core/src/noteComments'
import { EXPORT_PANE_LABEL } from './paneContextLabel'
import type { FlashcardSnapshot } from './chatContext'
import type { PreviewPaneState } from '../preview/previewPanes'

export interface EditorContextInput {
    activeFile: string | null
    openFiles: { path: string; label: string }[]
    selection: string
    selectionPath?: string | null
    /** Label of the non-file pane the user is on (graph, daemon inbox, terminal…) — see
     *  paneContextLabel.ts. Names no path the visibility gate needs, except an export label,
     *  which is dropped when it mentions a hidden path. */
    activePane?: string | null
    /** Paths whose RESOLVED visibility is "hidden" (core/src/visibility.ts isVisibleToChat). */
    hiddenPaths: ReadonlySet<string>
    /** Files the user EXPLICITLY referenced in this chat (Row 79) — @-mentioned or dragged in. A
     *  folder is its path with a trailing slash and is listed as a referenced folder.
     *  Listed in the preamble so their content is available to the model, visibility-filtered
     *  like everything else. Deduped against the active file / open tabs so nothing repeats. */
    referencedFiles?: string[]
    /** One line of guidance for the agent (quick ask sets it) — emitted as the FIRST line of the
     *  block, newlines collapsed to spaces. Not a path, so the visibility filter does not apply. */
    instruction?: string | null
    /** Current text of notes whose comments the agent should see (the active file and the selection's
     *  file). Hidden paths are dropped; a note with no comments adds nothing. */
    commentSources?: { path: string; markdown: string }[]
    /** The flashcard the active deck is showing. Listed only while its deck is the visible
     *  active file and neither the deck nor the card's source note is hidden. */
    flashcard?: FlashcardSnapshot | null
    /** The PDF or image preview showing the active file: its page, zoom and reading mode. Listed
     *  only while it shows the (visible) active file. */
    previewPage?: PreviewPaneState | null
}

/** Build the `<editor-context>` preamble text, or "" when there's nothing visible worth
 *  telling the model (mirrors the original buildEditorContext's empty-return contract). */
export function buildEditorContextText(input: EditorContextInput): string {
    const activeFile =
        input.activeFile && !input.hiddenPaths.has(input.activeFile)
            ? input.activeFile
            : null
    const openFiles = input.openFiles.filter(
        f => !input.hiddenPaths.has(f.path),
    )
    const selectionHidden =
        !!input.selectionPath && input.hiddenPaths.has(input.selectionPath)
    const selection = selectionHidden ? '' : input.selection
    // Referenced files (Row 79): drop hidden ones, then anything already named as the active file or
    // an open tab (no point listing it twice).
    const openPaths = new Set(openFiles.map(f => f.path))
    // A referenced FOLDER is its path with a trailing slash (`Projects/Work/`): checked against the
    // hidden set without the slash, and listed on its own line.
    const referenced = (input.referencedFiles ?? []).filter(
        p =>
            !input.hiddenPaths.has(p.replace(/\/+$/, '')) &&
            p !== activeFile &&
            !openPaths.has(p),
    )
    const referencedFiles = referenced.filter(p => !p.endsWith('/'))
    const referencedFolders = referenced.filter(p => p.endsWith('/'))
    const EXPORT_LABEL = EXPORT_PANE_LABEL
    const exportPath = input.activePane?.startsWith(EXPORT_LABEL)
        ? input.activePane.slice(EXPORT_LABEL.length)
        : null
    const activePane =
        input.activePane && !(exportPath && input.hiddenPaths.has(exportPath))
            ? input.activePane
            : null
    const instruction = (input.instruction ?? '').replace(/\s*\n\s*/g, ' ').trim()
    const commentBlocks = (input.commentSources ?? [])
        .filter(c => !input.hiddenPaths.has(c.path))
        .map(c => formatCommentsForAgent(c.path, parseComments(c.markdown)))
        .filter(b => b !== '')
    const card =
        input.flashcard &&
        activeFile &&
        input.flashcard.deck === activeFile &&
        !input.hiddenPaths.has(input.flashcard.source)
            ? input.flashcard
            : null
    const preview =
        input.previewPage &&
        activeFile &&
        input.previewPage.path === activeFile &&
        !input.hiddenPaths.has(input.previewPage.path)
            ? input.previewPage
            : null
    if (
        !instruction &&
        commentBlocks.length === 0 &&
        !card &&
        !activeFile &&
        !activePane &&
        !selection &&
        referenced.length === 0
    )
        return ''
    const lines: string[] = ['<editor-context>']
    if (instruction) lines.push(`Instruction: ${instruction}`)
    if (activeFile) lines.push(`Active file: ${activeFile}`)
    if (activePane) lines.push(`Active pane: ${activePane}`)
    if (openFiles.length)
        lines.push(`Open tabs: ${openFiles.map(f => f.path).join(', ')}`)
    if (referencedFiles.length)
        lines.push(`Referenced files: ${referencedFiles.join(', ')}`)
    if (referencedFolders.length)
        lines.push(`Referenced folders: ${referencedFolders.join(', ')}`)
    if (preview) lines.push(previewLine(preview))
    if (card) lines.push(...flashcardLines(card))
    if (selection) {
        lines.push(
            `Current selection${input.selectionPath ? ` (from ${input.selectionPath})` : ''}:`,
        )
        lines.push('```', selection, '```')
    }
    for (const b of commentBlocks) lines.push(b)
    lines.push('</editor-context>')
    return lines.join('\n')
}

/** The `<editor-context>` line naming the page in view (an image has no page to name). */
function previewLine(p: PreviewPaneState): string {
    const where =
        p.kind === 'image'
            ? p.path
            : p.chapter
              ? `chapter ${p.chapter.index} of ${p.chapter.count} (${p.chapter.title}) of ${p.path}`
              : `page ${p.page} of ${p.pageCount} of ${p.path}`
    return `Viewing ${where} (${p.mode}, ${Math.round(p.zoom * 100)}% zoom)`
}

/** The `<editor-context>` lines naming the flashcard on screen. */
function flashcardLines(card: FlashcardSnapshot): string[] {
    const state = [
        `card ${card.position} of ${card.total}`,
        card.cram ? 'cram' : null,
        card.shuffled ? 'shuffled' : null,
        `asking the ${card.asked}`,
        card.revealed ? 'answer shown' : 'answer not shown yet',
    ].filter(Boolean)
    const lines = [`Current flashcard (${state.join(', ')}):`]
    if (card.source !== card.deck) lines.push(`Source note: ${card.source}`)
    lines.push('Front:', '```', card.front, '```')
    lines.push('Back:', '```', card.back, '```')
    return lines
}
