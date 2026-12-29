// A board exported through the real pipeline with the app's resolved theme, as the saved html. Judge
// it beside the live board: Bases/KanbanView.
import type { Meta, StoryObj } from 'storybook-solidjs-vite'
import { expect, waitFor } from 'storybook/test'
import { createResource, Show } from 'solid-js'
import { contrastRatio, parseColor } from '../terminalAnsi'
import { renderExport } from './exporters'
import { defaultExportOptions } from './options'
import { readThemePalette } from './resolvePalette'
import { MIN_TEXT_CONTRAST } from './paperHues'
import type { ExportDeps, ExportTheme } from './types'

const meta = {
    title: 'Export/BoardExport',
    component: Sheet,
    parameters: { layout: 'fullscreen' },
    args: { theme: 'light' },
} satisfies Meta<typeof Sheet>

export default meta
type Story = StoryObj<typeof meta>

const BOARD = [
    { type: 'base', view: 'kanban', groupBy: 'status', columns: ['Backlog', 'In progress', 'Review', 'Done'] },
    { title: 'Write the outline', status: 'Backlog', due: '2026-09-20' },
    { title: 'Draw the cover', status: 'In progress', due: '2026-09-14' },
    { title: 'Check the figures', status: 'Review' },
    { title: 'Pick the paper', status: 'Done' },
]
    .map(row => JSON.stringify(row))
    .join('\n')

const deps = {
    read: async () => BOARD,
    resolveRows: async () => [],
    katexCss: async () => '',
    docFontCss: async (stack: string, html: string) => (await import('./docFontCss')).docFontInlineCss(stack, html),
} as unknown as ExportDeps

const exported = async (theme: ExportTheme) =>
    new TextDecoder().decode(
        (
            await renderExport('plans/book.base.jsonl', 'html', deps, theme, {
                ...defaultExportOptions(),
                mode: 'visual',
                palette: readThemePalette(theme),
            })
        ).bytes,
    )

function Sheet(props: { theme: ExportTheme }) {
    const [html] = createResource(() => props.theme, exported)
    return (
        <Show when={html()}>
            {doc => (
                <iframe
                    srcdoc={doc()}
                    data-testid="html"
                    title="exported board"
                    style={{ width: '1200px', height: '420px', border: '0' }}
                />
            )}
        </Show>
    )
}

/** Every column heading reads on the page it is printed on, whatever theme the app is in. */
const headingsRead: Story['play'] = async ({ canvasElement }) => {
    const heads = await waitFor(
        () => {
            const doc = canvasElement.querySelector<HTMLIFrameElement>('[data-testid="html"]')?.contentDocument
            const found = [...(doc?.querySelectorAll<HTMLElement>('.exp-kbhead') ?? [])]
            expect(found.length).toBe(4)
            return found
        },
        { timeout: 15000 },
    )
    const css = (el: Element) => el.ownerDocument.defaultView!.getComputedStyle(el)
    const page = parseColor(css(heads[0]!.ownerDocument.body).backgroundColor)!
    for (const head of heads)
        expect(contrastRatio(parseColor(css(head).color)!, page)).toBeGreaterThanOrEqual(MIN_TEXT_CONTRAST)
}

export const Paper: Story = { play: headingsRead }
export const Dark: Story = { args: { theme: 'dark' }, play: headingsRead }
