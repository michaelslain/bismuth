// Visual spec for <JotSaved>. `On A Desktop` is the one to try: a jot filed from the panel flashes
// the file it went to, stamped, in the panel's place.
import type { Meta, StoryObj } from 'storybook-solidjs-vite'
import { Show, createSignal, onCleanup } from 'solid-js'
import { jotBullet } from '../../../core/src/jotText'
import AsciiTree from '../ui/ascii/AsciiTree'
import NoteProse from '../ui/NoteProse'
import SegmentedToggle from '../ui/SegmentedToggle'
import TextButton from '../ui/TextButton'
import DaemonPanel from './DaemonPanel'
import JotSaved from './JotSaved'
import { SAVED_FADE_MS, SAVED_MS, endOfNote, notesAround, type SavedJot } from './savedJot'
import { JotDesktop } from './_jotDesktop'

const at = new Date(2026, 11, 26, 22, 17)
const NOTE = '# Inbox\n\n- ask Priya about the lab slot\n- the bike needs a new chain\n'
const inNote = (text: string, note = NOTE): SavedJot => ({
    place: 'Inbox',
    at,
    shows: { kind: 'note', ...endOfNote(note + jotBullet(text, at))! },
})
const inFolder = (names: string[], name: string, when = at): SavedJot => {
    const path = `Jots/${name}.md`
    const notes = notesAround(names.map(n => ({ path: `Jots/${n}.md`, kind: 'file' as const })), path)
    return { place: 'Jots', at: when, shows: { kind: 'folder', notes, path } }
}
const NAMES = ['ask Priya about the lab slot', 'the bike needs a new chain']

const meta = {
    title: 'Jot/JotSaved',
    component: JotSaved,
    args: { saved: inNote('ask Sam about the lease') },
} satisfies Meta<typeof JotSaved>

export default meta
type Story = StoryObj<typeof meta>

function Desktop() {
    const [own, setOwn] = createSignal(false)
    const [note, setNote] = createSignal(NOTE + jotBullet('ask Sam about the lease', new Date()))
    const [names, setNames] = createSignal([...NAMES, 'ask Sam about the lease'])
    const example = (): SavedJot =>
        own()
            ? inFolder(names(), names().at(-1)!, new Date())
            : { place: 'Inbox', at: new Date(), shows: { kind: 'note', ...endOfNote(note())! } }
    // Open and still at first, so it can be looked at; from the first jot on it goes by itself.
    const [saved, setSaved] = createSignal<SavedJot | null>(example())
    const [leaving, setLeaving] = createSignal(false)
    let timers: ReturnType<typeof setTimeout>[] = []
    const stop = () => timers.forEach(clearTimeout)
    onCleanup(stop)
    const show = (stays: boolean) => {
        stop()
        setLeaving(false)
        setSaved(example())
        if (stays) return
        timers = [
            setTimeout(() => setLeaving(true), SAVED_MS),
            setTimeout(() => setSaved(null), SAVED_MS + SAVED_FADE_MS),
        ]
    }
    return (
        <JotDesktop
            onOpen={() => {
                stop()
                setSaved(null)
            }}
            window={
                <Show when={own()} fallback={<NoteProse text={note()} foldKey="story:jot-note" />}>
                    <AsciiTree rows={names().map((n, i) => ({ id: n, label: n, last: i === names().length - 1 }))} />
                </Show>
            }
            controls={
                <div onPointerDown={e => e.stopPropagation()} style={{ display: 'flex', gap: '24px' }}>
                    <SegmentedToggle
                        options={[
                            { id: 'note', label: 'jots in one note' },
                            { id: 'own', label: 'each jot its own note' },
                        ]}
                        value={own() ? 'own' : 'note'}
                        onChange={v => {
                            setOwn(v === 'own')
                            show(true)
                        }}
                    />
                    <TextButton onClick={() => show(true)}>stamp it again</TextButton>
                </div>
            }
            after={
                <Show when={saved()} keyed>
                    {s => (
                        // The shell fades the real window.
                        <div style={{ opacity: leaving() ? 0 : 1, transition: leaving() ? `opacity ${SAVED_FADE_MS}ms` : 'none' }}>
                            <JotSaved saved={s} />
                        </div>
                    )}
                </Show>
            }
            surface={api => (
                <DaemonPanel
                    mood="idle"
                    toReview={0}
                    onFile={async text => {
                        if (own()) setNames(n => [...n, text])
                        else setNote(n => n + jotBullet(text, new Date()))
                    }}
                    onFiled={() => {
                        api.close()
                        show(false)
                    }}
                    onNewChat={() => api.say('Bismuth opens a new chat')}
                    onOpenInbox={() => {}}
                    onClose={api.close}
                />
            )}
        />
    )
}

export const OnADesktop: Story = {
    parameters: { layout: 'fullscreen' },
    render: () => <Desktop />,
}

export const InTheNote: Story = {}

export const InTheFolder: Story = { args: { saved: inFolder(NAMES, 'ask Sam about the lease') } }

export const LongJot: Story = {
    args: { saved: inNote(`a long thought that goes on\n${'and on, one more line of it that wraps\n'.repeat(8)}`) },
}

/** The first jot of a new note has nothing above it. */
export const FirstJot: Story = { args: { saved: inNote('[ ] buy milk', '') } }

/** The jot was saved, but the note could not be read back. */
export const OnlyTheStamp: Story = { args: { saved: { place: `Inbox`, at } } }
