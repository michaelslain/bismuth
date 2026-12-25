import { afterEach, expect, test } from 'bun:test'
import { movedPath } from '../movedPath'
import { beginMove, deletedSince, followMoves, holdFile, moveMark, recordDeletion, recordMove, resetMoveTrail, settledPath } from './moveTrail'

afterEach(resetMoveTrail)

test('follows a note through renames made after the mark, in order', () => {
    recordMove('old.md', 'gone.md') // before the mark: another note's move
    const mark = moveMark()
    recordMove('a.md', 'b.md')
    recordMove('b.md', 'dir/c.md')
    expect(followMoves('a.md', mark)).toBe('dir/c.md')
    expect(followMoves('old.md', mark)).toBe('old.md')
})

test('a folder move carries the notes under it, and only those', () => {
    const mark = moveMark()
    recordMove('notes', 'archive/notes')
    expect(followMoves('notes/a.md', mark)).toBe('archive/notes/a.md')
    expect(followMoves('notes-2/a.md', mark)).toBe('notes-2/a.md')
})

test('a move that is put back returns the note to its path', () => {
    const mark = moveMark()
    recordMove('a.md', 'b.md')
    recordMove('b.md', 'a.md')
    expect(followMoves('a.md', mark)).toBe('a.md')
})

test('a pane keeps its file through a move, there and back', () => {
    const pane = holdFile('a/s.sheet')
    const move = beginMove('a', 'b')
    expect(pane.isAt('b/s.sheet')).toBe(true)
    expect(move.fail()).toEqual({ from: 'b', to: 'a' })
    expect(pane.isAt('a/s.sheet')).toBe(true)
})

test('a pane given another file does not keep it', () => {
    const pane = holdFile('a.sheet')
    recordMove('x.sheet', 'y.sheet')
    expect(pane.isAt('c.sheet')).toBe(false)
})

test('a move refused because the name was taken leaves the file that has it alone', () => {
    const pane = holdFile('b.sheet')
    const move = beginMove('a.sheet', 'b.sheet')
    expect(pane.at()).toBe('b.sheet')
    expect(settledPath(pane.path, pane.mark)).toBe('b.sheet')
    move.fail()
    expect(pane.isAt('a.sheet')).toBe(false)
    expect(pane.at()).toBe('b.sheet')
})

test('also one that had come there by a move of its own', () => {
    const pane = holdFile('c.sheet')
    beginMove('c.sheet', 'b.sheet').land()
    beginMove('a.sheet', 'b.sheet').fail()
    expect(pane.isAt('b.sheet')).toBe(true)
})

test('a rename made outside the app is read again', () => {
    const pane = holdFile('a.sheet')
    recordMove('a.sheet', 'b.sheet', true)
    expect(pane.isAt('b.sheet')).toBe(false)
})

test('two moves in a row, both refused in either order, lead back to where the file is', () => {
    for (const firstFirst of [true, false]) {
        const pane = holdFile('a.sheet')
        const [one, two] = [beginMove('a.sheet', 'b.sheet'), beginMove('b.sheet', 'c.sheet')]
        expect(pane.at()).toBe('c.sheet')
        if (firstFirst) {
            expect(one.fail()).toEqual({ from: 'c.sheet', to: 'a.sheet' })
            two.fail()
        } else {
            expect(two.fail()).toEqual({ from: 'c.sheet', to: 'b.sheet' })
            expect(one.fail()).toEqual({ from: 'b.sheet', to: 'a.sheet' })
        }
        expect(pane.isAt('a.sheet')).toBe(true)
    }
})

test('a file refused by a folder that itself moved on is where it was', () => {
    const own = beginMove('a/s.sheet', 'b/s.sheet')
    const folder = beginMove('b', 'd')
    const late = holdFile('d/s.sheet') // opened while both were under way
    folder.land()
    expect(own.fail()).toEqual({ from: 'd/s.sheet', to: 'a/s.sheet' })
    expect(late.at()).toBe('a/s.sheet')
})

test('a write waits for every move that takes its file along', async () => {
    const own = beginMove('a/s.sheet', 'b/s.sheet')
    const folder = beginMove('a', 'c')
    const at = settledPath('b/s.sheet', moveMark())
    expect(at).toBeInstanceOf(Promise)
    own.fail()
    own.release()
    folder.fail()
    folder.release()
    expect(await at).toBe('a/s.sheet')
})

test('a delete counts for the file that was there then, its tags note included', () => {
    const old = holdFile('budget.sheet')
    const draft = holdFile('draft.sheet')
    const mark = moveMark()
    recordDeletion('budget.sheet')
    beginMove('draft.sheet', 'budget.sheet').land()
    expect(old.deleted()).toBe(true)
    expect(draft.deleted()).toBe(false)
    recordDeletion('p.png')
    expect(deletedSince('p.png.md', mark)).toBe(true)
})

test('a file opened after its folder moved, its own rename still under way, follows the refusal', () => {
    const own = beginMove('a/s.sheet', 'a/n.sheet')
    beginMove('a', 'd').land()
    const late = holdFile('d/n.sheet')
    expect(own.fail()).toEqual({ from: 'd/n.sheet', to: 'd/s.sheet' })
    expect(late.isAt('d/s.sheet')).toBe(true)
})

test('a folder move and a rename inside it, both refused, send the tab back to the file', () => {
    const pane = holdFile('a/s.sheet')
    const folder = beginMove('a', 'd')
    const own = beginMove('d/s.sheet', 'd/n.sheet')
    expect(folder.fail()).toEqual({ from: 'd', to: 'a' }) // the tab is at a/n.sheet now
    expect(own.fail()).toEqual({ from: 'a/n.sheet', to: 'a/s.sheet' })
    expect(pane.isAt('a/s.sheet')).toBe(true)
})

test('once no move is under way a name is the file that has it, whatever was refused before', () => {
    const taken = beginMove('a.sheet', 'b.sheet') // b.sheet is there already
    const own = beginMove('b.sheet', 'c.sheet')
    taken.fail()
    own.land()
    const c = holdFile('c.sheet')
    expect(c.at()).toBe('c.sheet')
    expect(followMoves('c.png.md', moveMark())).toBe('c.png.md')
})

test('three moves that each lean on the one before, all refused, lead back to the file', () => {
    const folder = beginMove('a', 'd')
    const out = beginMove('d/s.sheet', 'n.sheet')
    folder.fail()
    const again = beginMove('n.sheet', 'm.sheet')
    expect(out.fail()).toEqual({ from: 'm.sheet', to: 'a/s.sheet' })
    expect(again.fail().to).toBe('a/s.sheet')
})

test('whatever order moves are asked for, land and are refused in, tabs and holders end on their file', () => {
    for (let run = 1; run <= 5000; run++) {
        resetMoveTrail()
        let seed = run
        const upTo = (n: number) => (seed = (seed * 48271) % 2147483647) % n
        const disk = ['a/s.sheet', 't.sheet']
        const tabs = [...disk]
        const holders = disk.map((path, id) => ({ id, file: holdFile(path) }))
        const pending: { from: string; to: string; move: ReturnType<typeof beginMove> }[] = []
        const settle = () => {
            const { from, to, move } = pending.shift()! // core takes them in order
            const can = disk.some(p => movedPath(p, from, to) !== p)
            if (can && upTo(2)) {
                disk.forEach((p, i) => (disk[i] = movedPath(p, from, to)))
                move.land()
            } else {
                const back = move.fail()
                tabs.forEach((p, i) => (tabs[i] = movedPath(p, back.from, back.to)))
            }
        }
        for (let step = 0; step < 12; step++) {
            const id = upTo(2)
            const at = tabs[id]!
            const dir = at.includes('/') ? at.split('/')[0]! : ''
            const what = upTo(4)
            if (what < 2) {
                const [from, to] = dir && upTo(2) ? [dir, `d${step}`] : [at, `${dir && upTo(2) ? `${dir}/` : ''}n${step}.sheet`]
                pending.push({ from, to, move: beginMove(from, to) })
                tabs.forEach((p, i) => (tabs[i] = movedPath(p, from, to)))
            } else if (what === 2 && pending.length) settle()
            else holders.push({ id, file: holdFile(at) })
        }
        while (pending.length) settle()
        expect(tabs).toEqual(disk)
        for (const { id, file } of holders) expect(file.at()).toBe(disk[id]!)
    }
})
