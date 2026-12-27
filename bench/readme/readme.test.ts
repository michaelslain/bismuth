import { describe, expect, test } from 'bun:test'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { parseBaseFile } from '../../core/src/bases/parse'
import { MESSIER } from './messier'
import { CLIPS, PICTURES } from './shots'
import { nights, readmeVault } from './vault'
import { animatedWebp, changedRect, copyRect, grow, imageChunks } from './webp'

const DAY = '2027-01-06'
const ROOT = join(import.meta.dir, '../..')

describe('the made-up vault', () => {
    const files = readmeVault(DAY)

    test('is the same every time', () => {
        expect(readmeVault(DAY)).toEqual(files)
    })
    test('holds the whole catalogue, once each', () => {
        expect(MESSIER.map(m => m.id)).toEqual(Array.from({ length: 110 }, (_, i) => `M${i + 1}`))
        expect(MESSIER.every(m => m.magnitude > 1 && m.magnitude < 11)).toBe(true)
    })
    test('every link leads to a file', () => {
        const names = new Set(Object.keys(files).map(p => p.split('/').pop()!.replace(/(\.base\.jsonl|\.md)$/, '')))
        names.add('Grinding a Mirror.pdf')
        const lost = Object.entries(files).flatMap(([p, t]) => [...t.matchAll(/\[\[([^\]]+)\]\]/g)].filter(m => !names.has(m[1]!)).map(m => `${p}: ${m[1]}`))
        expect(lost).toEqual([])
    })
    test('every base reads as the layout it names', () => {
        for (const [path, text] of Object.entries(files).filter(([p]) => p.endsWith('.base.jsonl')))
            expect(`${path} ${parseBaseFile(text, { name: path, path }).config.view.type}`).toBe(`${path} ${JSON.parse(text.split('\n')[0]!).view}`)
    })
    test('the settings name every property, so the editor underlines none', () => {
        const known = new Set(['tags', 'type', 'page-width', ...Object.keys((Bun.YAML.parse(files['.settings']!) as { properties: object }).properties)])
        const used = Object.entries(files).flatMap(([p, t]) => (p.endsWith('.md') && t.startsWith('---\n') && !t.includes('\ntype: base\n') ? Object.keys(Bun.YAML.parse(t.split('---\n')[1]!) as object).map(k => `${p}: ${k}`) : []))
        expect(used.filter(u => !known.has(u.split(': ')[1]!))).toEqual([])
    })
    test('no night is logged after the day the pictures are taken', () => {
        expect(nights(DAY).every(n => n.day < DAY && n.seen.length > 0)).toBe(true)
    })
})

describe('the README', () => {
    const readme = readFileSync(join(ROOT, 'docs/README.md'), 'utf8')
    const shown = [...readme.matchAll(/images\/([\w-]+)\.webp/g)].map(m => m[1]!)

    test('shows only pictures and clips this tool makes, and all of them', () => {
        expect([...new Set(shown)].sort()).toEqual([...PICTURES, ...CLIPS].map(s => s.name).sort())
    })
    test('every one of them is there', () => {
        expect(shown.filter(n => !existsSync(join(ROOT, '.github/images', `${n}.webp`)))).toEqual([])
    })
})

describe('the animated WebP', () => {
    const blank = () => new Uint8ClampedArray(10 * 8 * 4).fill(20)
    const at = (px: Uint8ClampedArray, x: number, y: number, v: number) => px.fill(v, (y * 10 + x) * 4, (y * 10 + x) * 4 + 3)

    test('finds the rectangle that changed, from an even corner', () => {
        const next = blank()
        at(next, 3, 5, 200)
        at(next, 7, 6, 200)
        expect(changedRect(blank(), next, 10, 8)).toEqual({ x: 2, y: 4, w: 6, h: 3 })
    })
    test('covers a last row reaching further left than the first', () => {
        const next = blank()
        at(next, 8, 1, 200)
        at(next, 0, 7, 200)
        expect(changedRect(blank(), next, 10, 8)).toEqual({ x: 0, y: 0, w: 9, h: 8 })
    })
    test('a margin stops at the edges', () => {
        expect(grow({ x: 2, y: 4, w: 6, h: 3 }, 4, 10, 8)).toEqual({ x: 0, y: 0, w: 10, h: 8 })
        expect(grow({ x: 40, y: 40, w: 10, h: 10 }, 16, 300, 200)).toEqual({ x: 24, y: 24, w: 42, h: 42 })
    })
    test('leaves capture noise out', () => {
        const next = blank()
        at(next, 3, 5, 24)
        expect(changedRect(blank(), next, 10, 8)).toBeNull()
    })
    test('a fade too slow for one frame is still drawn while something else moves', () => {
        const shown = blank()
        for (let f = 1; f <= 20; f++) {
            const next = blank()
            at(next, 1, 1, 20 + f * 5)
            at(next, 8, 6, f % 2 ? 200 : 20)
            const r = changedRect(shown, next, 10, 8)
            if (r) copyRect(next, shown, 10, r)
        }
        expect(Math.abs(shown[(1 * 10 + 1) * 4]! - 120)).toBeLessThanOrEqual(6)
    })
    test('writes a container whose sizes add up', () => {
        const pixels = [86, 80, 56, 32, 3, 0, 0, 0, 1, 2, 3, 0] // a VP8 chunk of three bytes, padded
        const still = new Uint8Array([...'RIFF'].map(c => c.charCodeAt(0)).concat([16, 0, 0, 0], [...'WEBP'].map(c => c.charCodeAt(0)), pixels))
        expect(imageChunks(still).map(c => [...c])).toEqual([pixels])
        const out = animatedWebp(300, 200, [{ x: 0, y: 0, w: 300, h: 200, ms: 50, webp: still }, { x: 4, y: 6, w: 9, h: 9, ms: 70, webp: still }])
        const view = new DataView(out.buffer)
        expect(view.getUint32(4, true)).toBe(out.length - 8)
        const ids: string[] = []
        for (let p = 12; p < out.length; p += 8 + view.getUint32(p + 4, true) + (view.getUint32(p + 4, true) & 1)) ids.push(String.fromCharCode(...out.subarray(p, p + 4)))
        expect(ids).toEqual(['VP8X', 'ANIM', 'ANMF', 'ANMF'])
        expect([out[24], out[25]]).toEqual([299 & 255, 299 >> 8])
    })
    test('refuses a file with no pixels', () => {
        expect(() => imageChunks(new Uint8Array(12))).toThrow('no pixels')
    })
})
