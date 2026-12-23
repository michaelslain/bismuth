import { expect, test } from 'bun:test'
import { reducedMotion } from './reducedMotion'

test('false where there is no window', () => {
    expect(reducedMotion()).toBe(false)
})
