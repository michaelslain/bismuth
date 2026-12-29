import { afterEach, describe, expect, test } from 'bun:test'
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, unlinkSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { bismuthHome } from '../src/bismuthHome'
import { outsideWritesFile } from '../src/outsideWriteStore'
import { fullAutoOf, isFullAutoIn, mayWriteOutside, noteSettingSet, noteSettingsSaved, turnsOnFullAuto } from '../src/fullAuto'
import { createServer } from '../src/server'
import { makeVault, tempDir } from './helpers'
import { agentFetch, ownerFetch } from './support/ownerFetch'

const ON = 'agents:\n  fullAuto: true\n'
const OFF = 'agents:\n  fullAuto: false\n'

afterEach(() => rmSync(outsideWritesFile(), { force: true }))

function withSettings(text: string) {
    const vault = makeVault({ '.settings': text, 'n.md': 'n' })
    const write = (to: string) => writeFileSync(join(vault, '.settings'), to)
    const save = (to: string) => {
        const before = existsSync(join(vault, '.settings')) ? readFileSync(join(vault, '.settings'), 'utf8') : undefined
        write(to)
        noteSettingsSaved(vault, before, to)
    }
    return { vault, write, save }
}

test('only true turns it on, and settings that cannot be read do not', () => {
    for (const text of ['', OFF, 'agents: yes\n', 'agents:\n  fullAuto: "true"\n', '- 1\n']) expect(isFullAutoIn(text), text).toBe(false)
    for (const text of [null, 'agents: [\n']) expect(isFullAutoIn(text), String(text)).toBeUndefined()
    expect(isFullAutoIn(ON)).toBe(true)
})

test('every way of setting it is seen', () => {
    for (const [path, value, is] of [
        [['agents', 'fullAuto'], true, true],
        [['agents'], { fullAuto: true }, true],
        [['agents', 'fullAuto'], false, false],
        [['agents'], null, false],
        [['editor', 'fontSize'], 15, false],
    ] as const)
        expect(turnsOnFullAuto(path, value), path.join('.')).toBe(is)
})

describe('whose hand turned it on', () => {
    test('a save by the person that turns it on counts, and one that finds it on does not', () => {
        const { vault, write, save } = withSettings(OFF)
        expect(fullAutoOf(vault)).toBe('off')
        write(ON)
        expect(fullAutoOf(vault)).toBe('unconfirmed')
        save(`${ON}editor:\n  fontSize: 15\n`)
        expect(fullAutoOf(vault)).toBe('unconfirmed')
        save(OFF)
        save(ON)
        expect(fullAutoOf(vault)).toBe('on')
    })

    test('once seen off, by whatever hand, or gone with the file, it takes the person again', async () => {
        const { vault, write, save } = withSettings(OFF)
        save(ON)
        unlinkSync(join(vault, '.settings'))
        // an editor may be saving it
        expect(fullAutoOf(vault)).toBe('off')
        write(ON)
        expect(fullAutoOf(vault)).toBe('on')
        unlinkSync(join(vault, '.settings'))
        // asked once, right away, and nobody asks again
        expect(fullAutoOf(vault)).toBe('off')
        await Bun.sleep(3_300)
        write(ON)
        expect(fullAutoOf(vault)).toBe('unconfirmed')
        save(OFF)
        save(ON)
        expect(fullAutoOf(vault)).toBe('on')
        write(OFF)
        expect(fullAutoOf(vault)).toBe('off')
        write(ON)
        expect(fullAutoOf(vault)).toBe('unconfirmed')
    })

    test('a vault whose drive is away keeps the yes', () => {
        const { vault, save } = withSettings(OFF)
        save(ON)
        const away = `${vault}-away`
        renameSync(vault, away)
        expect(fullAutoOf(vault)).toBe('off')
        // the empty folder that waits for a drive
        mkdirSync(vault)
        expect(fullAutoOf(vault)).toBe('off')
        rmSync(vault, { recursive: true })
        renameSync(away, vault)
        expect(fullAutoOf(vault)).toBe('on')
    })

    test('a save over a file nobody could read, or a change of another setting, does not count', () => {
        const { vault, write, save } = withSettings(OFF)
        write('agents: [\n')
        save(ON)
        expect(fullAutoOf(vault)).toBe('unconfirmed')
        unlinkSync(join(vault, '.settings'))
        save(ON)
        expect(fullAutoOf(vault)).toBe('unconfirmed')
        noteSettingSet(vault, ['editor', 'fontSize'], 15)
        expect(fullAutoOf(vault)).toBe('unconfirmed')
        noteSettingSet(vault, ['agents', 'fullAuto'], true)
        expect(fullAutoOf(vault)).toBe('on')
        // broken for a moment is not off
        write('agents: [\n')
        expect(fullAutoOf(vault)).toBe('off')
        write(ON)
        expect(fullAutoOf(vault)).toBe('on')
    })

    test('an agent may write anywhere outside then but in the folder of Bismuth itself', () => {
        const { vault, save } = withSettings(OFF)
        const [out, own] = [join(tempDir('outside-'), 'x.md'), bismuthHome('daemon', 'x.json')]
        expect(mayWriteOutside(vault, out)).toBe(false)
        save(ON)
        expect([out, own, bismuthHome(), dirname(bismuthHome())].map(p => mayWriteOutside(vault, p))).toEqual([true, false, false, false])
    })

    test('what a script writes right after a save of the person is not theirs', () => {
        const { vault, write } = withSettings(OFF)
        write(ON)
        noteSettingsSaved(vault, OFF, `${OFF}# mine\n`)
        expect(fullAutoOf(vault)).toBe('unconfirmed')
        noteSettingsSaved(vault, OFF, ON)
        expect(fullAutoOf(vault)).toBe('on')
        // they turn it off, and a script has it on again before anybody looks
        noteSettingsSaved(vault, ON, OFF)
        expect(fullAutoOf(vault)).toBe('unconfirmed')
        noteSettingSet(vault, ['agents', 'fullAuto'], true)
        noteSettingSet(vault, ['agents', 'fullAuto'], false)
        expect(fullAutoOf(vault)).toBe('unconfirmed')
    })

    test('it counts for its own vault alone', () => {
        const [a, b] = [withSettings(OFF), withSettings(ON)]
        a.save(ON)
        expect([fullAutoOf(a.vault), fullAutoOf(b.vault)]).toEqual(['on', 'unconfirmed'])
    })
})

test('the two ways the app saves settings count, for the person alone', async () => {
    const { vault, write } = withSettings(OFF)
    const server = createServer({ vault, port: 0 })
    const url = `http://localhost:${server.port}`
    const set = (value: boolean, by = ownerFetch) =>
        by(`${url}/set-setting`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ path: ['agents', 'fullAuto'], value }) })
    const put = (text: string, by = ownerFetch) => by(`${url}/file`, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ path: '.settings', contents: text, baseText: readFileSync(join(vault, '.settings'), 'utf8') }) })
    try {
        expect((await set(true, agentFetch)).status).toBe(403)
        expect(fullAutoOf(vault)).toBe('off')
        expect((await set(true)).status).toBe(200)
        expect(fullAutoOf(vault)).toBe('on')
        expect((await put(OFF)).status).toBe(200)
        expect(fullAutoOf(vault)).toBe('off')
        await put(ON, agentFetch)
        expect(fullAutoOf(vault)).not.toBe('on')
        write(OFF)
        expect((await put(ON)).status).toBe(200)
        expect(fullAutoOf(vault)).toBe('on')
    } finally {
        server.stop(true)
    }
})
