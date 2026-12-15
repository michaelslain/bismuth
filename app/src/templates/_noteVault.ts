// app/src/templates/_noteVault.ts: a story fixture. A vault that already holds a `Book.md`, so the
// book template makes `Book 2.md`. A create aimed at a path that exists throws, as the real server's
// 409 does through the HTTP transport.
import { setTransport } from '../api'
import { fakeTransport } from '../ui/_fakeTransport'

export function installNoteVault(): void {
    const taken = new Set(['Book.md', 'Housing.md'])
    const base = fakeTransport({
        files: { 'Book.md': 'my own book notes\n', 'Housing.md': 'lease ends in may\n' },
    })
    setTransport({
        ...base,
        post: async (path: string, body: unknown) => {
            if (path.startsWith('/create')) {
                const p = (body as { path: string }).path
                if (taken.has(p)) throw new Error(`already exists: ${p}`)
                taken.add(p)
            }
            return base.post(path, body)
        },
    })
}
