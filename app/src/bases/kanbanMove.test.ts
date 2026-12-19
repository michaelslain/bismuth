import { describe, expect, test } from 'bun:test'
import {
    focusTarget,
    kanbanKeyAction,
    moveTarget,
    moveToColumn,
    type KanbanLane,
} from './kanbanMove'

const lanes: KanbanLane[] = [
    { key: 'Todo', ids: ['a', 'b', 'c'] },
    { key: 'Doing', ids: ['d'] },
    { key: 'Blocked', ids: [] },
    { key: 'Done', ids: ['e', 'f'] },
]

describe('moveTarget', () => {
    test('right keeps the height, clamped to the target column', () => {
        expect(moveTarget(lanes, 'c', 'right')).toEqual({
            from: 'Todo',
            targetKey: 'Doing',
            insertAt: 1,
        })
        expect(moveTarget(lanes, 'a', 'right')).toEqual({
            from: 'Todo',
            targetKey: 'Doing',
            insertAt: 0,
        })
    })
    test('an empty neighbour column takes the card', () => {
        expect(moveTarget(lanes, 'd', 'right')).toEqual({
            from: 'Doing',
            targetKey: 'Blocked',
            insertAt: 0,
        })
    })
    test('left from the first column and right from the last do nothing', () => {
        expect(moveTarget(lanes, 'a', 'left')).toBeNull()
        expect(moveTarget(lanes, 'f', 'right')).toBeNull()
    })
    test('up and down step one slot in the same column', () => {
        expect(moveTarget(lanes, 'b', 'up')).toEqual({
            from: 'Todo',
            targetKey: 'Todo',
            insertAt: 0,
        })
        expect(moveTarget(lanes, 'b', 'down')).toEqual({
            from: 'Todo',
            targetKey: 'Todo',
            insertAt: 2,
        })
        expect(moveTarget(lanes, 'a', 'up')).toBeNull()
        expect(moveTarget(lanes, 'c', 'down')).toBeNull()
    })
    test('an unknown card does nothing', () => {
        expect(moveTarget(lanes, 'zz', 'left')).toBeNull()
    })
})

describe('moveToColumn', () => {
    test('lands at the bottom of the chosen column', () => {
        expect(moveToColumn(lanes, 'a', 'Done')).toEqual({
            from: 'Todo',
            targetKey: 'Done',
            insertAt: 2,
        })
    })
    test('the same column or an unknown one is no move', () => {
        expect(moveToColumn(lanes, 'a', 'Todo')).toBeNull()
        expect(moveToColumn(lanes, 'a', 'Nope')).toBeNull()
    })
})

describe('focusTarget', () => {
    test('up and down walk the column', () => {
        expect(focusTarget(lanes, 'b', 'up')).toBe('a')
        expect(focusTarget(lanes, 'b', 'down')).toBe('c')
        expect(focusTarget(lanes, 'c', 'down')).toBeNull()
    })
    test('sideways skips empty columns and clamps the height', () => {
        expect(focusTarget(lanes, 'c', 'right')).toBe('d')
        expect(focusTarget(lanes, 'd', 'right')).toBe('e')
        expect(focusTarget(lanes, 'e', 'left')).toBe('d')
        expect(focusTarget(lanes, 'a', 'left')).toBeNull()
    })
})

describe('kanbanKeyAction', () => {
    const key = (k: string, mods: Partial<KeyboardEvent> = {}) => ({
        key: k,
        altKey: false,
        shiftKey: false,
        ctrlKey: false,
        metaKey: false,
        ...mods,
    })
    test('a move keybinding wins', () => {
        const e = key('ArrowRight', { altKey: true })
        expect(kanbanKeyAction(e, id => id === 'kanban-move-right')).toEqual({
            kind: 'move',
            dir: 'right',
        })
    })
    test('a plain arrow moves focus', () => {
        expect(kanbanKeyAction(key('ArrowDown'), () => false)).toEqual({
            kind: 'focus',
            dir: 'down',
        })
    })
    test('a modified arrow that is no move key passes through', () => {
        expect(
            kanbanKeyAction(key('ArrowDown', { metaKey: true }), () => false),
        ).toBeNull()
        expect(kanbanKeyAction(key('a'), () => false)).toBeNull()
    })
})
