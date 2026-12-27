import { describe, expect, it } from 'bun:test'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { buildIcns, buildIco, packChannel } from './iconFiles'
import { MARK_NAMES, buildMark, iconTile } from './logoMarks'

const app = join(import.meta.dir, '..')
const tauri = join(app, 'src-tauri')

describe('logo marks', () => {
    it('exposes the named marks, the default first', () => {
        expect(MARK_NAMES).toEqual([
            'crystal-lit',
            'crystal',
            'node-b',
            'square-funnel',
            'nested-diamonds',
            'pinwheel',
            'node-crystal',
            'lattice',
            'diamond-bloom',
            'node-diamond',
            'octagon-bloom',
            'spin-cross',
            'tri-bloom',
            'radial-graph',
            'node-rings',
        ])
    })

    it('every mark is a self-contained svg string', () => {
        for (const name of MARK_NAMES) {
            const svg = buildMark(name)
            expect(svg.startsWith('<svg'), `${name} starts with <svg`).toBe(
                true,
            )
            expect(svg.trimEnd().endsWith('</svg>'), `${name} closes`).toBe(
                true,
            )
            expect(svg).toContain('viewBox="0 0 100 100"')
            const refs = [...svg.matchAll(/url\(#([a-z0-9-]+)\)/gi)].map(
                m => m[1],
            )
            for (const id of refs) {
                expect(svg, `${name} inlines gradient #${id}`).toContain(
                    `id="${id}"`,
                )
            }
        }
    })

    it("matches the schema's appearance.icon enum", async () => {
        const { SETTINGS_SCHEMA } =
            await import('../../core/src/schema/settingsSchema')
        const appearance = (
            SETTINGS_SCHEMA.appearance.type as {
                fields: Record<string, { type: unknown; default?: unknown }>
            }
        ).fields
        const iconType = appearance.icon.type as {
            kind: string
            values: string[]
        }
        expect(iconType.kind).toBe('enum')
        expect(iconType.values).toEqual([...MARK_NAMES])
        expect(appearance.icon.default).toBe(MARK_NAMES[0])
    })
    it('every mark has its committed favicon and dock icon, and the shell knows it', () => {
        const shell = readFileSync(join(tauri, 'src', 'lib.rs'), 'utf8')
        for (const name of MARK_NAMES) {
            const svg = readFileSync(join(app, 'public', 'logos', `${name}.svg`), 'utf8')
            expect(svg, `${name}.svg is stale: run gen-logos.ts`).toBe(buildMark(name) + '\n')
            expect(existsSync(join(tauri, 'icons', 'marks', `${name}.png`)), `${name}.png`).toBe(true)
            expect(shell).toContain(`"${name}" => include_bytes!("../icons/marks/${name}.png")`)
        }
    })

    it('the page opens with the default mark in its tab', () => {
        expect(readFileSync(join(app, 'index.html'), 'utf8')).toContain(`href="/logos/${MARK_NAMES[0]}.svg"`)
    })
})

describe('app icon', () => {
    const squares = (svg: string) => svg.match(/<path /g)?.length

    it('draws the crystal on whole pixels at every size, with one square fewer where they would close up', () => {
        for (const shape of ['mac', 'flush'] as const)
            for (const px of [16, 24, 30, 32, 44, 48, 50, 64, 71, 89, 107, 128, 142, 150, 256, 284, 310, 512, 1024]) {
                const svg = iconTile('crystal-lit', px, shape)
                const [, at, scale] = svg.match(/translate\((\d+) \1\) scale\((\d+)\)/)!.map(Number)
                const small = px === 16 || px === 44
                expect(squares(svg), `${px} ${shape}`).toBe(small ? 3 : 4)
                const end = at + scale * (small ? 14 : 22)
                expect(at, `${px} ${shape}`).toBeGreaterThan(0)
                expect(end, `${px} ${shape}`).toBeLessThan(px)
            }
    })

    it('packs a colour channel as literals and runs', () => {
        expect([...packChannel(Uint8Array.of(1, 2, 3))]).toEqual([2, 1, 2, 3])
        expect([...packChannel(Uint8Array.of(9, 7, 7, 7, 7, 5, 5))]).toEqual([0, 9, 129, 7, 1, 5, 5])
        expect([...packChannel(new Uint8Array(140))]).toEqual([255, 0, 135, 0])
        const ramp = Uint8Array.from({ length: 129 }, (_, i) => i)
        expect([...packChannel(ramp)]).toEqual([127, ...ramp.slice(0, 128), 0, 128])
    })

    it('an .ico lists each image at the place its bytes are', () => {
        const images = [32, 256].map(size => ({ size, png: Uint8Array.of(size % 251, 8), pixels: new Uint8Array() }))
        const ico = buildIco(images)
        expect([...ico.subarray(0, 6)]).toEqual([0, 0, 1, 0, 2, 0])
        images.forEach(({ size, png }, i) => {
            const at = 6 + i * 16
            expect(ico[at]).toBe(size % 256)
            const [length, offset] = [ico.readUInt32LE(at + 8), ico.readUInt32LE(at + 12)]
            expect([...ico.subarray(offset, offset + length)]).toEqual([...png])
        })
    })

    it('an .icns carries every size macOS asks for, each chunk as long as it says', () => {
        const chunks = (file: Buffer): string[] => {
            expect(file.toString('latin1', 0, 4)).toBe('icns')
            expect(file.readUInt32BE(4)).toBe(file.length)
            const types: string[] = []
            for (let at = 8; at < file.length; at += file.readUInt32BE(at + 4)) types.push(file.toString('latin1', at, at + 4))
            return types.sort()
        }
        const all = ['ic07', 'ic08', 'ic09', 'ic10', 'ic11', 'ic12', 'ic13', 'ic14', 'il32', 'is32', 'l8mk', 's8mk']
        const images = [16, 32, 64, 128, 256, 512, 1024].map(size => ({
            size,
            png: Uint8Array.of(1),
            pixels: new Uint8Array(size <= 32 ? size * size * 4 : 0),
        }))
        expect(chunks(buildIcns(images))).toEqual(all)
        expect(chunks(readFileSync(join(tauri, 'icons', 'icon.icns')))).toEqual(all)
    })
})
