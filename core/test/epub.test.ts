import { describe, expect, test } from 'bun:test'
import { strToU8, zipSync } from 'fflate'
import { epubChapterTexts, epubEntry, readEpub } from '../src/epub'

const container = (opf: string) =>
    `<?xml version="1.0"?><container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="${opf}" media-type="application/oalz-package+xml"/></rootfiles></container>`

const xhtml = (body: string) =>
    `<?xml version="1.0"?><html xmlns="http://www.w3.org/1999/xhtml"><head><title>t</title><style>p{}</style></head><body>${body}</body></html>`

const zip = (files: Record<string, string | Uint8Array>) =>
    zipSync(Object.fromEntries(Object.entries(files).map(([k, v]) => [k, typeof v === 'string' ? strToU8(v) : v])))

function epub3() {
    return zip({
        mimetype: 'application/epub+zip',
        'META-INF/container.xml': container('OEBPS/content.opf'),
        'OEBPS/content.opf': `<package xmlns="http://www.idpf.org/2007/opf"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title>The Book</dc:title></metadata>
<manifest><item id="b" href="text/b.xhtml" media-type="application/xhtml+xml"/><item id="a" href="text/a.xhtml" media-type="application/xhtml+xml"/>
<item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/><item id="img" href="images/x.png" media-type="image/png"/></manifest>
<spine><itemref idref="a"/><itemref idref="b"/></spine></package>`,
        'OEBPS/nav.xhtml': xhtml(
            '<nav epub:type="toc"><ol><li><a href="text/a.xhtml">First &amp; Best</a></li><li><a href="text/b.xhtml#s1">Second</a></li></ol></nav>',
        ),
        'OEBPS/text/a.xhtml': xhtml(
            '<h1>First</h1><p>Hello <b>bold</b> and <i>it</i> &amp; &#233;<script>alert(1)</script></p><ul><li>one</li><li>two</li></ul><blockquote><p>quoted</p></blockquote>',
        ),
        'OEBPS/text/b.xhtml': xhtml(
            '<p><img src="../images/x.png" alt="pic"/></p><table><tr><th>A</th><th>B</th></tr><tr><td>1</td><td>2</td></tr></table><p>after<a href="a.xhtml">link</a></p>',
        ),
        'OEBPS/images/x.png': new Uint8Array([137, 80, 78, 71]),
    })
}

function epub2() {
    return zip({
        'META-INF/container.xml': container('content.opf'),
        'content.opf': `<package><metadata><dc:title xmlns:dc="x">Old</dc:title></metadata><manifest><item id="ncx" href="toc.ncx" media-type="application/x-dtbncx+xml"/><item id="c1" href="c1.html" media-type="application/xhtml+xml"/></manifest><spine toc="ncx"><itemref idref="c1"/></spine></package>`,
        'toc.ncx': `<ncx><navMap><navPoint id="1"><navLabel><text>Chapter One</text></navLabel><content src="c1.html#top"/></navPoint></navMap></ncx>`,
        'c1.html': xhtml('<p>text</p>'),
    })
}

describe('epub', () => {
    test('epub 3 nav titles, spine order, book title', () => {
        const b = readEpub(epub3())
        expect(b.title).toBe('The Book')
        expect(b.chapters).toEqual([
            { index: 1, href: 'OEBPS/text/a.xhtml', title: 'First & Best' },
            { index: 2, href: 'OEBPS/text/b.xhtml', title: 'Second' },
        ])
    })

    test('epub 2 ncx titles', () => {
        expect(readEpub(epub2()).chapters[0].title).toBe('Chapter One')
    })

    test('markdown: inline, lists, quotes, no script, entities', () => {
        const t = epubChapterTexts(epub3())[0].text
        expect(t).toBe('# First\n\nHello **bold** and *it* & é\n\n- one\n- two\n\n> quoted')
        expect(t).not.toContain('alert')
    })

    test('image paths resolve, table becomes gfm, links keep text', () => {
        const t = epubChapterTexts(epub3())[1]
        expect(t.page).toBe(2)
        expect(t.text).toContain('![pic](epub:OEBPS/images/x.png)')
        expect(t.text).toContain('| A | B |\n| --- | --- |\n| 1 | 2 |')
        expect(t.text).toContain('afterlink')
    })

    test('epubEntry returns bytes and mime, null when missing', () => {
        const e = epubEntry(epub3(), 'OEBPS/images/x.png')
        expect(e?.mime).toBe('image/png')
        expect([...(e?.bytes ?? [])]).toEqual([137, 80, 78, 71])
        expect(epubEntry(epub3(), 'nope.png')).toBeNull()
    })

    test('garbage bytes throw EPUB_INVALID', () => {
        for (const bytes of [new Uint8Array([1, 2, 3, 4]), zip({ 'a.txt': 'x' })]) {
            expect(() => readEpub(bytes)).toThrow(expect.objectContaining({ code: 'EPUB_INVALID' }))
        }
    })

    test('image paths with space or # are percent-encoded', () => {
        const bytes = zip({
            'META-INF/container.xml': container('content.opf'),
            'content.opf': `<package><manifest><item id="c1" href="t/c1.html" media-type="application/xhtml+xml"/></manifest><spine><itemref idref="c1"/></spine></package>`,
            't/c1.html': xhtml('<p><img src="../images/my%20pic.png" alt="a"/><img src="../images/a%23b.png" alt="b"/></p>'),
        })
        const t = epubChapterTexts(bytes)[0].text
        expect(t).toContain('epub:images/my%20pic.png')
        expect(t).toContain('epub:images/a%23b.png')
    })

    test('remote images are dropped, alt kept', () => {
        const bytes = zip({
            'META-INF/container.xml': container('content.opf'),
            'content.opf': `<package><manifest><item id="c1" href="c1.html" media-type="application/xhtml+xml"/></manifest><spine><itemref idref="c1"/></spine></package>`,
            'c1.html': xhtml('<p><img src="https://x/y.png" alt="fig"/></p>'),
        })
        const t = epubChapterTexts(bytes)[0].text
        expect(t).not.toContain('https:')
        expect(t).toContain('fig')
    })
})
