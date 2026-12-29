import { expect, test } from 'bun:test'
import { crystalHues } from './crystalColoring'

test('the crystal is violet outside at rest and gold outside at work', () => {
    expect(crystalHues(false, 4)).toEqual(['violet', 'blue', 'green', 'gold'])
    expect(crystalHues(true, 4)).toEqual(['gold', 'green', 'blue', 'violet'])
    expect(crystalHues(false, 3)).toEqual(['violet', 'blue', 'gold'])
    expect(crystalHues(true, 3)).toEqual(['gold', 'blue', 'violet'])
})
