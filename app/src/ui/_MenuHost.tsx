// Story helper: a surface with the app's right-click menu, which App shows from the
// `bismuth-context-menu` event.
import { Show, createSignal, onMount, type Component, type JSX } from 'solid-js'
import { registerContextMenuEvents, type EditorMenuState } from '../app/registerContextMenuEvents'
import { ContextMenu } from './ContextMenu'

const MenuHost: Component<{ children: JSX.Element }> = props => {
    const [menu, setMenu] = createSignal<EditorMenuState | null>(null)
    onMount(() => registerContextMenuEvents({ setEditorMenu: setMenu, runEmojiLibrary: async () => {} }))
    return (
        <>
            {props.children}
            <Show when={menu()}>
                {m => (
                    <ContextMenu
                        x={m().x}
                        y={m().y}
                        items={m().items}
                        quickActions={m().quickActions}
                        onClose={() => setMenu(null)}
                    />
                )}
            </Show>
        </>
    )
}

export default MenuHost
