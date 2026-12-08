// app/src/mods/bootMods.ts: starts the mod runtime with the app's real dependencies and wires it to
// the server change stream and the editor's note events. App calls it once, after settings load.
import { api } from '../api'
import { onServerChange } from '../serverVersion'
import { pushFailureToast, pushToast } from '../ui/ToastHost'
import { setModPageIconProvider, setModPageLabelProvider } from '../tabIds'
import { modContributions, publishMods, setModViewSource } from './modHost'
import { modPageIcon, modPageLabel } from './modPageLabels'
import { createModRuntime, type ModRuntime } from './modRuntime'
import { touchesMods } from './modsChanged'
import { onNoteEvent } from './noteEvents'

export type BootModsDeps = {
    /** Run an app command by id (what a mod's `app.run` reaches). */
    runAppCommand(id: string): void
    /** Open a vault path in a pane (what a mod's `app.open` reaches). */
    openPath(path: string): void
}

export function bootMods(deps: BootModsDeps): ModRuntime {
    const runtime = createModRuntime({
        api,
        runAppCommand: deps.runAppCommand,
        openPath: deps.openPath,
        toast: message => void pushToast(message),
        failureToast: message => void pushFailureToast(message, undefined, { tone: 'danger' }),
        makeWorker: source => {
            const url = URL.createObjectURL(new Blob([source], { type: 'text/javascript' }))
            const worker = new Worker(url)
            const terminate = worker.terminate.bind(worker)
            worker.terminate = () => {
                terminate()
                URL.revokeObjectURL(url)
            }
            return worker as never
        },
        clock: {
            now: () => performance.now(),
            every: (ms, fn) => {
                const t = setInterval(fn, ms)
                return () => clearInterval(t)
            },
            after: (ms, fn) => {
                const t = setTimeout(fn, ms)
                return () => clearTimeout(t)
            },
        },
        publish: publishMods,
    })
    setModViewSource(runtime)
    setModPageLabelProvider(content => modPageLabel(modContributions().pages, content))
    setModPageIconProvider(content => modPageIcon(modContributions().pages, content))
    onServerChange(c => {
        if (touchesMods(c.paths)) void runtime.sync(c.paths)
    })
    onNoteEvent(e => runtime.noteEvent(e))
    void runtime.sync()
    return runtime
}
