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
const CYRILLIC = '<p>Группа чтения начинается четвёртого числа, комната забронирована до девяти.</p>'
const noteHtml = (body = BODY) =>
    wrapHtmlDocument(
        body,
        'png fonts',
        undefined,
        `<style>${docFontInlineCss(PROSE)} body, h1, p { font-family: ${PROSE} !important }</style>`,
    )

/** The first png of a note in a face the window has not loaded: the same letters and word gaps as
 *  every later one. */
export const FirstUse: Story = {
    render: () => {
        const [png] = createResource(async () => (await htmlToPng(noteHtml())).dataUrl)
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
        await expect((await htmlToPng(noteHtml())).dataUrl === first).toBe(true)
    },
}

/** Letters the document embeds no file for are laid out in a fallback, so the canvas must draw them in
 *  it too: the window's own file for them stays unloaded, and no word runs into the next. */
export const OtherScript: Story = {
    render: () => {
        const [png] = createResource(async () => (await htmlToPng(noteHtml(CYRILLIC))).dataUrl)
        return (
            <Show when={png()}>
                <img src={png()} data-testid="png" alt="png export" style={{ width: '816px' }} />
            </Show>
        )
    },
    play: async ({ canvasElement }) => {
        await waitFor(
            () => expect(canvasElement.querySelector<HTMLImageElement>('[data-testid="png"]')?.naturalWidth).toBeGreaterThan(0),
            { timeout: 15000 },
        )
        const cyrillic = [...document.fonts].filter(
            f => f.family.includes('IBM Plex Serif') && f.unicodeRange.toUpperCase().includes('U+4') && f.status === 'loaded',
        )
        await expect(cyrillic.map(f => f.unicodeRange)).toEqual([])
    },
}
