import { afterEach, beforeEach, expect, test } from 'bun:test'
import { api, setTransport, type Transport } from './api'
import { beginMove, resetMoveTrail } from './editor/moveTrail'
import { announceRename, isPlaceholderName, RENAMED, type Renamed } from './renameUndo'
import { moveUndo } from './treeUndo'
import { dismissToast, toasts } from './ui/toastStore'

const target = new EventTarget()
const moves: unknown[] = []
const realWindow = globalThis.window

beforeEach(() => {
    globalThis.window = target as unknown as Window & typeof globalThis
    setTransport({
        base: () => '',
        getJson: async () => [],
        post: async (_: string, body: unknown) => (moves.push(body), Response.json({ ok: true })),
    } as unknown as Transport)
})
afterEach(() => {
    globalThis.window = realWindow
    toasts().forEach(t => dismissToast(t.id))
    resetMoveTrail()
    moves.length = 0
})

const renamed = () => {
    const undo = moveUndo(1, 'x/Alpha.md', true)
    beginMove('x/Alpha.md', 'x/Beta.md').land()
    return undo
}
const pause = () => new Promise(resolve => setTimeout(resolve, 10))
/** Once the rename back has said how it went. */
const answered = async () => {
    for (let i = 0; i < 200 && !toasts().some(t => /^Rename(d back| failed)/.test(t.message)); i++) await pause()
}

test('an answer without links reads as none', async () => {
    expect(await api.move('a.md', 'b.md')).toEqual({ notes: [], left: [] })
})

test('a tree that takes the rename is the only one to say it', () => {
    let taken: Renamed | undefined
    const take = (e: Event) => {
        taken = (e as CustomEvent<Renamed>).detail
        e.preventDefault()
    }
    target.addEventListener(RENAMED, take)
    announceRename(renamed(), { notes: ['a.md'], left: [] })
    target.removeEventListener(RENAMED, take)
    expect(taken?.undo.from).toBe('x/Alpha.md')
    expect(toasts()).toEqual([])
})

test('with no tree, the toast undo renames back to the old name, once', async () => {
    announceRename(renamed(), { notes: ['a.md'], left: [] })
    const [toast] = toasts()
    expect(toast.message).toBe('Renamed Alpha.md to Beta.md, and links in 1 note followed')
    toast.action!.onClick()
    toast.action!.onClick()
    await answered()
    expect(moves).toEqual([{ from: 'x/Beta.md', to: 'x/Alpha.md' }])
})

test('a rename that changed no links stays quiet', () => {
    announceRename(renamed(), { notes: [], left: [] })
    expect(toasts()).toEqual([])
})

test('the names a new item is made under', () => {
    expect(['Untitled.md', 'x/Untitled 2.md', 'New Folder'].every(isPlaceholderName)).toBe(true)
    expect(isPlaceholderName('Untitled thoughts.md')).toBe(false)
})
