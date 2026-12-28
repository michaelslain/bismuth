import { describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import {
    applyMessage,
    CENTER_MAX_WIDTH,
    CORNER_MAX_WIDTH,
    enterKeyframes,
    exitKeyframes,
    crystalMood,
    growKeyframes,
    tokenMs,
    windowPlacement,
    forgetQuickChatEntry,
    isClick,
    popoverPlacement,
    popoverWidth,
    quickChatFor,
    rememberQuickChat,
    sendApply,
} from './quickAskLogic'
import { paletteTopPx } from '../palette/paletteTop'

describe('applyMessage', () => {
    test('names the note and asks for a direct edit', () => {
        const m = applyMessage('notes/fox.md')
        expect(m).toContain('notes/fox.md')
        expect(m).toContain('edit the file directly')
    })
})

describe('remembered quick chats', () => {
    test('a key finds its chat; an unknown key finds none', () => {
        const { list } = rememberQuickChat([], 'a.md', 'quick-1')
        expect(quickChatFor(list, 'a.md')).toBe('quick-1')
        expect(quickChatFor(list, 'b.md')).toBeNull()
    })

    test('one entry per key, most recent last', () => {
        let list = rememberQuickChat([], 'a.md', 'quick-1').list
        list = rememberQuickChat(list, 'b.md', 'quick-2').list
        list = rememberQuickChat(list, 'a.md', 'quick-1').list
        expect(list).toEqual([
            { chatId: 'quick-2', key: 'b.md' },
            { chatId: 'quick-1', key: 'a.md' },
        ])
    })

    test('a key given a new chat evicts its old one', () => {
        const first = rememberQuickChat([], 'a.md', 'quick-1').list
        const r = rememberQuickChat(first, 'a.md', 'quick-9')
        expect(r.list).toEqual([{ chatId: 'quick-9', key: 'a.md' }])
        expect(r.evicted).toEqual(['quick-1'])
    })

    test('past the cap the oldest falls off and is reported', () => {
        let list = rememberQuickChat([], 'a.md', 'quick-1', 2).list
        list = rememberQuickChat(list, 'b.md', 'quick-2', 2).list
        const r = rememberQuickChat(list, 'c.md', 'quick-3', 2)
        expect(r.list.map(e => e.key)).toEqual(['b.md', 'c.md'])
        expect(r.evicted).toEqual(['quick-1'])
    })

    test('forgetting drops the entry by chat id', () => {
        const { list } = rememberQuickChat([], 'a.md', 'quick-1')
        expect(forgetQuickChatEntry(list, 'quick-1')).toEqual([])
    })
})

describe('isClick', () => {
    test('a press that stays within 4px is a click; past it, a drag', () => {
        expect(isClick({ x: 10, y: 10 }, { x: 13, y: 10 })).toBe(true)
        expect(isClick({ x: 10, y: 10 }, { x: 20, y: 10 })).toBe(false)
    })
})

describe('crystalMood', () => {
    const on = {
        daemonEnabled: true,
        streaming: false,
        hasReplyText: false,
        typing: false,
    }
    test('asleep whenever the daemon is off', () => {
        expect(
            crystalMood({
                ...on,
                daemonEnabled: false,
                streaming: true,
                typing: true,
            }),
        ).toBe('asleep')
    })
    test('thinking until reply text, then talking', () => {
        expect(crystalMood({ ...on, streaming: true })).toBe('thinking')
        expect(crystalMood({ ...on, streaming: true, hasReplyText: true })).toBe(
            'talking',
        )
    })
    test('listening while typing, idle otherwise', () => {
        expect(crystalMood({ ...on, typing: true })).toBe('listening')
        expect(crystalMood(on)).toBe('idle')
    })
})

describe('popoverWidth', () => {
    test('min(560, pane - 32)', () => {
        expect(popoverWidth(1000)).toBe(560)
        expect(popoverWidth(400)).toBe(368)
    })
})

const pane = { left: 100, top: 50, width: 800, height: 600 }
const size = { width: 480, height: 40 }

describe('popoverPlacement', () => {
    test('below the caret line when there is room, 6px gap, as tall as the room allows', () => {
        const r = popoverPlacement({
            caret: { left: 300, top: 300, bottom: 320 },
            pane,
            size,
        })
        // room below: (50 + 600 - 16) - 326 = 308; above: 300 - 6 - 66 = 228
        expect(r).toEqual({
            left: 300,
            top: 326,
            side: 'below',
            maxHeight: 308,
        })
    })

    test('above the caret line when there is less room below than above', () => {
        const r = popoverPlacement({
            caret: { left: 300, top: 500, bottom: 520 },
            pane,
            size,
        })
        expect(r).toEqual({
            left: 300,
            top: 500 - 6 - 40,
            side: 'above',
            maxHeight: 428,
        })
    })

    test('the side depends on the room, never on the size, so growth never flips it', () => {
        const caret = { left: 300, top: 300, bottom: 320 }
        const small = popoverPlacement({ caret, pane, size })
        const grown = popoverPlacement({
            caret,
            pane,
            size: { width: 480, height: 300 },
        })
        expect(grown.side).toBe(small.side)
        expect(grown.top).toBe(326)
    })

    test('maxHeight is capped at 560', () => {
        const tall = { left: 0, top: 0, width: 800, height: 2000 }
        const r = popoverPlacement({
            caret: { left: 100, top: 10, bottom: 30 },
            pane: tall,
            size,
        })
        expect(r.maxHeight).toBe(560)
    })

    test('pane-top with no caret: centred, 48px from the top', () => {
        const r = popoverPlacement({ caret: null, pane, size })
        expect(r).toEqual({
            left: 100 + (800 - 480) / 2,
            top: 98,
            side: 'pane-top',
            maxHeight: 50 + 600 - 16 - 98,
        })
    })

    test('clamped inside the pane with a 16px inset', () => {
        const right = popoverPlacement({
            caret: { left: 880, top: 300, bottom: 320 },
            pane,
            size,
        })
        expect(right.left).toBe(100 + 800 - 16 - 480)
        const left = popoverPlacement({
            caret: { left: 10, top: 300, bottom: 320 },
            pane,
            size,
        })
        expect(left.left).toBe(116)
    })
})

describe('sendApply', () => {
    test('is the only way the host applies', () => {
        const host = readFileSync(new URL('./QuickAskHost.tsx', import.meta.url), 'utf8')
        expect(host).toContain('sendApply(s, anchor.notePath)')
        expect(host).not.toMatch(/\.setDraft\(|\.send\(\)/)
    })

    test('allows edits and sends, leaving the draft and attachments alone', async () => {
        const composer = { draft: 'half-typed follow-up', attachments: ['img'] }
        const order: string[] = []
        const session = {
            ...composer,
            setPermissionModeLocal: (m: string) => void order.push(`mode:${m}`),
            // lands later, like the real one
            sendText: async (t: string) => {
                await Promise.resolve()
                order.push(t)
                return true
            },
            // the draft-and-send path, so a send through it would show
            setDraft(v: string) {
                this.draft = v
            },
            send() {
                void Promise.resolve().then(() => {
                    order.push(this.draft)
                    this.draft = ''
                    this.attachments = []
                })
            },
        }
        sendApply(session, 'notes/fox.md')
        await new Promise(r => setTimeout(r, 0))
        expect(order).toEqual(['mode:acceptEdits', applyMessage('notes/fox.md')])
        expect(session.draft).toBe(composer.draft)
        expect(session.attachments).toEqual(composer.attachments)
    })
})

describe('windowPlacement', () => {
    const viewport = { width: 1400, height: 900 }

    test('corner is attached: flush right, its bottom edge on the status bar', () => {
        const p = windowPlacement({ placement: 'corner', viewport, bottomInset: 24 })
        expect(p).toEqual({
            left: 1400 - CORNER_MAX_WIDTH,
            bottom: 24,
            width: CORNER_MAX_WIDTH,
            maxHeight: 630,
        })
    })

    test('corner never grows past the room above the status bar', () => {
        const p = windowPlacement({
            placement: 'corner',
            viewport: { width: 300, height: 200 },
            bottomInset: 24,
        })
        expect(p.width).toBe(300)
        expect(p.left).toBe(0)
        expect(p.maxHeight).toBe(140)
    })

    test('center takes the palette width, centred, top on the 20% line', () => {
        const p = windowPlacement({ placement: 'center', viewport })
        expect(p).toEqual({
            left: (1400 - CENTER_MAX_WIDTH) / 2,
            top: 180,
            width: CENTER_MAX_WIDTH,
            maxHeight: 540,
        })
    })

    test('center opens where ui.paletteTopOffset puts the palette', () => {
        const top = (value: string) => {
            const p = windowPlacement({
                placement: 'center',
                viewport,
                paletteTop: paletteTopPx(value, viewport.height),
            })
            return 'top' in p ? p.top : null
        }
        expect(top('5vh')).toBe(45)
        expect(top('10%')).toBe(90)
        expect(top('80px')).toBe(80)
        expect(top('0px')).toBe(0)
        expect(top('90vh')).toBe(360) // the palette's own 40vh cap
        expect(top('auto')).toBe(180)
    })

    test('center narrows on a narrow window', () => {
        const p = windowPlacement({
            placement: 'center',
            viewport: { width: 500, height: 900 },
        })
        expect(p.width).toBe(450)
        expect(p.left).toBe(25)
    })
})

describe('tokenMs', () => {
    test('reads plain and motion-scaled durations', () => {
        expect(tokenMs('260ms', 0)).toBe(260)
        expect(tokenMs(' 0.14s ', 0)).toBe(140)
        expect(tokenMs('calc(260ms * 1)', 0)).toBe(260)
        expect(tokenMs('calc(120ms * 0.5)', 0)).toBe(60)
    })

    test('motion off reads as zero; unreadable falls back', () => {
        expect(tokenMs('calc(260ms * 0)', 99)).toBe(0)
        expect(tokenMs('', 99)).toBe(99)
        expect(tokenMs('var(--x)', 99)).toBe(99)
    })
})

describe('motion keyframes', () => {
    test('the corner rises out of the status bar edge, shown only above it', () => {
        expect(enterKeyframes('corner')).toEqual([
            { transform: 'translateY(100%)', clipPath: 'inset(0 0 100% 0)' },
            { transform: 'translateY(0)', clipPath: 'inset(0 0 0 0)' },
        ])
    })

    test('the other placements fade in, and close is open played back', () => {
        expect(enterKeyframes('center')[0]).toMatchObject({ opacity: 0 })
        expect(exitKeyframes('center')).toEqual(
            [...enterKeyframes('center')].reverse(),
        )
        expect(exitKeyframes('corner')[1]).toMatchObject({
            transform: 'translateY(100%)',
        })
    })

    test('growth reveals the new part from the growing edge; no growth, no motion', () => {
        expect(growKeyframes(40, 'top')[0]).toEqual({
            clipPath: 'inset(40px 0 0 0)',
        })
        expect(growKeyframes(40, 'bottom')[0]).toEqual({
            clipPath: 'inset(0 0 40px 0)',
        })
        expect(growKeyframes(0, 'top')).toEqual([])
        expect(growKeyframes(-30, 'bottom')).toEqual([])
    })
})
