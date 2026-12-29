import { afterAll, beforeEach, describe, expect, test } from 'bun:test'
import { appendFileSync, chmodSync, mkdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { claudeProjectDirs } from '@bismuth/memory'
import { clearedChats, resetClearedChats } from '../src/clearedChats'
import { buildDenyPaths } from '../src/visibility'
import { tempDir } from './tempDirs'

const SECRET = 'the merger closes on the ninth of march at the lisbon office'
const WAIT = { waitMs: 20_000 }

const homes = realpathSync(tempDir('cleared-home-'))
const before = process.env.CLAUDE_CONFIG_DIR
process.env.CLAUDE_CONFIG_DIR = homes
afterAll(() => {
    if (before === undefined) delete process.env.CLAUDE_CONFIG_DIR
    else process.env.CLAUDE_CONFIG_DIR = before
})
beforeEach(resetClearedChats)

const turn = (text: string) => `${JSON.stringify({ type: 'user', message: { role: 'user', content: text } })}\n`

function setup() {
    const vault = realpathSync(tempDir('cleared-vault-'))
    mkdirSync(join(vault, 'notes'))
    writeFileSync(join(vault, 'notes', 'a.md'), 'an open note\n')
    writeFileSync(join(vault, 'notes', 'merger.md'), `---\nvisibility: hidden\n---\n${SECRET}\n`)
    const dir = claudeProjectDirs([vault])[0]!
    mkdirSync(dir, { recursive: true })
    const log = (id: string) => join(dir, `${id}.jsonl`)
    writeFileSync(log('clean'), turn('how do i make a table'))
    writeFileSync(log('quotes'), turn(`you wrote: ${SECRET}`))
    const ask = async (opts = {}) => clearedChats(vault, 'chat', await buildDenyPaths(vault, 'chat'), opts)
    return { vault, dir, log, ask }
}

describe('past chats an agent may be shown', () => {
    test('one that quotes a hidden note stays out, the others come through', async () => {
        const { ask } = setup()
        const ok = await ask(WAIT)
        expect([ok('clean'), ok('quotes'), ok('unknown')]).toEqual([true, false, false])
    })

    test('a caller that cannot wait is shown nothing unchecked, and the check runs for its next call', async () => {
        const { ask } = setup()
        const first = await ask()
        expect([first('clean'), first('quotes')]).toEqual([false, false])
        for (let i = 0; i < 400 && !(await ask())('clean'); i++) await Bun.sleep(25)
        const next = await ask()
        expect([next('clean'), next('quotes')]).toEqual([true, false])
    })

    test('a turn added since the check takes the chat out until it is checked again', async () => {
        const { ask, log } = setup()
        expect((await ask(WAIT))('clean')).toBe(true)
        appendFileSync(log('clean'), turn(SECRET))
        expect((await ask())('clean')).toBe(false)
        expect((await ask(WAIT))('clean')).toBe(false)
    })

    test('so does a long tool result written beside the log', async () => {
        const { ask, dir } = setup()
        expect((await ask(WAIT))('clean')).toBe(true)
        mkdirSync(join(dir, 'clean', 'tool-results'), { recursive: true })
        writeFileSync(join(dir, 'clean', 'tool-results', 'r.txt'), SECRET)
        expect((await ask(WAIT))('clean')).toBe(false)
    })

    test('hiding another note takes back what was cleared before', async () => {
        const { vault, ask, log } = setup()
        const words = 'the garden plan has nine beds of kale and two of chard'
        writeFileSync(join(vault, 'notes', 'b.md'), `${words}\n`)
        writeFileSync(log('garden'), turn(words))
        expect((await ask(WAIT))('garden')).toBe(true)
        writeFileSync(join(vault, 'notes', 'b.md'), `---\nvisibility: hidden\n---\n${words}\n`)
        expect((await ask())('garden')).toBe(false)
        expect((await ask(WAIT))('garden')).toBe(false)
    })

    // root opens a note whatever its mode
    test.skipIf(process.getuid?.() === 0)('a hidden note nobody can open clears no chat', async () => {
        const { vault, ask } = setup()
        chmodSync(join(vault, 'notes', 'merger.md'), 0)
        const deny = [{ rel: 'notes/merger.md', abs: join(vault, 'notes', 'merger.md') }]
        const ok = await clearedChats(vault, 'chat', deny, WAIT)
        chmodSync(join(vault, 'notes', 'merger.md'), 0o600)
        expect(ok('clean')).toBe(false)
        rmSync(vault, { recursive: true })
        expect((await ask(WAIT).catch(() => () => false))('clean')).toBe(false)
    })
})
