// Pins the property the daemon's cron workers rely on: given the bare PATH a Finder-launched GUI app
// bakes into the daemon's launchd plist, the PATH the daemon hands its workers still contains the
// CLI's install dirs (/usr/local/bin, /opt/homebrew/bin, ~/.bismuth/bin) so `bismuth checkpoint …`
// resolves instead of failing "command not found".
import { test, expect } from 'bun:test'
import { augmentPath } from './childEnv.ts'
import { BISMUTH_BIN_DIR, installBinDirs } from '../../../core/src/claudeWhich.ts'

// The exact bare PATH launchd hands a Finder-launched GUI app.
const BARE_LAUNCHD_PATH = '/usr/bin:/bin:/usr/sbin:/sbin'

test('a bare launchd PATH is augmented with the critical install dirs', () => {
    const out = augmentPath(BARE_LAUNCHD_PATH).split(':')
    expect(out).toContain('/usr/local/bin')
    expect(out).toContain('/opt/homebrew/bin')
    expect(out).toContain(BISMUTH_BIN_DIR)
})

test('parent PATH entries are preserved and kept first (only ADD, never shadow)', () => {
    const out = augmentPath(BARE_LAUNCHD_PATH).split(':')
    expect(out.slice(0, 4)).toEqual(['/usr/bin', '/bin', '/usr/sbin', '/sbin'])
    for (const dir of installBinDirs()) {
        expect(out.indexOf(dir)).toBeGreaterThanOrEqual(0)
    }
})

test('the appended dirs are core installBinDirs in order, minus what the parent holds', () => {
    const parent = '/custom/bin'
    const expected = [parent]
    for (const d of installBinDirs()) if (!expected.includes(d)) expected.push(d)
    expect(augmentPath(parent)).toBe(expected.join(':'))
})

test('an install dir already on PATH is not duplicated', () => {
    const parent = '/usr/local/bin:/usr/bin:/bin'
    const out = augmentPath(parent).split(':')
    expect(out.filter(p => p === '/usr/local/bin')).toHaveLength(1)
    expect(out[0]).toBe('/usr/local/bin')
})

test('an empty parent PATH starts from the POSIX dirs and still holds the install dirs', () => {
    const out = augmentPath('').split(':')
    expect(out.slice(0, 4)).toEqual(['/usr/bin', '/bin', '/usr/sbin', '/sbin'])
    expect(out).toContain('/usr/local/bin')
    expect(out).toContain('/opt/homebrew/bin')
    expect(out).toContain(BISMUTH_BIN_DIR)
})
