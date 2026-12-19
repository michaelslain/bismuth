// app/src/bases/kanbanMove.ts
// Moving a kanban card without dragging: which column and slot a keyboard move lands a card in,
// which card a plain arrow focuses next, and which of those a keydown means. Pure (no framework
// imports), so KanbanView only wires the result into the same `dropCard` a drag commits through.

export type KanbanDirection = 'left' | 'right' | 'up' | 'down'

/** A column as the board shows it: its group key and its visible card ids, in order. */
export type KanbanLane = { key: string; ids: string[] }

/** Where a moved card lands: `insertAt` counts among the target column's OTHER cards, the same
 *  slot a drag reports (kanbanActions.dropCard). */
export type KanbanMove = { from: string; targetKey: string; insertAt: number }

/** What a keydown on a focused card means, or null to let it through. */
export type KanbanKeyAction =
    | { kind: 'move'; dir: KanbanDirection }
    | { kind: 'focus'; dir: KanbanDirection }

function locate(
    lanes: KanbanLane[],
    id: string,
): { col: number; row: number } | null {
    for (let col = 0; col < lanes.length; col++) {
        const row = lanes[col].ids.indexOf(id)
        if (row !== -1) return { col, row }
    }
    return null
}

/** The move a direction means for card `id`: left/right to the neighbouring column at the same
 *  height (clamped to that column's length), up/down one slot within its own column. Null at an
 *  edge, so the key does nothing there. */
export function moveTarget(
    lanes: KanbanLane[],
    id: string,
    dir: KanbanDirection,
): KanbanMove | null {
    const at = locate(lanes, id)
    if (!at) return null
    const from = lanes[at.col].key
    if (dir === 'up' || dir === 'down') {
        const next = at.row + (dir === 'up' ? -1 : 1)
        if (next < 0 || next >= lanes[at.col].ids.length) return null
        return { from, targetKey: from, insertAt: next }
    }
    const col = at.col + (dir === 'left' ? -1 : 1)
    if (col < 0 || col >= lanes.length) return null
    const target = lanes[col]
    return {
        from,
        targetKey: target.key,
        insertAt: Math.min(at.row, target.ids.length),
    }
}

/** The move to the bottom of column `targetKey` (what the card dialog's column picker does), or
 *  null when the card is already in it or the column is unknown. */
export function moveToColumn(
    lanes: KanbanLane[],
    id: string,
    targetKey: string,
): KanbanMove | null {
    const at = locate(lanes, id)
    if (!at) return null
    const from = lanes[at.col].key
    const target = lanes.find(l => l.key === targetKey)
    if (!target || target.key === from) return null
    return { from, targetKey, insertAt: target.ids.length }
}

/** The card a plain arrow moves focus to: the next card up or down in the same column, or the
 *  card at the same height in the nearest column that has cards (clamped to its last card). */
export function focusTarget(
    lanes: KanbanLane[],
    id: string,
    dir: KanbanDirection,
): string | null {
    const at = locate(lanes, id)
    if (!at) return null
    if (dir === 'up' || dir === 'down') {
        const ids = lanes[at.col].ids
        return ids[at.row + (dir === 'up' ? -1 : 1)] ?? null
    }
    const step = dir === 'left' ? -1 : 1
    for (let col = at.col + step; col >= 0 && col < lanes.length; col += step) {
        const ids = lanes[col].ids
        if (ids.length > 0) return ids[Math.min(at.row, ids.length - 1)]
    }
    return null
}

/** The arrow keys' directions: a board's spatial contract, like a gallery grid's, so not a named
 *  command. The move keys are named commands and come in through `matches`. */
const ARROWS: Record<string, KanbanDirection> = {
    ArrowLeft: 'left',
    ArrowRight: 'right',
    ArrowUp: 'up',
    ArrowDown: 'down',
}

const MOVE_IDS: Array<[KanbanDirection, string]> = [
    ['left', 'kanban-move-left'],
    ['right', 'kanban-move-right'],
    ['up', 'kanban-move-up'],
    ['down', 'kanban-move-down'],
]

/** What a keydown on a focused card means. `matches(id)` says whether the event fires keybinding
 *  `id` (the caller reads settings); a move key wins over a plain arrow, and an arrow with any
 *  modifier held is left alone. */
export function kanbanKeyAction(
    e: Pick<KeyboardEvent, 'key' | 'altKey' | 'shiftKey' | 'ctrlKey' | 'metaKey'>,
    matches: (id: string) => boolean,
): KanbanKeyAction | null {
    for (const [dir, id] of MOVE_IDS) if (matches(id)) return { kind: 'move', dir }
    if (e.altKey || e.shiftKey || e.ctrlKey || e.metaKey) return null
    const dir = ARROWS[e.key]
    return dir ? { kind: 'focus', dir } : null
}
