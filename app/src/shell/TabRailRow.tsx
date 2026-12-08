// app/src/shell/TabRailRow.tsx
// One row of the vertical tab rail: icon, label (or an inline rename input), and a trailing
// close-X / pin. Lifted out of App.tsx's `<Index each={tabs()}>` body verbatim. `App.tsx` keeps the
// `<Index>` itself and the per-row `createMemo` for the chat tint (`railColor`) — those read App
// state; this component only draws one already-resolved row.
//
// IMPORTS ITS OWN `./TabRailRow.module.css` (task 11 of ds-conformance — split out of the formerly
// shared `TabRail.module.css`). The eight hover/focus selectors that used to span TabRail.tsx and
// this file (`.tab-rail:hover .tab-rail-label`, `.tab-rail:focus-within .tab-rail-row.pinned
// .tab-pin`, …) now reach TabRail's root state through the stable, UNHASHED
// `[data-tab-rail]`/`[data-rail-pinned]` attributes TabRail.tsx sets on itself, rather than a class
// selector this file's module can no longer share. See TabRailRow.module.css's header.
//
// `active`, `pinned`, `dragging` and `sliding` are hashed module locals, reached via `classList`.
// During a tab drag every row is offset by `shift` px to the slot it takes once the drop lands
// (`railDragPreview.ts` computes it), easing there under `sliding`; the dragged row itself becomes
// the drop slot, an empty dashed outline, like a kanban card's.
//
// THE THREE IMPERATIVE `.closest()` REFERENCES (App.tsx:3047,3058,3084 before extraction) are now
// rewritten against `styles` below. Note the third guard (dblclick → rename) tests only
// `.tab-x`/`.tab-pin`, NOT `.tab-rename` — that asymmetry is preserved verbatim, not "fixed" into
// consistency, per the plan's explicit instruction.
import { Show } from 'solid-js'
import { Icon } from '../icons/Icon'
import IconBrackets from '../ui/IconBrackets'
import IconButton from '../ui/IconButton'
import Label from '../ui/Label'
import Text from '../ui/Text'
import TextInput from '../ui/TextInput'
import { isDismissKey, isConfirmKey } from '../ui/widgetKeys'
import styles from './TabRailRow.module.css'
import CloseButton from '../ui/CloseButton'
import DropCue from '../ui/DropCue'

export function TabRailRow(props: {
    label: string
    icon: string
    color?: string
    active: boolean
    pinned: boolean
    dragging: boolean
    /** A tab drag is live: rows ease to their `shift` instead of jumping there. */
    sliding?: boolean
    /** Vertical px offset previewing where this row sits once the dragged tab drops. */
    shift?: number
    renaming: boolean
    onActivate: () => void
    onPointerDown: (e: PointerEvent) => void
    onAuxClick: (e: MouseEvent) => void
    onDblClick: () => void
    onContextMenu: (e: MouseEvent) => void
    onClose: (e: MouseEvent) => void
    onUnpin: () => void
    onCommitRename: (value: string) => void
    onCancelRename: () => void
}) {
    // NO `closest('.class')` GUARD HERE ANY MORE. This row used to ask the DOM "did that event
    // come from one of my own children?" by matching class names — the exact anti-pattern the house
    // rules call out. It only ever worked because the selector was built from `styles[...]` at
    // runtime; written as a plain string it would have compiled, rendered, and matched NOTHING once
    // CSS Modules hashed the names, and the close button would silently have started dragging the
    // rail. Instead the trailing controls now declare their own events (see <TrailingControls>
    // below), which is a claim the type system and the tree can both see.
    //
    // THE TRAP, preserved deliberately: `stopPropagation` on `onClick` does NOT stop
    // `onPointerDown` or `onDblClick`, and this row listens for all three. The wrapper stops all
    // three together. The rename <input> stops click and pointerdown but NOT dblclick — that
    // asymmetry is inherited from the old `inCloseOrPin` guard, which excluded `.tab-rename` on
    // purpose, and it is preserved rather than "fixed".
    return (
        <div
            class={styles['tab-rail-row']}
            classList={{
                [styles['active']]: props.active,
                [styles['pinned']]: props.pinned,
                [styles['dragging']]: props.dragging,
                [styles['sliding']]: props.sliding,
            }}
            data-tab-chip="true"
            // Native tooltip surfaces the name while the rail is collapsed to icons.
            title={props.renaming ? undefined : props.label}
            style={
                props.shift ? { transform: `translateY(${props.shift}px)` } : {}
            }
            onClick={() => props.onActivate()}
            onPointerDown={e => props.onPointerDown(e)}
            // Middle-click closes any tab (incl. a pinned one) — the escape hatch.
            onAuxClick={props.onAuxClick}
            onDblClick={() => props.onDblClick()}
            onContextMenu={props.onContextMenu}
        >
            <DropCue
                active={props.dragging}
                className={styles['drop-cue']}
                edges={['top', 'bottom']}
            />
            {/* Every rail row shows an icon (fall back to a generic doc) so the
        collapsed icon-column is never empty for an unnamed note. */}
            {/* The active mark is ui/IconBrackets, anchored: the brackets hang outside the icon's box so
        the glyph never moves when the active tab changes. */}
            <IconBrackets
                anchored
                class={styles['tab-rail-brackets']}
                state={props.active ? 'on' : 'off'}
            >
                <Icon
                    class={styles['tab-rail-icon']}
                    data-tab-rail-icon=""
                    value={props.icon}
                    style={props.color ? { color: props.color } : undefined}
                />
            </IconBrackets>
            <Show
                when={props.renaming}
                fallback={
                    <Label
                        fill
                        class={styles['tab-rail-label']}
                        data-tab-rail-label=""
                    >
                        {props.label}
                    </Label>
                }
            >
                <TextInput
                    plain
                    tabindex={-1}
                    class={styles['tab-rename']}
                    value={props.label}
                    // No onInput handler is wired: the field's value only ever commits on
                    // blur/Enter (below), matching the pre-migration bare <input>, which was
                    // never a controlled field either — the DOM element is free to diverge from
                    // `props.label` while the user types.
                    onInput={() => {}}
                    ref={el =>
                        queueMicrotask(() => {
                            el.focus()
                            el.select()
                        })
                    }
                    onClick={e => e.stopPropagation()}
                    // Pointerdown as well as click: the row starts a DRAG on pointerdown, and
                    // stopping click alone would let a press inside the text field drag the tab.
                    onPointerDown={e => e.stopPropagation()}
                    onBlur={e => props.onCommitRename(e.currentTarget.value)}
                    onKeyDown={e => {
                        if (isConfirmKey(e)) {
                            e.preventDefault()
                            props.onCommitRename(e.currentTarget.value)
                        } else if (isDismissKey(e)) {
                            e.preventDefault()
                            props.onCancelRename()
                        }
                        e.stopPropagation()
                    }}
                />
            </Show>
            {/* Pinned rows show a pin (click → unpin) in place of the close X; the
        close X only appears on row-hover (see .tab-rail CSS).

        WRAPPED IN ONE STOPPER rather than giving each button three handlers. The row activates on
        click, drags on pointerdown and renames on dblclick, so a control inside it has to stop all
        three — and doing that per-button means nine handlers across three controls, which is where
        one gets forgotten. One element saying "this region is not part of the row's gestures" also
        makes the DOM *express* the boundary, instead of the row having to ask about it. */}
            <Text
                as="span"
                inherit
                class={styles['tab-rail-controls']}
                onClick={e => e.stopPropagation()}
                onPointerDown={e => e.stopPropagation()}
                onDblClick={e => e.stopPropagation()}
            >
                <Show
                    when={props.pinned}
                    fallback={
                        <CloseButton
                            class={styles['tab-x']}
                            data-tab-rail-close=""
                            variant="unselected"
                            label="Close tab"
                            onClick={props.onClose}
                        />
                    }
                >
                    <IconButton
                        class={styles['tab-pin']}
                        size="sm"
                        icon="Pin"
                        label="Unpin tab"
                        onClick={() => props.onUnpin()}
                    />
                </Show>
            </Text>
        </div>
    )
}
