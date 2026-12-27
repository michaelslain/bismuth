// A calendar base exported in every span, events and tasks, through the real pipeline (`renderExport`
// with the app's resolved theme and typer), as the saved html, the png and the pdf the browser build
// makes. Judge it beside the live calendar: Bases/CalendarView and Calendar/WeekView.
import type { Meta, StoryObj } from 'storybook-solidjs-vite'
import { expect, waitFor } from 'storybook/test'
import { createResource, Show } from 'solid-js'
import { addDaysISO, todayISO } from '../../../core/src/dates'
import PdfPages from '../preview/PdfPages'
import { renderExport } from './exporters'
import { defaultExportOptions } from './options'
import { readThemePalette } from './resolvePalette'
import { htmlToPng, htmlToPdf } from './htmlToPdf'
import { drawingToPng } from './drawingRaster'
import { typeExportTables } from '../ui/table/exportTables'
import type { CalSpan, ExportDeps, ExportFormat, ExportTheme } from './types'

type Args = { span: CalSpan; of: 'events' | 'tasks'; theme: ExportTheme; format: ExportFormat; width: number }

const jsonl = (...lines: object[]) => lines.map(l => JSON.stringify(l)).join('\n')

const today = todayISO()
const day = (n: number) => addDaysISO(today, n)
const EVENTS = jsonl(
    {
        type: 'base',
        view: 'calendar',
        categories: [
            { name: 'Work', color: 'blue' },
            { name: 'Home', color: 'green' },
            { name: 'Focus', color: 'violet' },
        ],
    },
    { title: 'Standup', date: day(0), startTime: '09:00', endTime: '09:30', category: 'Work' },
    { title: 'Design review of the new export', date: day(0), startTime: '10:00', endTime: '12:00', location: 'Room 4, second floor', category: 'Work' },
    { title: 'Call the dentist', date: day(0), startTime: '11:00', endTime: '11:45', category: 'Home' },
    { title: 'Reading', date: day(0), startTime: '16:00', endTime: '17:00' },
    { title: 'Trip', date: day(1), category: 'Home' },
    { title: 'Offsite', date: day(1), categories: ['Work', 'Focus'] },
    { title: 'Deep work', date: day(1), startTime: '13:00', endTime: '15:30', categories: ['Work', 'Focus'] },
    { title: 'Quarterly plan', date: day(-2), startTime: '14:00', endTime: '15:00', category: 'Focus' },
)
const TASKS = jsonl(
    { type: 'base', view: 'calendar', mode: 'tasks', dateField: 'due' },
    { description: 'pay **rent** #money', due: day(0), status: 'todo', category: 'home' },
    { description: 'call the bank', due: day(0), status: 'done', category: 'home' },
    { description: 'renew the passport at [[City hall]]', due: day(-3), status: 'todo' },
    { description: 'write the plan', due: day(1), status: 'doing', category: 'work' },
    { description: 'order the cake', due: day(1), status: 'todo' },
)

const depsFor = (of: Args['of']) =>
    ({
        read: async () => (of === 'tasks' ? TASKS : EVENTS),
        resolveRows: async () => [],
        htmlToPng,
        htmlToPdf,
        drawingToPng,
        katexCss: async () => '',
        docFontCss: async (stack: string, html: string) =>
            (await import('./docFontCss')).docFontInlineCss(stack, html),
        typeTables: (html, palette) =>
            typeExportTables(
                html,
                palette.scheme === 'light'
                    ? `color-mix(in srgb, ${palette.muted} 70%, ${palette.border})`
                    : undefined,
            ),
    }) as ExportDeps

const exported = (a: Args) =>
    renderExport('plans/week.base.jsonl', a.format, depsFor(a.of), a.theme, {
        ...defaultExportOptions(),
        mode: 'visual',
        calSpan: a.span,
        calStart: today,
        palette: readThemePalette(a.theme),
    })

function Sheet(props: Args) {
    const [out] = createResource(() => ({ ...props }), exported)
    return (
        <Show when={out()}>
            {r => (
                <Show
                    when={props.format !== 'html'}
                    fallback={
                        <iframe
                            srcdoc={new TextDecoder().decode(r().bytes)}
                            data-testid="html"
                            title="exported calendar"
                            style={{ width: `${props.width}px`, height: '900px', border: '0' }}
                        />
                    }
                >
                    <Show
                        when={props.format === 'pdf'}
                        fallback={<img src={r().previewImg} data-testid="png" alt="exported calendar" style={{ width: `${props.width}px` }} />}
                    >
                        <div data-testid="pdf" style={{ width: `${props.width}px`, height: '1200px' }}>
                            <PdfPages load={async () => r().bytes.slice().buffer as ArrayBuffer} zoom={1} />
                        </div>
                    </Show>
                </Show>
            )}
        </Show>
    )
}

const meta = {
    title: 'Export/CalendarExport',
    component: Sheet,
    parameters: { layout: 'fullscreen' },
    args: { span: 'month', of: 'events', theme: 'dark', format: 'html', width: 1100 },
} satisfies Meta<typeof Sheet>

export default meta
type Story = StoryObj<typeof meta>

const sheetDoc = (root: HTMLElement) =>
    root.querySelector<HTMLIFrameElement>('[data-testid="html"]')?.contentDocument

/** The grid is the app's typed one and the text is in the app's faces: every cell's mount holds a
 *  painted overlay, nothing draws a border for a line, and nothing falls out of its cell sideways. */
const looksLikeTheApp: Story['play'] = async ({ canvasElement }) => {
    const doc = await waitFor(
        () => {
            const d = sheetDoc(canvasElement)
            expect(d?.querySelector('.exp-cal [data-edges]')).toBeTruthy()
            return d!
        },
        { timeout: 15000 },
    )
    const css = (el: Element) => doc.defaultView!.getComputedStyle(el)
    const mounts = [...doc.querySelectorAll('[data-cell-edges]')]
    for (const m of mounts) {
        expect(css(m).borderTopWidth).toBe('0px')
        expect(css(m.firstElementChild!).borderImageSource).toContain('data:image/png')
    }
    const appFont = getComputedStyle(document.documentElement).getPropertyValue('--ui-font-stack')
    expect(css(doc.querySelector('.exp-cal')!).fontFamily.replace(/["']/g, '')).toBe(appFont.trim().replace(/["']/g, ''))
    const root = doc.documentElement
    expect(root.scrollWidth).toBeLessThanOrEqual(root.clientWidth)
}

export const Month: Story = { play: looksLikeTheApp }
export const Week: Story = { args: { span: 'week' }, play: looksLikeTheApp }
export const ThreeDays: Story = { args: { span: '3day' }, play: looksLikeTheApp }
export const Day: Story = { args: { span: 'day' }, play: looksLikeTheApp }
export const TasksMonth: Story = { args: { of: 'tasks' }, play: looksLikeTheApp }
export const TasksWeek: Story = { args: { of: 'tasks', span: 'week' }, play: looksLikeTheApp }
export const TasksThreeDays: Story = { args: { of: 'tasks', span: '3day' }, play: looksLikeTheApp }
export const TasksDay: Story = { args: { of: 'tasks', span: 'day' }, play: looksLikeTheApp }

/** Paper: the light theme's own inks, whatever theme the app is in. */
export const PaperWeek: Story = { args: { span: 'week', theme: 'light' }, play: looksLikeTheApp }
export const PaperTasksMonth: Story = { args: { of: 'tasks', theme: 'light' }, play: looksLikeTheApp }

/** Share of a picture's pixel rows holding ink, in the emptiest of four strips across the week. The
 *  events fill a few neighbouring days, so only the grid's own `|` glyphs ink every strip. */
const inkedRows = (pic: HTMLImageElement | HTMLCanvasElement): number => {
    const width = 'naturalWidth' in pic ? pic.naturalWidth : pic.width
    const height = 'naturalHeight' in pic ? pic.naturalHeight : pic.height
    if (!width || !height) return 0
    const canvas = Object.assign(document.createElement('canvas'), { width, height })
    const ctx = canvas.getContext('2d')!
    ctx.drawImage(pic, 0, 0)
    const w = Math.floor(width * 0.17)
    const strips = [0.17, 0.34, 0.51, 0.68].map(x => {
        const { data } = ctx.getImageData(Math.floor(width * x), 0, w, height)
        let inked = 0
        for (let y = 0; y < height; y++) {
            const row = data.subarray(y * w * 4, (y + 1) * w * 4)
            if (row.some((v, i) => i % 4 === 0 && Math.abs(v - data[0]!) > 24)) inked++
        }
        return inked / height
    })
    return Math.min(...strips)
}

const drawn =
    (id: string): Story['play'] =>
    async ({ canvasElement }) => {
        // the picture itself: a png's <img>, or the pages' canvases of a pdf
        await waitFor(
            () => {
                const root = canvasElement.querySelector(`[data-testid="${id}"]`)
                const pic = root?.matches('img') ? root : root?.querySelector('canvas, img')
                expect(pic).toBeTruthy()
                expect(inkedRows(pic as HTMLImageElement | HTMLCanvasElement)).toBeGreaterThan(0.15)
            },
            { timeout: 30000, interval: 250 },
        )
    }

/** The rasterized formats draw the same grid: html2canvas paints no `border-image`, so each overlay is
 *  baked into a picture first. */
export const PngMonth: Story = { args: { format: 'png' }, play: drawn('png') }
export const PngWeek: Story = { args: { format: 'png', span: 'week' }, play: drawn('png') }
export const PdfWeek: Story = { args: { format: 'pdf', span: 'week' }, play: drawn('pdf') }
