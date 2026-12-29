// app/src/GraphSearch.tsx
// Presentational graph-scoped search overlay. A text input over a case-insensitive,
// substring-filtered, keyboard-navigable list of graph nodes. ArrowUp/Down (and hover)
// PREVIEW the highlighted node — onPreview lights up its label without moving the camera;
// Enter / click COMMIT — onFly flies the camera there. Esc closes. Pure props in / callbacks
// out — it knows nothing about the renderer; GraphView supplies `items` and wires the
// callbacks. Styled as a small graph overlay via theme tokens (--surface-2/--fg/--faint,
// selected row = ui/PaletteRow's own wash) so it tracks light and dark themes, 10–11px.
import {
    createSignal,
    createMemo,
    createEffect,
    For,
    Show,
    on, onMount,
    type JSX,
} from 'solid-js'
import SearchBar from './ui/SearchBar'
import PaletteRow from './ui/PaletteRow'
import EmptyState from './ui/EmptyState'
import Text from './ui/Text'
// ASCII register: --fs-ui rows on the .asc-popover panel, each carrying the node's own glyph.
import styles from './GraphSearch.module.css'
import { clamp } from './math'
import CloseButton from './ui/CloseButton'

export interface SearchItem {
    id: string
    label: string
    sub?: string // folder / community — also searched
}

// Cap rendered rows so a large graph doesn't render thousands of DOM rows.
const MAX_RESULTS = 30

export function GraphSearch(props: {
    items: SearchItem[]
    onPreview?: (id: string) => void // arrow-nav / hover → highlight (force label), no camera move
    onFly: (id: string) => void // Enter / click → commit: fly the camera to the node
    onClose: () => void
    // True in the real app (GraphView's find panel is the only caller): switches the panel's
    // own stylesheet to its tighter, ASCII-register look via `data-embedded` on the root — see
    // GraphSearch.module.css's header. Omit (or leave false) for the bare standalone register the
    // Storybook stories exercise.
    embedded?: boolean
    /** Rows listed while nothing is typed yet. */
    children?: JSX.Element
}) {
    const [query, setQuery] = createSignal('')
    const [selected, setSelected] = createSignal(0)
    let inputRef: HTMLInputElement | undefined
    let listRef: HTMLDivElement | undefined

    const results = createMemo<SearchItem[]>(() => {
        // Empty query → no rows, so the cluster list owns the panel until the user actually searches.
        const q = query().trim().toLowerCase()
        if (!q) return []
        // The name itself, then a name that starts with it, then one that holds it, then everything in a group called that.
        const rank = (it: SearchItem) => {
            const label = it.label.toLowerCase()
            const at = label.indexOf(q)
            if (at >= 0) return label === q ? 0 : at === 0 ? 1 : 2
            return it.sub?.toLowerCase().includes(q) ? 3 : 4
        }
        return [0, 1, 2, 3].flatMap(r => props.items.filter(it => rank(it) === r)).slice(0, MAX_RESULTS)
    })

    // Reset the highlighted row to the top whenever the query changes, and preview that top match
    // (highlight its label) so typing surfaces where the best match is — without flying the camera.
    // On the query alone: what is on screen can change under a row a person has picked.
    createEffect(
        on(query, q => {
            setSelected(0)
            if (q.trim()) {
                const top = results()[0]
                if (top) props.onPreview?.(top.id)
            }
        }),
    )

    // Keep the highlighted row scrolled into view.
    createEffect(() => {
        selected()
        results()
        listRef
            ?.querySelector<HTMLElement>('[data-selected]')
            ?.scrollIntoView({ block: 'nearest' })
    })

    onMount(() => inputRef?.focus())

    // Move selection and PREVIEW the newly highlighted node (label highlight only; no camera move,
    // so holding an arrow doesn't thrash a 450ms glide or flood the camera history).
    function move(delta: number): void {
        const n = results().length
        if (n === 0) return
        const next = clamp(selected() + delta, 0, n - 1)
        setSelected(next)
        const item = results()[next]
        if (item) props.onPreview?.(item.id)
    }

    function onKeyDown(e: KeyboardEvent): void {
        switch (e.key) {
            case 'ArrowDown':
                e.preventDefault()
                move(1)
                break
            case 'ArrowUp':
                e.preventDefault()
                move(-1)
                break
            case 'Enter': {
                e.preventDefault()
                const item = results()[selected()]
                if (item) props.onFly(item.id)
                break
            }
            case 'Escape':
                e.preventDefault()
                props.onClose()
                break
        }
    }

    return (
        <div
            class={styles['graph-search']}
            data-embedded={props.embedded ? '' : undefined}
        >
            <SearchBar
                size="compact"
                placeholder="nodes"
                value={query()}
                onInput={setQuery}
                onKeyDown={onKeyDown}
                inputRef={el => (inputRef = el)}
                class={styles['graph-search-bar']}
            >
                <CloseButton label="Close search" onClick={props.onClose} />
            </SearchBar>
            <Show when={props.children && !query().trim()}>
                <div role="listbox" aria-label="groups" class={styles['graph-search-list']}>
                    {props.children}
                </div>
            </Show>
            {/* Only render the divider + list once there's a query — keeps the panel a tidy
          single search bar (no empty sliver) until the user actually searches. */}
            <Show when={query().trim()}>
                <div
                    ref={listRef}
                    role="listbox"
                    aria-label="graph nodes"
                    class={styles['graph-search-list']}
                >
                    <For each={results()}>
                        {(item, i) => (
                            /* Commit on mousedown, not click: hovering a row runs a scrollIntoView effect, and if
                  the list shifts between mousedown and mouseup the browser cancels the click (the open
                  was intermittent). mousedown fires at press time regardless. preventDefault keeps the
                  search input focused and avoids text-selection. The wrapper (display: contents) is
                  where that lives, because PaletteRow only exposes a click. */
                            <div
                                class={styles['graph-search-pick']}
                                onMouseDown={e => {
                                    e.preventDefault()
                                    props.onFly(item.id)
                                }}
                            >
                                <PaletteRow
                                    selected={selected() === i()}
                                    onMouseMove={() => {
                                        if (selected() === i()) return
                                        setSelected(i())
                                        props.onPreview?.(item.id)
                                    }}
                                    sublabel={item.sub}
                                    label={
                                        <>
                                            {/* The node glyph from the field's degree ramp, so a row and its node
                      read as the same object (bismuth-design/ascii tokens/ascii.css --node-linked). */}
                                            <Text
                                                as="span"
                                                inherit
                                                class={styles['graph-search-glyph']}
                                                aria-hidden="true"
                                            >
                                                o
                                            </Text>
                                            {item.label}
                                        </>
                                    }
                                />
                            </div>
                        )}
                    </For>
                    <Show when={query().trim() && results().length === 0}>
                        <EmptyState compact>No matches</EmptyState>
                    </Show>
                </div>
            </Show>
        </div>
    )
}
