// app/src/editor/findCountLabel.ts
// The find bar's count readout, shared by the note find bar (editor/findPanel.ts) and the code/text
// preview's (preview/CodeFindBar.tsx via PreviewView.tsx). Pure, no framework imports.
import { comboText } from '../ui/ascii/parseCombo'

/** The count readout's words, whether they read in the danger tone, and a muted hint after them.
 *  `ai` is the passages shown (`total` 0 when none); `asked` once the query went to the ai.
 *  `confirm` is the `ui-confirm` binding, the key that asks: the hint names it, and with none bound
 *  there is no hint. Pure. */
export function findCountLabel(
    ai: { total: number; current: number } | null,
    literal: { query: string; total: number; current: number },
    canAsk: boolean,
    asked = false,
    confirm: string | undefined = 'Enter',
): { text: string; danger: boolean; hint?: string } {
    if (ai && ai.total > 0) return { text: `ai ${ai.current}/${ai.total}`, danger: false }
    if (!literal.query) return { text: '', danger: false }
    if (literal.total === 0) {
        if (!canAsk) return { text: 'No results', danger: true }
        // asked already: the answer row below the bar is the readout, so no hint
        const key = asked ? '' : comboText(confirm)
        return { text: 'no results', danger: true, ...(key && { hint: `${key} ask` }) }
    }
    return { text: `${literal.current || '–'}/${literal.total}`, danger: false }
}
