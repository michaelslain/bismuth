import { expect, test } from 'bun:test'
import { decodeEpubEntry } from './bookFaces'

test('decodes a percent-encoded epub entry', () => {
    expect(decodeEpubEntry('OEBPS/images/my%20pic%281%29.png')).toBe('OEBPS/images/my pic(1).png')
})

test('a malformed sequence stays raw', () => {
    expect(decodeEpubEntry('OEBPS/a%zz.png')).toBe('OEBPS/a%zz.png')
})
