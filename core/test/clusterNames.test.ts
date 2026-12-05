import { test, expect } from 'bun:test'
import { clusterNameNode, mainTitle, nameClusters, nameScore, type ClusterNameNode } from '../src/clusterNames'

/** Build nameClusters' inputs from ids, `from → to` links, and per-level groups (finest first). */
function graph(
    nodes: ClusterNameNode[],
    links: [string, string][],
    levels: string[][][],
): { names: string[][]; nameOf: (level: number, id: string) => string } {
    const index = new Map(nodes.map((n, i) => [n.id, i]))
    const inbound: number[][] = nodes.map(() => [])
    for (const [from, to] of links) inbound[index.get(to)!].push(index.get(from)!)
    const ids = levels.map(groups => {
        const a = new Int32Array(nodes.length)
        groups.forEach((g, c) => g.forEach(id => (a[index.get(id)!] = c)))
        return a
    })
    const names = nameClusters(nodes, inbound, ids, levels.map(g => g.length))
    return { names, nameOf: (l, id) => names[l][ids[l][index.get(id)!]] }
}

const note = (id: string, label = id, folder?: string): ClusterNameNode => ({ id, label, kind: 'note', ...(folder ? { folder } : {}) })
const tag = (name: string): ClusterNameNode => ({ id: `tag:${name}`, label: `#${name}`, kind: 'tag' })

test("a book's title beats a tag its quotes share with every other book", () => {
    const nodes = [note('fall', 'The Fall'), note('alch', 'The Alchemist'), tag('quote')]
    const links: [string, string][] = []
    const fall: string[] = ['fall']
    const alch: string[] = ['alch', 'tag:quote']
    for (let i = 0; i < 6; i++) {
        nodes.push(note(`f${i}`, `quote ${i} from the fall`), note(`a${i}`, `quote ${i} from the alchemist`))
        links.push([`f${i}`, 'fall'], [`f${i}`, 'tag:quote'], [`a${i}`, 'alch'], [`a${i}`, 'tag:quote'])
        fall.push(`f${i}`)
        alch.push(`a${i}`)
    }
    const { nameOf } = graph(nodes, links, [[fall, alch]])
    expect(nameOf(0, 'f0')).toBe('The Fall')
    expect(nameOf(0, 'a0')).toBe('The Alchemist')
})

test("a title's main part names the group, without its subtitle", () => {
    expect(mainTitle('Animal Liberation Now: The Definitive Classic Renewed')).toBe('Animal Liberation Now')
    expect(mainTitle('Player - More Responsive Walking')).toBe('Player')
    expect(mainTitle('Self-Reliance')).toBeUndefined()
    expect(mainTitle('No Subtitle Here')).toBeUndefined()
    const nodes = [note('book', 'Animal Liberation Now: The Definitive Classic Renewed'), note('q1'), note('q2')]
    const { nameOf } = graph(nodes, [['q1', 'book'], ['q2', 'book']], [[['book', 'q1', 'q2']]])
    expect(nameOf(0, 'q1')).toBe('Animal Liberation Now')
})

test('a group with no hub is named by the folder it sits in', () => {
    const nodes = ['a', 'b', 'c'].map(id => note(id, `homework ${id}`, 'school/MATH 53'))
    nodes.push(note('x', 'elsewhere', 'school/ECON 1'))
    const { nameOf } = graph(nodes, [['a', 'b'], ['b', 'c'], ['c', 'a']], [[['a', 'b', 'c'], ['x']]])
    expect(nameOf(0, 'a')).toBe('MATH 53')
})

test('no two groups at one level share a name', () => {
    // Two groups whose best name is the same tag: the bigger one takes it, the other its next best.
    const nodes = [tag('notes'), note('h1', 'Hub One'), note('h2', 'Hub Two')]
    const links: [string, string][] = []
    const g1 = ['tag:notes', 'h1']
    const g2 = ['h2']
    for (let i = 0; i < 4; i++) {
        nodes.push(note(`a${i}`), note(`b${i}`))
        links.push([`a${i}`, 'tag:notes'], [`b${i}`, 'tag:notes'], [`a${i}`, 'h1'], [`b${i}`, 'h2'])
        g1.push(`a${i}`)
        g2.push(`b${i}`)
    }
    const { names } = graph(nodes, links, [[g1, g2]])
    expect(new Set(names[0]).size).toBe(2)
})

test('a merged group never repeats the name of a smaller group inside it', () => {
    // Coarse level: one group of two even halves. Each half is named by its hub, so the whole takes
    // the tag every member carries, never either hub.
    const nodes = [note('ha', 'Hub A'), note('hb', 'Hub B'), tag('reading')]
    const links: [string, string][] = []
    const a = ['ha'],
        b = ['hb', 'tag:reading']
    for (let i = 0; i < 5; i++) {
        nodes.push(note(`a${i}`), note(`b${i}`))
        links.push([`a${i}`, 'ha'], [`b${i}`, 'hb'], [`a${i}`, 'tag:reading'], [`b${i}`, 'tag:reading'])
        a.push(`a${i}`)
        b.push(`b${i}`)
    }
    const { nameOf } = graph(nodes, links, [[a, b], [[...a, ...b]]])
    expect(nameOf(0, 'a0')).toBe('Hub A')
    expect(nameOf(0, 'b0')).toBe('Hub B')
    expect(nameOf(1, 'a0')).toBe('#reading')
})

test('a group that is most of the merged one keeps its name there', () => {
    const nodes = [note('hub', 'Hub'), note('x'), note('y')]
    const links: [string, string][] = [['x', 'y']]
    const big = ['hub']
    for (let i = 0; i < 8; i++) {
        nodes.push(note(`m${i}`))
        links.push([`m${i}`, 'hub'])
        big.push(`m${i}`)
    }
    const { nameOf } = graph(nodes, links, [[big, ['x', 'y']], [[...big, 'x', 'y']]])
    expect(nameOf(0, 'm0')).toBe('Hub')
    expect(nameOf(1, 'm0')).toBe('Hub')
})

test('a single node is named by itself, and naming is deterministic', () => {
    const nodes = [note('solo', 'Solo Note'), note('a'), note('b')]
    const run = () => graph(nodes, [['a', 'b']], [[['solo'], ['a', 'b']]]).names
    expect(run()[0][0]).toBe('Solo Note')
    expect(run()).toEqual(run())
})

test('nameScore is the F1 of coverage and precision', () => {
    expect(nameScore(10, 10, 10)).toBe(1)
    expect(nameScore(10, 10, 30)).toBe(0.5)
    expect(nameScore(0, 10, 10)).toBe(0)
})

test("a note's folder for naming is the full folder in its id", () => {
    expect(clusterNameNode({ id: 'school/MATH 53/hw 1', label: 'hw 1', kind: 'note', folder: 'school' }).folder).toBe('school/MATH 53')
    expect(clusterNameNode({ id: 'top', label: 'top', kind: 'note', folder: '(root)' }).folder).toBeUndefined()
    expect(clusterNameNode({ id: 'tag:x', label: '#x', kind: 'tag' }).folder).toBeUndefined()
})
