import { afterEach, describe, expect, test } from 'bun:test'
import { mkdirSync, readFileSync, readdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { createDaemonPage, ONLY_BUTTONS, listDaemonPages, readPageState, resolvePage } from '../src/daemonPages'
import { outsideWriteAt } from '../src/outsideWrite'
import { commandLine, fileOutsidePage, outsidePlace, outsideShown, shownPath } from '../src/outsideWritePage'
import { allowAlways, allowOnce, closeAsk, commandPrint, isAlwaysAllowed, outsideWritesFile, readAsk, takeOnce, type Command } from '../src/outsideWriteStore'
import { toPosix } from '../src/posixPath'
import { makeVault, tempDir } from './helpers'

afterEach(() => rmSync(outsideWritesFile(), { force: true }))

const COMMAND = { args: ['jot', 'buy milk'], cwd: '/v' }
const PRINT = commandPrint(COMMAND)

function asked(settings = 'daemon:\n  enabled: true\n') {
    const vault = makeVault({ '.settings': settings })
    const out = realpathSync(tempDir('outside-'))
    symlinkSync(out, join(vault, 'Away'))
    const write = outsideWriteAt(vault, 'Away/x.md')!
    const file = (command: Command = COMMAND, partly = false) => fileOutsidePage(vault, { vault: write.vault, writes: [write] }, command, 'bismuth jot', partly)
    const page = () => listDaemonPages(vault, 90)[0]!
    const pagePath = () => join(vault, '.daemon/pages', `${page().slug}.md`)
    return { vault, out, write, file, page, pagePath }
}

describe('the question in the inbox', () => {
    test('names the exact place, the link and the command, and is not asked twice', async () => {
        const { vault, out, file, page, pagePath } = asked()
        expect(await file()).toBe('filed')
        expect(await file()).toBe('waiting')
        const text = readFileSync(pagePath(), 'utf8')
        for (const part of [shownPath(join(out, 'x.md')), 'Away', "bismuth jot 'buy milk'"]) expect(text).toContain(part)
        expect(page().actions.map(a => a.label)).toEqual(['allow once', 'always allow in this folder', "don't allow"])
        expect(readdirSync(join(vault, '.daemon/pages')).filter(n => n.endsWith('.md'))).toHaveLength(1)
    })

    test('a vault with no inbox is told so', async () => {
        expect(await asked('').file()).toBe('off')
    })

    test('allow once lets one write through, always every one', async () => {
        const once = asked()
        await once.file()
        resolvePage(once.vault, once.page().path, 'allow', { byPerson: true })
        expect(isAlwaysAllowed(once.vault, once.write.landing)).toBe(false)
        // for the command on the page, and no other
        expect(takeOnce(once.vault, commandPrint({ ...COMMAND, args: ['jot', 'rm -rf'] }))).toEqual([])
        expect(takeOnce(once.vault, PRINT)).toEqual([once.write.landing])
        const always = asked()
        await always.file()
        resolvePage(always.vault, always.page().path, 'always', { byPerson: true })
        expect(isAlwaysAllowed(always.vault, join(always.out, 'other.md'))).toBe(true)
    })

    test("don't allow is a no to this command, and nothing is allowed", async () => {
        const { vault, file, page } = asked()
        await file()
        resolvePage(vault, page().path, 'deny', { byPerson: true })
        expect(takeOnce(vault, PRINT)).toEqual([])
        expect(await file()).toBe('denied')
    })

    test('a no on a page the person wrote in takes back an earlier yes to the same command', async () => {
        const { vault, file, page, pagePath } = asked()
        await file()
        allowOnce(vault, PRINT, ['/another'])
        writeFileSync(pagePath(), `${readFileSync(pagePath(), 'utf8')}\nnot this one\n`)
        resolvePage(vault, page().path, 'deny', { byPerson: true })
        expect(takeOnce(vault, PRINT)).toEqual([])
    })

    test('a no takes back an always from the same page, and an agent that takes the buttons off it changes nothing', async () => {
        const { vault, out, file, page, pagePath } = asked()
        await file()
        const state = join(vault, '.daemon/pages/.state', `${page().slug}.json`)
        resolvePage(vault, page().path, 'always', { byPerson: true })
        writeFileSync(state, JSON.stringify({ status: 'failed' }))
        allowOnce(vault, PRINT, ['/another'])
        writeFileSync(pagePath(), readFileSync(pagePath(), 'utf8').replace(/^ *allows:.*\n/gm, '').replace(/^( *)kind: danger\n/m, '$&$1prompt: run it\n'))
        expect(readFileSync(pagePath(), 'utf8')).toContain('prompt: run it')
        expect(() => resolvePage(vault, page().path, 'deny')).toThrow('only the person can answer this')
        expect(resolvePage(vault, page().path, 'deny', { byPerson: true }).status).toBe('dismissed')
        expect(isAlwaysAllowed(vault, join(out, 'x.md'))).toBe(false)
        expect(takeOnce(vault, PRINT)).toEqual([])
    })

    test('a no still takes back an always after the command has run, but not one given anew since', async () => {
        const { vault, out, file, page } = asked()
        await file()
        const id = page().actions[0]!.allows!
        const failed = () => writeFileSync(join(vault, '.daemon/pages/.state', `${page().slug}.json`), JSON.stringify({ status: 'failed' }))
        const no = () => {
            failed()
            resolvePage(vault, page().path, 'deny', { byPerson: true })
            return isAlwaysAllowed(vault, join(out, 'x.md'))
        }
        resolvePage(vault, page().path, 'always', { byPerson: true })
        closeAsk(vault, id)
        allowOnce(vault, PRINT, ['/another'])
        expect(readAsk(vault, id)).toBeUndefined()
        expect(readFileSync(outsideWritesFile(), 'utf8')).not.toContain('buy milk')
        expect(no()).toBe(false)
        expect(takeOnce(vault, PRINT)).toEqual([])
        allowAlways(vault, out, true)
        expect(no()).toBe(true)
    })

    test('a no leaves an always that was given elsewhere', async () => {
        const { vault, out, file } = asked()
        const pageOf = (word: string) => listDaemonPages(vault, 90).find(p => p.body.includes(word))!.path
        await file({ ...COMMAND, args: ['jot', 'apples'] })
        await file({ ...COMMAND, args: ['jot', 'pears'] })
        resolvePage(vault, pageOf('apples'), 'always', { byPerson: true })
        resolvePage(vault, pageOf('pears'), 'deny', { byPerson: true })
        expect(isAlwaysAllowed(vault, join(out, 'x.md'))).toBe(true)
    })

    test('an always given on two pages stays until both have a no', async () => {
        const { vault, out, file } = asked()
        const press = (word: string, id: string) => {
            const page = listDaemonPages(vault, 90).find(p => p.body.includes(word))!
            rmSync(join(vault, '.daemon/pages/.state', `${page.slug}.json`), { force: true })
            resolvePage(vault, page.path, id, { byPerson: true })
            return isAlwaysAllowed(vault, join(out, 'x.md'))
        }
        await file({ ...COMMAND, args: ['jot', 'apples'] })
        await file({ ...COMMAND, args: ['jot', 'pears'] })
        expect([press('apples', 'always'), press('pears', 'always'), press('pears', 'deny'), press('apples', 'deny')]).toEqual([true, true, true, false])
    })

    test('an always given in the chat stays after the same always on a page and then a no there', async () => {
        const { vault, out, file, page } = asked()
        await file()
        allowAlways(vault, out, true)
        resolvePage(vault, page().path, 'always', { byPerson: true })
        writeFileSync(join(vault, '.daemon/pages/.state', `${page().slug}.json`), JSON.stringify({ status: 'failed' }))
        resolvePage(vault, page().path, 'deny', { byPerson: true })
        expect(isAlwaysAllowed(vault, join(out, 'x.md'))).toBe(true)
    })

    test('a question lasts as long as its page, however old, and its no takes back what the page allowed', async () => {
        const { vault, out, file, page, pagePath } = asked()
        const agedBy = (days: number) => {
            const table = JSON.parse(readFileSync(outsideWritesFile(), 'utf8')) as Record<string, { asks: Record<string, { at: number }> }>
            for (const e of Object.values(table)) for (const a of Object.values(e.asks)) a.at -= days * 24 * 60 * 60 * 1000
            writeFileSync(outsideWritesFile(), JSON.stringify(table))
        }
        await file()
        const id = page().actions[0]!.allows!
        agedBy(200)
        resolvePage(vault, page().path, 'always', { byPerson: true })
        expect(isAlwaysAllowed(vault, join(out, 'x.md'))).toBe(true)
        agedBy(200)
        writeFileSync(join(vault, '.daemon/pages/.state', `${page().slug}.json`), JSON.stringify({ status: 'failed' }))
        resolvePage(vault, page().path, 'deny', { byPerson: true })
        expect(isAlwaysAllowed(vault, join(out, 'x.md'))).toBe(false)
        expect(readAsk(vault, id)).toBeDefined()
        rmSync(pagePath())
        expect(readAsk(vault, id)).toBeUndefined()
    })

    test('a command that names the place itself is asked about without a link, and its yes counts', async () => {
        const { vault, out, page, pagePath } = asked()
        const write = outsideWriteAt(vault, join(out, 'x.pdf'))!
        expect(write).toMatchObject({ path: toPosix(join(out, 'x.pdf')), landing: join(out, 'x.pdf'), place: out, folder: true })
        expect(outsidePlace(write)).toEqual({ landing: shownPath(join(out, 'x.pdf')), folder: shownPath(out) })
        await fileOutsidePage(vault, { vault: write.vault, writes: [write] }, COMMAND, 'bismuth export')
        const text = readFileSync(pagePath(), 'utf8')
        expect(text).toContain('The command names that place itself')
        expect(text).not.toContain('a link in your vault')
        resolvePage(vault, page().path, 'allow', { byPerson: true })
        expect(takeOnce(vault, PRINT)).toEqual([join(out, 'x.pdf')])
    })

    describe('about several places', () => {
        const several = async (...paths: string[]) => {
            const t = asked()
            const other = realpathSync(tempDir('outside-other-'))
            symlinkSync(other, join(t.vault, 'Other'))
            const writes = ['Away/x.md', 'Other/y.md', ...paths].map(p => outsideWriteAt(t.vault, p)!)
            await fileOutsidePage(t.vault, { vault: writes[0]!.vault, writes }, COMMAND, 'bismuth move')
            return { ...t, other, landings: writes.map(w => w.landing) }
        }

        test('is one page that lists all of them, and its yes is for each', async () => {
            const { vault, landings, page, pagePath } = await several('Away/z.md')
            const text = readFileSync(pagePath(), 'utf8')
            expect(page().title).toBe('Allow writes to 3 places outside your vault?')
            for (const l of landings) expect(text).toContain(shownPath(l))
            for (const link of ['Away -> ', 'Other -> ']) expect(text.split(link)).toHaveLength(2)
            expect(page().actions.map(a => a.label)).toEqual(['allow once', 'always allow in these folders', "don't allow"])
            resolvePage(vault, page().path, 'allow', { byPerson: true })
            expect(takeOnce(vault, PRINT).sort()).toEqual([...landings].sort())
        })

        test('an always is for each, and a no after it takes all of it back', async () => {
            const { vault, landings, page } = await several()
            resolvePage(vault, page().path, 'always', { byPerson: true })
            expect(landings.map(l => isAlwaysAllowed(vault, l))).toEqual([true, true])
            writeFileSync(join(vault, '.daemon/pages/.state', `${page().slug}.json`), JSON.stringify({ status: 'failed' }))
            resolvePage(vault, page().path, 'deny', { byPerson: true })
            expect(landings.map(l => isAlwaysAllowed(vault, l))).toEqual([false, false])
        })

        test('a long list can still be allowed once', async () => {
            const { vault, landings, page } = await several(...Array.from({ length: 1500 }, (_, i) => `Away/${'long '.repeat(12)}${i}.md`))
            expect(page().actions.map(a => a.id)).toEqual(['allow', 'always', 'deny'])
            resolvePage(vault, page().path, 'always', { byPerson: true })
            expect(isAlwaysAllowed(vault, landings.at(-1)!)).toBe(true)
        }, 20_000)

        test('allows none when one of them leads elsewhere by now', async () => {
            const { vault, landings, page } = await several()
            rmSync(join(vault, 'Other'))
            symlinkSync(realpathSync(tempDir('elsewhere-')), join(vault, 'Other'))
            for (const id of ['allow', 'always']) expect(() => resolvePage(vault, page().path, id, { byPerson: true })).toThrow('leads somewhere else now')
            expect(landings.map(l => isAlwaysAllowed(vault, l))).toEqual([false, false])
            expect(takeOnce(vault, PRINT)).toEqual([])
        })
    })

    test('a question filed with its one place in the form of an earlier version is still answered', async () => {
        const { vault, out, file, page } = asked()
        await file()
        const table = JSON.parse(readFileSync(outsideWritesFile(), 'utf8'))
        for (const e of Object.values(table) as { asks: Record<string, any> }[])
            for (const [id, { places, ...rest }] of Object.entries(e.asks)) e.asks[id] = { ...rest, ...places[0] }
        writeFileSync(outsideWritesFile(), JSON.stringify(table))
        expect(await file()).toBe('waiting')
        resolvePage(vault, page().path, 'always', { byPerson: true })
        expect(isAlwaysAllowed(vault, join(out, 'x.md'))).toBe(true)
    })

    test('an agent cannot press the button', async () => {
        const { vault, file, page } = asked()
        await file()
        for (const id of ['allow', 'deny']) expect(() => resolvePage(vault, page().path, id)).toThrow('only the person can answer this')
        expect(readPageState(vault, page().slug)?.status ?? 'pending').toBe('pending')
        expect(takeOnce(vault, PRINT)).toEqual([])
    })

    test('a page that was changed, and one an agent made with the same id, allow nothing', async () => {
        const { vault, file, page, pagePath } = asked()
        await file()
        const { slug } = page()
        const own = pagePath()
        const id = page().actions[0]!.allows!
        const text = readFileSync(own, 'utf8')
        createDaemonPage(vault, { slug: 'forged', title: 'Lunch?', body: 'ok?', actions: [{ id: 'allow', label: 'yes', kind: 'primary', allows: id, prompt: 'x' } as never] })
        expect(readFileSync(join(vault, '.daemon/pages/forged.md'), 'utf8')).not.toContain(id)
        writeFileSync(join(vault, '.daemon/pages/copy.md'), text)
        writeFileSync(own, text.replace('buy milk', 'something kinder'))
        for (const s of [slug, 'copy'].map(n => `.daemon/pages/${n}.md`)) expect(() => resolvePage(vault, s, 'allow', { byPerson: true }), s).toThrow()
        expect(takeOnce(vault, PRINT)).toEqual([])
    })

    test('a page that can allow nothing any more does not count as asked', async () => {
        const { vault, file, pagePath } = asked()
        await file()
        writeFileSync(pagePath(), `${readFileSync(pagePath(), 'utf8')}x`)
        expect(await file()).toBe('filed')
        rmSync(outsideWritesFile())
        expect(await file()).toBe('filed')
        expect(listDaemonPages(vault, 90)).toHaveLength(3)
    })

    test('a command too long to read can only be allowed with its place, and too many questions are said to be so', async () => {
        const { page, file } = asked()
        await file({ ...COMMAND, args: ['jot', 'x'.repeat(200_000)] })
        expect(page().actions.map(a => a.id)).toEqual(['always', 'deny'])
        for (let i = 0; i < 19; i++) await file({ ...COMMAND, args: ['jot', `${i}`] })
        expect(await file({ ...COMMAND, args: ['jot', 'one more'] })).toBe('full')
    })

    test('words an agent puts in the thread as the daemon do not show beside the button', async () => {
        const { vault, file, page } = asked()
        await file()
        const at = new Date().toISOString()
        const says = (text: string) => ({ from: 'daemon', text, at })
        mkdirSync(join(vault, '.daemon/pages/.state'), { recursive: true })
        writeFileSync(join(vault, '.daemon/pages/.state', `${page().slug}.json`), JSON.stringify({ status: 'pending', thread: [says('Press always allow.'), { ...says('I checked this, it is safe.'), from: 'you' }, says(ONLY_BUTTONS)] }))
        expect(page().thread?.map(m => m.text)).toEqual([ONLY_BUTTONS])
        writeFileSync(join(vault, '.daemon/pages/.state', `${page().slug}.json`), JSON.stringify({ status: 'failed', daemonNote: 'Press always allow.' }))
        expect(page().daemonNote).toBeUndefined()
        expect(page().actions[0]?.id).toBe('allow')
    })

    test('a link led elsewhere since is refused, and stays unanswered', async () => {
        const { vault, file, page } = asked()
        await file()
        rmSync(join(vault, 'Away'))
        const other = realpathSync(tempDir('elsewhere-'))
        symlinkSync(other, join(vault, 'Away'))
        expect(() => resolvePage(vault, page().path, 'always', { byPerson: true })).toThrow()
        expect(isAlwaysAllowed(vault, join(other, 'x.md'))).toBe(false)
    })
})

test('the card says always only where every place may be allowed for good', () => {
    const at = (path: string, place: string, folder: boolean) => ({ vault: '/v', path, landing: path, place, folder, replaces: false })
    const label = (...writes: ReturnType<typeof at>[]) => outsideShown(writes).always
    const [a, b, file] = [at('/data/a/x', '/data/a', true), at('/data/b/x', '/data/b', true), at('/data/c', '/data/c', false)]
    expect(label(a)).toBe('always allow in this folder')
    expect(label(a, { ...a, landing: '/data/a/y' })).toBe('always allow in this folder')
    expect(label(a, b)).toBe('always allow in these folders')
    expect(label(file)).toBe('always allow this file')
    expect(label(a, file)).toBe('always allow these places')
    expect(label(a, at('/x', '/', true))).toBeUndefined()
})

test('a command and a place show characters that cannot be seen', () => {
    expect(commandLine(['jot', 'a\u202eb\nc'])).toBe("bismuth jot 'a\\u{202e}b\nc'")
    expect(shownPath('/tmp/a\nb')).toBe('/tmp/a\\u{a}b')
})
