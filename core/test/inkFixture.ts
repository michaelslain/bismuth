// Ink for tests, and an engine that reads it: a stroke's width in px names the word it stands for, so a
// test sees which picture reached which engine without a real recogniser.
import { loadImage } from '@napi-rs/canvas'
import { insertDrawBlock } from '../src/drawing/drawBlocks'
import { emptyDoc, serializeDoc, type Stroke } from '../src/drawing/model'
import { setTranscribeEngines } from '../src/transcribe'

export const WORDS: Record<number, string> = { 100: 'zebra', 200: 'walrus crossing', 300: 'pelican', 400: '' }

export const inkOf = (width: number, t: Stroke['t'] = 'pen', y = 50): Stroke => ({
    t,
    c: 'fg',
    w: 2,
    pts: [40, y, 255, 40 + width / 2, y + 20, 255, 40 + width, y, 255],
})

/** A `.draw` file, one entry per page. */
export const drawingText = (...pages: Stroke[][]): string =>
    serializeDoc({ ...emptyDoc(), pages: pages.map(strokes => ({ strokes })) })

export const noteText = (body: string, afterLine: number, ...strokes: Stroke[]): string => insertDrawBlock(body, afterLine, strokes)

/** The word drawn in a picture inkRaster.ts made: its width less the padding, at scale 2. */
async function wordIn(png: string): Promise<string> {
    const { width } = await loadImage(png)
    const ink = Object.keys(WORDS).map(Number).find(w => Math.abs(width / 2 - 48 - 4 - w) < 2)
    if (ink === undefined) throw new Error(`no word is ${width} px wide`)
    return WORDS[ink]!
}

/** Swap the engines in, counting what each was asked. */
export function readingEngines(o: { confidence?: number; absent?: () => Error; ai?: string } = {}) {
    const asked = { onDevice: 0, ai: 0 }
    setTranscribeEngines({
        onDevice: async abs => {
            asked.onDevice++
            if (o.absent) throw o.absent()
            return [{ page: 1, text: await wordIn(abs), confidence: o.confidence ?? 0.9 }]
        },
        ai: async () => {
            asked.ai++
            return [{ page: 1, text: o.ai ?? 'read by ai' }]
        },
    })
    return asked
}
