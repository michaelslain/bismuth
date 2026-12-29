import { expect, test } from 'bun:test'
import { yamlComments } from '../../src/bases/yamlCommentList'

test('every comment is listed with its line, and a # inside a value is not one', () => {
    const yaml = ['# top', '- a: 1 # beside', '  b: "# text"', '  c: |', '    # in a block', '- a: 2#3', '# end'].join('\n')
    expect(yamlComments(yaml, 10)).toEqual([
        { line: 10, text: '# top' },
        { line: 11, text: '# beside' },
        { line: 16, text: '# end' },
    ])
    expect(yamlComments('a: 1\n')).toEqual([])
})
