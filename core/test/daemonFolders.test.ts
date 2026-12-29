// Nothing is written or deleted in `.daemon/state` where a link leads it, or a part of it, out of the vault.
import { expect, test } from 'bun:test'
import { existsSync, linkSync, lstatSync, mkdirSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { join, sep } from 'node:path'
import { bismuthHome, vaultCacheKey } from '../src/bismuthHome'
import { beginUserWrite, clearRecordings, noteToolWindow, noteUserWrite, othersWroteBetween, recordingEnded, recordingStarted, userWritesBetween } from '../src/daemonRuns/userWrites'
import { appendHere, foldersLedOut, inDaemonFolder, isDaemonFolder, ledTo } from '../src/daemonFolders'
import { isInLinkedDaemon } from '../src/strayLink'
import { machineDenyPaths } from '../src/visibility'
import { allowAlways, outsideWritesFile, setFullAuto } from '../src/outsideWriteStore'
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
    Bun.sleepSync(5) // so that the note of the first save has ended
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
    // another folder of the vault takes a yes, as one outside does
    expect(() => recordingStarted(vault, 'run')).toThrow('leads out of the vault')
    expect(readdirSync(join(vault, 'Private'))).toEqual(['recording'])
    expect(foldersLedOut(vault)).toEqual(['.daemon/state'])
    expect(ledTo(vault, '.daemon/state')).toBe('notes')
    allowAlways(vault, join(vault, 'Private'), true)
    recordingStarted(vault, 'run')
    clearRecordings(vault)
    noteUserWrite(vault, ['a.md'])
    expect(readdirSync(join(vault, 'Private/recording')).sort()).toEqual(['TODO', 'Total', 'empty.md', 'song.md'])
    // no yes holds once the folder is hidden
    writeFileSync(join(vault, '.settings'), 'folderVisibility:\n  Private: hidden\n')
    expect(isDaemonFolder(vault, state)).toBe(false)
    expect(ledTo(vault, '.daemon/state')).toBe('hidden')
    rmSync(outsideWritesFile(), { force: true })
})

test('a daemon start ends the run that was killed in a folder that is hidden by now, and touches nothing else there', () => {
    const { vault } = setup()
    const brain = join(vault, 'Brain')
    rmSync(join(vault, '.daemon'), { recursive: true })
    mkdirSync(brain)
    symlinkSync(brain, join(vault, '.daemon'))
    recordingStarted(vault, 'run')
    writeFileSync(join(vault, '.settings'), 'folderVisibility:\n  Brain: hidden\n')
    clearRecordings(vault)
    expect(readdirSync(join(brain, 'state'))).toEqual([])
    // with no such marker the folder is not the daemon's to clear
    mkdirSync(join(brain, 'state/recording'))
    writeFileSync(join(brain, 'state/recording/mine.md'), 'mine')
    writeFileSync(join(brain, 'state/user-writes.jsonl'), 'mine')
    clearRecordings(vault)
    expect(readdirSync(join(brain, 'state')).sort()).toEqual(['recording', 'user-writes.jsonl'])
})

test('a whole .daemon that leads to a hidden folder is not written in, and is named once', () => {
    const { vault, out } = setup()
    mkdirSync(join(vault, 'Private'))
    writeFileSync(join(vault, '.settings'), 'folderVisibility:\n  Private: hidden\n')
    const daemon = join(vault, '.daemon')
    rmSync(daemon, { recursive: true })
    symlinkSync(join(vault, 'Private'), daemon)
    expect(() => recordingStarted(vault, 'run')).toThrow('leads out of the vault')
    expect(readdirSync(join(vault, 'Private'))).toEqual([])
    expect(foldersLedOut(vault)).toEqual(['.daemon'])
    expect(ledTo(vault, '.daemon')).toBe('hidden')
    expect(isInLinkedDaemon(vault, join(daemon, 'locks/a'))).toBe(false)
    rmSync(daemon)
    symlinkSync(out, daemon)
    expect(foldersLedOut(vault)).toEqual([])
    expect(isInLinkedDaemon(vault, join(daemon, 'locks/a'))).toBe(true)
})

test('full auto opens a folder outside, and no hidden one', () => {
    const { vault, state, out } = setup()
    const other = realpathSync(tempDir('daemon-other-'))
    const prior = process.env.BISMUTH_DAEMON_DIR
    process.env.BISMUTH_DAEMON_DIR = realpathSync(tempDir('daemon-machine-'))
    try {
        writeFileSync(join(process.env.BISMUTH_DAEMON_DIR, 'vaults.json'), JSON.stringify([vault, other]))
        rmSync(state, { recursive: true, force: true })
        symlinkSync(out, state)
        expect(isDaemonFolder(vault, state)).toBe(false)
        writeFileSync(join(vault, '.settings'), 'agents:\n  fullAuto: true\n')
        setFullAuto(vault, true)
        expect(isDaemonFolder(vault, state)).toBe(true)
        // half a save of the settings says nothing of full auto: a run that began there still has the person's saves noted
        recordingStarted(vault, 'run')
        const settings = readFileSync(join(vault, '.settings'))
        writeFileSync(join(vault, '.settings'), 'agents: [')
        noteUserWrite(vault, ['b.md'])
        expect(() => recordingStarted(vault, 'other')).toThrow('leads out of the vault')
        writeFileSync(join(vault, '.settings'), settings)
        expect(othersWroteBetween(vault, 'run', 0, Date.now())('b.md')).toBe(true)
        expect(othersWroteBetween(vault, 'run', 0, Date.now())('c.md')).toBe(false)
        writeFileSync(join(vault, '.settings'), 'agents: [')
        recordingEnded(vault, 'run')
        expect(readdirSync(join(out, 'recording'))).toEqual(['theirs'])
        writeFileSync(join(vault, '.settings'), settings)
        symlinkSync(out, join(other, 'Private'))
        writeFileSync(join(other, '.settings'), 'folderVisibility:\n  Private: hidden\n')
        expect(isDaemonFolder(vault, state)).toBe(false)
        expect(foldersLedOut(vault)).toEqual(['.daemon/state'])
        // the person's yes to the folder itself still counts
        allowAlways(vault, out, true)
        expect(isDaemonFolder(vault, state)).toBe(true)
    } finally {
        setFullAuto(vault, false)
        if (prior === undefined) delete process.env.BISMUTH_DAEMON_DIR
        else process.env.BISMUTH_DAEMON_DIR = prior
    }
})

test('a save during a run is noted whatever the rules of another vault say meanwhile', () => {
    const { vault, out } = setup()
    const other = realpathSync(tempDir('daemon-other-'))
    const prior = process.env.BISMUTH_DAEMON_DIR
    process.env.BISMUTH_DAEMON_DIR = realpathSync(tempDir('daemon-machine-'))
    try {
        writeFileSync(join(process.env.BISMUTH_DAEMON_DIR, 'vaults.json'), JSON.stringify([vault, other]))
        rmSync(join(vault, '.daemon'), { recursive: true })
        symlinkSync(out, join(vault, '.daemon'))
        // as the daemon left it, which could still tell
        mkdirSync(join(out, 'state/recording'), { recursive: true })
        writeFileSync(join(out, 'state/recording/run'), `${Date.now()} ${process.pid}`)

        writeFileSync(join(other, '.settings'), 'folderVisibility: [')
        noteUserWrite(vault, ['a.md'])
        expect(readFileSync(join(out, 'state/user-writes.jsonl'), 'utf8')).toContain('a.md')
        // no run begins there, but one that did keeps the save apart from its own changes
        expect(() => recordingStarted(vault, 'other')).toThrow('leads out of the vault')
        rmSync(join(out, 'state/user-writes.jsonl'))
        symlinkSync(out, join(other, 'Private'))
        writeFileSync(join(other, '.settings'), 'folderVisibility:\n  Private: hidden\n')
        expect(() => recordingStarted(vault, 'other')).toThrow('leads out of the vault')
        noteUserWrite(vault, ['b.md'])
        const hiding = readFileSync(join(other, '.settings'))
        writeFileSync(join(other, '.settings'), '')
        expect(othersWroteBetween(vault, 'run', 0, Date.now())('b.md')).toBe(true)
        expect(othersWroteBetween(vault, 'run', 0, Date.now())('c.md')).toBe(false)
        // the run ends while the folder is hidden: nothing of it stays, and no save is noted there any more
        writeFileSync(join(other, '.settings'), hiding)
        recordingEnded(vault, 'none')
        expect(existsSync(join(out, 'state/recording/run'))).toBe(true)
        recordingEnded(vault, 'run')
        noteUserWrite(vault, ['d.md'])
        expect(readdirSync(join(out, 'state'))).toEqual([])
    } finally {
        if (prior === undefined) delete process.env.BISMUTH_DAEMON_DIR
        else process.env.BISMUTH_DAEMON_DIR = prior
    }
})

test.skipIf(process.platform === 'win32')('a named pipe in place of the saved switches is an answer at once', () => {
    const { vault } = setup()
    mkdirSync(join(vault, '.daemon/crons'))
    Bun.spawnSync(['mkfifo', join(vault, '.daemon/crons/.seed-enabled.json')])
    const code = `import { pendingEnabled } from '${join(import.meta.dir, '../src/seededCronSwitch.ts')}'; console.log(String(pendingEnabled('${vault}/.daemon', 'dream')))`
    const child = Bun.spawnSync([process.execPath, '-e', code], { timeout: 20_000, killSignal: 'SIGKILL' })
    expect(child.stdout.toString().trim()).toBe('undefined')
}, 30_000)

test('with something else in place of the notes, any change may be the person\'s', () => {
    const { vault, state } = setup()
    recordingStarted(vault, 'run')
    expect(othersWroteBetween(vault, 'run', 0, Date.now())('a.md')).toBe(false)
    rmSync(join(state, 'user-writes.jsonl'), { force: true })
    mkdirSync(join(state, 'user-writes.jsonl'))
    noteUserWrite(vault, ['a.md'])
    expect(othersWroteBetween(vault, 'run', 0, Date.now())('a.md')).toBe(true)
})

test('with a folder in place of this process\'s own notes too, any change may be the person\'s', () => {
    const { vault, state } = setup()
    recordingStarted(vault, 'run')
    noteUserWrite(vault, ['b.md'])
    const names = readdirSync(state).filter(n => n.startsWith('user-writes'))
    expect(names.length).toBe(2)
    for (const n of names) {
        rmSync(join(state, n))
        mkdirSync(join(state, n))
    }
    noteUserWrite(vault, ['a.md'])
    expect(othersWroteBetween(vault, 'run', 0, Date.now())('a.md')).toBe(true)
    recordingEnded(vault, 'run')
    expect(readdirSync(state).filter(n => n.startsWith('user-writes'))).toEqual([])
})

test('what a running cron found is closed to agents', () => {
    expect(machineDenyPaths().some(p => p.endsWith(`${sep}held-definitions`))).toBe(true)
})

test('what is added to a file of the daemon reaches no note that has the same file, also one this process wrote before', () => {
    const { vault } = setup()
    const dir = join(vault, '.daemon')
    const log = join(dir, 'log')
    const note = join(vault, 'note.md')
    const add = (text: string) => inDaemonFolder(vault, dir, () => appendHere('log', text))
    writeFileSync(note, 'mine\n')
    linkSync(note, log)
    add('one\n')
    expect(readFileSync(note, 'utf8')).toBe('mine\n')
    expect(readFileSync(log, 'utf8')).toBe('mine\none\n')
    add('two\n')
    expect(readFileSync(log, 'utf8')).toBe('mine\none\ntwo\n')
})

test('a run that has begun notes nothing in a hidden folder that a link leads to since, whatever yes covers it', () => {
    const { vault, out, state } = setup()
    const hidden = join(out, 'Private')
    mkdirSync(hidden)
    symlinkSync(hidden, join(vault, 'Private'))
    writeFileSync(join(vault, '.settings'), 'folderVisibility:\n  Private: hidden\n')
    allowAlways(vault, out, true)
    try {
        recordingStarted(vault, 'run')
        const close = noteToolWindow(vault, 'run', ['a.md'])
        const end = beginUserWrite(vault, ['b.md'])
        renameSync(state, `${state}-was`)
        symlinkSync(hidden, state)
        close()
        end?.()
        noteToolWindow(vault, 'run', ['c.md'])()
        noteUserWrite(vault, ['d.md'])
        expect(readdirSync(hidden)).toEqual([])
        expect(othersWroteBetween(vault, 'run', 0, Date.now())('d.md')).toBe(true)
        rmSync(state)
        renameSync(`${state}-was`, state)
        recordingEnded(vault, 'run')
        expect(readdirSync(state)).toEqual([])
    } finally {
        rmSync(outsideWritesFile(), { force: true })
    }
})

test('the notes of a run on this computer are this person\'s alone, closed to agents, and go with the last run', () => {
    const { vault } = setup()
    const linked = join(realpathSync(tempDir('daemon-linked-')), 'vault')
    symlinkSync(vault, linked)
    recordingStarted(vault, 'run')
    const all = bismuthHome('user-writes')
    const kept = join(all, vaultCacheKey(vault))
    // the app may have the vault open by another path
    noteUserWrite(linked, ['a.md'])
    // beside the markers of the runs
    const [name, ...more] = readdirSync(kept).filter(f => f !== 'recording')
    expect(more).toEqual([])
    expect(readFileSync(join(kept, name!), 'utf8')).toContain('a.md')
    if (process.platform !== 'win32') expect(['', name!, 'recording', 'recording/run'].map(f => statSync(join(kept, f)).mode & 0o777)).toEqual([0o700, 0o600, 0o700, 0o600])
    expect(machineDenyPaths()).toContain(all)
    recordingStarted(vault, 'second')
    recordingEnded(vault, 'run')
    expect(existsSync(kept)).toBe(true)
    recordingEnded(vault, 'second')
    expect(existsSync(kept)).toBe(false)
    noteUserWrite(vault, ['b.md'])
    expect(existsSync(kept)).toBe(false)
    recordingStarted(vault, 'killed')
    clearRecordings(vault)
    expect(existsSync(kept)).toBe(false)
})
