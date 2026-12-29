// core/test/server/watchers.test.ts
import { test, expect } from 'bun:test'
import { readdirSync, writeFileSync, type watch } from 'node:fs'
import { join } from 'node:path'
import type { CoreConfig } from '../../src/server'
import { startWatchers } from '../../src/server/watchers'
import { tempDir } from '../tempDirs'

test('a `.settings` edit reaches the server though the watcher never reports it', async () => {
    const vault = tempDir('watchers-')
    writeFileSync(join(vault, '.settings'), 'a: 1\n')
    let emit: (event: string, name: string) => void = () => {}
    const watchFn = ((_root: string, _opts: unknown, cb: typeof emit) => {
        emit = cb
        return { close() {} }
    }) as unknown as typeof watch
    const scheduled: (string | undefined)[] = []
    const watchers = startWatchers(
        { vault } as CoreConfig,
        {
            consumeSelfWritten: () => false,
            scheduleVault: p => scheduled.push(p),
            scheduleMemory: () => {},
            movesOwed: () => {},
        },
        watchFn,
    )
    try {
        emit('change', readdirSync(vault).find(n => n.startsWith('.bismuth-watch-probe-'))!)
        await new Promise(r => setTimeout(r, 100))
        expect(scheduled).toEqual([])
        writeFileSync(join(vault, '.settings'), 'a: 22\n')
        const deadline = Date.now() + 15_000
        while (scheduled.length === 0 && Date.now() < deadline) await new Promise(r => setTimeout(r, 20))
        expect(scheduled).toEqual(['.settings'])
    } finally {
        for (const w of watchers) w.close()
    }
}, 20_000)
