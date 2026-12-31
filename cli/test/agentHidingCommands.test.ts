import { afterEach, beforeEach, expect, spyOn, test } from 'bun:test'
import { existsSync, mkdirSync, readFileSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { tempDir } from '../../core/test/helpers'
import { clearAppErrors, recordAppError } from '../../core/src/appErrors'
import { imageDescribeDeps } from '../../core/src/imageDescribe'
import { contentHash, loadSummaries, summariesFile } from '../../core/src/noteSummaryStore'
import { commands as feedback } from '../src/commands/feedback'
import { commands as linkWrites } from '../src/commands/linkWrites'
import { commands as sample } from '../src/commands/sample'
import { commands as update } from '../src/commands/update'
import { commands as errors } from '../src/commands/errors'
import { commands as exporting } from '../src/commands/export'
import { commands as images } from '../src/commands/image'
import { commands as importing } from '../src/commands/import'
import { commands as mods } from '../src/commands/mod'
import { commands as summaries } from '../src/commands/summary'
import { commands as themes } from '../src/commands/theme'

// A vault that hides one note: every command here works as with none hidden, without that note. Each `run` is
// called with the environment an agent's command has, past the gate.

const HIDDEN = 'Doctor Amsel moved the scan to Tuesday and wants the old films brought along'
const ENV = ['BISMUTH_VAULT', 'BISMUTH_AGENT_CHANNEL', 'BISMUTH_MCP_CHANNEL'] as const
const saved = Object.fromEntries(ENV.map(k => [k, process.env[k]]))
const cwd = process.cwd()

let vault: string
let out: string

function put(rel: string, text: string | Uint8Array, base = vault) {
    mkdirSync(dirname(join(base, rel)), { recursive: true })
    writeFileSync(join(base, rel), text)
}

beforeEach(() => {
    vault = realpathSync(tempDir('bismuth-hiding-commands-'))
    out = realpathSync(tempDir('bismuth-hiding-out-'))
    put('.settings', 'folderVisibility:\n  Private: hidden\n')
    put('Diary.md', `---\nvisibility: hidden\n---\n${HIDDEN}\n`)
    put('Private/Keys.md', 'the spare key sits under the third stone by the garden door\n')
    put('open.md', '# Open\nbuy milk and bread\n\n![[Diary]]\n![[Gone]]\n![[Private/pic.png]]\n')
    put('Private/pic.png', new Uint8Array([137, 80, 78, 71]))
    symlinkSync(join(vault, 'Diary.md'), join(vault, 'shortcut.md'))
    for (const k of ENV) delete process.env[k]
    process.env.BISMUTH_AGENT_CHANNEL = 'chat'
    process.env.BISMUTH_VAULT = vault
    process.chdir(out)
})
afterEach(() => {
    process.chdir(cwd)
    for (const k of ENV)
        if (saved[k] === undefined) delete process.env[k]
        else process.env[k] = saved[k]
    clearAppErrors()
})

/** What a command printed, and how it ended: `fail` throws the message here instead of ending the process. */
async function run(command: { run(args: string[]): unknown }, args: string[]): Promise<{ printed: string; failed?: string }> {
    const printed: string[] = []
    const errored: string[] = []
    const log = spyOn(console, 'log').mockImplementation((...l) => void printed.push(l.join(' ')))
    const err = spyOn(console, 'error').mockImplementation(l => void errored.push(String(l)))
    const exit = spyOn(process, 'exit').mockImplementation((() => {
        throw new Error(errored.join('\n'))
    }) as never)
    const code = process.exitCode
    try {
        await command.run(args)
        return { printed: printed.join('\n') }
    } catch (e) {
        return { printed: printed.join('\n'), failed: (e as Error).message }
    } finally {
        process.exitCode = code ?? 0
        log.mockRestore()
        err.mockRestore()
        exit.mockRestore()
    }
}

const json = async (command: { run(args: string[]): unknown }, args: string[]) => {
    const r = await run(command, args)
    expect(r.failed).toBeUndefined()
    return JSON.parse(r.printed)
}

const exportTo = async (file: string, format = 'md') => {
    const at = join(out, `x.${format}`)
    const r = await run(exporting.export!, [file, '--format', format, '--out', at, '--vault', vault])
    return { ...r, text: r.failed ? '' : readFileSync(at, 'utf8') }
}

test('export: a visible note exports, and what it embeds reads as a missing target does', async () => {
    const md = await exportTo('open.md')
    expect(md.text).toContain('buy milk')
    expect(md.text).not.toContain('Amsel')
    const html = await exportTo('open.md', 'html')
    expect(html.text).toContain('buy milk')
    expect(html.text).not.toContain('Amsel')
})

test('export: a link to the hidden note reads exactly as a file that is not there', async () => {
    const linked = await exportTo('shortcut.md')
    const absent = await exportTo('absent.md')
    expect(linked.failed).toBeDefined()
    expect(linked.failed!.replace('shortcut.md', 'absent.md')).toBe(absent.failed!)
})

test('export: a base leaves the hidden notes out of its rows, and a hidden base has none', async () => {
    put('all.md', '---\ntype: base\nsource: notes\nview: table\n---\n')
    const rows = await exportTo('all.md', 'csv')
    expect(rows.text).toContain('open')
    expect(rows.text).not.toContain('Diary')
    expect(rows.text).not.toContain('Keys')
    put('Private/h.md', '---\ntype: base\nview: table\n---\n\n| a |\n| - |\n| secretcell |\n')
    put('over.md', '---\ntype: base\nsource: "[[Private/h]]"\nview: table\n---\n')
    put('gone.md', '---\ntype: base\nsource: "[[Private/gone]]"\nview: table\n---\n')
    expect((await exportTo('over.md', 'csv')).text).toBe((await exportTo('gone.md', 'csv')).text)
})

test('export: the output never lands on a hidden note', async () => {
    for (const at of [join(vault, 'shortcut.md'), join(vault, 'Private/new.md')]) {
        const r = await run(exporting.export!, ['open.md', '--out', at, '--vault', vault])
        expect(r.failed).toContain('off-limits')
    }
    expect(readFileSync(join(vault, 'Diary.md'), 'utf8')).toContain(HIDDEN)
    expect(existsSync(join(vault, 'Private/new.md'))).toBe(false)
})

test('export: a drawing link into a hidden folder reads as a drawing that is not there', async () => {
    put('Private/secret.draw', '{}\n')
    symlinkSync(join(vault, 'Private/secret.draw'), join(vault, 'linked.draw'))
    const message = async (file: string) =>
        (await run(exporting.export!, [file, '--out', join(out, 'd.png'), '--vault', vault])).failed?.replace(file, '*')
    expect(await message('linked.draw')).toBe((await message('absent.draw'))!)
    expect(existsSync(join(out, 'd.png'))).toBe(false)
})

test('theme: a plain custom theme works', async () => {
    put('.themes/mine.yaml', 'label: Mine\nextends: ink\n')
    const listed = await json(themes['theme list']!, ['--vault', vault])
    expect(listed.themes.map((t: { name: string }) => t.name)).toContain('mine')
    expect((await run(themes['theme validate']!, ['mine', '--vault', vault])).failed).toBeUndefined()
})

test('theme: a theme folder that leads into a hidden one reads as no custom themes', async () => {
    put('Private/looks/secretname.yaml', 'label: X\nextends: ink\n')
    symlinkSync(join(vault, 'Private/looks'), join(vault, '.themes'))
    const listed = await json(themes['theme list']!, ['--vault', vault])
    expect(listed.themes.map((t: { name: string }) => t.name)).not.toContain('secretname')
    expect((await run(themes['theme show']!, ['secretname', '--vault', vault])).failed).toContain('unknown theme')
})

test('theme: a theme file that is a link to the hidden note is never read', async () => {
    mkdirSync(join(vault, '.themes'))
    symlinkSync(join(vault, 'Diary.md'), join(vault, '.themes/leak.yaml'))
    for (const [name, args] of [
        ['theme list', []],
        ['theme show', ['leak']],
        ['theme validate', []],
        ['theme create', ['leak', '--force']],
        ['theme use', ['leak']],
    ] as const) {
        const r = await run(themes[name]!, [...args, '--vault', vault])
        expect(r.printed + (r.failed ?? '')).not.toContain('Amsel')
    }
    expect(readFileSync(join(vault, 'Diary.md'), 'utf8')).toContain(HIDDEN)
    const file = await run(themes['theme use']!, ['dark', '--file', 'shortcut.md', '--vault', vault])
    expect(file.failed).toBeDefined()
})

const manifest = (id: string, permissions: string[]) =>
    JSON.stringify({ id, name: id, description: 'd', version: '1.0.0', entry: 'main.js', permissions, adds: {} })

test('mod: an agent switches each on, one that reads notes without the hidden ones; a linked one is not there', async () => {
    for (const [id, perms] of [['reader', ['notes:read']], ['plain', []]] as const) {
        put(`.mods/${id}/mod.json`, manifest(id, [...perms]))
        put(`.mods/${id}/main.js`, '')
    }
    put('.mods/leak/main.js', '')
    symlinkSync(join(vault, 'Diary.md'), join(vault, '.mods/leak/mod.json'))
    const listed = await run(mods['mod list']!, ['--vault', vault])
    expect(JSON.parse(listed.printed).map((m: { id: string }) => m.id)).toEqual(['plain', 'reader'])
    expect((await run(mods['mod check']!, ['leak', '--vault', vault])).failed).toContain('no mod named leak')

    expect(await json(mods['mod enable']!, ['reader', '--vault', vault])).toMatchObject({ state: 'on', limited: true })
    expect((await json(mods['mod enable']!, ['plain', '--vault', vault])).enabled).toBe(true)
    expect((await json(mods['mod disable']!, ['plain', '--vault', vault])).enabled).toBe(false)

    delete process.env.BISMUTH_AGENT_CHANNEL
    // the person's own switch is the yes to the hidden ones too
    const own = await json(mods['mod enable']!, ['reader', '--vault', vault])
    expect(own.enabled).toBe(true)
    expect(own.limited).toBeUndefined()
})

test('image describe: a hidden image, or one with a hidden companion, reads as a missing one', async () => {
    put('seen.png', new Uint8Array([137, 80, 78, 71]))
    put('seen.png.md', `---\nvisibility: hidden\n---\n${HIDDEN}\n`)
    symlinkSync(join(vault, 'Private/pic.png'), join(vault, 'linked.png'))
    const message = async (file: string) => (await run(images['image describe']!, [file, '--vault', vault])).failed!.replace(file, '*')
    const absent = await message('absent.png')
    for (const file of ['Private/pic.png', 'seen.png', 'linked.png']) expect(await message(file)).toBe(absent)
})

test('image describe: a visible image is described beside the hidden ones', async () => {
    put('plain.png', new Uint8Array([137, 80, 78, 71]))
    const saved = imageDescribeDeps.describe
    imageDescribeDeps.describe = async () => 'a red square'
    try {
        const done = await json(images['image describe']!, ['plain.png', '--vault', vault])
        expect(done.description).toBe('a red square')
        expect(readFileSync(join(vault, 'plain.png.md'), 'utf8')).toContain('a red square')
    } finally {
        imageDescribeDeps.describe = saved
    }
})

test('the person\'s own commands stay the person\'s', async () => {
    for (const [command, args] of [
        [update['update apply'], []],
        [update['update switch'], []],
        [update['update cancel'], []],
        [feedback['feedback send'], ['--title', 't', '--body', 'b']],
        [sample.sample, [join(out, 'sample')]],
        [linkWrites['link-writes list'], []],
        [linkWrites['link-writes allow'], [join(out, 'x')]],
        [linkWrites['link-writes forget'], [join(out, 'x')]],
    ] as const) {
        const r = await run(command!, [...args, '--vault', vault])
        expect(r.failed).toMatch(/owner-only|person's own/)
        expect(r.printed).toBe('')
    }
})

test('summary build: the stored summaries stay, and only visible notes are counted', async () => {
    const notes = ['open.md']
    const entry = (path: string, text: string) => JSON.stringify({ path, hash: contentHash(text), summary: `about ${path}`, points: [] })
    mkdirSync(dirname(summariesFile(vault)), { recursive: true })
    writeFileSync(
        summariesFile(vault),
        [...notes.map(p => entry(p, readFileSync(join(vault, p), 'utf8'))), entry('Diary.md', 'older text')].join('\n') + '\n',
    )
    const built = await json(summaries['summary build']!, ['--json', '--vault', vault])
    expect(built).toMatchObject({ total: 1, unchanged: 1, summarised: 0, removed: 0, failed: 0 })
    expect([...(await loadSummaries(vault)).keys()].sort()).toEqual(['Diary.md', 'open.md'])
    expect((await run(summaries['summary show']!, ['Diary.md', '--vault', vault])).failed).toContain('not found')
})

test('errors: an entry reads in full unless it names or quotes the hidden note', async () => {
    recordAppError({ kind: 'error', message: 'open.md failed to draw', vault }, new Date('2026-12-01T00:00:00Z'))
    recordAppError({ kind: 'error', message: `bad line: ${HIDDEN}`, vault }, new Date('2026-12-02T00:00:00Z'))
    const read = await json(errors.errors!, ['--vault', vault])
    expect(read.map((e: { message: string }) => e.message)).toEqual(['open.md failed to draw', expect.stringContaining('withheld')])
    expect(JSON.stringify(read)).not.toContain('Amsel')
})

test('import obsidian: a source outside works, hidden files are not copied, and no copy lands in a hidden folder', async () => {
    const source = realpathSync(tempDir('bismuth-hiding-source-'))
    put('a.md', 'hello\n', source)
    const done = await run(importing['import obsidian']!, [source, '--out', join(out, 'copy')])
    expect(done.failed).toBeUndefined()
    expect(readFileSync(join(out, 'copy/a.md'), 'utf8')).toContain('hello')

    const into = await run(importing['import obsidian']!, [source, '--out', join(vault, 'Private/copy')])
    expect(into.failed).toContain('off-limits')
    expect(existsSync(join(vault, 'Private/copy'))).toBe(false)

    const from = await run(importing['import obsidian']!, [vault, '--out', join(out, 'vault-copy')])
    expect(from.failed).toContain('off-limits')
    expect(existsSync(join(out, 'vault-copy/Diary.md'))).toBe(false)
})
