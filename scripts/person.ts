// scripts/person.ts
//
// Is a person using this machine, or is it running on its battery? Then the test runs hold back: one
// long run at a time (scripts/testLock.ts). Read live, so runs that waited while the lid was closed
// see the person who opens it.
import { spawnSync } from 'node:child_process'
import { getPriority, platform, setPriority } from 'node:os'

/** No key or pointer for this long and nobody is there: macOS turns the screen off after the same
 *  10 minutes on a charger. */
const AWAY_MS = 10 * 60_000
/** One reading serves the polls of this long. */
const KEEP_MS = 5_000

/** From what `pmset -g batt` and `ioreg -c IOHIDSystem` print. Pure. */
export function personFrom(power: string, input: string): boolean {
    if (power.includes("'Battery Power'")) return true
    const idle = input.match(/"HIDIdleTime"\s*=\s*(\d+)/)?.[1]
    return idle !== undefined && Number(idle) / 1e6 < AWAY_MS
}

let last: { at: number; person: boolean } | undefined

/** False where neither can be read: another system, a CI machine. BISMUTH_TEST_PERSON=0 or 1 answers for it. */
export function personHere(env: Record<string, string | undefined> = process.env): boolean {
    if (env.BISMUTH_TEST_PERSON) return env.BISMUTH_TEST_PERSON === '1'
    if (platform() !== 'darwin') return false
    if (last && Date.now() - last.at < KEEP_MS) return last.person
    const out = (cmd: string, args: string[]) => spawnSync(cmd, args, { encoding: 'utf8' }).stdout ?? ''
    const person = personFrom(
        out('pmset', ['-g', 'batt']),
        out('ioreg', ['-rd1', '-c', 'IOHIDSystem']),
    )
    last = { at: Date.now(), person }
    return person
}

/** Below what the person runs and above a ticket's own probes, which start under `nice -n 19`. */
const GATE_PRIORITY = 10

/** Give way to the person's own programs from here on: what this process starts inherits it. */
export function giveWay(): void {
    if (getPriority() < GATE_PRIORITY) setPriority(GATE_PRIORITY)
}
