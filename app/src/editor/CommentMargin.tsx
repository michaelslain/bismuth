// app/src/editor/CommentMargin.tsx
// The cards of a note's comments. On a pane with room beside the prose column every comment's
// card sits in the right margin, its top level with its line's top, stacked so cards never overlap
// (commentStack.ts). On a narrower pane there are no margin cards: the open comment's card hangs
// under its glyph in a popover, portaled (every pane is `contain: strict`). editor/comments.ts
// mounts this into a layer inside the editor's scroller and drives it through the controller.
import { createMemo, createSignal, Index, onCleanup, Show, type Component } from 'solid-js'
import AnchoredPopover from '../ui/AnchoredPopover'
import CommentCard from './CommentCard'
import type { CommentLayerController, CommentLayerSnapshot } from './comments'
import { CARD_WIDTH, commentCardKey, stackCards } from './commentStack'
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

    const observer = new ResizeObserver(entries => {
        const next = { ...heights() }
        let changed = false
        for (const e of entries) {
            const key = (e.target as HTMLElement).dataset.commentSlot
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
    const observe = (el: HTMLElement) => {
        observer.observe(el)
        onCleanup(() => observer.unobserve(el))
    }

    const tops = createMemo(() => {
        const s = snap()
        if (!s || !s.wide) return new Map<string, number>()
        const h = heights()
        const items = s.comments.map((c, i) => ({
            key: String(c.n),
            top: s.tops[i],
            height: h[String(c.n)] ?? ESTIMATED_HEIGHT,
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

    const openComment = () => {
        const s = snap()
        return s && typeof s.open === 'number' ? s.comments.find(c => c.n === s.open) : undefined
    }
    let anchorEl: HTMLDivElement | undefined

    return (
        <div class={[styles.layer, props.class].filter(Boolean).join(' ')}>
            <Show when={snap()?.wide}>
                <Index each={snap()!.comments}>
                    {c => (
                        <div
                            class={styles.slot}
                            data-comment-slot={String(c().n)}
                            style={slotStyle(String(c().n))}
                            ref={observe}
                        >
                            <CommentCard
                                noteText={props.controller.noteText}
                                entries={c().entries}
                                n={c().n}
                                key={commentCardKey(c())}
                                focused={snap()?.open === c().n}
                                onOpen={() => props.controller.open(c().n)}
                                focusTick={snap()?.tick}
                                onReply={text => props.controller.reply(c().n, text)}
                                onEdit={(entry, text) =>
                                    props.controller.edit(c().n, entry, text)
                                }
                                onResolve={() => props.controller.resolve(c().n)}
                            />
                        </div>
                    )}
                </Index>
                <Show when={snap()?.open === 'new'}>
                    <div
                        class={styles.slot}
                        data-comment-slot="new"
                        style={slotStyle('new')}
                        ref={observe}
                    >
                        <CommentCard
                            noteText={props.controller.noteText}
                            entries={[]}
                            isNew
                            focused
                            focusTick={snap()?.tick}
                            onReply={text => props.controller.saveNew(text)}
                            onCancel={() => props.controller.close()}
                        />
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
                        <Show
                            when={snap()!.open === 'new'}
                            fallback={
                                <Show when={openComment()}>
                                    {c => (
                                        <CommentCard
                                            noteText={props.controller.noteText}
                                            entries={c().entries}
                                            n={c().n}
                                            key={commentCardKey(c())}
                                            popover
                                            focused
                                            focusTick={snap()?.tick}
                                            onReply={text =>
                                                props.controller.reply(c().n, text)
                                            }
                                            onEdit={(entry, text) =>
                                                props.controller.edit(c().n, entry, text)
                                            }
                                            onResolve={() => props.controller.resolve(c().n)}
                                        />
                                    )}
                                </Show>
                            }
                        >
                            <CommentCard
                                noteText={props.controller.noteText}
                                entries={[]}
                                popover
                                isNew
                                focused
                                focusTick={snap()?.tick}
                                onReply={text => props.controller.saveNew(text)}
                                onCancel={() => props.controller.close()}
                            />
                        </Show>
                    </div>
                </AnchoredPopover>
            </Show>
        </div>
    )
}

export default CommentMargin
