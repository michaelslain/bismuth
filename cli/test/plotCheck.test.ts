import { expect, test } from 'bun:test'
import { plotFences } from '../src/plotFences'
import { plotProblems } from '../src/commands/plot'

const BAR = '{"data":{"values":[{"a":"x","b":1}]},"mark":"bar","encoding":{"x":{"field":"a","type":"nominal"},"y":{"field":"b","type":"quantitative"}}}'

const note = [
    '# plots', //                              1
    '```vega-lite', //                         2
    BAR, //                                    3
    '```', //                                  4
    '````markdown', //                         5
    '```vega-lite', //                         6 an example inside another fence
    '{"mark": "banana"}', //                   7
    '```', //                                  8
    '````', //                                 9
    '~~~vega-lite', //                         10
    'mark: point', //                          11
    'transform: [{calculate: "nope(1)", as: c}]',
    'data: {values: [{a: 1}]}',
    '~~~',
].join('\n')

test('finds each vega-lite fence and the line its spec starts on, never one inside another fence', () => {
    expect(plotFences(note).map(f => f.line)).toEqual([3, 11])
})

test('reports the plots the app could not draw, in the words the note shows', async () => {
    expect(await plotProblems(note)).toEqual({
        plots: 2,
        problems: [{ line: 11, error: 'Unrecognized function: nope' }],
    })
    expect(await plotProblems(BAR, true)).toEqual({ plots: 1, problems: [] })
    expect(await plotProblems('# Plain note\n\nno plots here\n')).toEqual({ plots: 0, problems: [] })
    // A fence left open runs to the end of the note.
    expect(plotFences('a\n```vega-lite\n{}\n').map(f => f.line)).toEqual([3])
    expect((await plotProblems('{"mark":"bar"', true)).problems[0]!.error).toBe('cannot read line 1')
})
