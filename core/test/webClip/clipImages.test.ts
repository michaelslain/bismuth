// Saving a page's pictures into the vault: each distinct picture once, named after the note, never
// over an existing file; a picture that fails stays linked, and a failed save leaves nothing.
import { afterEach, beforeEach, expect, test } from 'bun:test'
import { existsSync, readFileSync, readdirSync, realpathSync, renameSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { makeVault } from '../helpers'
import { saveClip, saveClipDeps } from '../../src/webClip/saveClip'
import { clipImagesDeps, keepImages, pictureStem } from '../../src/webClip/clipImages'
import { guardOutsideWrites, unguardOutsideWrites } from '../../src/outsideWrite'
import type { PageNote } from '../../src/webClip/pageToNote'

const realSave = { ...saveClipDeps }
const realImages = { ...clipImagesDeps }
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 1, 2, 3])
let page: PageNote
let asked: { url: string; referer?: string }[]

beforeEach(() => {
    asked = []
    saveClipDeps.fetchPage = async url => ({ html: '<p>x</p>', url })
    saveClipDeps.pageToNote = async () => page
    clipImagesDeps.fetchImage = async (url, referer) => {
        asked.push({ url, referer })
        if (url.includes('broken')) throw new Error('404')
        return { bytes: PNG, type: url.endsWith('.jpg') ? 'image/jpeg' : 'image/png' }
    }
})
afterEach(() => {
    Object.assign(saveClipDeps, realSave)
    Object.assign(clipImagesDeps, realImages)
    delete process.env.BISMUTH_AGENT_CHANNEL
})

const BODY = [
    'Intro ![a \\[b\\]](https://cdn.e.com/one.png) and ![](https://cdn.e.com/two.jpg)',
    '',
    '![again](https://cdn.e.com/one.png) ![gone](https://cdn.e.com/broken.png)',
    '',
    '```',
    '![in code](https://cdn.e.com/code.png)',
    '```',
    '',
    '<table><tr><td><img src="https://cdn.e.com/cell.png" alt=""></td></tr></table>',
].join('\n')

test('download saves each picture once into attachments and points the note at the copies', async () => {
    const v = makeVault({ '.settings': 'clip:\n  images: download\n' })
    page = { title: 'A page', markdown: BODY, words: 3 }
    const res = await saveClip(v, { url: 'https://e.com/post' })
    expect(res.images).toEqual([
        'attachments/A-page-1.png',
        'attachments/A-page-2.jpg',
        'attachments/A-page-3.png',
    ])
    expect(asked.map(a => a.url).sort()).toEqual([
        'https://cdn.e.com/broken.png',
        'https://cdn.e.com/cell.png',
        'https://cdn.e.com/one.png',
        'https://cdn.e.com/two.jpg',
    ])
    expect(asked.every(a => a.referer === 'https://e.com/post')).toBe(true)
    expect(readFileSync(join(v, 'attachments/A-page-1.png'))).toEqual(PNG)
    const text = readFileSync(join(v, res.path), 'utf8')
    expect(text).toContain('Intro ![a \\[b\\]](attachments/A-page-1.png) and ![](attachments/A-page-2.jpg)')
    expect(text).toContain('![again](attachments/A-page-1.png) ![gone](https://cdn.e.com/broken.png)')
    expect(text).toContain('![in code](https://cdn.e.com/code.png)')
    expect(text).toContain('<img src="attachments/A-page-3.png" alt="">')
})

test('link, the default, downloads nothing; the flag overrides the setting', async () => {
    const v = makeVault({ '.settings': '# s\n' })
    page = { title: 'A page', markdown: BODY, words: 3 }
    const res = await saveClip(v, { url: 'https://e.com/post' })
    expect(res.images).toBeUndefined()
    expect(asked).toEqual([])
    expect(existsSync(join(v, 'attachments'))).toBe(false)
    const res2 = await saveClip(v, { url: 'https://e.com/post', images: 'download' })
    expect(res2.images).toHaveLength(3)
})

test('never writes over a picture already there, and follows attachments.folder', async () => {
    const v = makeVault({
        '.settings': 'clip:\n  images: download\nattachments:\n  folder: media\n',
        'media/A-page-1.png': 'mine',
    })
    page = { title: 'A page', markdown: '![x](https://cdn.e.com/one.png)', words: 1 }
    const res = await saveClip(v, { url: 'https://e.com/post' })
    expect(res.images).toEqual(['media/A-page-2.png'])
    expect(readFileSync(join(v, 'media/A-page-1.png'), 'utf8')).toBe('mine')
})

test('"." puts the pictures beside the note', async () => {
    const v = makeVault({ '.settings': 'clip:\n  images: download\nattachments:\n  folder: .\n' })
    page = { title: 'A page', markdown: '![x](https://cdn.e.com/one.png)', words: 1 }
    const res = await saveClip(v, { url: 'https://e.com/post' })
    expect(res.images).toEqual(['clippings/A-page-1.png'])
})

test('a folder with a space is written as the bare file name, which the app finds', async () => {
    const v = makeVault({ '.settings': 'clip:\n  images: download\nattachments:\n  folder: my files\n' })
    page = { title: 'A page', markdown: '![x](https://cdn.e.com/one.png)', words: 1 }
    const res = await saveClip(v, { url: 'https://e.com/post' })
    expect(res.images).toEqual(['my files/A-page-1.png'])
    expect(readFileSync(join(v, res.path), 'utf8')).toContain('![x](A-page-1.png)')
})

test('a hidden or escaping attachments folder keeps the pictures linked', async () => {
    const v = makeVault({ '.settings': 'clip:\n  images: download\nattachments:\n  folder: ../out\n' })
    page = { title: 'A page', markdown: '![x](https://cdn.e.com/one.png)', words: 1 }
    const res = await saveClip(v, { url: 'https://e.com/post' })
    expect(res.images).toBeUndefined()
    expect(readFileSync(join(v, res.path), 'utf8')).toContain('![x](https://cdn.e.com/one.png)')
})

test('an agent keeps the pictures linked when it cannot see the attachments folder', async () => {
    const v = makeVault({
        '.settings': 'clip:\n  images: download\nfolderVisibility:\n  attachments: hidden\n',
        'attachments/n.png': 'x',
    })
    process.env.BISMUTH_AGENT_CHANNEL = 'chat'
    page = { title: 'A page', markdown: '![x](https://cdn.e.com/one.png)', words: 1 }
    const res = await saveClip(v, { url: 'https://e.com/post' })
    expect(res.images).toBeUndefined()
    expect(readdirSync(join(v, 'attachments'))).toEqual(['n.png'])
})

test('a note that cannot be written takes its pictures away again', async () => {
    const v = makeVault({ '.settings': 'clip:\n  images: download\n' })
    page = { title: 'A page', markdown: '![x](https://cdn.e.com/one.png)', words: 1 }
    const fetched = clipImagesDeps.fetchImage
    clipImagesDeps.fetchImage = async (...args) => {
        // A file takes the folder's name while the picture downloads: no mode stops root from writing.
        writeFileSync(join(v, 'clippings'), 'a file, not a folder')
        return fetched(...args)
    }
    await expect(saveClip(v, { url: 'https://e.com/post' })).rejects.toThrow()
    expect(existsSync(join(v, 'clippings'))).toBe(true)
    expect(existsSync(join(v, 'attachments'))).toBe(false)
})

test('an attachments folder that cannot be made keeps the pictures linked and still saves', async () => {
    const v = makeVault({ '.settings': 'clip:\n  images: download\n', attachments: 'a file, not a folder' })
    page = { title: 'A page', markdown: '![x](https://cdn.e.com/one.png)', words: 1 }
    const res = await saveClip(v, { url: 'https://e.com/post' })
    expect(res.images).toEqual([])
    expect(readFileSync(join(v, res.path), 'utf8')).toContain('![x](https://cdn.e.com/one.png)')
})

test('an attachments folder that turns into a link out of the vault gets nothing', async () => {
    const out = makeVault({})
    const v = makeVault({ '.settings': 'clip:\n  images: download\n' })
    page = { title: 'A page', markdown: '![x](https://cdn.e.com/one.png)', words: 1 }
    clipImagesDeps.fetchImage = async () => {
        // The folder is swapped for a link while the picture downloads.
        symlinkSync(out, join(v, 'attachments'))
        return { bytes: PNG, type: 'image/png' }
    }
    const res = await saveClip(v, { url: 'https://e.com/post' })
    expect(res.images).toEqual([])
    expect(readdirSync(out)).toEqual([])
    expect(readFileSync(join(v, res.path), 'utf8')).toContain('![x](https://cdn.e.com/one.png)')
})

test('a folder made for pictures that were all refused is taken away', async () => {
    const v = makeVault({})
    const kept = await keepImages(v, '![x](https://cdn.e.com/one.png)', {
        pageUrl: 'https://e.com/post',
        folder: 'attachments',
        name: 'A page',
        writable: () => false,
    })
    expect(kept.written).toEqual([])
    expect(kept.markdown).toBe('![x](https://cdn.e.com/one.png)')
    expect(existsSync(join(v, 'attachments'))).toBe(false)
})

test('a picture with a title or parentheses in its address is saved, and a nested one once', async () => {
    const v = makeVault({ '.settings': 'clip:\n  images: download\n' })
    page = {
        title: 'A page',
        markdown: [
            '![t](https://cdn.e.com/one.png "the \\"title\\"")',
            '![w](https://upload.e.org/File_(1).png)',
            '![<img src="https://cdn.e.com/in.png">](https://cdn.e.com/outer.png)',
        ].join('\n\n'),
        words: 1,
    }
    const res = await saveClip(v, { url: 'https://e.com/post' })
    expect(asked.map(a => a.url)).toContain('https://upload.e.org/File_(1).png')
    const text = readFileSync(join(v, res.path), 'utf8')
    expect(text).toContain('![t](attachments/A-page-1.png "the \\"title\\"")')
    expect(text).toContain('![w](attachments/A-page-2.png)')
    expect(text).toMatch(/^!\[<img src="https:\/\/cdn\.e\.com\/in\.png">\]\(attachments\/A-page-\d\.png\)$/m)
    expect(asked.map(a => a.url)).not.toContain('https://cdn.e.com/in.png')
    expect(res.images).toHaveLength(3)
})

test('each download is offered only what is left of the page budget', async () => {
    const v = makeVault({ '.settings': 'clip:\n  images: download\n' })
    const offered: (number | undefined)[] = []
    clipImagesDeps.fetchImage = async (_url, _ref, limits) => {
        offered.push(limits?.maxBytes)
        return { bytes: PNG, type: 'image/png' }
    }
    page = { title: 'A page', markdown: '![a](https://cdn.e.com/a.png)', words: 1 }
    await saveClip(v, { url: 'https://e.com/post' })
    expect(offered).toEqual([200 * 1024 * 1024])
})

test('pictures still coming when time is up stay linked', async () => {
    const v = makeVault({ '.settings': 'clip:\n  images: download\n' })
    clipImagesDeps.imagesMs = 30
    clipImagesDeps.fetchImage = async (url, _ref, limits) => {
        if (url.includes('slow'))
            await new Promise((_, reject) => limits?.signal?.addEventListener('abort', () => reject(new Error('stopped'))))
        return { bytes: PNG, type: 'image/png' }
    }
    page = { title: 'A page', markdown: '![a](https://cdn.e.com/a.png) ![s](https://cdn.e.com/slow.png)', words: 1 }
    const res = await saveClip(v, { url: 'https://e.com/post' })
    expect(res.images).toEqual(['attachments/A-page-1.png'])
    expect(readFileSync(join(v, res.path), 'utf8')).toContain('![s](https://cdn.e.com/slow.png)')
})

test('a picture stem has no characters a markdown address would break on', () => {
    expect(pictureStem('Why (not) "this" 50% off')).toBe('Why-not-this-50-off')
    expect(pictureStem('   ')).toBe('picture')
})

test("for an agent, a folder that turns into a link as a picture is written gets nothing where it leads", async () => {
    const out = realpathSync(makeVault({}))
    const v = realpathSync(makeVault({}))
    guardOutsideWrites({ vaults: [v] })
    const swap = () => {
        renameSync(join(v, 'pics'), join(v, 'pics-was'))
        symlinkSync(out, join(v, 'pics'))
    }
    let asked = 0
    try {
        const urls = ['one', 'two'].map(n => `![x](https://cdn.e.com/${n}.png)`).join(' ')
        const kept = await keepImages(v, urls, {
            pageUrl: 'https://e.com/post',
            folder: 'pics',
            name: 'A page',
            writable: () => {
                // the first is written, and then the folder is led elsewhere
                if (++asked === 2) swap()
                return true
            },
        })
        expect(asked).toBe(2)
        expect(kept.written).toEqual([])
    } finally {
        unguardOutsideWrites()
    }
    expect(readdirSync(out)).toEqual([])
})
