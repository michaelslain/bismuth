// bench/readme/shots.ts — the README's pictures and clips, one entry each.
//
// A picture's `scene` leaves the window as it should be shot. A clip's `setup` does the same for its first
// frame, and its `scene` is what is filmed.
import type { Hand, Point } from './film'
import type { Stage } from './stage'

type Set = { hand: Hand; ui: Stage['ui'] }
type Window = { width: number; height: number; scale: number; theme?: string; settings?: string }
export type Picture = Window & { name: string; scene: (s: Set) => Promise<void> }
export type Clip = Window & { name: string; setup: (s: Set) => Promise<void>; scene: (s: Set) => Promise<void> }

const PICTURE = { width: 1280, height: 800, scale: 2 }
/** Small enough that the words in it are readable at the width a README is shown. */
const CLIP = { width: 1000, height: 625, scale: 1.5 }
const NARROW_COLUMNS = 'ui:\n  kanbanColumnMinWidth: 200\n  kanbanColumnMaxWidth: 220\n'
const NO_GRAPH = 'layout:\n  statusBar: false\n  sidebar: [toolbar, files]\n'

const openFile = async ({ hand, ui }: Set, content: string, ms = 900) => {
    await ui('open-tab', { content })
    await hand.wait(ms)
}
const split = async ({ hand, ui }: Set, content: string, side: string, size: number, leafId?: string) => {
    const r = await ui('split-pane', { content, side, size, ...(leafId ? { leafId } : {}) })
    await hand.wait(900)
    return r.leafId as string
}
const scroll = ({ ui }: Set, by: number, leafId?: string) => ui('scroll-pane', { op: { by }, ...(leafId ? { leafId } : {}) })

/** Mark a passage in the open PDF, from the start of one line to the end of another. */
const highlight = async (hand: Hand, from: string, to: string) => {
    await hand.click('[aria-label*="ighlight"]')
    await hand.drag(await hand.edge(from, 'left'), await hand.edge(to, 'right'))
}
const SPHERE = 'has=That shape is a sphere'
const DEPTH = ['has=which for a 200 mm mirror', 'has=two thousandths of a'] as const

export const PICTURES: Picture[] = [
    {
        name: 'home', ...PICTURE, width: 1440, height: 900,
        scene: async s => {
            await openFile(s, 'Home.md', 3000)
            await scroll(s, 165)
            await s.hand.wait(1500)
        },
    },
    {
        name: 'graph', ...PICTURE, theme: 'cathode', settings: 'graph:\n  gradient: true\n  spin: false\n',
        scene: async s => {
            await s.hand.wait(2000)
            await s.hand.click('text=clusters')
            await s.hand.wait(3000)
        },
    },
    {
        name: 'study', ...PICTURE, theme: 'paper',
        scene: async s => {
            await openFile(s, 'optics/Parabolic mirror.md')
            const pdf = await split(s, 'library/Grinding a Mirror.pdf', 'right', 0.5)
            await s.hand.wait(3000)
            await scroll(s, 175, pdf)
            await s.hand.wait(800)
            await highlight(s.hand, SPHERE, SPHERE)
            await highlight(s.hand, ...DEPTH)
            await s.hand.wait(800)
        },
    },
    {
        name: 'calendar', ...PICTURE, theme: 'riso',
        scene: async s => {
            await openFile(s, 'Calendar.base.jsonl', 2000)
            await s.hand.click('text=month')
            await s.hand.wait(1000)
        },
    },
    {
        name: 'board', ...PICTURE, settings: NARROW_COLUMNS,
        scene: async s => {
            await openFile(s, 'Mirror build.base.jsonl')
            await split(s, 'Nights table.base.jsonl', 'down', 0.4)
            await split(s, 'Star cards.md', 'right', 0.42)
            await s.hand.wait(1200)
        },
    },
    {
        name: 'library', ...PICTURE, theme: 'paper',
        scene: s => openFile(s, 'Library.base.jsonl', 2000),
    },
]

const beside = (p: Point, dx: number, dy = 0): Point => ({ x: p.x + dx, y: p.y + dy })

export const CLIPS: Clip[] = [
    {
        name: 'write', ...CLIP, settings: NO_GRAPH,
        setup: async s => {
            await openFile(s, 'optics/Resolving power.md', 1500)
        },
        scene: async ({ hand }) => {
            await hand.wait(300)
            await hand.click('has=sets the limit first', { dx: 60 })
            await hand.key('Meta+ArrowDown')
            await hand.key('End')
            await hand.type('\n\nA wider mirror splits closer pairs: for the [[200')
            await hand.wait(700)
            await hand.key('Enter')
            await hand.wait(400)
            await hand.type(', so\n\n$$\\theta = \\frac{138}{200} = 0.69$$\n\n')
            await hand.wait(1200)
            await hand.click('text=200 mm mirror')
            await hand.wait(1500)
        },
    },
    {
        name: 'explore', ...CLIP, settings: NO_GRAPH,
        setup: async ({ hand }) => {
            await hand.wait(2000)
            await hand.click('text=clusters')
            await hand.wait(2500)
        },
        scene: async ({ hand }) => {
            await hand.moveTo({ x: 537, y: 508 })
            await hand.wait(900)
            await hand.wheel(-120, 3, 400)
            await hand.wait(700)
            await hand.click('has=find')
            await hand.type('Orion', 100)
            await hand.wait(600)
            await hand.key('Enter')
            await hand.wait(1000)
            await hand.click('text=M42')
            await hand.wait(1300)
        },
    },
    {
        name: 'layout', ...CLIP, settings: NO_GRAPH,
        setup: s => openFile(s, 'optics/Parabolic mirror.md', 1500),
        scene: async ({ hand }) => {
            await hand.wait(300)
            await hand.drag('text=Mirror build', { x: 700, y: 400 }, { x: 935, y: 330 })
            await hand.wait(500)
            await hand.drag('text=Nights', { x: 700, y: 400 }, { x: 780, y: 600 })
            await hand.wait(1200)
        },
    },
    {
        name: 'plan', ...CLIP, settings: NO_GRAPH + NARROW_COLUMNS,
        setup: async s => {
            await openFile(s, 'Mirror build.base.jsonl', 1000)
            await s.ui('run-command', { id: 'toggle-sidebar' })
            await s.hand.wait(1000)
        },
        scene: async ({ hand }) => {
            await hand.wait(300)
            const doing = await hand.locate('text=doing')
            const done = await hand.locate('text=done')
            await hand.drag('text=Fine grind with 500 grit', beside(done, 40, 60))
            await hand.wait(300)
            await hand.drag('text=Pour the pitch lap', beside(doing, 50, 60))
            await hand.wait(1000)
        },
    },
    {
        name: 'read', ...CLIP, theme: 'paper', settings: NO_GRAPH,
        setup: async s => {
            await openFile(s, 'library/Grinding a Mirror.pdf', 4000)
            await scroll(s, 215)
            await s.hand.wait(500)
        },
        scene: async ({ hand }) => {
            await hand.wait(300)
            await highlight(hand, SPHERE, SPHERE)
            await hand.wait(300)
            await hand.wheel(100, 3, 150)
            await hand.wait(300)
            await highlight(hand, ...DEPTH)
            await hand.wait(1000)
        },
    },
    {
        name: 'review', ...CLIP, settings: NO_GRAPH,
        setup: s => openFile(s, 'Star cards.md', 1500),
        scene: async ({ hand }) => {
            await hand.wait(700)
            await hand.click('has=Which constellation holds')
            await hand.wait(1100)
            await hand.key('2')
            await hand.wait(1600)
            await hand.key('Space')
            await hand.wait(1100)
            await hand.key('3')
            await hand.wait(900)
        },
    },
]
