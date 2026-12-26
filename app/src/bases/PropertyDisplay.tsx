import { isLinkColumn } from '../../../core/src/linkFix/columns'
import { createMemo, For, Show, type Component, type JSX } from 'solid-js'
import { resolveProperty } from '../../../core/src/bases/query'
import { propertyType } from '../../../core/src/bases/properties'
import type { BaseConfig, Row } from '../../../core/src/bases/types'
import { renderInline, renderMarkdown } from './markdown'
import { createTypedTables } from '../ui/table/typeTables'
import { createDrawnDiagrams } from '../editor/drawDiagrams'
import { formatNumberDisplay } from './numberFormat'
import { multiselectValues, propertyEditKind } from './propertyEdit'
import { rowSchema } from '../propertyRegistry'
import { formatDateValue, isEmptyValue } from './valueDisplay'
import {
    renderStars,
    renderStatus,
    renderTags,
    renderValue,
} from './valueRenderers'
import { isRatingColumn, isStatusColumn, isTagColumn } from './columnKinds'
import BooleanValue from './BooleanValue'
import LinkFixCell from './LinkFixCell'
import EmptyValue from '../ui/EmptyValue'
import Text from '../ui/Text'
import ValueChip from '../ui/ValueChip'
import NoteProse from '../ui/NoteProse'
import styles from './PropertyDisplay.module.css'

export type PropertyDisplayProps = {
    /** The property id (column id) to show. */
    id: string
    row: Row
    /** Declared property types come from `config.properties`. */
    config?: BaseConfig
    /** Kanban meta-row sizing. */
    dense?: boolean
    /** Table: a declared markdown value renders on one line via `renderInline`. */
    inline?: boolean
    /** Render as a markdown block though the type is undeclared (a bare `description` on a card). */
    markdown?: boolean
    /** A markdown block renders as a note does (ui/NoteProse: its prose, task glyphs, list folds),
     *  and this names where its fold locks are kept. Absent = the rendered-HTML block. */
    foldKey?: string
    class?: string
}

/**
 * Read-only, type-aware display of ONE property on ONE row — the single spelling every Bases
 * view shares, so a declared type looks the same in Table, List, Cards and Kanban.
 *
 * Branch order: a blank checkbox-typed value (unchecked `[ ]`) -> any other blank (the em dash) ->
 * declared number (through its format) -> declared multiselect (a bracket chip per value) ->
 * declared boolean (`[ ]` / `[x]`) -> declared markdown (a block, or one line when
 * `inline`) -> everything else is the heuristic renderers + `renderValue` (status dots, `#tags`, stars, links, dates…),
 * so an UNDECLARED value keeps the look it always had (status / tags / rating heuristics first).
 */
const PropertyDisplay: Component<PropertyDisplayProps> = props => {
    // Everything `body` branches on is a memo, so a row that arrives as a new object with the same
    // value here (a board move rewrites `order` on every card of a lane) leaves the built value
    // standing. Read bare, each one rebuilt its note view.
    const value = createMemo(() => resolveProperty(props.id, props.row), undefined, {
        equals: (a, b) => a === b || JSON.stringify(a) === JSON.stringify(b),
    })
    const foldKey = createMemo(() => props.foldKey)
    const declared = () =>
        props.config ? propertyType(props.config, props.id) : undefined
    const kindOf = createMemo(() => declared()?.kind)

    const typedCheckbox = () =>
        propertyEditKind(props.id, undefined, rowSchema(props.row), [], declared())
            .kind === 'boolean'

    const body = (): JSX.Element => {
        // A broken-and-lonely-notes row's `fix` is the sentence with its buttons, never plain text.
        if (isLinkColumn(props.id, 'fix') && props.row.linkFix)
            return <LinkFixCell row={props.row} card={props.dense} />
        const kind = kindOf()
        const v = value()
        // A blank checkbox is an unchecked box, not the em dash: a property typed as a checkbox
        // (in the base or the vault's property registry) reads `[ ]` until it is ticked, the
        // same as a kanban card's.
        if (isEmptyValue(v) && typedCheckbox()) return <BooleanValue value={false} />
        // One empty look: null, '' and [] are all the em dash (see isEmptyValue).
        if (isEmptyValue(v)) return <EmptyValue />
        if (kind === 'number' && typeof v === 'number') {
            return (
                <Text as="span" inherit>
                    {formatNumberDisplay(v, declared()?.number, declared()?.unit)}
                </Text>
            )
        }
        // A declared multiselect `tags` column is still tags: `#tag`, not bracket chips.
        if (kind === 'multiselect' && isTagColumn(props.id))
            return renderTags(v, props.dense)
        if (kind === 'multiselect') {
            const vals = multiselectValues(v)
            if (vals.length === 0) return <EmptyValue />
            return (
                <Text as="span" inherit class={styles.chips}>
                    <For each={vals}>
                        {t => <ValueChip>{t}</ValueChip>}
                    </For>
                </Text>
            )
        }
        if (kind === 'boolean' && typeof v === 'boolean')
            return <BooleanValue value={v} />
        // A declared date / datetime reads through the SAME formatter the editor's trigger uses, so
        // `2026-09-14T14:00` is `2026-09-14 14:00` at rest and in edit alike.
        if ((kind === 'date' || kind === 'datetime') && !isEmptyValue(v)) {
            const text = formatDateValue(v, kind === 'datetime')
            if (text)
                return (
                    <Text as="span" inherit class={styles.date}>
                        {text}
                    </Text>
                )
        }
        if ((kind === 'markdown' || props.markdown) && v != null && v !== '') {
            const src = String(v)
            const key = foldKey()
            if (!props.inline && key)
                return <NoteProse text={src} foldKey={key} lazy />
            return props.inline ? (
                <Text
                    as="span"
                    inherit
                    class={styles.inlineMd}
                    innerHTML={renderInline(src)}
                />
            ) : (
                <Text
                    as="div"
                    register="prose"
                    size="inherit"
                    class={styles.markdown}
                    ref={el => {
                        createTypedTables(() => el, () => src)
                        createDrawnDiagrams(() => el, () => src)
                    }}
                    innerHTML={renderMarkdown(src)}
                />
            )
        }
        // Undeclared (or declared-but-unhandled) values keep the themed heuristics.
        if (isStatusColumn(props.id) && v != null && typeof v !== 'object')
            return renderStatus(String(v))
        if (isTagColumn(props.id)) return renderTags(v, props.dense)
        if (isRatingColumn(props.id) && typeof v === 'number')
            return renderStars(v)
        return renderValue(props.id, props.row)
    }

    return (
        <Show when={props.class} fallback={body()}>
            <Text as="span" inherit class={props.class}>
                {body()}
            </Text>
        </Show>
    )
}

export default PropertyDisplay
