// bench/readme/run.ts — takes every picture and clip in the README again, from the real app.
//
//   bun bench/readme/run.ts                     # all of them, into .github/images
//   bun bench/readme/run.ts --only graph,board  # just these
//   bun bench/readme/run.ts --out /tmp/look     # somewhere else, to look first
//   bun bench/readme/run.ts --slow 8            # film slower, for a machine that says it fell behind
//   bun bench/readme/run.ts --concurrency 1     # one app at a time; by default as many as fit
import { createRequire } from 'node:module'
import { cpus, freemem, loadavg } from 'node:os'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { stopAll } from '../appHarness'
import { arg, argAll, refuseBadFlags } from '../args'
import { runPool } from '../poolSize'
import type { Frame } from './film'
import { CLIPS, PICTURES, type Clip, type Picture } from './shots'
import { setStage, type Stage } from './stage'
import { animatedWebp, changedRect, copyRect, grow, type AnimFrame } from './webp'

refuseBadFlags(['only', 'out', 'slow', 'concurrency'])
const ROOT = resolve(import.meta.dir, '../..')
const OUT = resolve(arg('out', join(ROOT, '.github/images')))
const ONLY = argAll('only')
const { createCanvas, loadImage } = createRequire(join(ROOT, 'core/package.json'))('@napi-rs/canvas') as typeof import('@napi-rs/canvas')

/** The Wednesday every picture is taken on. */
const DAY = '2027-01-06'
const PICTURE_QUALITY = 88
const CLIP_QUALITY = 82

for (const flag of ['slow', 'concurrency']) {
    const given = arg(flag, '1')
    if (Number(given) >= 1) continue
    console.error(`--${flag} takes a number from 1, not ${given}`)
    process.exit(2)
}
const names = [...PICTURES, ...CLIPS].map(s => s.name)
const unknown = ONLY.filter(n => !names.includes(n))
if (unknown.length) {
    console.error(`no picture or clip called ${unknown.join(', ')}; there are ${names.join(', ')}`)
    process.exit(2)
}
const wanted = <T extends { name: string }>(all: T[]) => all.filter(s => !ONLY.length || ONLY.includes(s.name))

const save = (name: string, data: Uint8Array, note: string) => {
    writeFileSync(join(OUT, `${name}.webp`), data)
    console.log(`${name}.webp  ${Math.round(data.length / 1024)} KB  ${note}`)
}

/** The filmed frames as an animated WebP; a frame that changes nothing only lengthens the one before. */
async function encode(frames: Frame[], [width, height]: [number, number]): Promise<{ data: Uint8Array; ms: number }> {
    const canvas = createCanvas(width, height)
    const ctx = canvas.getContext('2d')
    const out: AnimFrame[] = []
    /** What the clip shows so far. A change too small to draw stays out of it, so a slow fade adds up and is drawn. */
    let shown: Uint8ClampedArray | undefined
    for (const f of frames) {
        ctx.drawImage(await loadImage(f.jpeg), 0, 0, width, height)
        const now = ctx.getImageData(0, 0, width, height).data
        const changed = shown && changedRect(shown, now, width, height)
        const r = shown ? changed && grow(changed, 16, width, height) : { x: 0, y: 0, w: width, h: height }
        if (!r) {
            out.at(-1)!.ms += f.ms
            continue
        }
        const part = createCanvas(r.w, r.h)
        part.getContext('2d').drawImage(canvas, r.x, r.y, r.w, r.h, 0, 0, r.w, r.h)
        out.push({ ...r, ms: f.ms, webp: await part.encode('webp', CLIP_QUALITY) })
        if (shown) copyRect(now, shown, width, r)
        else shown = now
    }
    return { data: animatedWebp(width, height, out), ms: frames.reduce((n, f) => n + f.ms, 0) }
}

mkdirSync(OUT, { recursive: true })

const settingsOf = (s: Picture | Clip) => (yaml: string) => {
    const own = s.settings ?? ''
    const base = own.startsWith('layout:') ? yaml.replace(/^layout:\n( .*\n)+/m, '') : yaml
    return base.replace('theme: ink', `theme: ${s.theme ?? 'ink'}`) + own
}

async function shoot(stage: Stage, s: Picture | Clip) {
    const { page, hand } = await stage.open({ ...s, settings: settingsOf(s) })
    const set = { hand, ui: stage.ui }
    if ('setup' in s) {
        hand.frameSize(...s.size)
        await s.setup(set)
        const { data, ms } = await encode(await hand.roll(() => s.scene(set)), s.size)
        return save(s.name, data, `${(ms / 1000).toFixed(1)} s`)
    }
    await s.scene(set)
    const image = await loadImage(Buffer.from((await page('Page.captureScreenshot', { format: 'png' })).data, 'base64'))
    const canvas = createCanvas(image.width, image.height)
    canvas.getContext('2d').drawImage(image, 0, 0)
    save(s.name, await canvas.encode('webp', PICTURE_QUALITY), `${image.width}x${image.height}`)
}

/** Each lane is a whole app (core, Vite and a browser): about a core and a half, and a gigabyte and a half. */
const lanes = Math.max(1, Math.floor(Math.min((cpus().length - loadavg()[0]!) / 1.5, freemem() / 1.5e9)))
const all = new Map([...wanted(CLIPS), ...wanted(PICTURES)].map(s => [s.name, s]))
let failed = 0
try {
    await runPool<Stage>({
        ids: [...all.keys()],
        size: Math.floor(Number(arg('concurrency', String(lanes)))),
        prepare: () => setStage(DAY),
        close: stage => stage.close(),
        handle: async (stage, name) => {
            try {
                await shoot(stage, all.get(name)!)
            } catch (e) {
                failed++
                console.error(`${name}: ${(e as Error).message}`)
            }
        },
    })
} finally {
    await stopAll()
}
process.exit(failed ? 1 : 0)
