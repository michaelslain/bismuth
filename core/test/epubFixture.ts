// A small generated epub 3 for the tests that wire epubs into transcribe, routes and the CLI.
import { strToU8, zipSync } from 'fflate'

const xhtml = (body: string) =>
    `<?xml version="1.0"?><html xmlns="http://www.w3.org/1999/xhtml"><head><title>t</title></head><body>${body}</body></html>`

export const EPUB_IMAGE = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10])

/** Two chapters ("First", "Second"); the second holds an image at `OEBPS/images/x.png`. */
export function sampleEpub(): Uint8Array {
    const files: Record<string, string | Uint8Array> = {
        mimetype: 'application/epub+zip',
        'META-INF/container.xml':
            '<?xml version="1.0"?><container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/></rootfiles></container>',
        'OEBPS/content.opf': `<package xmlns="http://www.idpf.org/2007/opf"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title>The Book</dc:title></metadata>
<manifest><item id="a" href="text/a.xhtml" media-type="application/xhtml+xml"/><item id="b" href="text/b.xhtml" media-type="application/xhtml+xml"/>
<item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/><item id="img" href="images/x.png" media-type="image/png"/></manifest>
<spine><itemref idref="a"/><itemref idref="b"/></spine></package>`,
        'OEBPS/nav.xhtml': xhtml(
            '<nav epub:type="toc"><ol><li><a href="text/a.xhtml">First</a></li><li><a href="text/b.xhtml">Second</a></li></ol></nav>',
        ),
        'OEBPS/text/a.xhtml': xhtml('<h1>First</h1><p>Alpha beta gamma delta.</p>'),
        'OEBPS/text/b.xhtml': xhtml('<p>Epsilon zeta eta.</p><p><img src="../images/x.png" alt="pic"/></p>'),
        'OEBPS/images/x.png': EPUB_IMAGE,
    }
    return zipSync(Object.fromEntries(Object.entries(files).map(([k, v]) => [k, typeof v === 'string' ? strToU8(v) : v])))
}
