import { expect, test } from 'bun:test'
import { personFrom, personHere } from './person.ts'

const power = (from: string) => `Now drawing from '${from}'\n -InternalBattery-0\t68%; discharging\n`
const idle = (minutes: number) => `    "HIDIdleTime" = ${minutes * 60_000 * 1e6}\n`

test('a person is there while keys or pointer moved in the last 10 minutes, or on battery', () => {
    expect(personFrom(power('AC Power'), idle(1))).toBe(true)
    expect(personFrom(power('AC Power'), idle(11))).toBe(false)
    expect(personFrom(power('Battery Power'), idle(11))).toBe(true)
    expect(personFrom('', '')).toBe(false)
})

test('BISMUTH_TEST_PERSON answers for the machine', () => {
    expect([personHere({ BISMUTH_TEST_PERSON: '1' }), personHere({ BISMUTH_TEST_PERSON: '0' })]).toEqual([true, false])
})
