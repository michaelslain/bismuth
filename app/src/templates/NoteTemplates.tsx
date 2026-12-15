// app/src/templates/NoteTemplates.tsx: the notes tab of the templates page. Starting a template makes
// a new note named after it (`Book.md`, else `Book 2.md`, …), fills it and opens it. The note is
// created first and only that empty file of its own is written to, so nothing already in the vault
// is ever overwritten.
import type { Component } from 'solid-js'
import { NOTE_TEMPLATE_GROUPS, NOTE_TEMPLATES } from '../../../core/src/noteTemplates'
import { expandTemplate } from '../../../core/src/templates'
import { api } from '../api'
import { primeNoteCache } from '../noteCache'
import { setPendingCursor } from '../pendingCursor'
import { pushFailureToast } from '../ui/toastStore'
import TemplateBrowser from './TemplateBrowser'
import type { TemplateItem } from './templateItems'
import { createFreeNote, NOTE_TEMPLATE_ITEMS } from './noteTemplateItems'
import styles from './NoteTemplates.module.css'

export type NoteTemplatesProps = { onOpen?: (path: string) => void; class?: string }

const NoteTemplates: Component<NoteTemplatesProps> = props => {
    const start = async (item: TemplateItem) => {
        const t = NOTE_TEMPLATES.find(n => n.id === item.id)
        if (!t) return
        let path: string
        try {
            path = await createFreeNote(t.name, p => api.create(p, 'file'))
        } catch (e) {
            pushFailureToast((e as Error).message || `couldn't start ${item.name}`, e)
            return
        }
        try {
            const { text, cursorOffset } = expandTemplate(t.body, {
                now: new Date(),
                title: path.replace(/\.md$/, ''),
            })
            await api.write(path, text)
            primeNoteCache(path, text)
            setPendingCursor(path, cursorOffset)
        } catch (e) {
            // The note exists but is empty: open it anyway, so it is not left behind unseen.
            pushFailureToast(`made ${path} but couldn't fill it: ${(e as Error).message}`, e)
        }
        props.onOpen?.(path)
    }
    return (
        <TemplateBrowser
            class={[styles.notes, props.class].filter(Boolean).join(' ')}
            items={NOTE_TEMPLATE_ITEMS}
            groups={NOTE_TEMPLATE_GROUPS}
            actionLabel="start a note"
            onAction={start}
        />
    )
}

export default NoteTemplates
