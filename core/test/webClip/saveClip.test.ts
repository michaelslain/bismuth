// saveClip writes a converted page as a new note and never changes an existing file.
import { afterEach, beforeEach, expect, test } from 'bun:test'
import {
    existsSync,
    mkdirSync,
    readFileSync,
    readdirSync,
    symlinkSync,
    writeFileSync,
} from 'node:fs'
import { join } from 'node:path'
import { rmSync } from 'node:fs'
import { makeVault, tempDir } from '../helpers'
import { parseFrontmatter, parseFrontmatterData } from '../../src/frontmatter'
import { extractWikilinks } from '../../src/wikilinks'
import { extractEmbeds } from '../../src/embeds'
import { extractTags, INLINE_TAG_REGEX } from '../../src/tags'
import { parseComments } from '../../src/noteComments'
import { extractTasks } from '../../src/taskParse'
import { MEMORY_REF_RE } from '../../src/memoryRef'
import { saveClip, saveClipDeps } from '../../src/webClip/saveClip'
import { removeMade, safeFileName } from '../../src/newNoteFile'
import type { PageNote } from '../../src/webClip/pageToNote'

const real = { ...saveClipDeps }
let page: PageNote
let fetched: string[]

beforeEach(() => {
    page = { title: 'A page', markdown: 'Body text.', words: 2 }
    fetched = []
    saveClipDeps.fetchPage = async url => {
        fetched.push(url)
        return { html: '<p>x</p>', url: `${url}/final` }
    }
    saveClipDeps.pageToNote = async () => page
})
afterEach(() => {
    Object.assign(saveClipDeps, real)
    delete process.env.BISMUTH_AGENT_CHANNEL
})

const vaultWith = (files: Record<string, string> = {}) =>
    makeVault({ '.settings': '# s\n', ...files })

test('writes frontmatter in key order then the markdown, into the default folder', async () => {
    const v = vaultWith()
    page = {
        title: 'A page',
        author: 'Ann',
        site: 'Example',
        published: '2024-05-06',
        markdown: 'Body text.',
        words: 2,
    }
    const res = await saveClip(v, { url: 'https://example.com/a' })
    expect(res).toEqual({ path: 'clippings/A page.md', title: 'A page', words: 2 })
    const text = readFileSync(join(v, res.path), 'utf8')
    const yamlKeys = text.split('---')[1].match(/^\w+(?=:)/gm)
    expect(yamlKeys).toEqual(['title', 'source', 'author', 'site', 'published', 'saved'])
    const data = parseFrontmatterData(text.split('---')[1].trim())!
    expect(data.source).toBe('https://example.com/a/final')
    expect(String(data.saved)).toMatch(/^\d{4}-\d{2}-\d{2}$/)
    expect(text.endsWith('---\n\nBody text.\n')).toBe(true)
})

test('absent values are omitted and html in hand skips the fetch', async () => {
    const v = vaultWith()
    const res = await saveClip(v, { url: 'https://example.com/a', html: '<p>x</p>' })
    expect(fetched).toEqual([])
    const text = readFileSync(join(v, res.path), 'utf8')
    expect(text).not.toContain('author')
    expect(text).toContain('source: https://example.com/a\n')
})

test('a hostile title round-trips through the frontmatter', async () => {
    const title = 'Say "hi": a\n---\nb # c'
    const v = vaultWith()
    page = { title, markdown: 'x', words: 1 }
    const res = await saveClip(v, { url: 'https://example.com/' })
    const text = readFileSync(join(v, res.path), 'utf8')
    const end = text.indexOf('\n---\n', 4)
    expect(parseFrontmatterData(text.slice(4, end))!.title).toBe(title)
    expect(res.title).toBe(title)
})

test('--title overrides the page title; the setting names the folder; empty is the root', async () => {
    const v = vaultWith({ '.settings': 'clip:\n  folder: reading\n' })
    expect((await saveClip(v, { url: 'https://e.com/', title: ' Mine ' })).path).toBe('reading/Mine.md')
    const root = vaultWith({ '.settings': 'clip:\n  folder: ""\n' })
    expect((await saveClip(root, { url: 'https://e.com/' })).path).toBe('A page.md')
    expect((await saveClip(root, { url: 'https://e.com/', folder: 'a/b' })).path).toBe('a/b/A page.md')
})

test('file names are safe everywhere and fall back to the host', async () => {
    expect(safeFileName('a/b\\c:d*e?f"g<h>i|j#k^l[m]n')).toBe('a b c d e f g h i j k l m n')
    expect(safeFileName('  ..hi.. ')).toBe('hi')
    expect(safeFileName('nul')).toBe('nul_')
    expect(safeFileName('CON.txt')).toBe('CON.txt_')
    expect(safeFileName('a\u0001b\u007fc')).toBe('a b c')
    expect(safeFileName('???')).toBe('')
    const long = safeFileName('é'.repeat(300))
    expect(Array.from(long).length).toBeLessThanOrEqual(120)
    expect(Buffer.byteLength(long)).toBeLessThanOrEqual(230)
    expect(safeFileName('👨‍👩‍👧'.repeat(60)).length).toBeGreaterThan(0)
    expect(safeFileName('x'.repeat(130))).toHaveLength(120)

    const v = vaultWith()
    page = { title: '???', markdown: 'x', words: 1 }
    expect((await saveClip(v, { url: 'https://news.example.com/p' })).path).toBe(
        'clippings/news.example.com.md',
    )
})

test('a taken name gets 1, 2, and the old file is untouched', async () => {
    const v = vaultWith({ 'clippings/A page.md': 'old' })
    expect((await saveClip(v, { url: 'https://e.com/' })).path).toBe('clippings/A page 1.md')
    expect((await saveClip(v, { url: 'https://e.com/' })).path).toBe('clippings/A page 2.md')
    expect(readFileSync(join(v, 'clippings/A page.md'), 'utf8')).toBe('old')
})

test('20 concurrent saves over an existing note make 20 whole notes and keep the old bytes', async () => {
    const v = vaultWith({ 'clippings/A page.md': 'old bytes' })
    const results = await Promise.all(
        Array.from({ length: 20 }, () => saveClip(v, { url: 'https://e.com/' })),
    )
    expect(new Set(results.map(r => r.path)).size).toBe(20)
    expect(readFileSync(join(v, 'clippings/A page.md'), 'utf8')).toBe('old bytes')
    expect(readdirSync(join(v, 'clippings'))).toHaveLength(21)
    for (const r of results) {
        const text = readFileSync(join(v, r.path), 'utf8')
        expect(text.startsWith('---\ntitle: A page\n')).toBe(true)
        expect(text.endsWith('\n\nBody text.\n')).toBe(true)
    }
})

test('a folder cannot leave the vault or be a dot-folder, however spelled', async () => {
    const v = vaultWith()
    for (const folder of [
        '..', '../x', '/abs', 'a/../../x', '.settings', './.settings', 'a/../.daemon',
        '.trash/x', '.settings/', '..\\x', '.\\.settings', 'C:\\x', 'a/.hidden/b',
    ])
        await expect(saveClip(v, { url: 'https://e.com/', folder })).rejects.toMatchObject({
            code: 'NOTE_BAD_FOLDER',
        })
    expect(readFileSync(join(v, '.settings'), 'utf8')).toBe('# s\n')
})

test('a folder that links into a dot-folder is refused, and one the owner keeps outside the vault is written', async () => {
    const v = vaultWith({ '.daemon/keep': 'x' })
    const outside = tempDir('clip-outside-')
    symlinkSync(outside, join(v, 'out'))
    symlinkSync(join(v, '.daemon'), join(v, 'hidden'))
    await expect(saveClip(v, { url: 'https://e.com/', folder: 'hidden' })).rejects.toMatchObject({ code: 'NOTE_BAD_FOLDER' })
    const { path } = await saveClip(v, { url: 'https://e.com/', folder: 'out/sub' })
    expect(path).toStartWith('out/sub/')
    expect(readdirSync(join(outside, 'sub'))).toHaveLength(1)
})

test('a failure before the write leaves no file and no folder', async () => {
    const v = vaultWith()
    saveClipDeps.pageToNote = async () => {
        throw new Error('empty')
    }
    await expect(saveClip(v, { url: 'https://e.com/', folder: 'new/deep' })).rejects.toThrow('empty')
    saveClipDeps.fetchPage = async () => {
        throw new Error('down')
    }
    await expect(saveClip(v, { url: 'https://e.com/', folder: 'new/deep' })).rejects.toThrow('down')
    expect(existsSync(join(v, 'new'))).toBe(false)
    expect(existsSync(join(v, 'clippings'))).toBe(false)
    await expect(saveClip(v, { url: 'ftp://e.com/', html: 'x', folder: 'new' })).rejects.toMatchObject({
        code: 'CLIP_BAD_URL',
    })
    expect(existsSync(join(v, 'new'))).toBe(false)
})

test('removeMade takes away the folders a failed save created, and only empty ones', async () => {
    const v = vaultWith()
    mkdirSync(join(v, 'a/b/c'), { recursive: true })
    await removeMade(join(v, 'a/b/c'), join(v, 'a'))
    expect(existsSync(join(v, 'a'))).toBe(false)
    mkdirSync(join(v, 'x/y/z'), { recursive: true })
    writeFileSync(join(v, 'x/y/keep.md'), 'k')
    await removeMade(join(v, 'x/y/z'), join(v, 'x'))
    expect(existsSync(join(v, 'x/y/z'))).toBe(false)
    expect(readFileSync(join(v, 'x/y/keep.md'), 'utf8')).toBe('k')
    await removeMade(join(v, 'x'), undefined)
    expect(existsSync(join(v, 'x'))).toBe(true)
})

test('an agent is refused a hidden folder and a hidden path, before anything is fetched', async () => {
    const v = vaultWith({
        '.settings': 'folderVisibility:\n  secret: hidden\n',
        'secret/n.md': 'x',
    })
    process.env.BISMUTH_AGENT_CHANNEL = 'chat'
    await expect(saveClip(v, { url: 'https://e.com/', folder: 'secret' })).rejects.toMatchObject({
        code: 'NOTE_NOT_VISIBLE',
        message: 'refused: that path is not visible to this agent',
    })
    expect(fetched).toEqual([])
    expect(readdirSync(join(v, 'secret'))).toEqual(['n.md'])
    expect((await saveClip(v, { url: 'https://e.com/', folder: 'open' })).path).toBe('open/A page.md')
})

const TRIGGERS = [
    '[[Secret Note]]',
    '![[Secret Image.png]]',
    'a\n- [ ] evil task [due 2026-12-15]\nb',
    'x #evil-tag y',
    '#evil-tag',
    '%%a comment%%',
    '==words==%%note%%',
    'see ~secret-plan now',
    '(~secret-plan)',
    '~secret-plan',
    '````#evil',
    '`a`~secret-plan `b`',
    'Say "hi": a\n---\nb # c',
    "it's: ok",
]

/** Every reader that scans a whole note file, run over it. */
function liveThings(text: string, path: string): string[] {
    const found: string[] = []
    if (extractWikilinks(text).length) found.push('wikilink')
    if (extractEmbeds(text).length) found.push('embed')
    if (extractTasks(text, path).length) found.push('task')
    if (parseComments(text).length) found.push('comment')
    if ([...text.matchAll(INLINE_TAG_REGEX)].length) found.push('tag')
    if (extractTags({}, text).length) found.push('tag')
    if (extractTags(parseFrontmatter(text).data, parseFrontmatter(text).body).length) found.push('tag')
    if ([...text.matchAll(MEMORY_REF_RE)].length) found.push('memory ref')
    return found
}

test('no frontmatter field carries anything a note reader acts on, and each value round-trips', async () => {
    const v = vaultWith()
    for (const trigger of TRIGGERS) {
        for (const field of ['title', 'author', 'site', 'published', 'url', 'caller']) {
            page = {
                title: field === 'title' ? trigger : 'Plain',
                author: field === 'author' ? trigger : undefined,
                site: field === 'site' ? trigger : undefined,
                published: field === 'published' ? trigger : undefined,
                markdown: 'Body.',
                words: 1,
            }
            const url =
                field === 'url' ? `https://e.com/p?${encodeURI(trigger).replace(/%5B/g, '[')}` : 'https://e.com/p'
            const res = await saveClip(v, {
                url,
                html: '<p>x</p>',
                title: field === 'caller' ? trigger : undefined,
            })
            const text = readFileSync(join(v, res.path), 'utf8')
            const head = text.slice(0, text.indexOf('\n---\n\n') + 5)
            expect({ field, trigger, live: liveThings(text, res.path) }).toEqual({ field, trigger, live: [] })
            const data = parseFrontmatterData(head.slice(4, -5))!
            const want = field === 'title' || field === 'caller' ? trigger : 'Plain'
            expect(data.title).toBe(want.trim() === want ? want : want)
            if (field === 'author') expect(data.author).toBe(trigger)
            if (field === 'site') expect(data.site).toBe(trigger)
            if (field === 'published') expect(data.published).toBe(trigger)
            if (field === 'url') expect(String(data.source)).toBe(url)
            rmSync(join(v, res.path))
        }
    }
})

test('a title naming an agent instruction file, in any case, is not saved under that name', async () => {
    for (const t of ['CLAUDE', 'claude', ' Agents ', 'AGENTS.override', 'Claude.local', 'GEMINI'])
        expect(safeFileName(t).toLowerCase()).toBe(`${t.trim().toLowerCase()}_`)
    expect(safeFileName('claude code tips')).toBe('claude code tips')
    const v = vaultWith()
    page = { title: 'CLAUDE', markdown: 'x', words: 1 }
    expect((await saveClip(v, { url: 'https://e.com/' })).path).toBe('clippings/CLAUDE_.md')
    expect((await saveClip(v, { url: 'https://e.com/', title: 'agents' })).path).toBe('clippings/agents_.md')
})

test('a title that looks like an image, pdf or epub does not take a companion note name', () => {
    for (const t of ['diagram.png', 'paper.PDF', 'book.epub']) expect(safeFileName(t)).toBe(`${t}_`)
    expect(safeFileName('notes.txt')).toBe('notes.txt')
})

test('a folder swapped for a link out of the vault during the download is refused', async () => {
    const v = vaultWith()
    const outside = tempDir('clip-outside-')
    saveClipDeps.fetchPage = async url => {
        symlinkSync(outside, join(v, 'clippings'))
        return { html: '<p>x</p>', url }
    }
    await expect(saveClip(v, { url: 'https://e.com/' })).rejects.toMatchObject({ code: 'NOTE_BAD_FOLDER' })
    expect(readdirSync(outside)).toEqual([])
})

test('a folder swapped for a link to a dot-folder during the download is refused', async () => {
    const v = vaultWith({ '.daemon/keep': 'x' })
    saveClipDeps.fetchPage = async url => {
        symlinkSync(join(v, '.daemon'), join(v, 'clippings'))
        return { html: '<p>x</p>', url }
    }
    await expect(saveClip(v, { url: 'https://e.com/' })).rejects.toMatchObject({ code: 'NOTE_BAD_FOLDER' })
    expect(readdirSync(join(v, '.daemon'))).toEqual(['keep'])
})

test('the saved file is read whole, and what a reader still finds is broken', async () => {
    const v = vaultWith()
    page = { title: 'A page', markdown: '- a\n\t```\n\t%%time\n\n\t%%bash\n\t```\n\n#evil [[Secret]]', words: 3 }
    const res = await saveClip(v, { url: 'https://e.com/' })
    const text = readFileSync(join(v, res.path), 'utf8')
    expect(liveThings(text, res.path)).toEqual([])
    expect(text.replace(/\u2060/g, '')).toContain(page.markdown)
})

test('a title too long for a file name is cut after a whole word', () => {
    const name = safeFileName(`${'Oil on canvas, '.repeat(7)}and an extraordinarily long ending`)
    expect(name).toBe(`${'Oil on canvas, '.repeat(7)}and an`)
    expect(safeFileName(`${'word, '.repeat(30)}`)).toMatch(/word$/)
})

test('each file is marked before it is there and settled once it is whole; a taken name never is', async () => {
    const v = vaultWith({ 'clippings/A page.md': 'old' })
    const seen: string[] = []
    const say = (what: string) => (paths: string[]) => {
        for (const p of paths) seen.push(`${what} ${p} ${existsSync(join(v, p)) ? 'there' : 'not there'}`)
    }
    const marks = { mark: say('mark'), rearm: say('rearm'), unmark: say('unmark') }
    await saveClip(v, { url: 'https://e.com/', marks })
    expect(seen.filter(s => s.includes('.md'))).toEqual(['mark clippings/A page 1.md not there', 'rearm clippings/A page 1.md there'])
    // its folder too, which macOS reports for a new file
    expect(seen.filter(s => !s.includes('.md'))).toEqual(['mark clippings there', 'rearm clippings there'])
})
