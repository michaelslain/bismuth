import { describe, expect, test } from 'bun:test'
import { EditorState } from '@codemirror/state'
import type { GraphData } from '../../../core/src/graph'
import { findNote, readLiveGraph } from './liveGraphSpec'
import { fenceRanges } from './queryRanges'

describe('readLiveGraph', () => {
    test('an empty body is the notes graph', () => {
        expect(readLiveGraph('', 'a.md')).toEqual({ mode: '2nd', height: 320, frame: false })
    })
    test('every key', () => {
        expect(readLiveGraph('show: both\naround: [[Projects/Elo#top|elo]]\nheight: 200px\ntitle: Nearby\nframe: true', 'a.md')).toEqual({
            mode: 'both', around: 'Projects/Elo', height: 200, title: 'Nearby', frame: true,
        })
    })
    test('around: this is the note the block is in', () => {
        expect(readLiveGraph('around: this', 'Projects/Page.md').around).toBe('Projects/Page')
        expect(readLiveGraph('around: this', null).around).toBeUndefined()
    })
    test('a mistake is named and the graph keeps its defaults', () => {
        expect(readLiveGraph('show: tags', null)).toMatchObject({ mode: '2nd', error: 'show: tags is not one of notes, memory, both' })
        expect(readLiveGraph('depth: 2', null).error).toContain('depth: 2')
        expect(readLiveGraph('height: tall', null)).toMatchObject({ height: 320, error: 'height: tall is not a number of pixels' })
    })
    test('a height too small to hold a graph is raised', () => {
        expect(readLiveGraph('height: 5', null).height).toBe(120)
    })
})

test('a note is found by path before name, and a tag is never one', () => {
    const graph = {
        nodes: [
            { id: 'x/Elo', kind: 'note' },
            { id: 'Elo', kind: 'note' },
            { id: 'maths', kind: 'tag' },
        ],
        edges: [],
    } as unknown as GraphData
    expect(findNote(graph, 'elo')).toBe('Elo')
    expect(findNote(graph, 'X/elo')).toBe('x/Elo')
    expect(findNote(graph, 'maths')).toBeUndefined()
})

test('an empty fence is a block only where asked', () => {
    const state = EditorState.create({ doc: '```live-graph\n```\nafter' })
    expect(fenceRanges(state, 'live-graph')).toEqual([])
    expect(fenceRanges(state, 'live-graph', true)).toEqual([{ from: 0, to: 17, bodyFrom: 14, body: '' }])
})

test('quotes around a value are not part of it', () => {
    expect(readLiveGraph('title: "My notes"\nframe: "true"\naround: "[[Plan]]"', null)).toMatchObject({
        title: 'My notes', frame: true, around: 'Plan',
    })
})
