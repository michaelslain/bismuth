// Cases of companionMoves.test.ts.
import { afterEach, expect, test } from 'bun:test'
import { disk, files, sleep } from '../drawing/_dom'

const { createRoot, createSignal } = await import('solid-js')
const { default: createCompanionStore } = await import('./createCompanionStore')
const { flushSidecarsAtOrUnder } = await import('../editorRegistry')
const { moveOpen } = await import('../pendingMoves')
const { movedPath } = await import('../movedPath')
const { applyExternalMove } = await import('../app/externalMove')

const tags = (t: string) => `---\ntags: [${t}]\n---\n`

let dispose = () => {}
afterEach(() => {
    dispose()
    disk.failWrites = false
    disk.hold = undefined
})

async function open(path: string, text?: string) {
    if (text !== undefined) files.set(`${path}.md`, text)
    const [at, setAt] = createSignal(path)
    const onMoved = (e: Event) => {
        const { from, to } = (e as CustomEvent<{ from: string; to: string }>).detail
        setAt(p => movedPath(p, from, to))
    }
    window.addEventListener('bismuth-moved', onMoved)
    const store = createRoot(stop => {
        dispose = () => {
            dispose = () => {}
            window.removeEventListener('bismuth-moved', onMoved)
            stop()
        }
        return createCompanionStore(at)
    })
    await sleep(20)
    expect(store.loadState()).toBe('ready')
    return { store, at, setAt }
}
/** A move of the image `from`, or a folder, as core makes it: the tags note goes with it. */
const move = async (from: string, to: string, land = true) => {
    await flushSidecarsAtOrUnder(from)
    await moveOpen(from, to, async () => {
        await sleep(20)
        if (!land) throw new Error('refused')
        for (const [p, text] of [...files]) {
            const next = p === `${from}.md` ? `${to}.md` : movedPath(p, from, to)
            if (next === p) continue
            files.delete(p)
            files.set(next, text)
        }
    })
}

for (const [what, from, to, image, moved] of [
    ['an image', 'a.png', 'b.png', 'a.png', 'b.png'],
    ['its folder', 'a', 'b', 'a/i.png', 'b/i.png'],
] as const)
    for (const had of [tags('old'), undefined])
        for (const land of [true, false])
            test(`${what} ${land ? 'moves' : 'is refused a move'}, ${had ? 'with' : 'without'} tags: what is typed meanwhile is kept`, async () => {
                files.clear()
                const { store, at } = await open(image, had)
                const moving = move(from, to, land).catch(() => {})
                await sleep(5)
                expect(at()).toBe(moved)
                expect(store.loadState()).toBe('ready') // the strip stays, and the caret in it
                store.setFrontmatter(tags('new'))
                const saved = store.flush()
                await moving
                await saved
                await sleep(20)
                const [there, not] = land ? [moved, image] : [image, moved]
                expect(files.get(`${there}.md`)).toBe(tags('new'))
                expect(files.has(`${not}.md`)).toBe(false)
                expect(store.frontmatter()).toBe(tags('new'))
                // and the next edit too
                store.setFrontmatter(tags('newer'))
                await store.flush()
                expect(files.get(`${there}.md`)).toBe(tags('newer'))
                expect([...files.keys()]).toHaveLength(1)
            })

test('tags typed while the save before a move is out are saved before it moves', async () => {
    files.clear()
    const { store } = await open('c.png', tags('old'))
    let release!: () => void
    disk.hold = new Promise(resolve => (release = resolve))
    store.setFrontmatter(tags('one'))
    const moving = move('c.png', 'd.png')
    await sleep(5)
    store.setFrontmatter(tags('two'))
    release()
    await moving
    expect(files.get('d.png.md')).toBe(tags('two'))
    expect(files.has('c.png.md')).toBe(false)
})

test('a move is refused while the tags cannot be saved', async () => {
    files.clear()
    const { store, at } = await open('e.png', tags('old'))
    store.setFrontmatter(tags('new'))
    disk.failWrites = true
    await expect(move('e.png', 'f.png')).rejects.toThrow('disk full')
    expect(at()).toBe('e.png')
    disk.failWrites = false
    await move('e.png', 'f.png')
    expect(files.get('f.png.md')).toBe(tags('new'))
})

test('a pane given another image saves the first and reads the second', async () => {
    files.clear()
    files.set('two.png.md', tags('two'))
    const { store, setAt } = await open('one.png', tags('one'))
    store.setFrontmatter(tags('one, edited'))
    setAt('two.png')
    await sleep(20)
    expect(files.get('one.png.md')).toBe(tags('one, edited'))
    expect(store.frontmatter()).toBe(tags('two'))
})

for (const had of [true, false])
    test(`another image refused this one's name does not get its tags, ${had ? 'both with' : 'neither with'} tags before`, async () => {
        files.clear()
        if (had) files.set('a.png.md', tags('a'))
        const { store } = await open('b.png', had ? tags('b') : undefined)
        const moving = moveOpen('a.png', 'b.png', async () => {
            await sleep(20)
            throw new Error('taken')
        }).catch(() => {})
        store.setFrontmatter(tags('new'))
        await store.flush()
        await moving
        await sleep(20)
        expect(files.get('b.png.md')).toBe(tags('new'))
        expect(files.get('a.png.md')).toBe(had ? tags('a') : undefined)
    })

test('its move and its old folder\'s both refused: the tags are where the image is', async () => {
    files.clear()
    const { store, at } = await open('a/i.png', tags('old'))
    const no = (ms: number) => async () => {
        await sleep(ms)
        throw new Error('offline')
    }
    const both = [moveOpen('a/i.png', 'b/i.png', no(10)), moveOpen('a', 'c', no(20))]
    store.setFrontmatter(tags('new'))
    await Promise.allSettled(both)
    await store.flush()
    expect(at()).toBe('a/i.png')
    expect([...files]).toEqual([['a/i.png.md', tags('new')]])
})

test('tags typed on an image as it is deleted do not bring its note back', async () => {
    files.clear()
    const { store } = await open('d.png')
    store.setFrontmatter(tags('late'))
    window.dispatchEvent(new CustomEvent('bismuth-deleted', { detail: 'd.png' }))
    dispose()
    await sleep(20)
    expect(files.size).toBe(0)
})

test('moved from a shell while its tags cannot be saved: the tab goes along, and they are saved at the new path', async () => {
    files.clear()
    const { store, at } = await open('a.png', tags('old'))
    disk.failWrites = true
    store.setFrontmatter(tags('new'))
    expect(await applyExternalMove('a.png', 'b.png').then(() => 'saved', (e: Error) => e.message)).toBe('disk full')
    expect(at()).toBe('b.png')
    files.set('b.png.md', files.get('a.png.md')!)
    files.delete('a.png.md')
    disk.failWrites = false
    await store.flush()
    expect(files.get('b.png.md')).toBe(tags('new'))
    expect(files.has('a.png.md')).toBe(false)
})
