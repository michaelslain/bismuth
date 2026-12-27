// bench/readme/shots.ts — the README's pictures and clips, one entry each.
//
// A picture's `scene` leaves the window as it should be shot. A clip's `setup` does the same for its first
// frame, and its `scene` is what is filmed.
import type { Hand, Point } from './film'
import type { Stage } from './stage'

type Set = { hand: Hand; ui: Stage['ui'] }
type Window = { width: number; height: number; scale: number; theme?: string; settings?: string }
export type Picture = Window & { name: string; scene: (s: Set) => Promise<void> }
/** `size` is the finished clip in pixels. */
export type Clip = Window & { name: string; size: [number, number]; setup: (s: Set) => Promise<void>; scene: (s: Set) => Promise<void> }

const PICTURE = { width: 1280, height: 800, scale: 2 }
/** Small enough that the words in it are readable at the width a README is shown. */
const CLIP = { width: 1000, height: 625, scale: 1.5, size: [1500, 938] as [number, number] }
/** The whole window, for what plays out across it. */
const WHOLE = { width: 1280, height: 800, scale: 1.5, size: [1600, 1000] as [number, number] }
/** A close-up, shown two to a row. */
const CLOSE = { width: 1000, height: 625, scale: 2, size: [960, 720] as [number, number] }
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

/** Points along a curve, close enough together to draw it in one stroke. */
const curve = (at: (t: number) => [number, number], steps = 16): Point[] =>
    Array.from({ length: steps + 1 }, (_, i) => at(i / steps)).map(([x, y]) => ({ x, y }))
const line = (a: Point, b: Point) => curve(t => [a.x + (b.x - a.x) * t, a.y + (b.y - a.y) * t], 8)
/** A loop around a point, drawn a little past where it began, as a hand does. */
const loop = (c: Point, rx: number, ry: number) =>
    curve(t => [c.x + rx * (1 + 0.05 * t) * Math.cos(6.7 * t - 2.4), c.y + ry * (1 + 0.05 * t) * Math.sin(6.7 * t - 2.4)], 28)

export const CLIPS: Clip[] = [
    {
        name: 'write', ...CLIP, scale: 2, settings: NO_GRAPH,
        setup: async s => {
            await openFile(s, 'optics/Resolving power.md', 1500)
            await s.hand.look(640, { x: 612, y: 400 })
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
            await hand.wait(900)
            await hand.look(1000)
            await hand.click('text=200 mm mirror')
            await hand.wait(1500)
        },
    },
    {
        name: 'search', ...WHOLE,
        setup: async ({ hand }) => {
            await hand.wait(2000)
            await hand.click('text=clusters')
            await hand.wait(2500)
        },
        scene: async ({ hand, ui }) => {
            await hand.wait(300)
            await ui('run-command', { id: 'search' })
            await hand.wait(500)
            await hand.type('nebula')
            await hand.wait(1100)
            for (let i = 0; i < 3; i++) {
                await hand.key('ArrowDown')
                await hand.wait(300)
            }
            await hand.key('Enter')
            await hand.wait(1400)
        },
    },
    {
        name: 'layout', ...WHOLE,
        setup: s => openFile(s, 'optics/Parabolic mirror.md', 1500),
        scene: async ({ hand }) => {
            await hand.wait(300)
            await hand.drag('text=Mirror build', { x: 900, y: 500 }, { x: 1200, y: 420 })
            await hand.wait(500)
            await hand.drag('text=Nights', { x: 900, y: 500 }, { x: 1000, y: 770 })
            await hand.wait(1200)
        },
    },
    {
        name: 'themes', ...WHOLE,
        setup: async s => {
            await openFile(s, 'Home.md', 2500)
            await split(s, '.settings', 'right', 0.3)
            await s.hand.wait(1000)
        },
        scene: async ({ hand }) => {
            await hand.wait(300)
            for (const name of ['paper', 'cathode', 'riso']) {
                await hand.click('has=theme:', { dx: 30 })
                await hand.key('End')
                await hand.key('Alt+Shift+ArrowLeft')
                await hand.type(name, 70)
                await hand.wait(1300)
            }
        },
    },
    {
        name: 'explore', ...CLOSE, size: [800, 600], theme: 'cathode', settings: NO_GRAPH + 'graph:\n  spin: false\n',
        setup: async ({ hand }) => {
            await hand.wait(2000)
            await hand.click('text=3d')
            await hand.click('text=clusters')
            await hand.wait(3000)
            await hand.look(620, { x: 612, y: 340 })
        },
        scene: async ({ hand }) => {
            await hand.drag({ x: 780, y: 300 }, { x: 470, y: 340 })
            await hand.drag({ x: 480, y: 420 }, { x: 760, y: 300 })
            await hand.wait(400)
            await hand.wheel(-120, 2, 300)
            await hand.wait(900)
        },
    },
    {
        name: 'ink', ...CLOSE, settings: NO_GRAPH,
        setup: async s => {
            await openFile(s, 'optics/Parabolic mirror.md', 1500)
            await s.hand.click('text=Parabolic mirror')
            await s.hand.key('Meta+Shift+I')
            await s.hand.wait(800)
            await s.hand.click('[aria-label="Size 2"]')
            await s.hand.look(620, { x: 608, y: 400 })
        },
        scene: async ({ hand }) => {
            const f = await hand.locate('.katex-display')
            await hand.stroke(loop(f, 62, 34))
            await hand.stroke(line({ x: f.x + 68, y: f.y - 6 }, { x: f.x + 112, y: f.y - 6 }))
            // a small dish, the light coming in and the point it meets in
            const o = { x: f.x + 215, y: f.y - 6 }
            await hand.stroke(curve(t => [o.x + 40 - 40 * (2 * t - 1) ** 2, o.y - 56 + 112 * t]))
            await hand.click('[aria-label="gold"]')
            for (const dy of [-34, 34]) {
                await hand.stroke(line({ x: o.x - 85, y: o.y + dy }, { x: o.x + 24, y: o.y + dy }))
                await hand.stroke(line({ x: o.x + 24, y: o.y + dy }, { x: o.x - 40, y: o.y }))
            }
            await hand.moveTo({ x: o.x - 60, y: o.y + 120 })
            await hand.wait(900)
        },
    },
    {
        name: 'comment', ...CLOSE, width: 1400, height: 750, theme: 'paper', settings: NO_GRAPH,
        setup: async s => {
            await openFile(s, 'optics/Seeing.md', 1500)
            await s.hand.look(640, { x: 665, y: 200 })
        },
        scene: async ({ hand }) => {
            await hand.wait(200)
            const p = await hand.edge('has=How steady the air is', 'left')
            const y = p.y - 8
            await hand.drag({ x: p.x + 2, y }, { x: p.x + 152, y })
            await hand.rightClick({ x: p.x + 90, y })
            await hand.click('text=Add comment')
            await hand.look(960, { x: 821, y: 200 })
            await hand.wait(300)
            await hand.type('Write down the wind as well', 60)
            await hand.wait(300)
            await hand.key('Enter')
            // away from the words, so they read as prose again
            await hand.click({ x: p.x + 200, y: p.y + 130 })
            await hand.wait(1300)
        },
    },
    {
        name: 'schedule', ...CLOSE, width: 1100, height: 700, settings: NO_GRAPH,
        setup: async s => {
            await openFile(s, 'Calendar.base.jsonl', 2000)
            await s.hand.look(790, { x: 660, y: 330 })
        },
        scene: async ({ hand }) => {
            await hand.wait(300)
            const e = await hand.locate('text=Knife-edge test')
            await hand.drag(e, { x: e.x - 200, y: e.y - 60 })
            await hand.wait(1300)
        },
    },
    {
        name: 'plan', ...CLOSE, settings: NO_GRAPH + NARROW_COLUMNS,
        setup: async s => {
            await openFile(s, 'Mirror build.base.jsonl', 1000)
            await s.ui('run-command', { id: 'toggle-sidebar' })
            await s.hand.wait(1000)
            await s.hand.look(660, { x: 560, y: 300 })
        },
        scene: async ({ hand }) => {
            await hand.wait(300)
            const done = await hand.locate('text=done')
            await hand.drag('text=Fine grind with 500 grit', beside(done, 40, 60))
            await hand.wait(300)
            await hand.drag('text=Make a knife-edge tester', beside(done, 40, 60))
            await hand.wait(1000)
        },
    },
    {
        name: 'tasks', ...CLOSE, width: 800, height: 600, settings: NO_GRAPH,
        setup: async s => {
            await openFile(s, 'To do.base.jsonl', 1500)
            await split(s, 'mirror/200 mm mirror.md', 'right', 0.52)
            await s.ui('run-command', { id: 'toggle-sidebar' })
            await s.hand.wait(1500)
            await s.hand.look(800)
        },
        scene: async ({ hand }) => {
            await hand.wait(300)
            await hand.click('has=Pour the pitch lap')
            await hand.key('End')
            await hand.type('\nBook the coating slot [due 2027-01-09]')
            await hand.wait(1600)
        },
    },
    {
        name: 'read', ...CLOSE, theme: 'paper', settings: NO_GRAPH,
        setup: async s => {
            await openFile(s, 'library/Grinding a Mirror.pdf', 4000)
            await scroll(s, 215)
            await s.hand.wait(500)
            await s.hand.look(640, { x: 612, y: 276 })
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
        name: 'review', ...CLOSE, settings: NO_GRAPH,
        setup: async s => {
            await openFile(s, 'Star cards.md', 1500)
            await s.hand.look(640, { x: 612, y: 390 })
        },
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
    {
        name: 'sheet', ...CLOSE, settings: NO_GRAPH,
        setup: async s => {
            await openFile(s, 'Zones.sheet', 5000)
            await s.hand.look(560, { x: 520, y: 250 })
        },
        scene: async ({ hand }) => {
            await hand.wait(200)
            await hand.click({ x: 708, y: 198 })
            await hand.type('=C2-D2', 90)
            await hand.wait(300)
            await hand.key('Enter')
            await hand.wait(300)
            await hand.click({ x: 708, y: 198 })
            await hand.drag({ x: 751, y: 210 }, { x: 745, y: 300 })
            await hand.wait(1200)
        },
    },
]
