// A note's lists and tasks three ways: in the app's editor, as the HTML export writes them, and as
// the PNG export rasterizes them, all through the real export pipeline (`renderExport` with the
// app's resolved theme), so the export can be judged against the app it has to match.
import type { Meta, StoryObj } from 'storybook-solidjs-vite'
import { expect, waitFor } from 'storybook/test'
import { createResource, Show, type JSX } from 'solid-js'
import { Editor } from '../Editor'
import { setTransport } from '../api'
import { fakeTransport } from '../ui/_fakeTransport'
import { renderExport } from './exporters'
import { htmlToPng, htmlToPdf } from './htmlToPdf'
import { drawingToPng } from './drawingRaster'
import type { ExportDeps, ExportTheme } from './types'

const meta = {
    title: 'Export/ListMarkers',
    parameters: { layout: 'fullscreen' },
} satisfies Meta

export default meta
type Story = StoryObj<typeof meta>

const PATH = 'lists.md'

const LISTS = `# Lists

- first bullet
- second bullet that is long enough to wrap onto a second line in a narrow column
  - nested bullet
    - deeper bullet
- [ ] open task
- [x] done task
- [/] task under way
- [-] cancelled task

1. one
2. two
   1. nested one

* loose item

* another loose item
`

const deps = {
    read: async () => LISTS,
    resolveRows: async () => [],
    htmlToPng,
    htmlToPdf,
    drawingToPng,
    katexCss: async () => (await import('./katexCss')).katexInlineCss(),
    docFontCss: async (stack: string, html: string) =>
        (await import('./docFontCss')).docFontInlineCss(stack, html),
} as unknown as ExportDeps

const COL_W = 560

function Column(props: { label: string; children: JSX.Element }) {
    return (
        <div style={{ flex: 'none', width: `${COL_W}px` }}>
            <div style={{ padding: '6px 12px', color: 'var(--text-muted)' }}>
                {props.label}
            </div>
            {props.children}
        </div>
    )
}

function threeWay(theme: ExportTheme): Story['render'] {
    return () => {
        setTransport(fakeTransport({ files: { [PATH]: LISTS } }))
        const [html] = createResource(async () =>
            new TextDecoder().decode(
                (await renderExport(PATH, 'html', deps, theme)).bytes,
            ),
        )
        const [png] = createResource(async () => {
            const r = await renderExport(PATH, 'png', deps, theme)
            return URL.createObjectURL(
                new Blob([r.bytes as BlobPart], { type: 'image/png' }),
            )
        })
        return (
            <div style={{ display: 'flex', gap: '8px', 'align-items': 'flex-start' }}>
                <Column label="app">
                    <div data-testid="app" style={{ height: '620px' }}>
                        <Editor
                            path={PATH}
                            initialText={LISTS}
                            onSaved={() => {}}
                            noteNames={() => []}
                            memoryNames={() => []}
                            tagNames={() => []}
                        />
                    </div>
                </Column>
                <Column label="html export">
                    <Show when={html()}>
                        <iframe
                            srcdoc={html()}
                            data-testid="html"
                            title="html export"
                            style={{ width: `${COL_W}px`, height: '620px', border: '0' }}
                        />
                    </Show>
                </Column>
                <Column label="png export">
                    <Show when={png()}>
                        <img
                            src={png()}
                            data-testid="png"
                            alt="png export"
                            style={{ width: `${COL_W}px` }}
                        />
                    </Show>
                </Column>
            </div>
        )
    }
}

/** Every marker the HTML export writes is text in the app's register: the editor's bullets and
 *  boxes, the same inks, and no native marker or checkbox left for an engine to draw its own way. */
const play: Story['play'] = async ({ canvasElement }) => {
    const doc = await waitFor(
        () => {
            const d = canvasElement.querySelector<HTMLIFrameElement>('[data-testid="html"]')
                ?.contentDocument
            expect(d?.querySelector('.bismuth-task-box')).toBeTruthy()
            return d!
        },
        { timeout: 15000 },
    )
    const text = (sel: string) =>
        Array.from(doc.querySelectorAll(sel)).map(e => e.textContent)
    expect(text('.bismuth-li-mk')).toEqual(['•', '•', '◦', '•', '1.', '2.', '1.', '•', '•'])
    expect(text('.bismuth-task-box')).toEqual(['[ ]', '[x]', '[/]', '[-]'])
    expect(doc.querySelector('input')).toBeNull()
    for (const li of Array.from(doc.querySelectorAll('li')))
        expect(getComputedStyle(li).listStyleType).toBe('none')
    // The app's own box inks, read off the editor beside it.
    const appBox = (status: string) =>
        canvasElement.querySelector<HTMLElement>(
            `[data-testid="app"] .cm-task-checkbox[data-status="${status}"]`,
        )
    await waitFor(() => expect(appBox('done')).toBeTruthy())
    const exportBox = (status: string) =>
        doc.querySelector<HTMLElement>(`.bismuth-task-box[data-status="${status}"]`)!
    // The glyph is the box's inner element (ui/BracketToggle), which paints the ink.
    for (const status of ['todo', 'done'])
        expect(getComputedStyle(exportBox(status)).color).toBe(
            getComputedStyle(appBox(status)!.firstElementChild!).color,
        )
    await waitFor(() =>
        expect(
            canvasElement.querySelector<HTMLImageElement>('[data-testid="png"]')
                ?.naturalWidth,
        ).toBeGreaterThan(0),
    { timeout: 15000 })
}

/** Dark theme: the app's editor, the HTML export and the PNG export of one note. */
export const Dark: Story = { render: threeWay('dark'), play }

/** Light theme: the same three, on print paper. */
export const Light: Story = { render: threeWay('light') }
