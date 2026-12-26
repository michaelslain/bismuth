// <TreeView>: rows under the row their `parent:` property names, in its three looks and two widths.
import type { Meta, StoryObj } from 'storybook-solidjs-vite'
import { expect, fireEvent, waitFor } from 'storybook/test'
import { syntheticBaseFile, type Row, type ViewConfig } from '../../../core/src/bases/types'
import { storedView } from './_partFixtures'
import TreeView from './TreeView'

const TEAM = [
    { name: 'choir', under: '', doing: 'spring concert', active: true },
    { name: 'sopranos', under: 'choir', doing: 'learning the canon', active: true },
    { name: 'altos', under: 'choir', doing: 'sectionals on tuesday', active: true },
    { name: 'first altos', under: 'altos', doing: 'solo auditions', active: true },
    { name: 'second altos', under: 'altos', doing: 'resting', active: false },
    { name: 'tenors & basses', under: 'choir', doing: 'looking for two more', active: false },
]

const meta = { title: 'Bases/TreeView', component: TreeView, parameters: { layout: 'padded' } } satisfies Meta<typeof TreeView>
export default meta
type Story = StoryObj

const show = (tree: ViewConfig['tree'], width: number, dot?: string): Story => ({
    render: () => (
        <div style={{ width: `${width}px` }}>
            <TreeView {...storedView(TEAM, { type: 'tree', parent: 'under', tree, dot })} />
        </div>
    ),
})

export const Lines: Story = {
    ...show('lines', 620, 'active'),
    play: async ({ canvas }) => {
        await expect(canvas.getAllByRole('treeitem').length).toBe(TEAM.length)
    },
}
export const Dots = show('dots', 620, 'active')
export const Boxes = show('boxes', 620, 'active')
export const LinesNarrow = show('lines', 280, 'active')
export const DotsNarrow = show('dots', 280, 'active')
export const BoxesNarrow = show('boxes', 280, 'active')

/** A box that is a note opens it: two rows here are notes (one dashed), one is stored in a base. */
export const BoxesOpenNotes: Story = {
    render: () => {
        const note = (name: string, under: string, active: boolean): Row => ({
            file: { ...syntheticBaseFile(`choir/${name}.md`), basename: name },
            note: { under, active },
            formula: {},
        })
        const stored: Row = {
            file: syntheticBaseFile('Sample.base.jsonl'),
            note: { name: 'guests', under: 'choir', active: true },
            formula: {},
            index: 0,
        }
        const view: ViewConfig = { type: 'tree', parent: 'under', tree: 'boxes', dot: 'note.active' }
        const rows = [note('choir', '', true), note('altos', 'choir', false), stored]
        return (
            <div style={{ width: '620px' }}>
                <TreeView
                    result={{ view, columns: ['note.name'], groups: [{ key: '', rows }], summaries: {} }}
                    config={{ view }}
                />
            </div>
        )
    },
    play: async ({ canvasElement }) => {
        const boxes = await waitFor(
            () => {
                const all = Array.from(canvasElement.querySelectorAll<SVGGElement>('g.node'))
                expect(all.length).toBe(3)
                return all
            },
            { timeout: 8000 },
        )
        const box = (label: string) => boxes.find(g => g.textContent?.includes(label))!
        const opened: unknown[] = []
        const hear = (e: Event) => opened.push((e as CustomEvent).detail)
        window.addEventListener('bismuth-open', hear)
        try {
            await fireEvent.click(box('altos').querySelector('text')!)
            await expect(opened).toEqual(['choir/altos.md'])
            await fireEvent.click(box('guests').querySelector('text')!)
            await expect(opened).toEqual(['choir/altos.md'])
        } finally {
            window.removeEventListener('bismuth-open', hear)
        }
        for (const [label, pointer] of [['choir', true], ['altos', true], ['guests', false]] as const)
            await expect(getComputedStyle(box(label)).cursor === 'pointer').toBe(pointer)
        // the second class leaves a dashed box dashed
        const dash = (label: string) =>
            getComputedStyle(box(label).querySelector('rect, path')!).strokeDasharray
        await expect(dash('altos')).toContain('4')
        await expect(dash('choir')).not.toContain('4')
    },
}

export const Empty: Story = {
    render: () => <TreeView {...storedView([], { type: 'tree' })} />,
}
