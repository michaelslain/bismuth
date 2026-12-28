import { afterEach, describe, expect, spyOn, test } from 'bun:test'
import { CHAT_TRASH_TTL_MS } from '../../src/chatLogs'
import { undoableTrash } from '../../src/chatProviders/undoableTrash'

/** Every timer set, held instead of run. */
function holdTimers() {
    const timers: { run: () => void; ms: number | undefined }[] = []
    const spy = spyOn(globalThis, 'setTimeout').mockImplementation(((run: () => void, ms?: number) => {
        timers.push({ run, ms })
        return timers.length
    }) as unknown as typeof setTimeout)
    return { timers, spy }
}

describe('undoableTrash', () => {
    let held: ReturnType<typeof holdTimers> | undefined
    afterEach(() => held?.spy.mockRestore())

    test('erases an accepted id with the trash arguments once the window ends', () => {
        held = holdTimers()
        const erased: string[] = []
        const chats = undoableTrash(
            id => id.startsWith('a'),
            async (id, dir: string) => void erased.push(`${dir}/${id}`),
        )
        expect(chats.trash(['a1', 'b1'], 'v')).toEqual(['a1'])
        expect(held.timers.map(t => t.ms)).toEqual([CHAT_TRASH_TTL_MS])
        expect(chats.pending.has('a1')).toBe(true)
        expect(erased).toEqual([])
        held.timers[0]!.run()
        expect(erased).toEqual(['v/a1'])
        expect(chats.pending.size).toBe(0)
        expect(chats.restore(['a1'])).toEqual([])
    })

    test('a restored id leaves the trash once', () => {
        held = holdTimers()
        const chats = undoableTrash(
            () => true,
            async () => {},
        )
        chats.trash(['a1'])
        expect(chats.restore(['a1', 'never'])).toEqual(['a1'])
        expect(chats.restore(['a1'])).toEqual([])
        expect(chats.pending.size).toBe(0)
    })
})
