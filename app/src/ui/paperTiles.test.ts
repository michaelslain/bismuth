import { describe, expect, test } from 'bun:test'
import { GRAIN_ALPHA, GRID_CELL, grainAlphas, grainPixels, gridPeriod, gridTile, paperLayer } from './paperTiles'

const DPRS = [1, 1.1, 1.25, 1.5, 1.728, 1.8, 2, 2.2, 3, 4 / 3]

describe('gridTile', () => {
    test('the tile is a whole number of device pixels at every device scale', () => {
        for (const dpr of DPRS) {
            const tile = gridTile(dpr)
            expect(Math.abs(tile.side - tile.css * dpr)).toBeLessThan(0.01)
        }
    })
    test('the fewest cells that do it', () => {
        expect(gridPeriod(1)).toBe(1)
        expect(gridPeriod(2)).toBe(1)
        expect(gridPeriod(1.8)).toBe(5)
        expect(gridPeriod(4 / 3)).toBe(3)
    })
    test('one line on the last device pixel of each cell, so a cell that ends at the edge closes it', () => {
        for (const dpr of DPRS) {
            const tile = gridTile(dpr)
            expect(tile.lines.length).toBe(tile.css / GRID_CELL)
            tile.lines.forEach((at, i) => expect(at + tile.width).toBe(Math.round((i + 1) * GRID_CELL * dpr)))
            expect(tile.lines[tile.lines.length - 1]! + tile.width).toBe(tile.side)
        }
    })
    test('at 1.8 the lines fall where the window-sized canvas of the prototype put them', () => {
        expect(gridTile(1.8)).toEqual({ side: 144, css: 80, width: 1, lines: [28, 57, 85, 114, 143] })
    })
})

describe('grainAlphas', () => {
    test('the same noise every time, inside 0..8', () => {
        const a = grainAlphas(4096)
        expect(grainAlphas(4096)).toEqual(a)
        expect(Math.max(...a)).toBe(GRAIN_ALPHA)
        expect(Math.min(...a)).toBe(0)
        expect(new Set(a).size).toBe(GRAIN_ALPHA + 1)
    })
})

describe('grainPixels', () => {
    const mean = (ink: [number, number, number], ground: [number, number, number]) => {
        const px = grainPixels(ink, ground)
        const total = [0, 0, 0]
        for (let i = 0; i < px.length; i += 4)
            for (const c of [0, 1, 2]) total[c]! += ground[c]! + ((px[i + c]! - ground[c]!) * px[i + 3]!) / 255
        return total.map(t => t / (px.length / 4))
    }
    test('a grained ground averages the plain colour, on a dark board and a light one', () => {
        for (const [ink, ground] of [
            [[228, 236, 214], [25, 69, 57]],
            [[40, 44, 40], [236, 232, 220]],
        ] as [[number, number, number], [number, number, number]][])
            mean(ink, ground).forEach((m, c) => expect(Math.abs(m - ground[c]!)).toBeLessThan(1))
    })
})

describe('paperLayer', () => {
    test('a background layer fixed to the window', () => {
        expect(paperLayer('data:x', 80)).toBe('url(data:x) 0 0 / 80px 80px repeat fixed')
    })
})
