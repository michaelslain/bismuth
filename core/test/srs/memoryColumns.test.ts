import { test, expect } from 'bun:test'
import { memoryColumns } from '../../src/srs/memoryColumns'

test('memory columns are named after the due column', () => {
    expect(memoryColumns('due')).toEqual({
        stability: 'dueStability',
        difficulty: 'dueDifficulty',
        reviews: 'dueReviews',
    })
    expect(memoryColumns('dueBack').stability).toBe('dueBackStability')
})
