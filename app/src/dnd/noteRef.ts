// app/src/dnd/noteRef.ts
// Pure helpers shared by the drag-drop drop handlers (Row 74): turning a dragged
// note path into a wikilink / chat reference, and reading the note path back off a
// DragDescriptor regardless of whether the drag started from the sidebar or a tab/pane.
// Kept dependency-light (the DragDescriptor type + the CHAT_PREFIX string constant) so
// it's unit-testable headlessly.
import type { DragDescriptor } from './viewDrag'
import type { Zone } from './geometry'
import { CHAT_PREFIX, DAEMON_CHAT_ID, DAEMON_TAB } from '../tabIds'
import { isImagePath, isPdfPath } from '../../../core/src/fileKinds'
import { linkTargetFor } from '../../../core/src/linkTarget'

/** True for a markdown note path (the only thing a `[[wikilink]]` / chat mention makes sense for). */
export function isMarkdown(path: string): boolean {
    return /\.(md|markdown)$/i.test(path)
}

/** True for a file a note can REFERENCE — a markdown note (`[[wikilink]]`) or an image/PDF
 *  (`![[embed]]`). The one test for which tabs and panes carry their path as a drag source, so a tab
 *  or pane header dropped on a note links exactly what a sidebar row of the same file would. */
export function isLinkablePath(path: string): boolean {
    return isMarkdown(path) || isImagePath(path) || isPdfPath(path)
}

/** The wikilink-visible name of a note path: its basename with the markdown extension stripped
 *  (wikilinks resolve by filename, not path — `Projects/Gamma.md` → `Gamma`). */
export function noteNameFromPath(path: string): string {
    const base = path.split('/').pop() ?? path
    return base.replace(/\.(md|markdown)$/i, '')
}

/** `[[Name]]` for a note path — inserted into an editor (drop-to-link) or a chat draft
 *  (drop-to-mention). `noteIds` are every note's graph id (vault path, `.md` stripped) — when more
 *  than one shares `path`'s basename, `linkTargetFor` path-qualifies the link instead of writing a
 *  bare name that would resolve ambiguously. */
export function wikilinkFor(path: string, noteIds: Iterable<string>): string {
    const id = path.replace(/\.md$/i, '')
    return `[[${linkTargetFor(id, noteIds)}]]`
}

/** The filesystem path a descriptor would MOVE (Row 73): notes + folders from the sidebar, and a
 *  tab/pane that carries its file path. Null when the descriptor isn't backed by a vault path
 *  (e.g. a chat/terminal/graph tab). Extension-agnostic — any file or folder can be moved. */
export function descriptorMovePath(d: DragDescriptor | null): string | null {
    if (!d) return null
    if (d.kind === 'note' || d.kind === 'folder') return d.path
    if (d.kind === 'tab' || d.kind === 'pane') return d.path ?? null
    return null
}

/** The path a descriptor can be REFERENCED by in an EDITOR (Row 74 drop-to-[[wikilink]]): a markdown
 *  note only — folders and non-markdown files (`.sheet`/`.draw`/…) return null. */
export function descriptorNotePath(d: DragDescriptor | null): string | null {
    if (!d || d.kind === 'folder') return null
    const p = descriptorMovePath(d)
    return p && isMarkdown(p) ? p : null
}

/** The path a descriptor can REFERENCE inside a CHAT (Row 74 + Row 79b): ANY file or folder that
 *  carries a vault path — a sidebar note/folder, or a path-backed tab/pane. Broader than
 *  descriptorNotePath (markdown notes only, for editor wikilink drops): a chat mention just NAMES
 *  the file for the model to pull in, so non-markdown files and folders are fair game too. Currently
 *  identical to descriptorMovePath, kept as its own name so a chat-reference call site reads clearly. */
export function descriptorChatRefPath(d: DragDescriptor | null): string | null {
    return descriptorMovePath(d)
}

/** The path a descriptor can be EMBEDDED as an image/PDF into a note (Row 74's binary-drop
 *  variant of drop-to-[[wikilink]]): a tree image/PDF file, or a path-backed tab/pane showing
 *  one. Null for markdown notes, folders, and any other file kind — `descriptorNotePath` covers
 *  the markdown case, and the two never overlap. */
export function descriptorEmbedPath(d: DragDescriptor | null): string | null {
    const p = descriptorMovePath(d)
    if (!p) return null
    return isImagePath(p) || isPdfPath(p) ? p : null
}

/** `![[basename]]` for a binary path — the markdown embed syntax, resolved (like a wikilink) by
 *  filename rather than full path. Unlike `wikilinkFor`, the extension is KEPT: an embed target
 *  must still resolve to the actual image/PDF file on disk, not a note-style stripped name.
 *  `filePaths` are every vault FILE path (extension kept); when another one shares `path`'s
 *  basename, `linkTargetFor` path-qualifies the embed instead of writing an ambiguous bare name. */
export function embedFor(path: string, filePaths: Iterable<string>): string {
    return `![[${linkTargetFor(path, filePaths)}]]`
}

/** True when dropping `descriptor` onto a pane showing `content`, in `zone`, should insert a CHAT
 *  REFERENCE (a `[[mention]]` in that chat's composer — a chat tab or the daemon page) rather than
 *  split/graft the pane: the pane is a chat, the payload carries a referenceable path, and the drop
 *  is in the middle of the pane. The outer band splits, the same as on a note (`chatReferencePath`
 *  puts a chat pane on the reference geometry). A folder never opens in a pane, so it mentions from
 *  anywhere. This is the SHARED predicate the drop HANDLER (App) and the drop-AFFORDANCE cue
 *  (PaneLeaf) both call, so the cue shown can never disagree with what the drop does. */
export function isChatReferenceDrop(
    content: string | undefined,
    descriptor: DragDescriptor | null,
    zone: Zone,
): boolean {
    return (
        chatReferencePath(content, descriptor) !== null &&
        (zone === 'center' || descriptor?.kind === 'folder')
    )
}

/** The path a drop of `descriptor` onto a chat pane showing `content` would mention, or null when
 *  `content` is not a chat or the payload names no path. */
export function chatReferencePath(
    content: string | undefined,
    descriptor: DragDescriptor | null,
): string | null {
    return chatIdForContent(content) !== null
        ? descriptorChatRefPath(descriptor)
        : null
}

/** The chat a pane's content hosts: a chat tab's own id, or the daemon page's inline chat
 *  (`::daemon` → DAEMON_CHAT_ID). Null for every other pane. */
export function chatIdForContent(content: string | undefined): string | null {
    if (!content) return null
    if (content.startsWith(CHAT_PREFIX)) return content.slice(CHAT_PREFIX.length)
    if (content === DAEMON_TAB) return DAEMON_CHAT_ID
    return null
}

/** The path a drop of `descriptor` onto a pane showing `content` (with `hasEditor` a live
 *  CodeMirror view) would insert a `[[wikilink]]`/`![[embed]]` for — or null when this isn't a
 *  reference drop at all. Non-null iff ALL of: `hasEditor`, `content` is a markdown note, the
 *  payload resolves a linkable path via `descriptorNotePath` ?? `descriptorEmbedPath`, and that path
 *  isn't the pane's own content (no self-reference). WHERE the drag started does not matter: a
 *  sidebar row, a tab and a split pane's header carrying the same file all link it. It used to be
 *  sidebar rows only, so the same file dropped on the same spot linked from the sidebar but
 *  replaced the pane from a tab or pane header. This is the ONE predicate behind both the
 *  reference-zone GEOMETRY (`usesReferenceGeometry`, consulted while the drag is still moving) and
 *  the reference-drop BEHAVIOUR (`isEditorReferenceDrop`, consulted at drop) — they differ only by
 *  whether `zone === 'center'` is also required, so the cue shown mid-drag can never disagree with
 *  what the drop actually does. */
export function editorReferencePath(
    content: string | undefined,
    descriptor: DragDescriptor | null,
    hasEditor: boolean,
): string | null {
    if (!content || !isMarkdown(content) || !hasEditor) return null
    const refPath = descriptorNotePath(descriptor) ?? descriptorEmbedPath(descriptor)
    return refPath !== null && refPath !== content ? refPath : null
}

/** True when dropping `descriptor` onto a pane showing `content`, in `zone`, should insert an
 *  editor reference (a `[[wikilink]]` or `![[embed]]` at the drop point, Row 74c) rather than
 *  split/graft the pane: `zone` is `center` and `editorReferencePath` resolves a path. Same
 *  predicate as `usesReferenceGeometry` below, plus the center-zone requirement — see
 *  `editorReferencePath`'s comment for what "resolves" means. This is the SHARED predicate the
 *  drop HANDLER (App) and the drop-AFFORDANCE cue (PaneLeaf) both call, mirroring
 *  `isChatReferenceDrop` for the note-editor case. */
export function isEditorReferenceDrop(
    content: string | undefined,
    descriptor: DragDescriptor | null,
    zone: Zone,
    hasEditor: boolean,
): boolean {
    return (
        zone === 'center' &&
        editorReferencePath(content, descriptor, hasEditor) !== null
    )
}

/** Whether a pane drop uses the large reference zone (`referenceZoneForPoint`) instead of the
 *  split-replace box (`dropZoneForPoint`, Row 74's center box): exactly when `editorReferencePath`
 *  resolves a path — the SAME predicate `isEditorReferenceDrop` uses to decide the actual drop
 *  behaviour, minus its `zone === 'center'` requirement (the geometry is what DECIDES the zone, so
 *  it can't itself depend on one). Because the band and the drop share this one predicate, they can
 *  never disagree — a pathless drag (a chat/terminal/graph tab), a folder or a non-markdown pane all
 *  fall through to the ordinary split-box geometry with no special-casing here. */
export function usesReferenceGeometry(
    descriptor: DragDescriptor | null,
    hasEditor: boolean,
    content: string | undefined,
): boolean {
    return (
        editorReferencePath(content, descriptor, hasEditor) !== null ||
        chatReferencePath(content, descriptor) !== null
    )
}
