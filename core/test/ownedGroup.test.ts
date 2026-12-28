// A server that Bismuth starts ends with the process that started it, whatever ends that one.
import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { bismuthHome } from '../src/bismuthHome'
import { pidAlive } from '../src/daemonState'
import { stopLeftGroups } from '../src/ownedGroup'
import { processStart } from '../src/processStart'
import { useSpawnBudget } from './spawnBudget'
import { tempDir } from './tempDirs'

useSpawnBudget()

const started: number[] = []
afterEach(() => {
    for (const pid of started.splice(0)) {
        try {
            process.kill(pid, 'SIGKILL')
        } catch {
            /* gone, as it should be */
        }
    }
})

const until = async (cond: () => boolean, ms = 15_000) => {
    for (const end = Date.now() + ms; Date.now() < end && !cond(); ) await Bun.sleep(50)
    return cond()
}

/** A process that owns a server, which is a script that runs the real one, as an installed `opencode` can be. */
async function owner(home: string, { deaf = false } = {}) {
    const dir = tempDir('owned-group-')
    const pids = join(dir, 'pids')
    writeFileSync(join(dir, 'real.sh'), `${deaf ? "trap '' TERM\n" : ''}echo "$$" >> ${pids}\nwhile :; do sleep 1; done\n`)
    writeFileSync(join(dir, 'server.sh'), `echo "$$" >> ${pids}\nsh ${join(dir, 'real.sh')}\n`)
    writeFileSync(
        join(dir, 'owner.ts'),
        `import { ownGroup } from ${JSON.stringify(join(import.meta.dir, '../src/ownedGroup.ts'))}
         const start = file => ownGroup(Bun.spawn(['sh', file], { detached: true, stdin: 'ignore' }))
         const server = start(${JSON.stringify(join(dir, 'server.sh'))})
         process.on('SIGUSR1', () => server.stop())
         setInterval(() => {}, 1000)`,
    )
    const proc = Bun.spawn([process.execPath, join(dir, 'owner.ts')], { env: { ...process.env, BISMUTH_HOME: home }, stdin: 'ignore' })
    started.push(proc.pid)
    const read = () => (existsSync(pids) ? readFileSync(pids, 'utf8').trim().split('\n').map(Number) : [])
    expect(await until(() => read().length === 2)).toBe(true)
    started.push(...read())
    const records = join(home, 'owned-processes')
    const recorded = () => existsSync(records) && readdirSync(records).some(n => n.endsWith('.json'))
    return { proc, server: read(), recorded }
}

describe.skipIf(process.platform === 'win32')('a server and the process that started it', () => {
    test.each(['SIGKILL', 'SIGTERM'] as const)('a %s of its owner ends it, with what it runs', async signal => {
        const { proc, server } = await owner(tempDir('owned-home-'))
        proc.kill(signal)
        expect(await until(() => !server.some(pidAlive))).toBe(true)
    })

    test('one that ignores the request to end is killed', async () => {
        const { proc, server } = await owner(tempDir('owned-home-'), { deaf: true })
        proc.kill('SIGKILL')
        expect(await until(() => !server.some(pidAlive))).toBe(true)
    })

    test('it is stopped while the owner goes on, and its record goes', async () => {
        const { proc, server, recorded } = await owner(tempDir('owned-home-'))
        expect(await until(recorded)).toBe(true)
        process.kill(proc.pid, 'SIGUSR1')
        expect(await until(() => !server.some(pidAlive) && !recorded())).toBe(true)
        expect(pidAlive(proc.pid)).toBe(true)
    })

    test('it can still be stopped when the shell that waits for the owner is gone', async () => {
        const { proc, server } = await owner(tempDir('owned-home-'))
        const list = Bun.spawnSync(['ps', '-axo', 'pid=,ppid=,args=']).stdout.toString().split('\n').map(l => l.trim().split(/\s+/))
        const shell = list.find(([, parent, command]) => Number(parent) === proc.pid && command === '/bin/sh')!
        process.kill(Number(shell[0]), 'SIGKILL')
        await Bun.sleep(200)
        process.kill(proc.pid, 'SIGUSR1')
        expect(await until(() => !server.some(pidAlive))).toBe(true)
    })
})

describe.skipIf(process.platform === 'win32')('what a dead owner left', () => {
    const records = () => bismuthHome('owned-processes')
    beforeEach(() => rmSync(records(), { recursive: true, force: true }))
    const leave = async (over: object = {}) => {
        const left = Bun.spawn(['sleep', '600'], { detached: true, stdin: 'ignore' })
        started.push(left.pid)
        mkdirSync(records(), { recursive: true })
        const record = { pid: left.pid, start: await processStart(left.pid), owner: process.pid, ownerStart: 'an earlier process', ...over }
        writeFileSync(join(records(), `${left.pid}.json`), JSON.stringify(record))
        return left
    }

    test('is stopped by the next start', async () => {
        const left = await leave()
        expect(await stopLeftGroups()).toEqual([left.pid])
        await left.exited
        expect(readdirSync(records())).toEqual([])
    })

    test('a server whose owner runs, and a process that only got the id, go on', async () => {
        const owned = await leave({ ownerStart: await processStart(process.pid) })
        const other = await leave({ start: 'an earlier process' })
        const broken = await leave({ pid: 1 })
        expect(await stopLeftGroups()).toEqual([])
        await Bun.sleep(300)
        expect([owned, other, broken].map(p => pidAlive(p.pid))).toEqual([true, true, true])
        expect(readdirSync(records())).toEqual([`${owned.pid}.json`])
    })

    test('nothing is stopped or forgotten while the system cannot say when a process started', async () => {
        const left = await leave()
        expect(await stopLeftGroups(async () => null)).toEqual([])
        await Bun.sleep(300)
        expect(pidAlive(left.pid)).toBe(true)
        expect(readdirSync(records())).toEqual([`${left.pid}.json`])
    })

    test('a record that cannot be removed keeps no server from starting', async () => {
        mkdirSync(join(records(), '1234.json'), { recursive: true })
        expect(await stopLeftGroups()).toEqual([])
    })
})
