// An import that is cut off: killed, it leaves part of a copy, which the next import into the same folder takes back
// before it writes; told to stop, it takes that back itself. What somebody else put there, or changed, is never removed.
import { afterAll, beforeEach, expect, onTestFinished, test as bunTest } from 'bun:test'
import { appendFileSync, chmodSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { bismuthHome } from '../../core/src/bismuthHome'
import { tempDir } from '../../core/test/helpers'
import { sweepTempDirs } from '../../core/test/tempDirs'
import { ImportNotes } from '../src/unfinishedImport'
import { isolateCliEnv, SPAWN_TIMEOUT_MS, spawnCli, test } from './cliHarness'

isolateCliEnv()
beforeEach(() => rmSync(bismuthHome('imports'), { recursive: true, force: true }))

const NOTES = 3000
const KILLED_AFTER = 200
/** Enough for an agent's import, which has each file checked before it is written and so takes about three times as long. */
const AGENT_NOTES = 800
/** For the test that runs four imports and makes two vaults, and for the removal of all the vaults of this file. */
const MANY_FILES_MS = 120_000

// tens of thousands of files, which a machine under load does not remove within the limit of a hook
afterAll(sweepTempDirs, MANY_FILES_MS)

/** An Obsidian vault that takes a while to import, and a folder of its own to import it into. */
function vaultToImport(notes = NOTES) {
    const tmp = tempDir('bismuth-import-killed-')
    const src = join(tmp, 'src')
    for (let i = 0; i < notes; i++) {
        const dir = join(src, `folder ${i % 30}`)
        mkdirSync(dir, { recursive: true })
        writeFileSync(join(dir, `note ${i}.md`), `note ${i}\n`)
    }
    for (let i = 0; i < 300; i++) writeFileSync(join(src, `picture ${i}.png`), Buffer.alloc(2000, i))
    return { src, out: join(tmp, 'out') }
}

const filesIn = (dir: string): string[] =>
    existsSync(dir) ? (readdirSync(dir, { recursive: true }) as string[]).filter(p => !statSync(join(dir, p), { throwIfNoEntry: false })?.isDirectory()) : []
const notesLeft = () => (existsSync(bismuthHome('imports')) ? readdirSync(bismuthHome('imports')) : [])

function startImport(src: string, out: string, env: Record<string, string> = {}) {
    const child = Bun.spawn(['bun', 'run', 'cli/src/index.ts', 'import', 'obsidian', src, '--out', out], {
        stdout: 'ignore',
        stderr: 'pipe',
        env: { ...process.env, FORCE_COLOR: undefined, ...env },
    })
    onTestFinished(async () => {
        child.kill('SIGKILL')
        await child.exited
    })
    return child
}

async function untilPartWritten(out: string): Promise<void> {
    while ((existsSync(out) ? readdirSync(out).length : 0) < KILLED_AFTER) await Bun.sleep(1)
}

/** Kills an import of `src` into `out` midway. */
async function killMidway(src: string, out: string, env?: Record<string, string>, notes = NOTES): Promise<string[]> {
    const child = startImport(src, out, env)
    await untilPartWritten(out)
    child.kill('SIGKILL')
    await child.exited
    const left = filesIn(out)
    expect(left.length).toBeGreaterThanOrEqual(KILLED_AFTER)
    expect(left.length).toBeLessThan(notes)
    return left
}

const again = (src: string, out: string) => spawnCli(['import', 'obsidian', src, '--out', out])

test('the next import takes back what a killed one left, and is whole', async () => {
    const { src, out } = vaultToImport()
    await killMidway(src, out)
    // what a kill in the middle of one file leaves
    const [killed] = notesLeft()
    writeFileSync(join(out, `.${'0'.repeat(16)}.${killed!.split('.')[1]}.123.tmp`), 'half')
    const dry = await spawnCli(['import', 'obsidian', src, '--out', out, '--dry-run'])
    expect(dry.code).toBe(0)
    expect(filesIn(out).length).toBeLessThan(NOTES)

    const next = await again(src, out)
    expect(next.err).toBe('')
    expect(next.code).toBe(0)
    expect(filesIn(out).filter(p => p !== '.settings').sort()).toEqual(filesIn(src).sort())
    expect(notesLeft()).toEqual([])
    // whole, it is a vault, and no import takes it for something left over
    expect((await again(src, out)).err).toContain('not empty')
})

test('nothing is removed when somebody changed a file of the copy, added one, or renamed one', async () => {
    const { src, out } = vaultToImport()
    const left = await killMidway(src, out)
    const [changed, renamed] = left.filter(p => p.startsWith('picture'))
    const before = readFileSync(join(out, changed!))
    const refused = async (name: string) => {
        const next = await again(src, out)
        expect(next.code).not.toBe(0)
        expect(next.err).toContain(`"${name}"`)
        expect(filesIn(out).length).toBeGreaterThanOrEqual(left.length)
    }
    writeFileSync(join(out, 'mine.md'), 'my own words')
    await refused('mine.md')
    renameSync(join(out, 'mine.md'), join(src, '../mine.md'))

    renameSync(join(out, renamed!), join(out, 'renamed.png'))
    await refused('renamed.png')
    renameSync(join(out, 'renamed.png'), join(out, renamed!))

    appendFileSync(join(out, changed!), 'more')
    await refused(changed!)
    expect(readFileSync(join(out, changed!)).subarray(0, before.length)).toEqual(before)
})

test('a copy whose source has lost a file since stays', async () => {
    const { src, out } = vaultToImport()
    const left = await killMidway(src, out)
    const only = left.find(p => p.startsWith('picture'))!
    renameSync(join(src, only), join(src, '../elsewhere.png'))
    const next = await again(src, out)
    expect(next.code).not.toBe(0)
    expect(next.err).toContain(`"${only}"`)
    expect(filesIn(out).sort()).toEqual(left.sort())
})

test('what an import of another folder left stays, and so does a file with another mode', async () => {
    const { src, out } = vaultToImport()
    const left = await killMidway(src, out)
    const other = vaultToImport()
    const next = await again(other.src, out)
    expect(next.code).not.toBe(0)
    expect(next.err).toContain('not empty')
    expect(filesIn(out).sort()).toEqual(left.sort())
    if (process.platform === 'win32') return
    const picture = left.find(p => p.startsWith('picture'))!
    chmodSync(join(out, picture), 0o600)
    expect((await again(src, out)).err).toContain(`"${picture}"`)
})

test('nothing is removed through a link that took the place of a folder', async () => {
    const top = realpathSync.native(tempDir('bismuth-import-link-'))
    const [out, theirs] = [join(top, 'out'), join(top, 'theirs')]
    for (const dir of [join(out, 'in'), theirs]) mkdirSync(dir, { recursive: true })
    writeFileSync(join(out, 'in/n.md'), 'copy')
    const earlier = await ImportNotes.start(out, top, 'person')
    earlier.placing('in/n.md', lstatSync(join(out, 'in/n.md'), { bigint: true }), false)
    const [notes] = readdirSync(bismuthHome('imports')).map(n => join(bismuthHome('imports'), n))
    const mine = await ImportNotes.start(out, top, 'person')
    renameSync(join(out, 'in/n.md'), join(theirs, 'n.md')) // the very file, so its state is as noted
    rmSync(join(out, 'in'), { recursive: true })
    symlinkSync(theirs, join(out, 'in'), 'junction')
    expect(() => mine.takeBack({ kind: 'left', notes: [notes!], leftovers: { files: ['in/n.md'], folders: [], temps: [join(out, 'in/n.md')] } })).toThrow()
    expect(readFileSync(join(theirs, 'n.md'), 'utf8')).toBe('copy')
})

bunTest.skipIf(process.platform === 'win32')('an import refuses a folder that another one still writes to', async () => {
    const { src, out } = vaultToImport()
    const first = startImport(src, out)
    await untilPartWritten(out)
    first.kill('SIGSTOP')
    const second = await again(src, out)
    first.kill('SIGCONT')
    expect(second.code).not.toBe(0)
    expect(second.err).toContain('still running')
    expect(await first.exited).toBe(0)
    expect(filesIn(out).filter(p => p !== '.settings').length).toBe(NOTES + 300)
}, SPAWN_TIMEOUT_MS)

test('an agent takes back what an agent left, and not what a person s import did', async () => {
    const agentIn = (out: string) => ({ BISMUTH_AGENT_CHANNEL: 'daemon', BISMUTH_VAULT: join(out, '..') })
    const asAgent = (src: string, out: string) => spawnCli(['import', 'obsidian', src, '--out', out], { ...process.env, ...agentIn(out) })
    const persons = vaultToImport()
    writeFileSync(join(persons.out, '../.settings'), '')
    const left = await killMidway(persons.src, persons.out)
    expect((await asAgent(persons.src, persons.out)).err).toContain('not empty')
    expect(filesIn(persons.out).sort()).toEqual(left.sort())

    const { src, out } = vaultToImport(AGENT_NOTES)
    writeFileSync(join(out, '../.settings'), '')
    await killMidway(src, out, agentIn(out), AGENT_NOTES)
    const next = await asAgent(src, out)
    expect(next.err).toBe('')
    expect(next.code).toBe(0)
}, MANY_FILES_MS)

for (const signal of process.platform === 'win32' ? [] : (['SIGINT', 'SIGTERM'] as const))
    test(`an import told to stop by ${signal} takes back what it wrote`, async () => {
        const { src, out } = vaultToImport()
        const child = startImport(src, out)
        await untilPartWritten(out)
        child.kill(signal)
        expect(await child.exited).toBe(1)
        expect(await new Response(child.stderr).text()).toContain('All it had written was removed again')
        expect(existsSync(out)).toBe(false)
        expect(notesLeft()).toEqual([])
    })
