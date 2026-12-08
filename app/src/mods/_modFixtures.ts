// app/src/mods/_modFixtures.ts: story-only. A fake ModViewSource with live state (a counter, a
// list of notes) and the HTML a real mod would return. Renders resolve as microtasks unless held (`hold()`), so a story
// waits on the frame's `data-booted`, never on a timer.
import type {
    ModPageContribution,
    ModViewContent,
    ModViewSource,
    ModViewTarget,
    ModWidgetContribution,
} from '../../../core/src/mods/types'

export type FakeModSource = ModViewSource & {
    count(): number
    notes(): string[]
    runs: string[]
    actions: { action: string; data: Record<string, string> }[]
    lastHtml(): string
    /** While held, every render waits; `release()` lets them all resolve. For a loading state. */
    hold(): void
    release(): void
}

const CSS = `
ul { list-style: none; margin: 0; padding: 0 }
li { height: var(--row-h); line-height: var(--row-h) }
a { color: var(--accent); cursor: pointer }
.row { display: flex; gap: var(--sp-4); align-items: center; height: var(--row-h) }
input { font: inherit; color: var(--fg); background: transparent; border: 0; border-bottom: var(--rule-soft); padding: 0; height: var(--row-h); box-sizing: border-box; outline: none }
button, [data-mod-action] { font: inherit; color: var(--accent); background: none; border: 0; cursor: pointer; padding: 0 }
.faint { color: var(--faint) }
`

const name = (p: string): string => p.replace(/^.*\//, '').replace(/\.md$/, '')

export function fakeModSource(initial: string[] = ['Projects/Roadmap.md', 'Daily/Today.md', 'Reading/Notes.md']): FakeModSource {
    let count = 0
    let last = ''
    const notes = [...initial]
    const refreshers = new Set<() => void>()
    let gate: Promise<void> | null = null
    let open: () => void = () => {}
    const refresh = () => refreshers.forEach(cb => cb())
    const src: FakeModSource = {
        runs: [],
        actions: [],
        count: () => count,
        notes: () => [...notes],
        lastHtml: () => last,
        hold() {
            if (gate) return
            gate = new Promise<void>(r => (open = r))
        },
        release() {
            gate = null
            open()
        },
        async render(t: ModViewTarget): Promise<ModViewContent> {
            if (gate) await gate
            const list = notes
                .slice(0, t.kind === 'widget' ? (t.viewId === 'total' ? 2 : 4) : notes.length)
                .map(p => `<li><a data-mod-open="${p}">${name(p)}</a></li>`)
                .join('')
            const html =
                t.kind === 'widget'
                    ? `<ul>${list}</ul><div class="row"><span class="faint">total</span> ${notes.length}</div>`
                    : `<ul>${list}</ul>
<form data-mod-action="add" class="row"><input name="title" placeholder="new note"> <button>[add]</button></form>
<div class="row">count: ${count} <span data-mod-action="inc" data-by="1">[+]</span></div>`
            last = html
            return { html, css: CSS }
        },
        action(_t, action, data) {
            src.actions.push({ action, data })
            if (action === 'inc') count += Number(data.by ?? 1)
            if (action === 'add' && data.title) notes.push(`Inbox/${data.title}.md`)
            refresh()
        },
        run(id) {
            src.runs.push(id)
        },
        onRefresh(_t, cb) {
            refreshers.add(cb)
            return () => refreshers.delete(cb)
        },
    }
    return src
}

export const samplePage: ModPageContribution = {
    modId: 'word-count',
    modName: 'word count',
    pageId: 'today',
    contentId: '::mod:word-count:today',
    title: 'today',
    icon: 'Hash',
    actions: [
        { id: 'mod:word-count:recount', modId: 'word-count', modName: 'word count', label: 'word count: recount', icon: 'RefreshCw' },
        { id: 'mod:word-count:reset', modId: 'word-count', modName: 'word count', label: 'word count: reset', icon: 'RotateCcw' },
    ],
}

export const sampleWidgets: ModWidgetContribution[] = [
    { modId: 'word-count', modName: 'word count', widgetId: 'total', title: 'words today', rows: 3 },
    { modId: 'word-count', modName: 'word count', widgetId: 'recent', title: 'recent notes', rows: 5 },
]

/** Post a frame message to the host as if the frame had sent it. The frame is opaque, so a story
 *  cannot click inside it; this drives the same `message` path the real frame uses. */
export function frameSays(frame: HTMLIFrameElement, data: object, opts: { keyed?: boolean } = {}): void {
    // The frame's key, as its boot script reads it from its own tag (frameDoc.ts).
    const k = /data-key="([^"]*)"/.exec(frame.srcdoc)?.[1]
    const msg = opts.keyed === false ? data : { ...data, k }
    window.dispatchEvent(new MessageEvent('message', { data: msg, source: frame.contentWindow }))
}
