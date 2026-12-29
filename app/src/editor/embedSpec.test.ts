import { test, expect, describe } from 'bun:test'
import {
    kindForTarget,
    markupFor,
    intakePaths,
    parseSize,
    altSize,
    specForWikiEmbed,
    specForMarkdownImage,
    computeSizeEdit,
    pageIndexFromFragment,
    embeddedNotePath,
    embedKey,
    embedProblem,
} from './embedSpec'

// A stand-in for api.assetUrl so these pure helpers stay DOM/network-free.
const asset = (t: string) => `/asset?path=${encodeURIComponent(t)}`

describe('kindForTarget', () => {
    test('classifies media by extension (case-insensitive)', () => {
        expect(kindForTarget('a.png')).toBe('image')
        expect(kindForTarget('a.JPG')).toBe('image')
        expect(kindForTarget('a.webp')).toBe('image')
        expect(kindForTarget('doc.pdf')).toBe('pdf')
        expect(kindForTarget('clip.mp4')).toBe('video')
        expect(kindForTarget('song.mp3')).toBe('audio')
        expect(kindForTarget('viz.html')).toBe('html')
        expect(kindForTarget('viz.htm')).toBe('html')
        expect(kindForTarget('VIZ.HTML')).toBe('html')
    })
    test('bare names and unknown extensions are notes — but html is an interactive embed, not a note', () => {
        expect(kindForTarget('Another Note')).toBe('note')
        expect(kindForTarget('thing.xyz')).toBe('note')
        expect(kindForTarget('viz.html')).not.toBe('note') // classified BEFORE the note fallback
    })
    test('.draw is not embeddable', () => {
        expect(kindForTarget('Sketch.draw')).toBeNull()
    })
})

describe('parseSize', () => {
    test('width-only and WxH', () => {
        expect(parseSize('300')).toEqual({ width: 300 })
        expect(parseSize('300x200')).toEqual({ width: 300, height: 200 })
    })
    test('missing / non-numeric alias yields no size', () => {
        expect(parseSize(undefined)).toEqual({})
        expect(parseSize('caption')).toEqual({})
    })
})

describe('altSize', () => {
    test('splits a trailing |WIDTH off the alt', () => {
        expect(altSize('logo|300')).toEqual({ alt: 'logo', width: 300 })
        expect(altSize('logo|300x200')).toEqual({ alt: 'logo', width: 300, height: 200 })
        expect(altSize('logo')).toEqual({ alt: 'logo' })
        expect(altSize('a|b|120')).toEqual({ alt: 'a|b', width: 120 })
    })
    test('a non-numeric pipe suffix is kept as alt text', () => {
        expect(altSize('cats|dogs')).toEqual({ alt: 'cats|dogs' })
    })
})

describe('specForWikiEmbed', () => {
    test('image embed carries src + alt + parsed size', () => {
        expect(specForWikiEmbed('testimg.png|140', asset)).toEqual({
            kind: 'image',
            src: asset('testimg.png'),
            alt: 'testimg.png',
            width: 140,
        })
    })
    test('sizeless image embed has no width', () => {
        const s = specForWikiEmbed('photo.jpg', asset)
        expect(s?.kind).toBe('image')
        expect(s?.width).toBeUndefined()
    })
    test('pdf embed keeps the heading fragment as its page', () => {
        expect(specForWikiEmbed('doc.pdf#page=3', asset)).toMatchObject({
            kind: 'pdf',
            target: 'doc.pdf',
            page: 'page=3',
        })
    })
    test('a pdf page fragment becomes a 0-based start page', () => {
        expect(pageIndexFromFragment('page=3')).toBe(2)
        expect(pageIndexFromFragment('zoom=50&page=1')).toBe(0)
        expect(pageIndexFromFragment('page=0')).toBeUndefined()
        expect(pageIndexFromFragment('region=form')).toBeUndefined()
        expect(pageIndexFromFragment(undefined)).toBeUndefined()
    })
    test('html embed carries src and passes the fragment through as its page (deep-link via location.hash)', () => {
        expect(specForWikiEmbed('viz.html#region=form', asset)).toMatchObject({
            kind: 'html',
            src: asset('viz.html'),
            page: 'region=form',
        })
        expect(specForWikiEmbed('viz.html', asset)).toMatchObject({
            kind: 'html',
            src: asset('viz.html'),
        })
    })
    test('a PDF, a page and a film take the size a drag wrote; other words after the pipe are no size', () => {
        for (const [file, kind] of [['doc.pdf#page=2', 'pdf'], ['viz.html', 'html'], ['clip.mp4', 'video']] as const) {
            expect(specForWikiEmbed(`${file}|300x250`, asset)).toMatchObject({ kind, width: 300, height: 250 })
            expect(specForWikiEmbed(`${file}|my words`, asset)?.width).toBeUndefined()
        }
        for (const file of ['doc.pdf#page=2', 'viz.html', 'clip.mp4'])
            expect(specForMarkdownImage(file, 'words|300x250', asset)).toMatchObject({ width: 300, height: 250 })
    })
    test('bare target is a note; .draw is dropped', () => {
        expect(specForWikiEmbed('Some Note', asset)).toEqual({
            kind: 'note',
            target: 'Some Note',
        })
        expect(specForWikiEmbed('Sketch.draw', asset)).toBeNull()
    })
    test('a note embed keeps its #heading or #^block as the section to show', () => {
        expect(specForWikiEmbed('Bread#Dough', asset)).toEqual({
            kind: 'note',
            target: 'Bread',
            section: 'Dough',
        })
        expect(specForWikiEmbed('Bread#^bake-time', asset)).toEqual({
            kind: 'note',
            target: 'Bread',
            section: '^bake-time',
        })
    })
    test("a table's escaped pipe sizes an image like a bare one", () => {
        expect(specForWikiEmbed('Engelbart.jpg\\|100', asset)).toMatchObject({
            kind: 'image',
            src: asset('Engelbart.jpg'),
            width: 100,
        })
    })
})

describe('specForMarkdownImage', () => {
    test('remote/data URLs render as-is with alt-carried width', () => {
        expect(
            specForMarkdownImage('https://x/y.png', 'cap|80', asset),
        ).toEqual({
            kind: 'image',
            src: 'https://x/y.png',
            alt: 'cap',
            width: 80,
        })
        expect(
            specForMarkdownImage('data:image/png;base64,AAAA', '', asset)?.src,
        ).toBe('data:image/png;base64,AAAA')
    })
    test('a bare vault path is classified by extension', () => {
        expect(
            specForMarkdownImage('attachments/testimg.png', '', asset),
        ).toMatchObject({
            kind: 'image',
            src: asset('attachments/testimg.png'),
        })
        expect(specForMarkdownImage('clip.mp4', '', asset)?.kind).toBe('video')
        expect(specForMarkdownImage('doc.pdf#page=2', '', asset)).toMatchObject(
            { kind: 'pdf', page: 'page=2' },
        )
        expect(
            specForMarkdownImage('viz.html#region=form', '', asset),
        ).toMatchObject({
            kind: 'html',
            src: asset('viz.html'),
            page: 'region=form',
        })
    })
    test('.draw markdown embed is dropped', () => {
        expect(specForMarkdownImage('Sketch.draw', '', asset)).toBeNull()
    })
})

describe('computeSizeEdit', () => {
    test('adds a size to a bare wiki embed', () => {
        const line = '![[testimg.png]]'
        const edit = computeSizeEdit(line, 0, 5, '140')
        expect(edit).toEqual({
            from: 0,
            to: line.length,
            insert: '![[testimg.png|140]]',
        })
    })
    test('replaces an existing wiki size (keeps target + #frag)', () => {
        const line = '![[doc.pdf#page=2|300]]'
        const edit = computeSizeEdit(line, 0, 4, '220x140')
        expect(edit?.insert).toBe('![[doc.pdf#page=2|220x140]]')
    })
    test('picks the wiki embed under the caret when a line has two', () => {
        const line = '![[a.png]] ![[b.png]]'
        const posInB = line.indexOf('![[b.png]]') + 2
        expect(computeSizeEdit(line, 0, posInB, '50')?.insert).toBe(
            '![[b.png|50]]',
        )
    })
    test('a markdown embed keeps its size in the alt, in place of an older one', () => {
        const line = '![logo](attachments/testimg.png)'
        expect(computeSizeEdit(line, 0, 2, '90x60')?.insert).toBe(
            '![logo|90x60](attachments/testimg.png)',
        )
        expect(computeSizeEdit('![paper|90x60](doc.pdf)', 0, 2, '80x70')?.insert).toBe('![paper|80x70](doc.pdf)')
    })
    test('markdown image drops a stale numeric alt-width before re-appending', () => {
        const line = '![logo|300](x.png)'
        expect(computeSizeEdit(line, 0, 2, '120')?.insert).toBe(
            '![logo|120](x.png)',
        )
    })
    test('offsets honor lineFrom for a non-zero line start', () => {
        const line = '![[a.png]]'
        const edit = computeSizeEdit(line, 100, 103, '60')
        expect(edit).toEqual({ from: 100, to: 110, insert: '![[a.png|60]]' })
    })
    test('returns null when the line has no embed', () => {
        expect(computeSizeEdit('just some text', 0, 3, '100')).toBeNull()
    })
})

test('embeddedNotePath: a name, a path or a name with .md finds the note, anything else is null', () => {
    const notes = [
        { label: 'Plan', path: 'Work/Plan' },
        { label: 'Today', path: 'Today' },
    ]
    expect(embeddedNotePath('Plan', notes)).toBe('Work/Plan.md')
    expect(embeddedNotePath('Work/Plan', notes)).toBe('Work/Plan.md')
    expect(embeddedNotePath('Today.md', notes)).toBe('Today.md')
    expect(embeddedNotePath('Nope', notes)).toBeNull()
})

describe('embedProblem', () => {
    const at = { target: 'A', file: 'A.md', around: ['C.md'], known: true }
    test('a missing note only once the names are in, and a note never inside itself', () => {
        expect(embedProblem({ ...at, file: null, known: false })).toBeUndefined()
        expect(embedProblem({ ...at, target: 'Nope', file: null })).toContain('Nope')
        expect(embedProblem(at)).toBeUndefined()
        expect(embedProblem({ ...at, around: ['A.md', 'C.md'] })).toContain('inside that note')
    })
    test('a section of a note around it shows, and never inside itself', () => {
        const goals = { ...at, section: 'Goals' }
        expect(embedProblem({ ...goals, around: ['A.md'] })).toBeUndefined()
        expect(embedProblem({ ...goals, around: ['A.md', embedKey('A.md', 'goals ')] })).toContain('inside that section')
        expect(embedProblem({ ...at, around: [embedKey('A.md', 'Goals')] })).toBeUndefined()
    })
    test('a missing section or block is named', () => {
        expect(embedProblem({ ...at, section: 'Goals', noSection: true })).toBe('there is no section called Goals in A')
        expect(embedProblem({ ...at, section: '^b1', noSection: true })).toBe('there is no block marked ^b1 in A')
    })
})

describe('markupFor', () => {
    test('a name cannot end its link or its line', () => {
        expect(markupFor('/x/a]]\n```button\nrun: open x\n```\n.png')).toBe('![[a] ```button run: open x ``` .png]]')
        expect(markupFor('/x/scan [1].png')).toBe('![[scan [1].png]]')
    })
    test('embeds every picture, sound and film the embed can draw', () => {
        for (const ext of ['png', 'pdf', 'flac', 'aac', 'opus', 'm4v', 'ogv', 'mkv', 'MKV'])
            expect(markupFor(`/home/me/a.${ext}`)).toBe(`![[a.${ext}]]`)
    })
    test('links everything else', () => {
        for (const name of ['a.zip', 'a.html', 'IMG.HEIC', 'Sketch.draw', 'README'])
            expect(markupFor(`/home/me/${name}`)).toBe(`[[${name}]]`)
    })
})

describe('intakePaths', () => {
    const run = async (reference: boolean) => {
        const inserted: string[] = []
        const copied: string[] = []
        await intakePaths(['/x/song.flac', '/x/data.csv', '/x/IMG.heic'], reference, {
            insert: m => inserted.push(m),
            copy: async paths => void copied.push(...paths),
        })
        return { inserted, copied }
    }
    test('reference inserts markup and copies nothing', async () => {
        expect(await run(true)).toEqual({
            inserted: ['![[song.flac]]', '[[data.csv]]', '[[IMG.heic]]'],
            copied: [],
        })
    })
    test('copy hands every path over to be uploaded', async () => {
        expect(await run(false)).toEqual({
            inserted: [],
            copied: ['/x/song.flac', '/x/data.csv', '/x/IMG.heic'],
        })
    })
})
