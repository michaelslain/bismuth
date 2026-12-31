// app/src/mods/ModsPageHost.tsx: the mods page's container (PaneContent routes `::mods` here). Loads
// GET /mods, refetches when a server change touches `.settings` or anything under `.mods/`,
// and switches a mod through POST /mods/switch, raising a failure toast when the server refuses.
import { createSignal, onCleanup, onMount, type Component } from 'solid-js'
import type { ModListEntry } from '../../../core/src/mods/types'
import { api } from '../api'
import { serverErrorText } from '../serverError'
import { onServerChange } from '../serverVersion'
import { pushFailureToast } from '../ui/toastStore'
import { touchesMods } from './modsChanged'
import ModsPage from './ModsPage'

export type ModsPageHostProps = { onOpen: (path: string) => void }

const ModsPageHost: Component<ModsPageHostProps> = props => {
    const [mods, setMods] = createSignal<ModListEntry[]>([])
    let latest = 0
    const load = async () => {
        const mine = ++latest
        try {
            const list = await api.listMods()
            if (mine === latest) setMods(list)
        } catch (e) {
            pushFailureToast('could not load mods', e)
        }
    }
    onMount(() => {
        void load()
        const off = onServerChange(c => {
            if (touchesMods(c.paths)) void load()
        })
        onCleanup(off)
    })
    const onSwitch = async (id: string, on: boolean) => {
        try {
            const updated = await api.switchMod(id, on, mods().find(m => m.id === id)?.made)
            setMods(list => list.map(m => (m.id === id ? updated : m)))
        } catch (e) {
            const name = mods().find(m => m.id === id)?.name ?? id
            pushFailureToast(`could not switch ${name} // ${serverErrorText(e)}`, e)
        }
    }
    return (
        <ModsPage
            mods={mods()}
            onSwitch={(id, on) => void onSwitch(id, on)}
            onOpenManifest={id => props.onOpen(`.mods/${id}/mod.json`)}
        />
    )
}

export default ModsPageHost
