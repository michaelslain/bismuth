// A png export in a face the window has not shown: this note is set in IBM Plex Serif, which nothing
// else on the page uses, so the first raster is the one that has to load it (windowFonts.ts).
import type { Meta, StoryObj } from 'storybook-solidjs-vite'
import { expect, waitFor } from 'storybook/test'
import { createResource, Show } from 'solid-js'
import { docFontInlineCss } from './docFontCss'
import { wrapHtmlDocument } from './htmlTemplate'
import { htmlToPng } from './htmlToPdf'
import { usedFonts } from './windowFonts'

const meta = {
    title: 'Export/PngFonts',
    parameters: { layout: 'fullscreen' },
} satisfies Meta

export default meta
type Story = StoryObj<typeof meta>

const PROSE = "'IBM Plex Serif', serif"
const BODY = `<h1>Reading group</h1>
<p>The reading group starts on the 4th. Six people so far, and the room is <strong>booked until nine</strong>.</p>
<p>Omar brings the map; <em>Jane picks the first chapter</em> and prints a copy for everyone.</p>`
const SCRIPTS = `<h1>Группа чтения</h1>
<p>Группа чтения начинается четвёртого числа, <strong>комната забронирована</strong> до девяти.</p>
<p>Zażółć gęślą jaźń: grupa spotyka się <em>w każdą środę</em> o dziewiątej wieczorem.</p>
<p>Nhóm đọc sách bắt đầu vào ngày mùng bốn, phòng được giữ <strong>đến chín giờ tối</strong>.</p>`
const noteHtml = async (body = BODY) =>
    wrapHtmlDocument(
        body,
        'png fonts',
        undefined,
        `<style>${await docFontInlineCss(PROSE, body)} body, h1, p { font-family: ${PROSE} !important }</style>`,
    )

/** The first png of a note in a face the window has not loaded: the same letters and word gaps as
 *  every later one. */
export const FirstUse: Story = {
    render: () => {
        const [png] = createResource(async () => (await htmlToPng(await noteHtml())).dataUrl)
        return (
            <Show when={png()}>
                <img src={png()} data-testid="png" alt="png export" style={{ width: '816px' }} />
            </Show>
        )
    },
    play: async ({ canvasElement }) => {
        const first = await waitFor(
            () => {
                const el = canvasElement.querySelector<HTMLImageElement>('[data-testid="png"]')
                expect(el?.naturalWidth).toBeGreaterThan(0)
                return el!.src
            },
            { timeout: 15000 },
        )
        const plex = usedFonts(document.fonts).filter(f => f.includes('IBM Plex Serif'))
        await expect(plex.length).toBeGreaterThan(0)
        await Promise.all(plex.map(f => document.fonts.load(f)))
        // compared as a boolean: a failure must not print two images
        await expect((await htmlToPng(await noteHtml())).dataUrl === first).toBe(true)
    },
}

/** Cyrillic, Polish and Vietnamese in the note's own face: the document embeds the file of each script
 *  it holds, and the canvas draws with the same ones, so no word runs into the next. The page is on the
 *  left, its png on the right. */
export const OtherScripts: Story = {
    render: () => {
        const [out] = createResource(async () => {
            const html = await noteHtml(SCRIPTS)
            return { html, png: (await htmlToPng(html)).dataUrl }
        })
        return (
            <Show when={out()}>
                <div style={{ display: 'grid', 'grid-template-columns': '816px 816px' }}>
                    <iframe srcdoc={out()!.html} title="page" style={{ width: '816px', height: '420px', border: '0' }} />
                    <img src={out()!.png} data-testid="png" alt="png export" style={{ width: '816px' }} />
                </div>
            </Show>
        )
    },
    play: async ({ canvasElement }) => {
        const png = await waitFor(
            () => {
                const el = canvasElement.querySelector<HTMLImageElement>('[data-testid="png"]')
                expect(el?.naturalWidth).toBeGreaterThan(0)
                return el!.src
            },
            { timeout: 15000 },
        )
        // U+0411 is Cyrillic, U+0119 Polish, U+1EA1 Vietnamese
        const page = canvasElement.querySelector('iframe')!
        const loaded = (doc: Document) =>
            [...doc.fonts]
                .filter(f => f.family.includes('IBM Plex Serif') && f.status === 'loaded')
                .map(f => f.unicodeRange.toUpperCase())
                .join()
        for (const range of ['U+400-45F', 'U+100-2BA', 'U+1EA0-1EF9']) {
            await waitFor(() => expect(loaded(page.contentDocument!)).toContain(range), { timeout: 5000 })
            await expect(loaded(document)).toContain(range)
        }
        // once the window has every file, the same letters and gaps again
        await expect((await htmlToPng(await noteHtml(SCRIPTS))).dataUrl === png).toBe(true)
    },
}
