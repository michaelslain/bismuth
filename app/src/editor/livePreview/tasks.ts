// app/src/editor/livePreview/tasks.ts
import { Decoration, WidgetType } from '@codemirror/view'
import type { EditorState, Line, Range } from '@codemirror/state'
import { createSignal, type Setter } from 'solid-js'
import { render } from 'solid-js/web'
import { TaskCheckbox, charToStatus, type TaskStatus } from '../TaskCheckbox'
import { FIELD_SCAN, isFieldText, parseFields } from '../../../../core/src/taskFields'
import { commentTokens } from '../../../../core/src/noteComments'
import { todayISO } from '../../../../core/src/dates'
import { isOverdue } from '../../bases/taskDisplay'
import { hide } from '../inlineEmphasis'
import { indentLine, listDepth, listMarkerMark } from './lists'
import { TASK_LINE_RE } from './patterns'

const taskDoneMark = Decoration.mark({ class: 'cm-task-done' })
// A bracket task field (`[due 2026-09-14]`, `[high]`, `[every week]`) rendered as a chip.
// A mark, not a replace widget: the raw text IS the drawing, so there is nothing to hide
// and no cursor-reveal logic to build.
const fieldMark = Decoration.mark({ class: 'cm-task-field' })
// The due chip of a task that is late, in the colour tables and boards draw it in.
const overdueMark = Decoration.mark({ class: 'cm-task-field cm-task-overdue' })

// DOM node carrying the Solid dispose fn + a status setter, so updateDOM can push
// a new status into the already-mounted component (keeps the node → CSS transitions
// animate instead of snapping on recreate).
type CheckboxDom = HTMLElement & {
    __dispose?: () => void
    __setStatus?: Setter<TaskStatus>
}

// Checkbox widget — mounts the <TaskCheckbox> Solid component in place of the
// "- [ ]" / "- [x]" / "- [/]" / "- [-]" prefix off the cursor line.
export class CheckboxWidget extends WidgetType {
    constructor(private readonly status: TaskStatus) {
        super()
    }

    eq(other: CheckboxWidget): boolean {
        return other.status === this.status
    }

    toDOM(): HTMLElement {
        // Gutter span so the box sits in the same hanging column as bullets.
        const wrap = document.createElement('span') as CheckboxDom
        wrap.className = 'cm-checkbox'
        const [status, setStatus] = createSignal<TaskStatus>(this.status)
        wrap.__dispose = render(() => TaskCheckbox({ status }), wrap)
        wrap.__setStatus = setStatus
        return wrap
    }

    // Only the status changed: drive it through the signal so Solid updates the
    // mounted component in place and the CSS transition runs.
    updateDOM(dom: HTMLElement): boolean {
        const setStatus = (dom as CheckboxDom).__setStatus
        if (!setStatus) return false
        setStatus(this.status)
        return true
    }

    destroy(dom: HTMLElement): void {
        ;(dom as CheckboxDom).__dispose?.()
    }

    ignoreEvent(): boolean {
        return false
    }
}

/** Task line (`- [ ] item`): checkbox widget, struck text when done, bracket-field chips. Must run
 *  BEFORE the bullet pass so task lines never get a bullet glyph. Returns whether the line is a
 *  task line. */
export function pushTaskLine(
    deco: Range<Decoration>[],
    state: EditorState,
    line: Line,
    text: string,
    onCursor: boolean,
    revealsPrefix: (from: number, to: number) => boolean,
): boolean {
    let isTaskLine = false
    // Inner char: space=todo, x/X=done, "/" or "\"=in-progress, "-"=cancelled.
    const taskMatch = text.match(TASK_LINE_RE)
    if (taskMatch) {
        isTaskLine = true
        const status = charToStatus(taskMatch[4])
        const struck = status === 'done' || status === 'cancelled'
        const taskDepth = listDepth(
            state,
            line.from + taskMatch[1].length,
            taskMatch[1],
        )
        if (struck) {
            // strike only the task text, not the indentation/checkbox
            const textStart = line.from + taskMatch[0].length
            if (line.to > textStart)
                deco.push(taskDoneMark.range(textStart, line.to))
        }
        // An EMPTY item (nothing after the marker) with the caret on it must render the raw
        // marker, not the atomic checkbox widget: a whole-line replace leaves the end-of-line
        // caret unanchored and it renders at the far left (B2). Showing raw keeps it anchored.
        const prefixEnd = line.from + taskMatch[0].length
        // Bracket fields (`[due 2026-09-14]`, `[high]`, `[every week]`) render as chips.
        // FIELD_SCAN is a CANDIDATE matcher only — it finds every bracket group that
        // could not possibly be a wikilink or a markdown link, nothing more. It still
        // matches `[chapter 3]`, `[due sept 14]` and `[due 2026-02-30]` (a real key with
        // a calendar-impossible date), none of which `parseFields` treats as a field. So
        // every candidate is gated through `isFieldText`, which delegates to the SAME
        // `classify()` the parser itself calls — never a second copy of the key whitelist
        // or the date check. Skipping this gate is exactly how the raw text and the
        // rendered chip would drift apart: a chip on `[due 2026-02-30]` would tell the
        // user it IS a recognised date, defeating the whole point of the disambiguation
        // rule that keeps a calendar-impossible date visible as plain text.
        // Field ranges start past `prefixEnd`, so they can never overlap the `hide` range
        // on the indent or `listMarkerMark` on the checkbox.
        FIELD_SCAN.lastIndex = 0
        const rest = text.slice(taskMatch[0].length)
        // The parser reads no field in a `%%comment%%`, and only the first due date counts.
        const comments = commentTokens(rest)
        let dueSeen = false
        for (const fm of rest.matchAll(FIELD_SCAN)) {
            if (!isFieldText(fm[1]!)) continue
            const from = prefixEnd + fm.index!
            const end = fm.index! + fm[0].length
            const inComment = comments.some(c => fm.index! < c.to && end > c.from)
            const due = dueSeen || inComment ? undefined : parseFields(fm[0]).dates.due
            if (due) dueSeen = true
            const late = due !== undefined && isOverdue({ due, resolved: struck }, todayISO())
            deco.push((late ? overdueMark : fieldMark).range(from, from + fm[0].length))
        }
        const emptyActive = prefixEnd === line.to && onCursor
        if (emptyActive || revealsPrefix(line.from, prefixEnd)) {
            // Raw, but indent like the rendered view (hide the literal leading
            // whitespace, drive indent from the same hanging-indent decoration) and
            // show the "- [ ]" marker in the mono font.
            deco.push(indentLine('cm-task', taskDepth).range(line.from))
            const indentLen = taskMatch[1].length
            if (indentLen > 0)
                deco.push(hide.range(line.from, line.from + indentLen))
            deco.push(
                listMarkerMark.range(
                    line.from + indentLen,
                    line.from + taskMatch[0].length,
                ),
            )
        } else {
            // Replace the WHOLE prefix (indent + marker + spaces + [x] + trailing space)
            // with the checkbox; the gutter + gap come from CSS, not the literal whitespace.
            deco.push(indentLine('cm-task', taskDepth).range(line.from))
            deco.push(
                Decoration.replace({
                    widget: new CheckboxWidget(status),
                }).range(line.from, line.from + taskMatch[0].length),
            )
        }
    }
    return isTaskLine
}
