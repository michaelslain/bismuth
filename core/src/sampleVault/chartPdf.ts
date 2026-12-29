// core/src/sampleVault/chartPdf.ts
// The sample vault's PDF: a two-page handout on star charts, with highlights in it and pen marks beside it, made
// the way the app itself makes them (pdfHighlights.ts, a `.draw` sidecar), so both can be changed like any other.
import { PDFDocument, StandardFonts, rgb, type PDFFont, type PDFPage } from 'pdf-lib'
import { PAGE_W, serializeDoc, type Highlight, type HighlightRect, type Stroke } from '../drawing/model'
import { applyPdfHighlightEdits } from '../drawing/pdfHighlights'

/** Letter, whose shape the drawing pages have, so one number turns points into their units. */
const W = 612
const H = 792
const UNIT = PAGE_W / W
const LEFT = 96
const RIGHT = W - 96
const INK = rgb(0.13, 0.13, 0.15)
const GREY = rgb(0.42, 0.42, 0.45)
const GREEN = '#69DB7C'
const PEN = '#C92A2A'

type Star = { name: string; ra: number; dec: number; mag: number; label?: 'left' | 'right' }
/** Orion's figure: right ascension in hours, declination in degrees. */
const STARS: Star[] = [
    { name: 'Betelgeuse', ra: 5.919, dec: 7.41, mag: 0.5, label: 'left' },
    { name: 'Bellatrix', ra: 5.418, dec: 6.35, mag: 1.6, label: 'right' },
    { name: 'Meissa', ra: 5.585, dec: 9.93, mag: 3.3, label: 'right' },
    { name: 'Mintaka', ra: 5.533, dec: -0.3, mag: 2.2, label: 'right' },
    { name: 'Alnilam', ra: 5.604, dec: -1.2, mag: 1.7 },
    { name: 'Alnitak', ra: 5.679, dec: -1.94, mag: 1.8, label: 'left' },
    { name: 'Saiph', ra: 5.796, dec: -9.67, mag: 2.1, label: 'left' },
    { name: 'Rigel', ra: 5.242, dec: -8.2, mag: 0.1, label: 'right' },
]
const LINES: [string, string][] = [
    ['Betelgeuse', 'Meissa'], ['Meissa', 'Bellatrix'], ['Betelgeuse', 'Alnitak'], ['Bellatrix', 'Mintaka'],
    ['Mintaka', 'Alnilam'], ['Alnilam', 'Alnitak'], ['Alnitak', 'Saiph'], ['Mintaka', 'Rigel'], ['Saiph', 'Rigel'],
]
const M42 = { ra: 5.588, dec: -5.39 }

const CHART = { x: 156, y: 208, w: 300, h: 330 }
/** Where a place in the sky falls on the chart, in points from the bottom left: north up, east on the left. */
const at = ({ ra, dec }: { ra: number; dec: number }) => ({
    x: CHART.x + ((6.2 - ra) / 1.2) * CHART.w,
    y: CHART.y + ((dec + 12.5) / 25) * CHART.h,
})

type Marked = { page: number; rects: HighlightRect[]; text: string; c: string }

/** Sets `text` as a paragraph and returns the y under it. A run between `==` is noted in `marks`. */
function paragraph(page: PDFPage, n: number, text: string, y: number, font: PDFFont, marks: Marked[], c = 'hl'): number {
    const size = 12
    const leading = 18
    const space = font.widthOfTextAtSize(' ', size)
    let x = LEFT
    let mark: Marked | undefined
    for (const raw of text.split(' ')) {
        const word = raw.replaceAll('==', '')
        const width = font.widthOfTextAtSize(word, size)
        if (x + width > RIGHT) {
            x = LEFT
            y -= leading
        }
        if (raw.startsWith('==')) marks.push((mark = { page: n, rects: [], text: '', c }))
        page.drawText(word, { x, y, size, font, color: INK })
        if (mark) {
            const top = (H - y - 10) * UNIT
            const line = mark.rects.at(-1)
            if (line && line.y === top) line.w = (x + width) * UNIT - line.x
            else mark.rects.push({ x: x * UNIT, y: top, w: width * UNIT, h: 13 * UNIT })
            mark.text += (mark.text ? ' ' : '') + word
        }
        // a full stop after the closing mark is outside it by less than anyone sees
        if (/==[.,]?$/.test(raw)) mark = undefined
        x += width + space
    }
    return y - leading - 8
}

function drawChart(page: PDFPage, font: PDFFont, italic: PDFFont): void {
    const { x, y, w, h } = CHART
    for (const ra of [5.2, 5.4, 5.6, 5.8, 6]) {
        const px = at({ ra, dec: 0 }).x
        page.drawLine({ start: { x: px, y }, end: { x: px, y: y + h }, thickness: 0.4, color: rgb(0.85, 0.85, 0.87) })
    }
    for (const dec of [-10, -5, 0, 5, 10]) {
        const py = at({ ra: 0, dec }).y
        page.drawLine({ start: { x, y: py }, end: { x: x + w, y: py }, thickness: 0.4, color: rgb(0.85, 0.85, 0.87) })
        const label = `${dec > 0 ? '+' : ''}${dec}°`
        page.drawText(label, { x: x - 6 - font.widthOfTextAtSize(label, 8), y: py - 3, size: 8, font, color: GREY })
    }
    page.drawRectangle({ x, y, width: w, height: h, borderColor: GREY, borderWidth: 0.8 })
    const star = (name: string) => at(STARS.find(s => s.name === name)!)
    for (const [from, to] of LINES) page.drawLine({ start: star(from), end: star(to), thickness: 0.7, color: GREY })
    for (const s of STARS) {
        const p = at(s)
        const size = 5.6 - s.mag
        page.drawCircle({ ...p, size: size + 1.6, color: rgb(1, 1, 1) })
        page.drawCircle({ ...p, size, color: INK })
        if (!s.label) continue
        const width = font.widthOfTextAtSize(s.name, 9)
        page.drawText(s.name, { x: s.label === 'right' ? p.x + size + 5 : p.x - size - 5 - width, y: p.y - 3, size: 9, font, color: INK })
    }
    const m = at(M42)
    page.drawRectangle({ x: m.x - 3.5, y: m.y - 3.5, width: 7, height: 7, color: rgb(1, 1, 1), borderColor: INK, borderWidth: 0.9 })
    page.drawText('M42', { x: m.x + 20, y: m.y - 3, size: 9, font: italic, color: INK })
    page.drawText('N', { x: x + w / 2 - 3, y: y + h + 6, size: 9, font, color: GREY })
    page.drawText('E', { x: x - 34, y: y + h / 2 + 12, size: 9, font, color: GREY })
    page.drawText('W', { x: x + w + 8, y: y + h / 2 - 3, size: 9, font, color: GREY })
}

/** A pen stroke through `points`, given in points from the top left of the page. */
const pen = (points: [number, number][]): Stroke => ({ t: 'pen', c: PEN, w: 3, pts: points.flatMap(([x, y]) => [Math.round(x * UNIT), Math.round(y * UNIT), 200]) })

/** A ring round M42, closed a little past where it began, as a hand does, and an arrow down to it from the belt. */
function penMarks(): Stroke[] {
    const m = at(M42)
    const cx = m.x
    const cy = H - m.y
    const ring = Array.from({ length: 30 }, (_, i): [number, number] => {
        const t = (i / 29) * 6.8 - 1.9
        const r = 13 + i * 0.07
        return [cx + r * 1.08 * Math.cos(t), cy + r * Math.sin(t)]
    })
    const belt = at(STARS.find(s => s.name === 'Alnilam')!)
    const tip: [number, number] = [cx - 4, cy - 21]
    const start: [number, number] = [belt.x - 3, H - belt.y + 8]
    return [pen(ring), pen([start, [(start[0] + tip[0]) / 2 - 3, (start[1] + tip[1]) / 2], tip]), pen([[tip[0] - 6, tip[1] - 6], tip, [tip[0] + 6, tip[1] - 5]])]
}

/** The PDF with its highlights inside, and the `.draw` sidecar with the pen marks. `now` dates both. */
export async function chartPdf(now = new Date()): Promise<{ pdf: Uint8Array; ink: string }> {
    const doc = await PDFDocument.create()
    doc.setTitle('Reading a star chart')
    doc.setCreationDate(now)
    doc.setModificationDate(now)
    const [serif, bold, italic, sans] = await Promise.all(
        [StandardFonts.TimesRoman, StandardFonts.TimesRomanBold, StandardFonts.TimesRomanItalic, StandardFonts.Helvetica].map(f => doc.embedFont(f)),
    ) as [PDFFont, PDFFont, PDFFont, PDFFont]
    const marks: Marked[] = []

    const one = doc.addPage([W, H])
    one.drawText('Reading a star chart', { x: LEFT, y: 690, size: 24, font: serif, color: INK })
    one.drawText('A handout for club night', { x: LEFT, y: 668, size: 12, font: italic, color: GREY })
    let y = 630
    y = paragraph(one, 0, 'A star chart is a map of what is over your head, so it is drawn to be held over your head. ==With north at the top, east is on the left.== Turn the chart until it matches the sky, and leave it turned.', y, serif, marks)
    one.drawText('Size means brightness', { x: LEFT, y: y - 8, size: 14, font: bold, color: INK })
    y = paragraph(one, 0, 'Every star is a dot, and a bigger dot is a brighter star. The scale is called magnitude, and it runs backwards: ==a smaller number is a brighter star.== Rigel is close to 0. The faintest stars you can see from a dark field are near 6.', y - 32, serif, marks, GREEN)
    one.drawText('Start from something you know', { x: LEFT, y: y - 8, size: 14, font: bold, color: INK })
    y = paragraph(one, 0, 'Nobody reads a chart from the corner. Find one shape you are sure of, and walk from there. In winter that shape is Orion: three stars in a short, straight row, with two bright ones above and two below.', y - 32, serif, marks)
    paragraph(one, 0, 'Walk in small steps. ==Move by one field of view, match the pattern, then move again.== When the pattern does not match, go back to the last star you were sure of.', y, serif, marks)

    const two = doc.addPage([W, H])
    two.drawText('A first walk', { x: LEFT, y: 690, size: 14, font: bold, color: INK })
    y = paragraph(two, 1, 'Point at the middle star of the belt and go straight down, about the width of two fingers held at arm\'s length. The patch of grey light you meet is M42, the Orion Nebula. You can see it without a telescope.', 666, serif, marks)
    paragraph(two, 1, 'On the chart below, a square marks it. ==Squares are nebulae, dots are stars.==', y, serif, marks)
    drawChart(two, sans, italic)
    two.drawText('Orion, as it stands on a winter evening', { x: CHART.x, y: CHART.y - 20, size: 10, font: italic, color: GREY })

    const pdf = await applyPdfHighlightEdits(
        await doc.save({ useObjectStreams: false }),
        { add: marks.map(({ page, rects, text, c }, i) => ({ page, highlight: { id: `sample-${i}`, c, rects, text } satisfies Highlight })), remove: [] },
        now,
    )
    const ink = serializeDoc({ v: 1, kind: 'drawing', paper: { bg: 'blank' }, pages: [{ strokes: [] }, { strokes: penMarks() }] })
    return { pdf, ink }
}
