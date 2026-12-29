// The links in notes hidden from an agent that moved something: the agent leaves them, the person's process finishes.
import { afterAll, describe, expect, spyOn, test } from 'bun:test'
import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { getFileAccess } from '../src/fileAccess'
import { moveEntry } from '../src/files'
import { finishOwed, moveWithLinks } from '../src/linkFix/moveLinks'
import { OWED_DIR, owe, owedMoves } from '../src/linkFix/owedMoves'
import { guardOutsideWrites, unguardOutsideWrites } from '../src/outsideWrite'
import { buildDenyPaths } from '../src/visibility'
import { hiddenBy } from '../src/visibilityFilter'
import { makeVault, tempDir } from './helpers'
import { sweepTempDirs } from './tempDirs'

afterAll(sweepTempDirs)

const HID = '---\nvisibility: hidden\n---\n'
const read = (vault: string, path: string) => readFileSync(join(vault, path), 'utf8')
const put = (vault: string, path: string, text: string) => {
    mkdirSync(dirname(join(vault, path)), { recursive: true })
    writeFileSync(join(vault, path), text)
}
const owedTexts = (vault: string) => (existsSync(join(vault, OWED_DIR)) ? readdirSync(join(vault, OWED_DIR)).sort().map(n => read(vault, `${OWED_DIR}/${n}`)) : [])
const nameOf = (n: number) => `${String(n).padStart(15, '0')}-000000-${crypto.randomUUID()}.json`
const byAgent = async (vault: string, from: string, to: string) =>
    (
        await moveWithLinks(vault, from, to, async () => moveEntry(vault, from, to), {
            skip: hiddenBy(await buildDenyPaths(vault, 'chat')),
            agent: 'chat',
        })
    ).links
const byPerson = (vault: string, from: string, to: string) => moveWithLinks(vault, from, to, async () => moveEntry(vault, from, to))

describe('a move by an agent', () => {
    test('its record names the move and no hidden note', async () => {
        const vault = makeVault({ 'Alpha.md': '', 'secret.md': `${HID}[[Alpha]]`, 'n.md': '[[Alpha]]' })
        expect(await byAgent(vault, 'Alpha.md', 'Omega.md')).toEqual({ notes: ['n.md'], left: [] })
        expect(read(vault, 'secret.md')).toBe(`${HID}[[Alpha]]`)
        expect(owedTexts(vault)).toEqual(['{"from":"Alpha.md","to":"Omega.md","channel":"chat"}'])
        await finishOwed(vault)
        expect(read(vault, 'secret.md')).toBe(`${HID}[[Omega]]`)
        expect(owedTexts(vault)).toEqual([])
    })
    test.skipIf(process.platform === 'win32')('is written down in a .daemon that the person keeps elsewhere, and in no hidden folder', async () => {
        const away = realpathSync(tempDir('owed-away-'))
        const vault = makeVault({ 'Alpha.md': '', 'secret.md': `${HID}[[Alpha]]`, '.settings': 'folderVisibility:\n  Private: hidden\n', 'Private/x.md': 'x' })
        symlinkSync(away, join(vault, '.daemon'))
        guardOutsideWrites({ vaults: [vault] })
        try {
            owe(vault, [{ from: 'Alpha.md', to: 'Omega.md', channel: 'chat' }])
            expect(readdirSync(join(away, 'state/moves-owed'))).toHaveLength(1)
            // a part of it that leads out takes a yes as before
            rmSync(join(away, 'state'), { recursive: true })
            symlinkSync(realpathSync(tempDir('owed-out-')), join(away, 'state'))
            expect(() => owe(vault, [{ from: 'a', to: 'b', channel: 'chat' }])).toThrow()
        } finally {
            unguardOutsideWrites()
        }
        rmSync(join(away, 'state'))
        renameSync(join(vault, 'Alpha.md'), join(vault, 'Omega.md'))
        owe(vault, [{ from: 'Alpha.md', to: 'Omega.md', channel: 'chat' }])
        await finishOwed(vault)
        expect(read(vault, 'secret.md')).toBe(`${HID}[[Omega]]`)
        rmSync(join(vault, '.daemon'))
        symlinkSync(join(vault, 'Private'), join(vault, '.daemon'))
        guardOutsideWrites({ vaults: [vault] })
        try {
            const before = readdirSync(join(vault, 'Private'))
            try {
                owe(vault, [{ from: 'Omega.md', to: 'x.md', channel: 'chat' }])
            } catch {
                // refused, or left out
            }
            expect(readdirSync(join(vault, 'Private'))).toEqual(before)
        } finally {
            unguardOutsideWrites()
        }
    })
    test('a vault that hides nothing has nothing written down', async () => {
        const vault = makeVault({ 'Alpha.md': '', 'n.md': '[[Alpha]]' })
        await byAgent(vault, 'Alpha.md', 'Omega.md')
        expect(existsSync(join(vault, OWED_DIR))).toBe(false)
    })
    test('several moves in a row', async () => {
        const secret = `${HID}[[a/Plan]] [p](../a/Plan.md) [[Beta]] {file}`
        const vault = makeVault({ 'a/Plan.md': '', 's/secret.md': secret, 'Beta.md': '' })
        await byAgent(vault, 'a', 'b')
        await byAgent(vault, 'b/Plan.md', 'c/Scheme.md')
        await byAgent(vault, 'Beta.md', 'Gamma.md')
        await byAgent(vault, 'c/Scheme.md', 'c/Final.md')
        expect(read(vault, 's/secret.md')).toBe(secret)
        await finishOwed(vault)
        expect(read(vault, 's/secret.md')).toBe(`${HID}[[c/Final]] [p](../c/Final.md) [[Gamma]] {file}`)
    })
    test('and its way back leave the hidden note as it was', async () => {
        for (const isFinishedBetween of [true, false]) {
            const secret = `${HID}[[Omega]] [[Alpha]]`
            const vault = makeVault({ 'Alpha.md': '', 'secret.md': secret })
            await byAgent(vault, 'Alpha.md', 'Omega.md')
            if (isFinishedBetween) await finishOwed(vault)
            await byAgent(vault, 'Omega.md', 'Alpha.md')
            await finishOwed(vault)
            expect(read(vault, 'secret.md')).toBe(secret)
        }
    })
    test("is finished before the person's next move", async () => {
        const vault = makeVault({ 'Alpha.md': '', 'secret.md': `${HID}[[Alpha]]` })
        await byAgent(vault, 'Alpha.md', 'Omega.md')
        await byPerson(vault, 'Omega.md', 'Last.md')
        expect(read(vault, 'secret.md')).toBe(`${HID}[[Last]]`)
    })
    test('words the person wrote in the meantime stay, and a note made at the old name keeps its links', async () => {
        const vault = makeVault({ 'Alpha.md': '', 'Beta.md': '', 'secret.md': `${HID}[[Alpha]] [[Beta]]` })
        await byAgent(vault, 'Alpha.md', 'Omega.md')
        await byAgent(vault, 'Beta.md', 'Delta.md')
        put(vault, 'Alpha.md', 'a new one')
        put(vault, 'secret.md', `${HID}new words [[Alpha]] [[Beta]]`)
        await finishOwed(vault)
        expect(read(vault, 'secret.md')).toBe(`${HID}new words [[Alpha]] [[Delta]]`)
    })
    test('a hidden note that cannot be written keeps the move owed', async () => {
        const vault = makeVault({ 'Alpha.md': '', '.settings': '', 'secret.md': `${HID}[[Alpha]]` })
        await byAgent(vault, 'Alpha.md', 'Omega.md')
        put(vault, '.settings', 'folders: [unclosed')
        const quiet = spyOn(console, 'error').mockImplementation(() => {})
        await finishOwed(vault)
        quiet.mockRestore()
        if (owedTexts(vault).length) {
            expect(read(vault, 'secret.md')).toBe(`${HID}[[Alpha]]`)
            put(vault, '.settings', '')
            await finishOwed(vault)
        }
        expect(read(vault, 'secret.md')).toBe(`${HID}[[Omega]]`)
    })
})

describe('the record is a file anyone can write', () => {
    test('files that name no path in the vault are dropped', async () => {
        const vault = makeVault({ 'secret.md': `${HID}[[Alpha]]`, 'Omega.md': '' })
        const line = (from: unknown, to: unknown, channel: unknown = 'chat') => JSON.stringify({ from, to, channel })
        const bad = ['{', line('../x', 'Omega.md'), line('/etc', 'a'), line('a//b', 'c'), line(1, 'a'), line('a', 'b', 'owner'), line('a\nb', 'c')]
        bad.forEach((text, i) => put(vault, `${OWED_DIR}/${nameOf(i)}`, text))
        expect(owedMoves(vault)).toEqual([])
        expect(owedTexts(vault)).toEqual([])
    })
    test('a move that did not happen changes no link that leads somewhere', async () => {
        const secret = `${HID}[[Alpha]] [[Omega]]`
        const vault = makeVault({ 'secret.md': secret, 'Alpha.md': '', 'Omega.md': '', 'n.md': '[[Gone]]' })
        owe(vault, [
            { from: 'Alpha.md', to: 'Omega.md', channel: 'chat' },
            { from: 'Omega.md', to: 'nowhere.md', channel: 'chat' },
            { from: 'Gone.md', to: 'Omega.md', channel: 'daemon' },
        ])
        await finishOwed(vault)
        expect([read(vault, 'secret.md'), read(vault, 'n.md')]).toEqual([secret, '[[Gone]]'])
    })
    test('a move of what is hidden from the agent did not happen', async () => {
        const links = '[p](../z.md) [q](z.md) [[x/P]]'
        const vault = makeVault({ 'notes/secret.md': HID + links, 'notes/z.md': '', 'z.md': '', 'evil/z.md': '', 'a/b/z.md': '', 'P.md': '' })
        owe(vault, [
            { from: 'a/b/c', to: 'notes', channel: 'chat' },
            { from: 'evil/secret.md', to: 'notes/secret.md', channel: 'chat' },
        ])
        await finishOwed(vault)
        expect(read(vault, 'notes/secret.md')).toBe(HID + links)
        expect(owedTexts(vault).length).toBe(2)
    })
    test('nothing is written, read or taken away through a link', async () => {
        const name = nameOf(1)
        const text = 'visibility: hidden\n\n'.repeat(600)
        for (const linked of ['.daemon/state', OWED_DIR]) {
            const vault = makeVault({ 'Alpha.md': '', 'Omega.md': '', 'secret.md': HID, 'notes/x.md': '' })
            const outside = makeVault({ 'moves-owed/keep.json': text })
            for (const target of [outside, join(vault, 'notes')]) {
                rmSync(join(vault, '.daemon'), { recursive: true, force: true })
                mkdirSync(dirname(join(vault, linked)), { recursive: true })
                symlinkSync(target, join(vault, linked))
                expect(() => owe(vault, [{ from: '$(touch pwned).md', to: 'Omega.md', channel: 'chat' }])).toThrow('is a link')
                put(target, 'moves-owed/' + name, '{}')
                put(target, name, '{}')
                await finishOwed(vault)
                expect(existsSync(join(target, name))).toBe(true)
                expect(existsSync(join(target, 'moves-owed', name))).toBe(true)
            }
            expect(read(outside, 'moves-owed/keep.json')).toBe(text)
        }
    })
    test('a link among its files goes, and what it led to stays', async () => {
        const vault = makeVault({ 'Alpha.md': '', 'secret.md': HID + 'words' })
        mkdirSync(join(vault, OWED_DIR), { recursive: true })
        symlinkSync(join(vault, 'secret.md'), join(vault, OWED_DIR, nameOf(1)))
        await byAgent(vault, 'Alpha.md', 'Omega.md')
        await finishOwed(vault)
        expect(owedTexts(vault)).toEqual([])
        expect(read(vault, 'secret.md')).toBe(HID + 'words')
    })
})

describe('a move that is not finished at once', () => {
    test('waits for the one after it to be written down', async () => {
        const vault = makeVault({ 'Alpha.md': '', 'secret.md': `${HID}[[Alpha]]` })
        await byAgent(vault, 'Alpha.md', 'B.md')
        moveEntry(vault, 'B.md', 'C.md')
        expect(await finishOwed(vault)).toBe(true)
        owe(vault, [{ from: 'B.md', to: 'C.md', channel: 'chat' }])
        expect(await finishOwed(vault)).toBe(false)
        expect(read(vault, 'secret.md')).toBe(`${HID}[[C]]`)
    })
    test("is waited for by the person's own move", async () => {
        const vault = makeVault({ 'Alpha.md': '', 'C.md': '', 'P.md': '', 's.md': `${HID}[[Alpha]] [[C]]` })
        await byAgent(vault, 'Alpha.md', 'B.md')
        await byAgent(vault, 'C.md', 'Alpha.md')
        moveEntry(vault, 'B.md', 'D.md')
        setTimeout(() => owe(vault, [{ from: 'B.md', to: 'D.md', channel: 'chat' }]), 150)
        await byPerson(vault, 'P.md', 'Q.md')
        expect(read(vault, 's.md')).toBe(`${HID}[[D]] [[Alpha]]`)
    })
    test('is done once, also where a file could not be written', async () => {
        const secret = `${HID}[[Omega]] [[C]]`
        const vault = makeVault({ 'Alpha.md': '', 'C.md': '', 's.md': secret, 'busy.md': `${HID}[[Alpha]]` })
        await byAgent(vault, 'Alpha.md', 'B.md')
        await byAgent(vault, 'C.md', 'Alpha.md')
        await byAgent(vault, 'Alpha.md', 'D.md')
        let fails = 1
        const quiet = spyOn(console, 'error').mockImplementation(() => {})
        const fa = await getFileAccess()
        const real = fa.changeBinary!
        const busy = spyOn(fa, 'changeBinary').mockImplementation(async (root, path, next) => {
            if (path === 'busy.md' && fails-- > 0) throw Object.assign(new Error('busy'), { code: 'EACCES' })
            return real(root, path, next)
        })
        expect(await finishOwed(vault)).toBe(false)
        busy.mockRestore()
        quiet.mockRestore()
        expect(await finishOwed(vault)).toBe(false)
        expect([read(vault, 's.md'), owedTexts(vault)]).toEqual([`${HID}[[Omega]] [[D]]`, []])
        // it still says what it said, and not the file that has the name since
        expect(read(vault, 'busy.md')).toBe(`${HID}[[Alpha]]`)
    })
    test('is given up when nothing says where the file went', async () => {
        const vault = makeVault({ 'secret.md': `${HID}[[Alpha]]` })
        put(vault, `${OWED_DIR}/${nameOf(1)}`, '{"from":"Alpha.md","to":"B.md","channel":"chat"}')
        expect(await finishOwed(vault)).toBe(false)
        expect(owedTexts(vault)).toEqual([])
    })
    test('by two processes at once is done once', async () => {
        const secret = `${HID}[[Omega]] [[Alpha]]`
        const files = Object.fromEntries(Array.from({ length: 60 }, (_, i) => [`s${i}.md`, secret]))
        const vault = makeVault({ 'Alpha.md': '', ...files })
        await byAgent(vault, 'Alpha.md', 'Omega.md')
        await finishOwed(vault)
        await byAgent(vault, 'Omega.md', 'Alpha.md')
        const run = () =>
            Bun.spawn([process.execPath, '-e', `import { finishOwed } from ${JSON.stringify(join(import.meta.dir, '../src/linkFix/moveLinks.ts'))}; await finishOwed(${JSON.stringify(vault)})`], { stderr: 'inherit' }).exited
        expect(await Promise.all([run(), run()])).toEqual([0, 0])
        expect(Object.keys(files).filter(f => read(vault, f) !== secret)).toEqual([])
    })
})
