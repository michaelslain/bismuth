// What a cron row and a service row share: the row's context menu, and the delete its menu opens,
// confirmed in the row itself.
import { createSignal, Show } from 'solid-js'
import { ContextMenu, type MenuItem } from '../ui/ContextMenu'
import RowDeleteConfirm from './RowDeleteConfirm'

export function createRowDelete(onDelete: (name: string) => Promise<void>) {
    const [menu, setMenu] = createSignal<{
        x: number
        y: number
        items: MenuItem[]
    } | null>(null)
    const [deletingName, setDeletingName] = createSignal<string | null>(null)
    const [busyName, setBusyName] = createSignal<string | null>(null)

    async function commitDelete(name: string): Promise<void> {
        setBusyName(name)
        try {
            await onDelete(name)
        } finally {
            setBusyName(null)
            setDeletingName(null)
        }
    }

    return {
        confirming: (name: string) => deletingName() === name,
        openMenu: (items: MenuItem[], e: MouseEvent) => {
            e.preventDefault()
            e.stopPropagation()
            setMenu({ x: e.clientX, y: e.clientY, items })
        },
        /** The menu's last row. */
        deleteItem: (name: string, disabled?: boolean): MenuItem => ({
            label: 'Delete',
            icon: 'Trash2',
            danger: true,
            disabled,
            separatorBefore: true,
            onSelect: () => setDeletingName(name),
        }),
        confirmEl: (name: string) => (
            <RowDeleteConfirm
                busy={busyName() === name}
                onConfirm={() => void commitDelete(name)}
                onCancel={() => setDeletingName(null)}
            />
        ),
        menuEl: () => (
            <Show when={menu()}>
                {m => (
                    <ContextMenu
                        x={m().x}
                        y={m().y}
                        items={m().items}
                        onClose={() => setMenu(null)}
                    />
                )}
            </Show>
        ),
    }
}
