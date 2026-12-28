// app/src/editor/CommentMargin.tsx
// The cards of a note's comments. On a pane with room beside the prose column every comment's
// card sits in the right margin, its top level with its line's top, stacked so cards never overlap
// (commentStack.ts). On a narrower pane there are no margin cards: the open comment's card hangs
// under its glyph in a popover, portaled (every pane is `contain: strict`). editor/comments.ts
// mounts this into a layer inside the editor's scroller and drives it through the controller.
import { batch, createMemo, createSignal, For, onCleanup, Show, type Component } from 'solid-js'
import type { NoteComment } from '../../../core/src/noteComments'
import AnchoredPopover from '../ui/AnchoredPopover'
import CommentCard from './CommentCard'
import type { CommentLayerController, CommentLayerSnapshot } from './comments'
import { CARD_WIDTH, likelyHeight, stackCards } from './commentStack'
import styles from './CommentMargin.module.css'

export type CommentMarginProps = {
    controller: CommentLayerController
    class?: string
}

const CommentMargin: Component<CommentMarginProps> = props => {
    const [snap, setSnap] = createSignal<CommentLayerSnapshot | null>(null)
    // What a card draws, apart from where it stands: a line more in the note moves every card under it and
    // touches none.
    const cards = createMemo(
        () => new Map(snap()?.comments.map((c, i) => [snap()!.keys[i], c])),
        new Map<string, NoteComment>(),
        { equals: (a, b) => a.size === b.size && [...a].every(([k, c]) => b.get(k)?.n === c.n && b.get(k)?.entries === c.entries) },
    )
    const open = createMemo(() => snap()?.open)
    const openKey = createMemo(() => [...cards()].find(([, c]) => c.n === open())?.[0])
    const tick = createMemo(() => snap()?.tick)
    /** Each card's height as it was last drawn, `heightKey` by `heightKey`. */
    const [heights, setHeights] = createSignal<Record<string, number>>({})
    /** An open card is another height than the same one folded, which it goes back to. */
    const heightKey = (key: string) => (key === openKey() ? `open ${key}` : key)

    const slots = new WeakMap<Element, string>()
    const observer = new ResizeObserver(entries => {
        const next = { ...heights() }
        let changed = false
        for (const e of entries) {
            const key = slots.get(e.target)
            if (key == null || !(key === 'new' || drawn(key))) continue
            // not rounded: a card taken away leaves this height, and one of another height at the edge of what
            // is built would be built and taken away for ever
            const h = e.borderBoxSize[0].blockSize
            if (next[heightKey(key)] !== h) {
                next[heightKey(key)] = h
                changed = true
            }
        }
        if (changed) setHeights(next)
    })
    onCleanup(() => observer.disconnect())
    // Only the cards within half a screen of what is shown are built, and the open one, which may hold the
    // cursor: each holds an editor, and every editor on the page is told of each key typed in the note.
    const [near, setNear] = createSignal<ReadonlySet<string>>(new Set())
    const drawn = (key: string) => near().has(key) || key === openKey()
    let layer: HTMLDivElement | undefined
    const scroller = () => layer?.closest('.cm-scroller')
    let watcher: IntersectionObserver | undefined
    const observe = (key: string) => (el: HTMLElement) => {
        slots.set(el, key)
        observer.observe(el)
        watcher ??= new IntersectionObserver(
            entries => {
                const next = new Set(near())
                for (const e of entries) next[e.isIntersecting ? 'add' : 'delete'](slots.get(e.target)!)
                setNear(next)
            },
            { root: scroller(), rootMargin: '50% 0px' },
        )
        watcher.observe(el)
        onCleanup(() => {
            observer.unobserve(el)
            watcher!.unobserve(el)
        })
    }
    onCleanup(() => watcher?.disconnect())

    /** One row of a card, in px: the note's line, which the settings change. */
    const [row, setRow] = createSignal(24)
    /** How tall a card is, or was when last drawn, or is likely to be. */
    const heightOf = (key: string) =>
        heights()[heightKey(key)] ?? likelyHeight(cards().get(key)?.entries[0]?.text ?? '', row())
    const tops = createMemo(() => {
        const s = snap()
        if (!s || !s.wide) return new Map<string, number>()
        const items = s.keys.map((key, i) => ({ key, top: s.tops[i], height: heightOf(key) }))
        if (s.draftTop != null) items.push({ key: 'new', top: s.draftTop, height: heightOf('new') })
        return stackCards(items)
    })

    onCleanup(
        props.controller.subscribe(s => {
            const had = new Set(tops().keys())
            batch(() => {
                if (layer) setRow(parseFloat(getComputedStyle(layer).lineHeight) || row())
                setSnap({ ...s })
                // the watcher tells of a new card only after a frame is drawn without it
                const fresh = [...tops()].filter(([key]) => !had.has(key))
                const pane = fresh.length ? scroller() : undefined
                if (!pane) return
                const { scrollTop, clientHeight } = pane
                const close = fresh.filter(
                    ([key, top]) =>
                        top < scrollTop + clientHeight * 1.5 && top + heightOf(key) > scrollTop - clientHeight / 2,
                )
                setNear(was => new Set([...was, ...close.map(([key]) => key)]))
            })
        }),
    )

    const slotStyle = (key: string) => ({
        top: `${tops().get(key) ?? 0}px`,
        left: `${snap()?.left ?? 0}px`,
        width: `${CARD_WIDTH}px`,
        // one that is not built keeps its room, so it is built as soon as any part of it is near
        'min-height': key === 'new' || drawn(key) ? undefined : `${heightOf(key)}px`,
    })

    // One card per comment, by what it says and not by its number, so a comment added or resolved above
    // it neither moves its unsent words to another card nor takes the cursor out of it.
    const keys = createMemo(() => snap()?.keys ?? [], undefined, {
        equals: (a, b) => a.length === b.length && a.every((k, i) => k === b[i]),
    })
    const numberOf = (key: string) => cards().get(key)?.n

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
            was => cards().get(own.key) ?? was,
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
                            focused={own.popover || open() === c().n}
                            onOpen={() => props.controller.open(c().n)}
                            focusTick={tick()}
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
                focusTick={open() === 'new' ? tick() : 0}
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
        <div ref={layer} class={[styles.layer, props.class].filter(Boolean).join(' ')}>
            <Show when={snap()?.wide}>
                <For each={keys()}>
                    {key => (
                        <div class={styles.slot} data-comment-slot={numberOf(key)} style={slotStyle(key)} ref={observe(key)}>
                            <Show when={drawn(key)}>
                                <Thread {...{ key }} />
                            </Show>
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
