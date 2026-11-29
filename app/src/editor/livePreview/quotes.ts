// app/src/editor/livePreview/quotes.ts
import { Decoration, WidgetType } from '@codemirror/view'
import type { Range, Line, Text } from '@codemirror/state'
import { render } from 'solid-js/web'
import BlockCopyButton from '../../ui/BlockCopyButton'
import { hide, syntaxMark } from '../inlineEmphasis'
import { BLOCKQUOTE_RE, quoteRunText } from '../blockRegions'

const quoteLine = Decoration.line({ class: 'cm-quote' })

// The copy button a quote wears at the right end of its first line (the same glyph a code block's
// header carries, BlockCopyButton). Positioned absolutely inside the `.cm-quote` line, which
// reserves room for it on the right, so it never moves the text or the caret.
class QuoteCopyWidget extends WidgetType {
    constructor(private readonly text: string) {
        super()
    }

    eq(other: QuoteCopyWidget): boolean {
        return other.text === this.text
    }

    toDOM(): HTMLElement {
        const wrap = document.createElement('span') as HTMLElement & {
            __dispose?: () => void
        }
        wrap.className = 'cm-quote-copywrap'
        wrap.__dispose = render(
            () => BlockCopyButton({ text: this.text, label: 'Copy quote' }),
            wrap,
        )
        return wrap
    }

    destroy(dom: HTMLElement): void {
        ;(dom as HTMLElement & { __dispose?: () => void }).__dispose?.()
    }

    ignoreEvent(): boolean {
        return true // let the button handle its own clicks
    }
}

/** Blockquote line: the `cm-quote` line mark, the copy button on a quote's first line, and the
 *  `>` hidden off the cursor line. `inCallout` is true for a revealed callout's raw `>` lines. */
export function pushQuote(
    deco: Range<Decoration>[],
    doc: Text,
    line: Line,
    text: string,
    onCursor: boolean,
    inCallout: boolean,
) {
    const qm = text.match(BLOCKQUOTE_RE)
    if (qm) {
        deco.push(quoteLine.range(line.from))
        // A quote's first line carries its copy button. A revealed callout falls through
        // here as raw `>` lines; it is a callout, not a quote, so it gets none.
        const prev = line.number > 1 ? doc.line(line.number - 1).text : ''
        if (!BLOCKQUOTE_RE.test(prev) && !inCallout)
            deco.push(
                Decoration.widget({
                    widget: new QuoteCopyWidget(quoteRunText(doc, line.number)),
                    side: 1,
                }).range(line.to),
            )
        if (!onCursor)
            deco.push(hide.range(line.from, line.from + qm[0].length))
        else deco.push(syntaxMark.range(line.from, line.from + qm[0].length))
    }
}
