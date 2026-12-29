// app/src/templates/TemplateSheet.tsx: a template's example as a small page: a letter sheet drawn as a
// typed box, the note's own drawing at just over half size inside it. A picture, not a note: nothing in
// it can be pressed, focused or read out.
import type { Component } from 'solid-js'
import CardFrame from '../bases/CardFrame'
import NoteProse from '../ui/NoteProse'
import styles from './TemplateSheet.module.css'

export type TemplateSheetProps = {
    /** The example, as markdown. */
    text: string
    /** A stable name for it (NoteProse's `foldKey`). */
    foldKey: string
    class?: string
}

const TemplateSheet: Component<TemplateSheetProps> = props => (
    <CardFrame
        typed
        class={[styles.sheet, props.class].filter(Boolean).join(' ')}
        data-testid="template-sheet"
    >
        <div class={styles.clip} inert aria-hidden="true">
            <div class={styles.mini}>
                <NoteProse text={props.text} foldKey={props.foldKey} />
            </div>
        </div>
    </CardFrame>
)

export default TemplateSheet
