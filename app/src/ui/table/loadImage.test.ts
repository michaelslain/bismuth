import { describe, expect, test } from 'bun:test'
import { loadImage } from './loadImage'

// a stand-in document whose one img fails or loads when told to
function fakeDoc() {
    const img: any = {}
    const doc = { createElement: () => img } as unknown as Document
    return { doc, img }
}

describe('loadImage', () => {
    test('a failed load rejects with an Error naming the label, not the DOM event', async () => {
        const { doc, img } = fakeDoc()
        const p = loadImage('data:image/png;base64,AAAA', doc, 'table edge top')
        img.onerror({ type: 'error' })
        const err = await p.catch(e => e)
        expect(err).toBeInstanceOf(Error)
        expect(err.message).toContain('table edge top')
    })

    test('with no label the error names the start of the url', async () => {
        const { doc, img } = fakeDoc()
        const src = 'https://example.test/sprites/' + 'x'.repeat(80) + '.png'
        const p = loadImage(src, doc)
        img.onerror({ type: 'error' })
        const err = await p.catch(e => e)
        expect(err).toBeInstanceOf(Error)
        expect(err.message).toContain(src.slice(0, 40))
        expect(err.message).not.toContain(src)
    })

    test('a load resolves with the image', async () => {
        const { doc, img } = fakeDoc()
        const p = loadImage('a.png', doc)
        img.onload()
        expect(await p).toBe(img)
        expect(img.src).toBe('a.png')
    })
})
