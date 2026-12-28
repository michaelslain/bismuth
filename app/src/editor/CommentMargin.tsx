// app/src/editor/CommentMargin.tsx
// The cards of a note's comments. On a pane with room beside the prose column every comment's
// card sits in the right margin, its top level with its line's top, stacked so cards never overlap
// (commentStack.ts). On a narrower pane there are no margin cards: the open comment's card hangs
// under its glyph in a popover, portaled (every pane is `contain: strict`). editor/comments.ts
// mounts this into a layer inside the editor's scroller and drives it through the controller.
import { createMemo, createSignal, For, onCleanup, Show, type Component } from 'solid-js'
import type { NoteComment } from '../../../core/src/noteComments'
import AnchoredPopover from '../ui/AnchoredPopover'
import CommentCard from './CommentCard'
import type { CommentLayerController, CommentLayerSnapshot } from './comments'
import { CARD_WIDTH, stackCards } from './commentStack'
import styles from './CommentMargin.module.css'

export type CommentMarginProps = {
    controller: CommentLayerController
    class?: string
}

/** A thread's height before it has been measured: one folded row. */
const ESTIMATED_HEIGHT = 24

const CommentMargin: Component<CommentMarginProps> = props => {
    const [snap, setSnap] = createSignal<CommentLayerSnapshot | null>(null)
    onCleanup(props.controller.subscribe(s => setSnap({ ...s })))
    const [heights, setHeights] = createSignal<Record<string, number>>({})

    const slots = new WeakMap<Element, string>()
    const observer = new ResizeObserver(entries => {
        const next = { ...heights() }
        let changed = false
        for (const e of entries) {
            const key = slots.get(e.target)
            if (key == null) continue
            const h = Math.round((e.target as HTMLElement).offsetHeight)
            if (next[key] !== h) {
                next[key] = h
                changed = true
            }
        }
        if (changed) setHeights(next)
    })
    onCleanup(() => observer.disconnect())
    const observe = (key: string) => (el: HTMLElement) => {
        slots.set(el, key)
        observer.observe(el)
        onCleanup(() => observer.unobserve(el))
    }

    const tops = createMemo(() => {
        const s = snap()
        if (!s || !s.wide) return new Map<string, number>()
        const h = heights()
        const items = s.comments.map((_, i) => ({
            key: s.keys[i],
            top: s.tops[i],
            height: h[s.keys[i]] ?? ESTIMATED_HEIGHT,
        }))
        if (s.draftTop != null)
            items.push({ key: 'new', top: s.draftTop, height: h.new ?? ESTIMATED_HEIGHT })
        return stackCards(items)
    })
    const slotStyle = (key: string) => ({
        top: `${tops().get(key) ?? 0}px`,
        left: `${snap()?.left ?? 0}px`,
        width: `${CARD_WIDTH}px`,
    })

    // One card per comment, by what it says and not by its number, so a comment added or resolved above
    // it neither moves its unsent words to another card nor takes the cursor out of it.
    const keys = createMemo(() => snap()?.keys ?? [], undefined, {
        equals: (a, b) => a.length === b.length && a.every((k, i) => k === b[i]),
    })
    const numberOf = (key: string) => snap()?.comments[keys().indexOf(key)]?.n
    const openKey = () => {
        const s = snap()
        return s && typeof s.open === 'number' ? s.keys[s.comments.findIndex(c => c.n === s.open)] : undefined
    }

    // Each opening is answered with the focus once. A card that is only drawn again (the pane got wider
    // or narrower, the note was come back to) leaves it, unless it held the cursor when it went.
    let taken = 0
    let writing: string | undefined
    const takeFocus = (key: string) => (tick: number) => {
        const back = writing === key
        writing = undefined
        if (back) return 'field' as const
        if (tick <= taken) return false
        taken = tick
        return true
    }
    const leaving = (key: string) => (el: HTMLDivElement) =>
        onCleanup(() => {
            if (document.activeElement?.closest('[contenteditable]') && el.contains(document.activeElement)) writing = key
        })

    const Thread = (own: { key: string; popover?: boolean }) => {
        // The last reading of the comment stays while its card goes away.
        const comment = createMemo<NoteComment | undefined>(
            was => snap()?.comments[snap()!.keys.indexOf(own.key)] ?? was,
        )
        return (
            <Show when={comment()}>
                {c => (
                    <div ref={leaving(own.key)}>
                        <CommentCard
                            noteText={props.controller.noteText}
                            entries={c().entries}
                            n={c().n}
                            key={own.key}
                            popover={own.popover}
                            focused={own.popover || snap()?.open === c().n}
                            onOpen={() => props.controller.open(c().n)}
                            focusTick={snap()?.tick}
                            takeFocus={takeFocus(own.key)}
                            draft={props.controller.draftOf(own.key)}
                            onDraft={text => props.controller.keepDraft(own.key, text)}
                            onReply={text => props.controller.reply(c().n, text)}
                            onEdit={(entry, text) => props.controller.edit(c().n, entry, text)}
                            onResolve={() => props.controller.resolve(c().n)}
                        />
                    </div>
                )}
            </Show>
        )
    }
    const NewThread = (own: { popover?: boolean }) => (
        <div ref={leaving('new')}>
            <CommentCard
                noteText={props.controller.noteText}
                entries={[]}
                isNew
                popover={own.popover}
                focused
                focusTick={snap()?.open === 'new' ? snap()?.tick : 0}
                takeFocus={takeFocus('new')}
                draft={props.controller.draftOf('new')}
                onDraft={text => props.controller.keepDraft('new', text)}
                onReply={text => props.controller.saveNew(text)}
                onCancel={() => props.controller.close(true)}
            />
        </div>
    )
    let anchorEl: HTMLDivElement | undefined

    return (
        <div class={[styles.layer, props.class].filter(Boolean).join(' ')}>
            <Show when={snap()?.wide}>
                <For each={keys()}>
                    {key => (
                        <div class={styles.slot} data-comment-slot={numberOf(key)} style={slotStyle(key)} ref={observe(key)}>
                            <Thread {...{ key }} />
                        </div>
                    )}
                </For>
                <Show when={snap()?.draftTop != null}>
                    <div class={styles.slot} data-comment-slot="new" style={slotStyle('new')} ref={observe('new')}>
                        <NewThread />
                    </div>
                </Show>
            </Show>
            <Show when={snap() && !snap()!.wide && snap()!.open != null && snap()!.anchor}>
                <div
                    ref={anchorEl}
                    class={styles.anchor}
                    style={{
                        top: `${snap()!.anchor!.top}px`,
                        left: `${snap()!.anchor!.left}px`,
                        height: `${snap()!.anchor!.height}px`,
                    }}
                />
                <AnchoredPopover
                    anchor={() => anchorEl}
                    open
                    onDismiss={() => props.controller.close()}
                    panelAttrs={{ 'data-comment-popover': '' }}
                >
                    <div style={{ width: `${CARD_WIDTH}px` }}>
                        <Show when={openKey()} fallback={<NewThread popover />} keyed>
                            {key => <Thread {...{ key }} popover />}
                        </Show>
                    </div>
                </AnchoredPopover>
            </Show>
        </div>
    )
}

export default CommentMargin
