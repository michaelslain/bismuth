import { expect, test } from 'bun:test'
import { pageWidthOf } from './pageWidth'

const note = (v: string) => `---\npage-width: ${v}\n---\ntext`

test('a name, a number or a number with px', () => {
    expect(pageWidthOf(note('wide'))).toBe('1080px')
    expect(pageWidthOf(note('full'))).toBe('100%')
    expect(pageWidthOf(note('900'))).toBe('900px')
    expect(pageWidthOf(note('900px'))).toBe('900px')
})

test('a width too narrow to read is raised', () => {
    expect(pageWidthOf(note('10'))).toBe('320px')
})

test('anything else is the ordinary column', () => {
    for (const v of ['huge', '-5', '0', '""', 'constructor', '10px; color: red'])
        expect(pageWidthOf(note(v))).toBeNull()
    expect(pageWidthOf('no properties')).toBeNull()
    expect(pageWidthOf('---\npage-width: [\n---\n')).toBeNull()
})
