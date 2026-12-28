// Nothing is written or deleted in `.daemon/state` where a link leads it, or a part of it, out of the vault.
import { expect, test } from 'bun:test'
import { existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { join, sep } from 'node:path'
import { beginUserWrite, clearRecordings, noteUserWrite, othersWroteBetween, recordingEnded, recordingStarted, userWritesBetween } from '../src/daemonRuns/userWrites'
import { foldersLedOut } from '../src/daemonFolders'
import { machineDenyPaths } from '../src/visibility'
import { allowAlways, outsideWritesFile } from '../src/outsideWriteStore'
import { tempDir } from './helpers'

function setup() {
    const vault = realpathSync(tempDir('daemon-folders-'))
    const out = realpathSync(tempDir('daemon-out-'))
    mkdirSync(join(vault, '.daemon'))
    mkdirSync(join(out, 'recording'))
    writeFileSync(join(out, 'recording/theirs'), 'theirs')
    writeFileSync(join(out, 'theirs'), 'theirs')
    writeFileSync(join(out, 'user-writes.jsonl'), 'theirs\n')
    const state = join(vault, '.daemon/state')
    return {
        vault,
        out,
        state,
        isUntouched: () => {
            expect(readdirSync(out).sort()).toEqual(['recording', 'theirs', 'user-writes.jsonl'])
            expect(readdirSync(join(out, 'recording'))).toEqual(['theirs'])
            expect(readFileSync(join(out, 'user-writes.jsonl'), 'utf8')).toBe('theirs\n')
        },
    }
}

test('no marker or note is made or deleted in a state folder that leads out', () => {
    const { vault, out, state, isUntouched } = setup()
    symlinkSync(out, state)
    expect(() => recordingStarted(vault, 'run')).toThrow('leads out of the vault')
    noteUserWrite(vault, ['a.md'])
    recordingEnded(vault, 'theirs')
    clearRecordings(vault)
    isUntouched()
    expect(foldersLedOut(vault)).toEqual(['.daemon/state'])

    allowAlways(vault, out, true)
    recordingStarted(vault, 'run')
    expect(readdirSync(join(out, 'recording')).sort()).toEqual(['run', 'theirs'])
    rmSync(outsideWritesFile(), { force: true })
})

test('no marker is made or deleted in a folder of recordings that leads out', () => {
    const { vault, out, state, isUntouched } = setup()
    mkdirSync(state)
    symlinkSync(join(out, 'recording'), join(state, 'recording'))
    expect(() => recordingStarted(vault, 'run')).toThrow('leads out of the vault')
    recordingEnded(vault, 'theirs')
    isUntouched()
    // the link itself goes
    clearRecordings(vault)
    isUntouched()
    expect(existsSync(join(state, 'recording'))).toBe(false)
})

test('a link in place of the notes is taken away, and the file it led to keeps its text', () => {
    const { vault, out, state, isUntouched } = setup()
    recordingStarted(vault, 'run')
    noteUserWrite(vault, ['before.md'])
    const notes = readdirSync(state).filter(n => n.startsWith('user-writes')).map(n => join(state, n))
    expect(notes).toHaveLength(2) // its own, and the one that all share
    for (const file of notes) {
        rmSync(file)
        symlinkSync(join(out, 'user-writes.jsonl'), file)
    }
    const from = Date.now()
    beginUserWrite(vault, ['a.md'])?.()
    isUntouched()
    for (const file of notes) expect(lstatSync(file).isFile()).toBe(true)
    expect(userWritesBetween(vault, from, Date.now())).toEqual(new Set(['a.md']))
    recordingEnded(vault, 'run')
    expect(readdirSync(state)).toEqual([])
})

test('a state folder led out during a run leaves every change of that time to the person', () => {
    const { vault, out, state } = setup()
    recordingStarted(vault, 'run')
    expect(othersWroteBetween(vault, 'run', 0, Date.now())('a.md')).toBe(false)
    rmSync(state, { recursive: true })
    symlinkSync(out, state)
    expect(othersWroteBetween(vault, 'run', 0, Date.now())('a.md')).toBe(true)
})

test('a state folder led to a folder of the vault loses only the markers there', () => {
    const { vault, state } = setup()
    mkdirSync(join(vault, 'Private/recording'), { recursive: true })
    for (const [f, text] of [['song.md', 'mine\n'], ['empty.md', ''], ['TODO', ''], ['Total', '2026']] as const) writeFileSync(join(vault, 'Private/recording', f), text)
    symlinkSync(join(vault, 'Private'), state)
    recordingStarted(vault, 'run')
    clearRecordings(vault)
    noteUserWrite(vault, ['a.md'])
    expect(readdirSync(join(vault, 'Private/recording')).sort()).toEqual(['TODO', 'Total', 'empty.md', 'song.md'])
})

test('what a running cron found is closed to agents', () => {
    expect(machineDenyPaths().some(p => p.endsWith(`${sep}held-definitions`))).toBe(true)
})
