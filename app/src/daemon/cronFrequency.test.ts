import { test, expect } from 'bun:test'
import cronFrequency from './cronFrequency'

test.each([
    ['*/5 * * * *', 'every 5m'],
    ['* * * * *', 'every min'],
    ['0 */3 * * *', 'every 3h'],
    ['0 * * * *', 'hourly'],
    ['0 9 * * *', 'daily at 09:00'],
    ['30 20 * * *', 'daily at 20:30'],
    ['0 18 * * 0', 'sundays at 18:00'],
    ['0 18 * * 7', 'weekly'],
    ['0 17 * * 1-5', 'weekdays at 17:00'],
    ['0 10 * * 6,0', 'weekends at 10:00'],
    ['0 9 * * 1,3,5', 'mon, wed, fri at 09:00'],
    ['0 9 * * MON', 'weekly'],
    ['*/15 9 * * 1', 'weekly'],
    ['*/15 * * * 1-5', 'weekly'],
    ['0 * 1 * *', 'monthly'],
    ['0 9 1 1 *', '0 9 1 1 *'],
    ['0 18 * 12 *', '0 18 * 12 *'],
    ['0 18 1 * *', 'the 1st at 18:00'],
    ['0 8 22 * *', 'the 22nd at 08:00'],
    ['0 8 12 * *', 'the 12th at 08:00'],
    ['0 9 1,15 * *', 'monthly'],
    ['0 6 */2 * *', 'every 2d at 06:00'],
    ['', ''],
])('%s → %s', (expr, want) => {
    expect(cronFrequency(expr)).toBe(want)
})
