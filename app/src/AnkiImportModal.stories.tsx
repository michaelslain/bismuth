// Visual spec for <AnkiImportModal>: importing an Anki deck from the app. `ImportADeck` is the whole
// path a person takes: the sidebar [+], "Import from Anki…", a file, the import, then reviewing the
// first imported deck. The rest hold the dialog in each state it can be in. The file is a sample deck
// (a story has no disk); the folder field, the checks and the refusals answer as core does.
import type { Meta, StoryObj } from 'storybook-solidjs-vite'
import { createSignal, Show } from 'solid-js'
import { expect, userEvent, waitFor, within } from 'storybook/test'
import AnkiImportModal from './AnkiImportModal'
import { createMenuItems } from './createMenu'
import type { AnkiSource } from './ankiImportModel'
import { FileTree } from './FileTree'
import { FlashcardsView } from './bases/FlashcardsView'
import { CommandButton } from './shell/CommandButton'
import { Sidebar } from './shell/Sidebar'
import { ContextMenu } from './ui/ContextMenu'
import EmptyState from './ui/EmptyState'
import { ToastHost } from './ui/ToastHost'
import { fakeTransport } from './ui/_fakeTransport'
import { setTransport } from './api'
import { COMMAND_CATALOG } from '../../core/src/commands'
import { todayISO } from '../../core/src/dates'
import type { AnkiImportResult } from '../../core/src/ankiImport/run'
import type { Row } from '../../core/src/bases/types'

const meta = {
    title: 'App/AnkiImportModal',
    component: AnkiImportModal,
    parameters: { layout: 'fullscreen' },
} satisfies Meta<typeof AnkiImportModal>

export default meta
type Story = StoryObj<typeof meta>

const noop = () => {}
const FILE: AnkiSource = { name: 'Spanish and biology.apkg', path: '~/Downloads/Spanish and biology.apkg' }
const NOTES = { 'Groceries.md': '', 'Reading list.md': '', 'Spanish class.md': '' }
const CARDS: [string, string][] = [
    ['comer', 'to eat'],
    ['beber', 'to drink'],
    ['dormir', 'to sleep'],
    ['to speak', 'hablar'],
    ['ser or estar: where something *is*', '**estar**\n\n- está en casa\n- están aquí'],
]

const plan = (into: string, over: Partial<AnkiImportResult> = {}): AnkiImportResult => ({
    into,
    decks: [
        { path: `${into}/Spanish/Verbs.base.jsonl`, cards: 5, due: 3 },
        { path: `${into}/Spanish/Words.base.jsonl`, cards: 3, due: 3 },
        { path: `${into}/Biology.base.jsonl`, cards: 4, due: 2 },
        { path: `${into}/Math.base.jsonl`, cards: 2, due: 1 },
    ],
    cards: 14,
    reviews: 45,
    media: { copied: 6, reused: 0, missing: [] },
    skipped: {},
    ...over,
})

const STAGED = '/tmp/staged/Spanish.apkg'
const wait = (ms: number) => new Promise(r => setTimeout(r, ms))

/** Core's answers for the sample deck. The folder "Old cards" already holds a different Verbs deck. */
const importer =
    (over: Partial<AnkiImportResult> = {}, importMs = 700) =>
    async (req: { into?: string; dryRun?: boolean }) => {
        const into = req.into || 'Anki'
        await wait(req.dryRun ? 150 : importMs)
        if (into.startsWith('/') || into.split('/').some(s => !s || s.startsWith('.')))
            throw new Error(
                `the import folder must be a plain folder inside the vault (got "${into}"), for example "Anki". Choose another folder.`,
            )
        if (into === 'Old cards')
            throw new Error(
                'Old cards/Spanish/Verbs.base.jsonl already exists with different content, so nothing was written. Choose another folder.',
            )
        return plan(into, over)
    }

const rows = (path: string): Row[] =>
    CARDS.map(([front, back], index) => ({
        file: { name: 'Verbs', basename: 'Verbs', path, folder: '', ext: 'jsonl', size: 0, ctime: 0, mtime: 0, tags: [], links: [] },
        index,
        note: { front, back, due: todayISO(), interval: 8, ease: 250, tags: ['verbos'] },
        formula: {},
    }))

const body = () => within(document.body)
const footer = (name: RegExp) => body().findByRole('button', { name })

/** The window around the dialog: the sidebar whose [+] opens the menu, and the pane that shows the
 *  first imported deck. */
const Shell = () => {
    const [menu, setMenu] = createSignal<{ x: number; y: number } | null>(null)
    const [importing, setImporting] = createSignal(false)
    const [deck, setDeck] = createSignal<string | null>(null)
    const landed = (done: AnkiImportResult) => {
        setTransport(
            fakeTransport({
                ankiImport: importer(),
                files: { ...NOTES, ...Object.fromEntries(done.decks.map(d => [d.path, ''])) },
            }),
        )
        setDeck(done.decks[0].path)
    }
    const items = createMenuItems({
        command: id => {
            const c = COMMAND_CATALOG.find(spec => spec.id === id)
            return c && { label: c.label, icon: c.icon, action: id === 'import-anki' ? () => setImporting(true) : noop }
        },
        newBase: noop,
        dailyNoteIds: [],
    })
    return (
        <div
            style={{
                display: 'grid',
                'grid-template-columns': '266px minmax(0, 1fr)',
                height: '100vh',
                background: 'var(--bg)',
            }}
        >
            <Sidebar
                visible
                graphCollapsed
                graphSlotRef={noop}
                toolbar={
                    <CommandButton
                        icon="Plus"
                        label="Create new…"
                        onClick={e => {
                            const b = (e.currentTarget as HTMLElement).getBoundingClientRect()
                            setMenu({ x: b.left, y: b.bottom + 4 })
                        }}
                    />
                }
                tree={
                    <Show when={deck() ?? 'before'} keyed>
                        {_ => <FileTree onOpen={noop} startItemDrag={noop} dropHighlight={() => null} />}
                    </Show>
                }
            />
            <div style={{ position: 'relative', 'min-width': '0', height: '100%', overflow: 'hidden' }}>
                <Show when={deck()} keyed fallback={
                        <div style={{ display: 'grid', 'place-items': 'center', height: '100%' }}>
                            <EmptyState>press + at the top left to bring in a deck</EmptyState>
                        </div>
                    }>
                    {path => (
                        <FlashcardsView
                            rows={rows(path)}
                            config={{ view: { type: 'flashcards' } }}
                            basePath={path}
                            onReviewed={noop}
                        />
                    )}
                </Show>
            </div>
            <Show when={menu()}>{m => <ContextMenu x={m().x} y={m().y} items={items} onClose={() => setMenu(null)} />}</Show>
            <Show when={importing()}>
                <AnkiImportModal
                    choose={async () => FILE}
                    onClose={() => setImporting(false)}
                    onImported={landed}
                />
            </Show>
            <ToastHost />
        </div>
    )
}

/** The whole path. Opens with the [+] menu showing. Try it: pick "Import from Anki…", browse (it picks a sample deck), import, then review the
 *  deck it opens. Type "Old cards" as the folder to see a refusal. */
export const ImportADeck: Story = {
    args: { onClose: noop, onImported: noop },
    beforeEach: () => {
        localStorage.clear()
        setTransport(fakeTransport({ ankiImport: importer(), files: NOTES }))
    },
    render: () => <Shell />,
    play: async () => {
        await userEvent.click(body().getByLabelText('Create new…'))
        await waitFor(() => expect(body().getByText('Import from Anki…')).toBeVisible())
    },
}

/** The same path driven to its end: menu, dialog, file, import, the deck open on its first card. */
export const ImportedDeckOpens: Story = {
    ...ImportADeck,
    play: async () => {
        await userEvent.click(body().getByLabelText('Create new…'))
        await userEvent.click(await body().findByText('Import from Anki…'))
        await expect(await footer(/^\[?\s*import\s*\]?$/)).toBeDisabled()
        await userEvent.click(body().getByRole('button', { name: /browse/ }))
        await waitFor(() => expect(body().getByText('Spanish / Verbs')).toBeInTheDocument())
        await expect(body().getByTestId('anki-summary').textContent).toBe('45 past reviews // 6 pictures and sounds')
        await userEvent.click(await footer(/import 14 cards/))
        await waitFor(() => expect(document.querySelector('[data-flip-card]')).not.toBeNull(), { timeout: 4000 })
        await expect(document.querySelector('[role="dialog"]')).toBeNull()
        await expect(body().getByText('Imported 14 cards in 4 decks')).toBeInTheDocument()
    },
}

const dialog = (props: { source?: AnkiSource; folder?: string }) => (
    <div style={{ height: '720px' }}>
        <AnkiImportModal
            initialSource={props.source}
            initialFolder={props.folder}
            choose={async () => FILE}
            onClose={noop}
            onImported={noop}
        />
        <ToastHost />
    </div>
)

const state = (
    over: Partial<AnkiImportResult> | undefined,
    props: { source?: AnkiSource; folder?: string },
    play?: Story['play'],
    importMs?: number,
): Story => ({
    args: { onClose: noop, onImported: noop },
    beforeEach: () => setTransport(fakeTransport({ ankiImport: importer(over, importMs) })),
    render: () => dialog(props),
    play,
})

/** Nothing chosen yet: how to export from Anki, and one button. */
export const Empty: Story = state({}, {})

/** A file checked: its decks, what comes with them, and where they go. */
export const Ready: Story = state({}, { source: FILE }, async () => {
    await waitFor(() => expect(body().getByText('Biology')).toBeInTheDocument())
})

/** Cards that cannot come and media the file does not hold are named before anything is written. */
export const SomeLeftOut: Story = state(
    { skipped: { 'empty front': 2 }, media: { copied: 4, reused: 0, missing: ['mapa.png', 'hola.mp3'] } },
    { source: FILE },
    async () => {
        await waitFor(() => expect(body().getByText('2 cards left out: empty front')).toBeInTheDocument())
    },
)

/** Exported without its review history: the dialog says so. */
export const NoHistory: Story = state({ reviews: 0 }, { source: FILE })

/** A folder that already holds a different deck of that name is refused; another folder clears it. */
export const FolderTaken: Story = state({}, { source: FILE, folder: 'Old cards' }, async () => {
    await waitFor(() => expect(body().getByRole('alert')).toHaveTextContent('already exists'))
    await expect(await footer(/import/)).toBeDisabled()
    const folder = body().getByLabelText('into folder')
    await userEvent.clear(folder)
    await userEvent.type(folder, 'Languages{Enter}')
    await waitFor(() => expect(body().getByText('Spanish / Verbs')).toBeInTheDocument())
    await expect(body().queryByRole('alert')).toBeNull()
    await userEvent.clear(folder)
    await userEvent.type(folder, 'Old cards{Enter}')
    await waitFor(() => expect(body().getByRole('alert')).toBeInTheDocument())
})

/** A file the browser only has the bytes of (dropped on the file list): it survives a refusal, so
 *  naming another folder is enough. */
export const FolderTakenInBrowser: Story = {
    ...state({}, { source: { name: 'Spanish.apkg', bytes: async () => new ArrayBuffer(1) }, folder: 'Old cards' }, async () => {
        await waitFor(() => expect(body().getByRole('alert')).toHaveTextContent('already exists'))
        await userEvent.click(body().getByLabelText('Anki deck file'))
        const folder = body().getByLabelText('into folder')
        await userEvent.clear(folder)
        await userEvent.type(folder, 'Languages{Enter}')
        await waitFor(() => expect(body().getByText('Spanish / Verbs')).toBeInTheDocument())
    }),
    beforeEach: () =>
        setTransport({
            ...fakeTransport({
                ankiImport: async req => {
                    if (req.file !== STAGED) throw new Error('give the full path of an .apkg or .colpkg file')
                    return importer()(req)
                },
            }),
            stageTmpFile: async () => STAGED,
        }),
}

/** Writing: the button says so and nothing can be pressed twice. */
export const Importing: Story = state(
    {},
    { source: FILE },
    async () => {
        await userEvent.click(await footer(/import 14 cards/))
        await waitFor(async () => expect(await footer(/importing/)).toBeDisabled())
    },
    600_000,
)

/** The app mounts the dialog on open, so a file dropped on the file tree is being read at once. */
export const Reading: Story = {
    args: { onClose: noop, onImported: noop },
    render: () => {
        setTransport(fakeTransport({ ankiImport: () => new Promise(() => {}) }))
        return dialog({ source: FILE })
    },
}
