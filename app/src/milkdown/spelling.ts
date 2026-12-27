// app/src/milkdown/spelling.ts
// Spell check for the rich-text field: the note's checker, red line and right-click menu, drawn as
// ProseMirror decorations. The document is read as markdown text with a position kept for each letter;
// code and the inline atoms (links, tags, math) stand in it as a short piece of code, and no mark that
// touches one is drawn. A quote is someone else's words, so it is left out.
import { Plugin, PluginKey } from '@milkdown/prose/state'
import type { Node } from '@milkdown/prose/model'
import { Decoration, DecorationSet, type EditorView } from '@milkdown/prose/view'
import { checkField, onRecheck, type TextMark } from '../editor/harper'
import { openSpellingMenu } from '../editor/spellingMenu'
import { isMenuKey } from '../ui/menuKeys'
import { squiggleBackground } from '../editor/squiggle'

/** As long as a note waits after typing (editor/harper.ts). */
const DELAY_MS = 400

const key = new PluginKey<DecorationSet>('bismuth-spelling')

export type Prose = {
    text: string
    /** The document position of each letter of `text`, or -1 for one that is not the person's prose. */
    at: number[]
}

/** The document's prose. Blocks are a blank line apart. */
export function proseOf(doc: Node): Prose {
    let text = ''
    const at: number[] = []
    const add = (s: string, pos: (i: number) => number) => {
        for (let i = 0; i < s.length; i++) at.push(pos(i))
        text += s
    }
    // as code, since spaces at the start of a line would make the rest of it a code block, and a bare
    // letter would be read as a word
    const skip = () => add('`x`', () => -1)
    doc.descendants((node, pos) => {
        if (node.type.spec.code || node.type.name === 'blockquote') return false
        if (node.isTextblock && text) add('\n\n', () => -1)
        if (node.isText) {
            const s = node.text!
            const code = node.marks.some(m => m.type.spec.code || m.type.name === 'inlineCode')
            if (code) skip()
            else add(s, i => pos + i)
        } else if (node.type.name === 'hardbreak') add('\n', () => -1)
        else if (node.isInline) skip()
        return true
    })
    return { text, at }
}

function lines(doc: Node, marks: TextMark[], at: number[]): DecorationSet {
    const whole = marks.filter(m => !at.slice(m.from, m.to).includes(-1))
    return DecorationSet.create(
        doc,
        whole.map(mark => {
            const from = at[mark.from]!
            const to = at[mark.to - 1]! + 1
            const kind = mark.spelling ? 'spelling' : 'grammar'
            return Decoration.inline(
                from,
                to,
                { style: `background: ${squiggleBackground(kind)}`, 'data-spelling': kind },
                { mark },
            )
        }),
    )
}

export function spellingPlugin(): Plugin<DecorationSet> {
    return new Plugin<DecorationSet>({
        key,
        state: {
            init: () => DecorationSet.empty,
            apply: (tr, shown) => (tr.getMeta(key) as DecorationSet | undefined) ?? shown.map(tr.mapping, tr.doc),
        },
        props: {
            decorations: state => key.getState(state),
            handleDOMEvents: {
                contextmenu: (view, e) => openMenu(view, e as MouseEvent),
                keydown: (_, e) => {
                    if (!isMenuKey(e)) return false
                    e.preventDefault()
                    return true
                },
            },
        },
        view: view => {
            let timer: ReturnType<typeof setTimeout> | undefined
            let gone = false
            const check = async () => {
                const { doc } = view.state
                const { text, at } = proseOf(doc)
                const marks = await checkField(text).catch(() => [])
                if (gone || !view.state.doc.eq(doc)) return
                view.dispatch(view.state.tr.setMeta(key, lines(doc, marks, at)).setMeta('addToHistory', false))
            }
            const off = onRecheck(() => void check())
            void check()
            return {
                update: (_, before) => {
                    if (view.state.doc.eq(before.doc)) return
                    clearTimeout(timer)
                    timer = setTimeout(() => void check(), DELAY_MS)
                },
                destroy: () => {
                    gone = true
                    clearTimeout(timer)
                    off()
                },
            }
        },
    })
}

function openMenu(view: EditorView, e: MouseEvent): boolean {
    const pos = view.posAtCoords({ left: e.clientX, top: e.clientY })?.pos
    const hit = pos === undefined ? undefined : key.getState(view.state)?.find(pos, pos)[0]
    if (!hit) return false
    const { mark } = hit.spec as { mark: TextMark }
    openSpellingMenu(e, mark, {
        fix: text => {
            // The line moves with the text, so it still says where the words are.
            const now = key.getState(view.state)?.find(undefined, undefined, spec => spec.mark === mark)[0]
            if (!now || view.state.doc.textBetween(now.from, now.to) !== mark.flagged) return
            view.dispatch(view.state.tr.insertText(text, now.from, now.to))
        },
        selected: () => {
            const { from, to } = view.state.selection
            return view.state.doc.textBetween(from, to, '\n')
        },
        insert: text => {
            const { from, to } = view.state.selection
            view.dispatch(view.state.tr.insertText(text, from, to))
        },
        focus: () => view.focus(),
    })
    return true
}
