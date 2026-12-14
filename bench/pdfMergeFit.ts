// bench/pdfMergeFit.ts — fit the two cuts a PDF merge rests on (core/src/pdfMergePlan.ts) on real
// scanned PDFs, then check them on real pairs of versions held out of the fit:
//   SAME_MIN   how far an old page must stand out on a newer one to be the same page scanned again
//   ADDED_MIN  the patch of new ink at which the same page counts as written on
// It also prints UNLIKE, the middle score of two different pages.
//
// For every page of the scan given (each page one JPEG, as a phone scanner writes them) it makes:
//   rescan   the page as a scanner exports it again: cropped 0-4% a side, turned up to 0.8 degrees,
//            greyer or cleaner, smaller, re-encoded as JPEG
//   one line a rescan with one line of another page's writing under the page's last line (pages
//            whose writing runs to the foot have no room and are left out)
// and scores the scan against its rescans. --fit-pair adds a real pair of versions whose pages are known
// (--truth, every `old:new` pair of page numbers from 1; a trailing `~`, written on since, is allowed).
// SAME_MIN is the cut with the fewest pages on the wrong side between pairs of different pages and
// pages with their own rescan or known newer version, and ADDED_MIN the one between the added ink of
// rescans and of one-line pages; ties take the middle of the widest gap.
// --twice names pages of the scan that are one page scanned twice (`a:b`, from 1): their pairs count as
// neither different pages nor rescans.
// Each held-out check plans another real pair with the fitted cuts and compares the plan with its
// --expect, every `old:new` pair it should hold, in any order; --pair/--expect repeat.
// Usage: bun bench/pdfMergeFit.ts <scan.pdf> [--twice "11:12 ..."] --fit-pair <old.pdf> <new.pdf>
//            --truth "1:1 2:2 3:3~ ..." --pair <old.pdf> <new.pdf> --expect "1:3 2:4 ..."
import { createRequire } from 'node:module'
import { join } from 'node:path'
import type * as Canvas from '@napi-rs/canvas'
import type * as PdfLib from 'pdf-lib'
import { mergeEvidence, pageLooks } from '../core/src/pdfMerge'
import { ADDED_MIN, planMerge, SAME_MIN, standOut, UNLIKE } from '../core/src/pdfMergePlan'
import { addedInk, INK_H, INK_W } from '../core/src/pdfPageLikeness'

// both live in core's dependencies, not the repo root's
const fromCore = createRequire(join(import.meta.dir, '../core/package.json'))
const { createCanvas, loadImage } = fromCore('@napi-rs/canvas') as typeof Canvas
const { PDFDocument, PDFName } = fromCore('pdf-lib') as typeof PdfLib
type PDFDict = PdfLib.PDFDict
type PDFRawStream = PdfLib.PDFRawStream

const argv = process.argv.slice(2)
const fitAt = argv.indexOf('--fit-pair')
const truthAt = argv.indexOf('--truth')
const file = argv[0]
if (!file || file.startsWith('--') || !argv.includes('--pair') || !argv.includes('--expect') || fitAt < 0 || truthAt < 0) {
    console.error(
        'usage: bun bench/pdfMergeFit.ts <scan.pdf> [--twice "11:12 ..."] --fit-pair <old.pdf> <new.pdf> --truth "1:1 2:2 3:3~ ..." --pair <old.pdf> <new.pdf> --expect "1:3 2:4 ..."',
    )
    process.exit(2)
}
// every --pair <old> <new> with the --expect that follows it
const heldOut = argv.flatMap((a, k) => {
    if (a !== '--pair') return []
    const e = argv.indexOf('--expect', k)
    if (e < 0) throw new Error('--pair needs an --expect after it')
    return [{ old: argv[k + 1]!, new: argv[k + 2]!, expected: argv[e + 1]! }]
})
const [fitOld, fitNew] = [argv[fitAt + 1]!, argv[fitAt + 2]!]
/** `1:3 2:4~` as 0-based `old:new` keys. */
const pairsOf = (text: string) =>
    new Set(
        text
            .trim()
            .split(/\s+/)
            .filter(Boolean)
            .map(t => {
                const m = /^(\d+):(\d+)~?$/.exec(t)
                if (!m) throw new Error(`${t} is not old:new`)
                return `${+m[1]! - 1}:${+m[2]! - 1}`
            }),
    )
const truth = pairsOf(argv[truthAt + 1]!)

// pages of the scan that are one page scanned twice, 0-based, both ways round
const twiceAt = argv.indexOf('--twice')
const twice = new Set(
    (twiceAt < 0 ? '' : argv[twiceAt + 1]!)
        .trim()
        .split(/\s+/)
        .filter(Boolean)
        .flatMap(t => {
            const m = /^(\d+):(\d+)$/.exec(t)
            if (!m) throw new Error(`--twice: ${t} is not a:b`)
            return [`${+m[1]! - 1}:${+m[2]! - 1}`, `${+m[2]! - 1}:${+m[1]! - 1}`]
        }),
)

/** The cut between `low` (should fall under it) and `high` (should reach it) with the fewest values on
 *  the wrong side; among equal ones, the middle of the widest gap. */
function fewestWrong(low: number[], high: number[]): { cut: number; wrong: number } {
    const values = [...low, ...high].sort((x, y) => x - y)
    let best = { cut: values[0]!, wrong: Infinity }
    let widest = -1
    for (let k = 0; k + 1 < values.length; k++) {
        const cut = (values[k]! + values[k + 1]!) / 2
        const wrong = low.filter(v => v >= cut).length + high.filter(v => v < cut).length
        const gap = values[k + 1]! - values[k]!
        if (wrong < best.wrong || (wrong === best.wrong && gap > widest)) [best, widest] = [{ cut, wrong }, gap]
    }
    return best
}

/** A repeatable number in [0, 1) for page `i`, draw `k`. */
const rand = (i: number, k: number) => {
    const x = Math.sin(i * 12.9898 + k * 78.233) * 43758.5453
    return x - Math.floor(x)
}

const bytes = new Uint8Array(await Bun.file(file).arrayBuffer())
const doc = await PDFDocument.load(bytes)
const sizes = doc.getPages().map(p => p.getSize())
const jpegs = doc.getPages().map((p, i) => {
    const xo = p.node.Resources()?.lookup(PDFName.of('XObject')) as PDFDict | undefined
    const first = xo?.entries()[0]?.[1]
    const s = first ? (doc.context.lookup(first) as PDFRawStream) : undefined
    if (!s || String(s.dict.get(PDFName.of('Filter'))) !== '/DCTDecode') throw new Error(`${file} page ${i + 1} is not one JPEG`)
    return s.contents
})
const imgs = await Promise.all(jpegs.map(j => loadImage(Buffer.from(j))))
const base = await pageLooks(bytes)

/** Where page `i` has room for one more line under its writing (a share of its height), or null when
 *  its writing runs to the foot; and its inkiest band, a line of writing to copy. A row counts as
 *  written when it holds a twentieth of the inkiest row's ink. */
function bands(i: number): { under: number | null; inky: number } {
    const g = base[i]!.ink
    const rows = Array.from({ length: INK_H }, (_, r) => g.slice(r * INK_W, (r + 1) * INK_W).reduce((s, v) => s + v, 0))
    const most = Math.max(...rows)
    let last = 0
    for (let r = 0; r < INK_H; r++) if (rows[r]! >= most / 20) last = r
    let inky = 4
    const band = (r: number) => rows[r - 1]! + rows[r]! + rows[r + 1]!
    for (let r = 4; r < INK_H - 4; r++) if (band(r) > band(inky)) inky = r
    const under = last + 3
    return {
        under: under <= INK_H - 3 ? under / INK_H : null,
        inky: inky / INK_H,
    }
}

/** Every page scanned again; with `line`, one line of another page's writing added first. */
async function rescanned(line: boolean): Promise<Uint8Array> {
    const out = await PDFDocument.create()
    for (let i = 0; i < imgs.length; i++) {
        const img = imgs[i]!
        const scale = 0.6 + 0.4 * rand(i, 1)
        const w = Math.round(img.width * scale)
        const h = Math.round(img.height * scale)
        const c = createCanvas(w, h)
        const ctx = c.getContext('2d') as unknown as CanvasRenderingContext2D
        ctx.fillStyle = '#fff'
        ctx.fillRect(0, 0, w, h)
        // the newer photo frames the page a little differently: cropped and turned
        const [l, t, r, b] = [2, 3, 4, 5].map(k => 0.04 * rand(i, k)) as [number, number, number, number]
        ctx.save()
        ctx.translate(w / 2, h / 2)
        const turn = ((rand(i, 6) - 0.5) * 1.6 * Math.PI) / 180
        ctx.rotate(turn)
        ctx.translate(-w / 2, -h / 2)
        // drawn a little larger, so the turned photo still fills the frame: a scanner app crops to the
        // page and never leaves a wedge of blank canvas in a corner
        const over = Math.cos(turn) + Math.abs(Math.sin(turn)) * Math.max(w / h, h / w)
        ctx.drawImage(
            img as never,
            img.width * l,
            img.height * t,
            img.width * (1 - l - r),
            img.height * (1 - t - b),
            (w * (1 - over)) / 2,
            (h * (1 - over)) / 2,
            w * over,
            h * over,
        )
        ctx.restore()
        const at = bands(i).under
        if (line && at !== null) {
            const k = (i + 7) % imgs.length
            const other = imgs[k]!
            const from = bands(k).inky
            ctx.globalCompositeOperation = 'multiply'
            ctx.drawImage(
                other as never,
                0,
                other.height * (from - 0.02),
                other.width,
                other.height * 0.04,
                0,
                h * (at - 0.02),
                w,
                h * 0.04,
            )
            ctx.globalCompositeOperation = 'source-over'
        }
        // and develops it differently: greyer paper, or cleaned up with more contrast
        const gain = 0.82 + 0.3 * rand(i, 7)
        const lift = 30 * (rand(i, 8) - 0.5)
        const px = ctx.getImageData(0, 0, w, h)
        for (let p = 0; p < px.data.length; p += 4)
            for (let ch = 0; ch < 3; ch++) px.data[p + ch] = Math.max(0, Math.min(255, px.data[p + ch]! * gain + lift))
        ctx.putImageData(px, 0, 0)
        const e = await out.embedJpg(await c.encode('jpeg', Math.round(55 + 35 * rand(i, 9))))
        const { width, height } = sizes[i]!
        out.addPage([width, height]).drawImage(e, { x: 0, y: 0, width, height })
    }
    return out.save()
}

const rescanPdf = await rescanned(false)
const linePdf = await rescanned(true)
if (process.env.FIT_DEBUG) {
    await Bun.write(join(process.env.FIT_DEBUG, 'rescan.pdf'), rescanPdf)
    await Bun.write(join(process.env.FIT_DEBUG, 'line.pdf'), linePdf)
}
const rescans = await pageLooks(rescanPdf)
const lines = await pageLooks(linePdf)
const rescanAdded = rescans.map((g, i) => addedInk(base[i]!.ink, g.ink))
// a page whose writing runs to its foot has no room for a line: it is left out of the one-line class
const roomy = base.flatMap((_, i) => (bands(i).under === null ? [] : [i]))
const lineAdded = roomy.map(i => addedInk(base[i]!.ink, lines[i]!.ink))

const unlike: number[] = [] // how much of each page is found on each different one
type Scored = { at: string; s: number }
const same: Scored[] = []
const different: Scored[] = []
const r2 = (x: number) => x.toFixed(2)
const least = (v: Scored[]) => v.reduce((a, b) => (b.s < a.s ? b : a))
const most = (v: Scored[]) => v.reduce((a, b) => (b.s > a.s ? b : a))
/** Every page of one pair of versions scored, into the two classes. */
async function score(name: string, a: typeof base, b: typeof base, isSame: (i: number, j: number) => boolean | null) {
    const { like } = await mergeEvidence(a, b)
    const out = standOut(like, b.length)
    const mine: [Scored[], Scored[]] = [[], []]
    out.forEach((row, i) =>
        row.forEach((s, j) => {
            const known = isSame(i, j)
            if (known === false) unlike.push(like[i]![j]!)
            if (known !== null) mine[known ? 0 : 1].push({ at: `${name} ${i + 1}:${j + 1}`, s })
        }),
    )
    same.push(...mine[0])
    different.push(...mine[1])
    console.log(`${name}: ${mine[0].length} same pages stand out ${r2(least(mine[0]).s)} (${least(mine[0]).at}) and up; ${mine[1].length} different ones up to ${r2(most(mine[1]).s)} (${most(mine[1]).at})`)
}
const open = async (f: string) => pageLooks(new Uint8Array(await Bun.file(f).arrayBuffer()))

await score('rescan', base, rescans, (i, j) => (i === j ? true : twice.has(`${i}:${j}`) ? null : false))
await score('one line', base, lines, (i, j) => (i === j ? true : twice.has(`${i}:${j}`) ? null : false))
await score('fit pair', await open(fitOld), await open(fitNew), (i, j) => truth.has(`${i}:${j}`))

const sameMin = fewestWrong(
    different.map(p => p.s),
    same.map(p => p.s),
).cut
const wrong = [...same.filter(p => p.s < sameMin), ...different.filter(p => p.s >= sameMin)]
const typical = [...unlike].sort((a, b) => a - b)[unlike.length >> 1]!
const addedMin = fewestWrong(rescanAdded, lineAdded).cut
const rescanWrong = rescanAdded.flatMap((v, i) => (v >= addedMin ? [`p${i + 1}`] : []))
const lineWrong = lineAdded.flatMap((v, k) => (v < addedMin ? [`p${roomy[k]! + 1}`] : []))
console.log(`fit: SAME_MIN ${sameMin.toFixed(3)} (code has ${SAME_MIN}), ADDED_MIN ${addedMin.toFixed(3)} (code has ${ADDED_MIN}), UNLIKE ${typical.toFixed(2)} (code has ${UNLIKE})`)
console.log(`  on the wrong side of SAME_MIN: ${wrong.map(p => `${p.at} ${r2(p.s)}`).join(', ') || 'none'}`)
console.log(`  on the wrong side of ADDED_MIN: rescans read as written on ${rescanWrong.join(' ') || 'none'}; one-line pages read as untouched ${lineWrong.join(' ') || 'none'}`)

let ok = true
for (const h of heldOut) {
    const evidence = await mergeEvidence(await open(h.old), await open(h.new))
    const steps = planMerge(evidence, { sameMin, addedMin })
    const got = new Set(steps.flatMap(s => (s.kind === 'keep' || s.kind === 'update' ? [`${s.page}:${s.from}`] : [])))
    const want = pairsOf(h.expected)
    const name = (k: string) => k.split(':').map(n => +n + 1).join(':')
    const missed = [...want].filter(k => !got.has(k)).map(name)
    const extra = [...got].filter(k => !want.has(k)).map(name)
    ok &&= missed.length + extra.length === 0
    console.log(`held out ${h.old} -> ${h.new}: ${want.size - missed.length} of ${want.size} pages right${missed.length ? `; missed ${missed.join(' ')}` : ''}${extra.length ? `; WRONG ${extra.join(' ')}` : ''}`)
}
process.exit(ok ? 0 : 1)
