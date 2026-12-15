// Option+T — a fuzzy picker of note templates: the vault's own first, then the ready-made ones
// (core/src/noteTemplates.ts) it has no template of the same name for. Selecting one
// expands its {{...}} variables and inserts the result at the cursor of the
// last-focused note editor, below the note's properties when the caret is above or in them
// (caret landing where {{cursor}} was). Mirrors
// CommandPalette.tsx; the async template list is loaded with createResource.
import { createMemo, createResource, Show } from 'solid-js'
import { PaletteModal, type PaletteItem } from './PaletteModal'
import { api } from '../api'
import {
    missingNoteTemplates,
    NOTE_TEMPLATES,
} from '../../../core/src/noteTemplates'
import { expandTemplate } from '../../../core/src/templates'
import { parseFrontmatter } from '../../../core/src/frontmatter'
import {
    focusedEditorTakesFrontmatter,
    insertIntoFocusedEditor,
} from '../editorRegistry'
import { pushToast, pushFailureToast } from '../ui/ToastHost'

/** A ready-made row's id. A vault path never starts with a colon-separated scheme of ours. */
const READY_MADE = 'ready-made::'

/** A ready-made template's text for where the caret is: its properties only count at the top of a
 *  note, so anywhere else they are left out. */
const readyMadeText = (body: string): string =>
    focusedEditorTakesFrontmatter()
        ? body
        : parseFrontmatter(body).body.trimStart()

type Props = { onClose: () => void; title: string }

export function TemplatePalette(props: Props) {
    const [templates] = createResource(() => api.templates())
    const items = createMemo<PaletteItem[]>(() => {
        const own = templates() ?? []
        return [
            ...own.map(t => ({ id: t.path, label: t.name, sublabel: t.path })),
            ...missingNoteTemplates(own).map(t => ({
                id: READY_MADE + t.id,
                label: t.name,
                sublabel: t.summary,
            })),
        ]
    })
    const onSelect = async (item: PaletteItem) => {
        try {
            const ready = NOTE_TEMPLATES.find(
                t => READY_MADE + t.id === item.id,
            )
            // Otherwise item.id is the vault path.
            const raw = ready
                ? readyMadeText(ready.body)
                : await api.read(item.id)
            const { text, cursorOffset } = expandTemplate(raw, {
                now: new Date(),
                title: props.title,
            })
            const ok = insertIntoFocusedEditor(text, cursorOffset, {
                belowFrontmatter: true,
            })
            if (!ok) pushToast('Open a note to insert a template')
        } catch (e) {
            pushFailureToast(`Template insert failed: ${(e as Error).message}`, e)
        } finally {
            props.onClose()
        }
    }
    return (
        <Show when={templates()}>
            <PaletteModal
                placeholder="templates"
                items={items()}
                emptyText="no matching templates"
                onClose={props.onClose}
                onSelect={onSelect}
            />
        </Show>
    )
}
