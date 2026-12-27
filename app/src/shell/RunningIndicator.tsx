// How much the app is doing in the background, in the status bar: a green dot, an icon and a count, and
// behind a click the list of it, each row opening what the work belongs to. Like the inbox beside it, it
// stays at zero, muted, so it is a place you can find and not something that jumps in and out of the bar.
import { createEffect, createMemo, createSignal, mapArray, on, onCleanup, type Component } from 'solid-js'
import AnchoredPopover from '../ui/AnchoredPopover'
import PlainButton from '../ui/PlainButton'
import PopoverList, { type PopoverRow } from '../ui/popover/PopoverList'
import { createMenuNav } from '../ui/popover/createMenuNav'
import { meterFill } from '../ui/ascii/asciiMeterMath'
import { runningPercent, runningWords, type RunningJob, type RunningKind } from '../running/runningWork'
import WaitingCount from './WaitingCount'
import styles from './RunningIndicator.module.css'

export type RunningIndicatorProps = {
    jobs: readonly RunningJob[]
    onOpen: (job: RunningJob) => void
    /** Starts with the list open, for stories. */
    defaultOpen?: boolean
    class?: string
}

const ICON: Record<RunningKind, string> = { chat: 'MessageSquare', transcribe: 'FileText', merge: 'Layers', save: 'File' }
const METER_CELLS = 10

/** The list's own text: a menu row's trailing words are a string, so the meter is typed into it. */
const progress = (share: number): string => {
    const n = meterFill(share, METER_CELLS)
    return `[${'#'.repeat(n)}${'.'.repeat(METER_CELLS - n)}] ${runningPercent(share)}`
}

const RunningIndicator: Component<RunningIndicatorProps> = props => {
    const [open, setOpen] = createSignal(props.defaultOpen ?? false)
    const [anchor, setAnchor] = createSignal<HTMLElement>()
    const close = () => setOpen(false)

    // One row object a job, kept while the job runs: its words are read live, so a moving percent never
    // swaps the row under the pointer between press and release.
    const byId = createMemo(() => new Map(props.jobs.map(j => [j.id, j])))
    const ids = createMemo(() => props.jobs.map(j => j.id), [], { equals: (a, b) => a.length === b.length && a.every((id, i) => id === b[i]) })
    const rows = mapArray(ids, (id): PopoverRow => {
        // the last words of a job that just ended, while its row is taken away
        const job = createMemo<RunningJob>(was => byId().get(id) ?? was!)
        return {
            icon: ICON[job().kind],
            get label() {
                return runningWords(job())
            },
            get detail() {
                const share = job().share
                return share === undefined ? undefined : progress(share)
            },
        }
    })
    const NONE: PopoverRow[] = [{ label: 'nothing running', disabled: true }]
    const items = () => (ids().length ? rows() : NONE)

    const pick = (i: number) => {
        const job = byId().get(ids()[i])
        if (!job) return
        close()
        props.onOpen(job)
    }
    const nav = createMenuNav({ count: () => ids().length, onSelect: pick, onEscape: close })
    // the highlight starts on the first row, and never points past a list that got shorter
    createEffect(on(open, o => o && nav.setActive(ids().length ? 0 : -1)))
    createEffect(on(ids, list => nav.active() >= list.length && nav.setActive(list.length - 1)))
    createEffect(() => {
        if (!open()) return
        document.addEventListener('keydown', nav.onKeyDown)
        onCleanup(() => document.removeEventListener('keydown', nav.onKeyDown))
    })

    const label = () => (props.jobs.length ? `Running: ${props.jobs.map(runningWords).join(', ')}` : 'Nothing running')
    return (
        <>
            <PlainButton
                ref={setAnchor}
                class={[styles.running, props.class].filter(Boolean).join(' ')}
                aria-label={label()}
                aria-haspopup="menu"
                aria-expanded={open()}
                title={label()}
                onClick={() => setOpen(o => !o)}
            >
                <WaitingCount icon="Loader" count={props.jobs.length} color="var(--green)" />
            </PlainButton>
            <AnchoredPopover open={open()} anchor={anchor} onDismiss={close} placement="above" align="end">
                <PopoverList items={items()} active={nav.active()} onHover={nav.setActive} onActivate={pick} />
            </AnchoredPopover>
        </>
    )
}

export default RunningIndicator
