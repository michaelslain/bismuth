import type { Meta, StoryObj } from 'storybook-solidjs-vite'
import { onMount, type Component } from 'solid-js'
import type { TreeEntry } from '../../../core/src/graph'
import App from '../App'
import { setTransport, type OldCopiesAsk, type Transport } from '../api'
import { DEFAULTS, setSettings } from '../settings'
import { fakeTransport } from '../ui/_fakeTransport'
import { asksMove } from './asked'
import OldCopiesHost from './OldCopiesHost'

const meta = { title: 'Old copies/OldCopiesHost', component: OldCopiesHost, parameters: { layout: 'fullscreen' } } satisfies Meta<typeof OldCopiesHost>

export default meta
type Story = StoryObj<typeof meta>

const day = (month: number, date: number) => new Date(new Date().getFullYear(), month - 1, date, 12).toISOString()
const LETTER = 'Letter to Anna.md'

/** The whole app on a small vault, whose core asks when a note or folder is hidden. */
const Shell: Component = () => {
    localStorage.clear()
    setSettings('homePage', '')
    setSettings('layout', { ...DEFAULTS.layout })
    const tree: TreeEntry[] = [
        { path: 'journal', kind: 'dir' },
        { path: 'journal/2026-12-27.md', kind: 'file' },
        { path: 'journal/2026-12-28.md', kind: 'file' },
        { path: 'Housing.md', kind: 'file' },
        { path: LETTER, kind: 'file' },
    ]
    let asks: OldCopiesAsk[] = []
    const base = fakeTransport({
        tree,
        files: {
            [LETTER]: '# Letter to Anna\n\nI keep starting this and stopping at the second line.\n',
            'Housing.md': '# Housing\n\nTwo flats to see on Saturday.\n',
            'journal/2026-12-27.md': 'Long walk, no phone.\n',
            'journal/2026-12-28.md': 'Called home.\n',
        },
    })
    const setLevel = (path: string, isHidden: boolean) => {
        for (const e of tree)
            if (e.path === path || e.path.startsWith(`${path}/`)) {
                if (isHidden) e.visibility = 'hidden'
                else delete e.visibility
                if (isHidden && e.path === path) e.ownVisibility = 'hidden'
                else delete e.ownVisibility
            }
        const folder = tree.some(e => e.path === path && e.kind === 'dir')
        asks = asks.filter(a => a.paths[0] !== path)
        if (isHidden)
            asks.push({
                id: path,
                paths: [path],
                folder,
                total: folder ? 44 : 17,
                places: [
                    { place: 'history', copies: folder ? 41 : 14, notes: folder ? 2 : 1, from: day(11, 3), to: day(12, 28) },
                    { place: 'repairs', copies: folder ? 3 : 1, notes: 1, from: day(12, 12), to: day(12, 12) },
                    ...(folder ? [] : [{ place: 'errors' as const, copies: 2, notes: 1, from: day(12, 19), to: day(12, 19) }]),
                ],
            })
        asksMove()
    }
    const transport: Transport = {
        ...base,
        getJson: async <T,>(path: string) => {
            const at = path.split('?')[0]
            if (at === '/old-copies') return { asks: [...asks] } as T
            return (at === '/tree' ? tree.map(e => ({ ...e })) : await base.getJson<T>(path)) as T
        },
        postJson: async <T,>(path: string, body: unknown) => {
            if (path !== '/old-copies') return base.postJson<T>(path, body)
            asks = asks.filter(a => a.id !== (body as { id: string }).id)
            return { deleted: 17 } as T
        },
        post: async (path, body) => {
            const b = body as { path: string; key?: string; visibility?: string | null }
            const r = await base.post(path, body)
            if (b.key === 'visibility') setLevel(b.path, path === '/set-property')
            if (path === '/folder-visibility') setLevel(b.path, b.visibility === 'hidden')
            return r
        },
    }
    setTransport(transport)
    onMount(() => setTimeout(() => setLevel(LETTER, true), 1500))
    return (
        <div style={{ height: '100vh', width: '100%' }}>
            <App />
        </div>
    )
}

/** Opens as if the letter had just been hidden. Right-click another note or the journal folder, then hide it, to be asked again. */
export const InTheApp: Story = { render: () => <Shell /> }
