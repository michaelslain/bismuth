// app/src/editor/slashComplete.ts
// CodeMirror wiring for the `/` slash-insertion menu. All the logic (trigger match, item
// catalog, ranking, snippet parsing) is pure in slashMenu.ts; this file is just the thin
// CompletionSource that reads the editor state, builds the option rows, and applies the
// chosen snippet — mirroring queryComplete.ts. Added to the ONE shared override array in
// autocomplete.ts (a second autocompletion() would conflict).
import { columnHostFacet, takesColumns, takesParts } from './columnHost'
import {
    pickedCompletion,
    startCompletion,
    type Completion,
    type CompletionContext,
    type CompletionResult,
    type CompletionSource,
} from '@codemirror/autocomplete'
import { EditorView } from '@codemirror/view'
import type { IconedCompletion } from './completionDisplay'
import { openSource } from './fencedWidgetBlock'
import {
    SLASH_ITEMS,
    matchSlashPrefix,
    filterSlashItems,
    parseSnippet,
    inCodeFence,
    onTaskLine,
    taskEnd,
    underItem,
    underTask,
    type SlashItem,
} from './slashMenu'
import { extractFrontmatterBoundary } from './frontmatterUtils'
import { todayISO } from '../../../core/src/dates'
import { insertViaQueryBuilder } from './queryBuilderInsert'

// What stands before the `/` on a list line.
const LIST_MARKER = /^\s*(?:[-*+]|\d+[.)])\s+$/

// Today's date as an extra, dynamic item (can't live in the static catalog). YYYY-MM-DD to
// match the vault's daily-note / frontmatter date convention.
function dateItem(): SlashItem {
    const today = todayISO()
    return {
        id: 'date',
        label: "Today's date",
        icon: 'Calendar',
        info: "Insert today's date (YYYY-MM-DD).",
        keywords: ['today', 'date', 'now'],
        snippet: today,
        onTask: 'words',
    }
}

/** `/` slash menu: on a line whose first content char is `/`, offer insertions (headings,
 *  lists, table, query/code/math blocks, quote, callout, divider, page break, links,
 *  properties, date). Gated out of frontmatter (the property sources own it there) and
 *  fenced code/query blocks.
 *
 *  `getHostPath` — supplied ONLY by the note Editor (never the chat composer or a table cell,
 *  neither of which passes it through `vaultCompletion`/`markdownEditingExtensions`) — gates the
 *  items that act on a note: "Query builder" opens a modal that needs to know which note will host
 *  the resulting ```query block, and "Template" inserts into the last-focused note. A surface with
 *  no host note never offers either.
 *
 *  Parts, and the blocks and embeds only a note draws, are offered only where `takesParts` is set. */
export function slashSource(
    inFrontmatter: (ctx: CompletionContext) => boolean,
    getHostPath?: () => string | null,
): CompletionSource {
    return (context: CompletionContext): CompletionResult | null => {
        if (inFrontmatter(context)) return null
        const line = context.state.doc.lineAt(context.pos)
        const textBefore = line.text.slice(0, context.pos - line.from)
        const match = matchSlashPrefix(textBefore)
        if (!match) return null

        // Inside a ``` fence the text is literal (or the query source owns the popup) — stay quiet.
        const upto: string[] = []
        for (let n = 1; n <= line.number; n++)
            upto.push(context.state.doc.line(n).text)
        if (inCodeFence(upto, line.number - 1)) return null

        const from = line.from + match.from
        // Frontmatter must be the FIRST thing in a file, so the Properties item is offered only
        // when the `/` sits at the true document start (line 1, column 0 — NOT after indentation
        // or a list marker) AND no frontmatter block already exists below the line being typed.
        // Without the second check, typing `/` on a fresh line 1 above existing frontmatter would
        // offer Properties and insert a SECOND `---` block, orphaning the real frontmatter.
        const atDocStart = line.number === 1 && match.from === 0 && !context.state.facet(columnHostFacet)
        const allowProps =
            atDocStart &&
            extractFrontmatterBoundary(
                context.state.doc.sliceString(line.to + 1),
            ) === null
        let pool = allowProps
            ? SLASH_ITEMS
            : SLASH_ITEMS.filter(i => i.when !== 'docStart')
        if (!getHostPath)
            pool = pool.filter(i => i.action === undefined)
        if (!context.state.facet(takesColumns)) pool = pool.filter(i => !i.columns)
        if (!context.state.facet(takesParts)) pool = pool.filter(i => !i.part && !i.noteDrawn)
        const items = filterSlashItems([...pool, dateItem()], match.query)

        const options: IconedCompletion[] = items.map(item => ({
            label: item.label,
            info: item.info,
            iconName: item.icon,
            apply(
                view: EditorView,
                completion: Completion,
                applyFrom: number,
                applyTo: number,
            ) {
                if (item.action === 'queryBuilder') {
                    applyQueryBuilder(
                        view,
                        completion,
                        applyFrom,
                        applyTo,
                        getHostPath,
                    )
                    return
                }
                const before = textBefore.slice(0, match.from)
                // The checkbox stays with the words after it, and the block goes on lines of its own under them:
                // under its subtasks too, unless it goes in the task's own item.
                const under = item.onTask !== 'words' && onTaskLine(before)
                const { doc } = view.state
                const own = doc.lineAt(applyTo)
                const line =
                    under && item.onTask !== 'item' ? doc.line(taskEnd(n => doc.line(n).text, doc.lines, own.number)) : own
                if (item.action === 'template') {
                    view.dispatch({
                        changes: under
                            ? [{ from: applyFrom, to: applyTo }, { from: line.to, insert: '\n' }]
                            : { from: applyFrom, to: applyTo },
                        ...(under ? { selection: { anchor: line.to + 1 - (applyTo - applyFrom) } } : {}),
                        annotations: pickedCompletion.of(completion),
                    })
                    // App owns the picker, which inserts at this caret (registerFileEvents.ts).
                    window.dispatchEvent(new Event('bismuth-insert-template'))
                    return
                }
                const block = item.part || item.id.startsWith('columns-')
                // Columns and parts are blocks, which a list marker in front would undo.
                const unmarked = block && LIST_MARKER.test(before)
                const parsed = parseSnippet(item.snippet)
                const snippet = under
                    ? underTask(parsed, before, item.onTask === 'item')
                    : unmarked
                      ? parsed
                      : underItem(parsed, before)
                let { text, caret } = snippet
                let start = under ? line.to : applyFrom
                if (block) {
                    const drawnPart = item.part && !item.reTrigger
                    let above = under ? '\n' : ''
                    if (unmarked) {
                        start = line.from
                        if (line.number > 1 && doc.line(line.number - 1).text.trim()) above = '\n'
                    }
                    if (drawnPart || unmarked || under) {
                        if (!under && doc.sliceString(applyTo, line.to).trim()) text += '\n\n'
                        else if (line.number === doc.lines) text += drawnPart ? '\n' : ''
                        else if (doc.line(line.number + 1).text.trim()) text += '\n'
                    }
                    // Drawn at once, so the caret goes on an empty line under it.
                    if (drawnPart) caret = snippet.text.length + 1
                    text = above + text
                    caret += above.length
                }
                const anchor = start + caret - (under ? applyTo - applyFrom : 0)
                view.dispatch({
                    changes: under
                        ? [
                              { from: applyFrom, to: applyTo },
                              { from: start, insert: text },
                          ]
                        : { from: start, to: applyTo, insert: text },
                    selection: { anchor },
                    annotations: pickedCompletion.of(completion),
                    // A block with something still to fill in stays open: drawn, it would push the caret out.
                    effects: (item.part ? item.reTrigger : item.noteDrawn) ? openSource.of(anchor) : [],
                })
                if (item.reTrigger) startCompletion(view)
            },
        }))
        // filter:false → keep OUR keyword-aware ranking; no validFor → re-query each keystroke
        // (matchSlashPrefix re-runs, so the list narrows and a space/non-word char closes it).
        return { from, options, filter: false }
    }
}

/** Apply branch for the "Query builder" item: delete the `/…` trigger text, open the modal, and
 *  on confirm insert the generated ```query fence at the trigger's position — on cancel nothing
 *  is inserted (the trigger text is already gone). The position-tracking + insert/cancel
 *  mechanics live in queryBuilderInsert.ts (unit-tested there); this function is just the wiring
 *  that supplies `hostPath` and the actual opener.
 *
 *  `openQueryBuilder` is loaded via a DYNAMIC import, not a static one: it transitively imports
 *  `../bases/QueryBuilder` (a Solid component), which bun's test transform can't compile outside
 *  a `.tsx` or a dynamic import — the same trap cellEditorExtensions.ts documents for
 *  `livePreview`. A static import here would break every headless test that reaches this module
 *  through `autocomplete.ts` (autocomplete.test.ts, emojiSource.test.ts, memoryRefSource.test.ts),
 *  none of which ever exercises this branch. If the chunk fails to load, `.catch` tears the
 *  tracker down via `bridge.onClose()` — otherwise the trigger text stays deleted with a listener
 *  attached forever and the slash item silently does nothing. */
function applyQueryBuilder(
    view: EditorView,
    completion: Completion,
    applyFrom: number,
    applyTo: number,
    getHostPath?: () => string | null,
): void {
    insertViaQueryBuilder(
        view,
        applyFrom,
        applyTo,
        bridge => {
            void import('./openQueryBuilder')
                .then(({ default: openQueryBuilder }) => {
                    openQueryBuilder({
                        hostPath: getHostPath?.() ?? undefined,
                        ...bridge,
                    })
                })
                .catch(() => bridge.onClose())
        },
        pickedCompletion.of(completion),
    )
}
