// Prototypes: four ways the app asks about a note's old copies when the note is hidden. Thrown away once one is picked.
import type { Meta, StoryObj } from 'storybook-solidjs-vite'
import { For, Show, createSignal, onMount, type Component, type JSX } from 'solid-js'
import App from './App'
import { setTransport, type Transport } from './api'
import { fakeTransport } from './ui/_fakeTransport'
import { DEFAULTS, setSettings } from './settings'
import type { TreeEntry } from '../../core/src/graph'
import AnchoredPopover from './ui/AnchoredPopover'
import PopoverList from './ui/popover/PopoverList'
import FormModal from './ui/FormModal'
import ModalHeader from './ui/ModalHeader'
import ModalBody from './ui/ModalBody'
import ModalFooter from './ui/ModalFooter'
import RowList from './ui/RowList'
import ListRow from './ui/ListRow'
import OptionRow from './ui/OptionRow'
import Readout from './ui/Readout'
import Text from './ui/Text'
import TextButton from './ui/TextButton'
import { dismissToast, pushToast, toasts } from './ui/toastStore'

const meta = {
    title: 'Prototypes/Old copies',
    parameters: { layout: 'fullscreen' },
} satisfies Meta

export default meta
type Story = StoryObj<typeof meta>

type Place = { name: string; what: string; when: string }
type Copies = { path: string; name: string; folder: boolean; total: number; places: Place[] }

const NOTE: Copies = {
    path: 'Letter to Anna.md',
    name: 'Letter to Anna',
    folder: false,
    total: 17,
    places: [
        { name: 'vault history', what: '14 versions', when: '3 nov to 28 dec' },
        { name: 'repair backups', what: '1 version', when: '12 dec' },
        { name: 'error log', what: '2 lines', when: '19 dec' },
    ],
}
const FOLDER: Copies = {
    path: 'journal',
    name: 'journal/',
    folder: true,
    total: 212,
    places: [
        { name: 'vault history', what: '209 versions of 38 notes', when: '3 nov to 28 dec' },
        { name: 'repair backups', what: '3 versions of 2 notes', when: '12 dec' },
    ],
}
const copiesOf = (path: string): Copies => {
    if (path === 'journal') return FOLDER
    if (path === NOTE.path) return NOTE
    return { ...NOTE, path, name: path.replace(/^.*\//, '').replace(/\.md$/, '') }
}

const LETTER = `# Letter to Anna

I keep starting this and stopping at the second line.

What I want to say is that the summer by the lake was the last time all of us were in one place, and I did not notice while it was happening.

- [ ] ask Tom for the photos
- [ ] send before the 14th
`

type AskProps = { copies: Copies; onDone: (deleted: boolean) => void }

/** The whole app on a small vault. Hiding a note or a folder from its right-click menu asks. */
const Shell: Component<{ ask: Component<AskProps> }> = props => {
    const [asked, setAsked] = createSignal<Copies | null>(null)
    localStorage.clear()
    for (const t of toasts()) dismissToast(t.id)
    setSettings('homePage', '')
    setSettings('layout', { ...DEFAULTS.layout })
    const tree: TreeEntry[] = [
        { path: 'journal', kind: 'dir' },
        { path: 'journal/2026-12-27.md', kind: 'file' },
        { path: 'journal/2026-12-28.md', kind: 'file' },
        { path: 'Housing.md', kind: 'file' },
        { path: NOTE.path, kind: 'file' },
        { path: 'Reading list.md', kind: 'file' },
    ]
    const base = fakeTransport({
        tree,
        files: {
            [NOTE.path]: LETTER,
            'Housing.md': '# Housing\n\nTwo flats to see on Saturday.\n',
            'Reading list.md': '# Reading list\n\n- The Waves\n- Stoner\n',
            'journal/2026-12-27.md': 'Long walk, no phone.\n',
            'journal/2026-12-28.md': 'Called home.\n',
        },
    })
    const mark = (path: string) => {
        for (const e of tree)
            if (e.path === path || e.path.startsWith(`${path}/`)) {
                e.visibility = 'hidden'
                if (e.path === path) e.ownVisibility = 'hidden'
            }
    }
    const hide = (path: string) => {
        mark(path)
        setAsked(copiesOf(path))
    }
    const show = (path: string) => {
        for (const e of tree)
            if (e.path === path || e.path.startsWith(`${path}/`)) {
                delete e.visibility
                delete e.ownVisibility
            }
    }
    const transport: Transport = {
        ...base,
        getJson: async <T,>(path: string) =>
            (path.split('?')[0] === '/tree' ? tree.map(e => ({ ...e })) : await base.getJson<T>(path)) as T,
        post: async (path, body) => {
            const b = body as { path: string; key?: string; visibility?: string | null }
            const r = await base.post(path, body)
            if (path === '/set-property' && b.key === 'visibility') hide(b.path)
            if (path === '/delete-property' && b.key === 'visibility') show(b.path)
            if (path === '/folder-visibility') (b.visibility === 'hidden' ? hide : show)(b.path)
            return r
        },
    }
    setTransport(transport)
    // the part to judge is open from the start, as if the note had just been hidden
    mark(NOTE.path)
    onMount(() => {
        setTimeout(() => window.dispatchEvent(new CustomEvent('bismuth-open', { detail: NOTE.path })), 600)
        setTimeout(() => setAsked(NOTE), 1800)
    })
    const done = (deleted: boolean) => {
        const c = asked()
        setAsked(null)
        if (c && deleted) pushToast(`deleted ${c.total} old copies of ${c.name}`)
    }
    return (
        <div style={{ height: '100vh', width: '100%' }}>
            <App />
            <Show when={asked()} keyed>
                {c => <props.ask copies={c} onDone={done} />}
            </Show>
        </div>
    )
}

const hiddenNow = (c: Copies) => (c.folder ? 'This folder is hidden now.' : 'This note is hidden now.')

const AskA: Component<AskProps> = props => (
    <FormModal onClose={() => props.onDone(false)} label="old copies" width={520}>
        <ModalHeader
            title={`${props.copies.total} old copies`}
            subtitle={props.copies.name}
            onClose={() => props.onDone(false)}
        />
        <ModalBody>
            <Text size="body">
                {hiddenNow(props.copies)} Older versions of it are still in the vault's history and backups.
            </Text>
            <RowList>
                <OptionRow
                    icon="EyeSlash"
                    label="keep them"
                    sublabel="only you can open them"
                    onClick={() => props.onDone(false)}
                />
                <OptionRow
                    icon="Trash"
                    label="delete them"
                    sublabel={`gone for good, the ${props.copies.folder ? 'notes stay' : 'note stays'}`}
                    danger
                    onClick={() => props.onDone(true)}
                />
            </RowList>
        </ModalBody>
    </FormModal>
)

const AskB: Component<AskProps> = props => (
    <FormModal onClose={() => props.onDone(false)} label="old copies" width={520}>
        <ModalHeader title="old copies" subtitle={props.copies.name} onClose={() => props.onDone(false)} />
        <ModalBody>
            <Text size="body">{hiddenNow(props.copies)} Old copies of it are left:</Text>
            <RowList>
                <For each={props.copies.places}>
                    {p => (
                        <ListRow trailing={<Text size="ui" tone="muted">{p.when}</Text>}>
                            <Readout tone="default" parts={[p.name, p.what]} />
                        </ListRow>
                    )}
                </For>
            </RowList>
            <Text size="body" tone="muted">
                Kept, only you can open them. Deleted, they are gone for good. The
                {props.copies.folder ? ' notes themselves stay.' : ' note itself stays.'}
            </Text>
        </ModalBody>
        <ModalFooter
            leading={
                <TextButton danger onClick={() => props.onDone(true)}>
                    {`delete ${props.copies.total} copies`}
                </TextButton>
            }
        >
            <TextButton primary onClick={() => props.onDone(false)}>
                keep
            </TextButton>
        </ModalFooter>
    </FormModal>
)

const AskC: Component<AskProps> = props => {
    const row = () =>
        [...document.querySelectorAll<HTMLElement>('[data-ft-path]')].find(
            el => el.getAttribute('data-ft-path') === props.copies.path,
        )
    return (
        <AnchoredPopover anchor={row} open onDismiss={() => props.onDone(false)}>
            <PopoverList
                items={[
                    { label: `${props.copies.total} old copies of ${props.copies.name}`, disabled: true },
                    { label: 'Keep, only you can open them', icon: 'EyeSlash', separatorBefore: true },
                    { label: `Delete for good, the ${props.copies.folder ? 'notes stay' : 'note stays'}`, icon: 'Trash', danger: true },
                ]}
                onActivate={i => i > 0 && props.onDone(i === 2)}
            />
        </AnchoredPopover>
    )
}

const AskD: Component<AskProps> = props => {
    const [open, setOpen] = createSignal(false)
    onMount(() =>
        pushToast(`${props.copies.name} is hidden // ${props.copies.total} old copies of it are still here`, {
            ttl: 0,
            action: { label: 'keep or delete', onClick: () => setOpen(true) },
        }),
    )
    return (
        <Show when={open()}>
            <AskB {...props} />
        </Show>
    )
}

const variant = (ask: Component<AskProps>): Story => ({ render: () => <Shell ask={ask} /> })

export const A: Story = variant(AskA)
export const B: Story = variant(AskB)
export const C: Story = variant(AskC)
export const D: Story = variant(AskD)

const Labelled = (props: { id: string; label: string }): JSX.Element => (
    <section style={{ padding: 'var(--sp-6)' }}>
        <Text as="div" size="body">
            {props.label}
        </Text>
        <iframe
            title={props.label}
            src={`iframe.html?id=prototypes-old-copies--${props.id}&viewMode=story`}
            style={{ width: '100%', height: '640px', border: 'var(--rule)', 'margin-top': 'var(--sp-4)' }}
        />
    </section>
)

/** All four, each a working app: right-click another note or the journal folder, Visibility, Hidden from both. */
export const AllFour: Story = {
    render: () => (
        <div style={{ height: '100vh', overflow: 'auto' }}>
            <Labelled id="a" label="a: a small dialog, pick one of two rows" />
            <Labelled id="b" label="b: a dialog that lists where the copies are, with their dates" />
            <Labelled id="c" label="c: a small menu at the note in the sidebar, nothing is dimmed" />
            <Labelled id="d" label="d: a line at the top that waits, and opens the list of b" />
        </div>
    ),
}
