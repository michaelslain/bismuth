// app/src/bases/BookFind.tsx — BookFind.tsx is the ONLY importer of BookFind.module.css.
// The find row at the top of a book reader: the compact find field, the count, previous / next
// match, close. The caller owns the matches (`total`, `current`) and what a step does.
import { isPlainTab } from '../ui/focusStops'
import type { Component } from 'solid-js'
import CloseButton from '../ui/CloseButton'
import IconButton from '../ui/IconButton'
import SearchBar from '../ui/SearchBar'
import Text from '../ui/Text'
import { isDismissKey } from '../ui/widgetKeys'
import { findCountLabel } from '../editor/findCountLabel'
import styles from './BookFind.module.css'

export type BookFindProps = {
    query: string
    onQuery: (q: string) => void
    /** Matches in the book. */
    total: number
    /** The match on screen, counted from 1; 0 = none. */
    current: number
    /** Enter / `next match` / `previous match`. */
    onStep: (dir: 1 | -1) => void
    onClose: () => void
    className?: string
}

const BookFind: Component<BookFindProps> = props => {
    const label = () =>
        findCountLabel(
            null,
            { query: props.query, total: props.total, current: props.current },
            false,
        )
    return (
        // Escape (ui-dismiss) closes from anywhere in the row; stopPropagation keeps the app's capture-phase key handler from reading keys typed here.
        <div
            class={`${styles['book-find']} ${props.className ?? ''}`.trim()}
            data-book-find=""
            onKeyDown={e => {
                if (isDismissKey(e)) {
                    e.preventDefault()
                    props.onClose()
                }
                if (!isPlainTab(e)) e.stopPropagation()
            }}
        >
            <SearchBar
                size="compact"
                class={styles['book-find-field']}
                placeholder="find in book"
                aria-label="find in book"
                autofocus
                value={props.query}
                onInput={props.onQuery}
                onEnter={() => props.onStep(1)}
            >
                <Text
                    as="span"
                    inherit
                    class={styles['book-find-count']}
                    classList={{ [styles['is-danger']]: label().danger }}
                    aria-live="polite"
                >
                    {label().text}
                </Text>
                <IconButton
                    icon="ChevronUp"
                    label="previous match"
                    quiet
                    disabled={props.total === 0}
                    onClick={() => props.onStep(-1)}
                />
                <IconButton
                    icon="ChevronDown"
                    label="next match"
                    quiet
                    disabled={props.total === 0}
                    onClick={() => props.onStep(1)}
                />
                <CloseButton label="close find" quiet onClick={props.onClose} />
            </SearchBar>
        </div>
    )
}

export default BookFind
