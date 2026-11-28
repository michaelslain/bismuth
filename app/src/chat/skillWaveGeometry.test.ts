import { describe, expect, it } from 'bun:test'
import { skillWaveGeometry } from './skillWaveGeometry'

describe('skillWaveGeometry', () => {
    it('centres on the token in host coordinates and reaches the farthest corner', () => {
        const g = skillWaveGeometry(
            { left: 110, top: 70, width: 20, height: 20 },
            { left: 100, top: 50, width: 400, height: 300 },
        )
        expect(g.x).toBe(20)
        expect(g.y).toBe(30)
        // farthest corner is bottom-right: dx 380, dy 270
        expect(g.radius).toBe(Math.ceil(Math.hypot(380, 270)))
        expect(g.start).toBeCloseTo(10 / g.radius, 10)
    })
    it('starts no bigger than the full wave', () => {
        const g = skillWaveGeometry(
            { left: 0, top: 0, width: 900, height: 10 },
            { left: 0, top: 0, width: 100, height: 100 },
        )
        expect(g.start).toBeLessThanOrEqual(1)
        expect(g.start).toBeGreaterThan(0.9)
    })
    it('picks the far side when the token sits past the middle', () => {
        const g = skillWaveGeometry(
            { left: 390, top: 290, width: 0, height: 0 },
            { left: 0, top: 0, width: 400, height: 300 },
        )
        expect(g.radius).toBe(Math.ceil(Math.hypot(390, 290)))
    })
})
