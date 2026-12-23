// app/src/ui/popover/createMenuNav.test.ts
import { afterEach, describe, expect, it } from 'bun:test'
import { createMenuNav } from './createMenuNav'
import { settings, setSettings } from '../../settings'

function press(
    nav: ReturnType<typeof createMenuNav>,
    key: string,
    code = key,
    metaKey = false,
): boolean {
    let consumed = false
    nav.onKeyDown({
        key,
        code,
        metaKey,
        ctrlKey: false,
        altKey: false,
        shiftKey: false,
        preventDefault: () => (consumed = true),
    } as unknown as KeyboardEvent)
    return consumed
}

function menu() {
    const log: string[] = []
    const nav = createMenuNav({
        count: () => 3,
        onSelect: i => log.push(`select ${i}`),
        onEscape: () => log.push('dismiss'),
    })
    return { nav, log }
}

const originalDismiss = settings.keybindings['ui-dismiss']
const originalConfirm = settings.keybindings['ui-confirm']

afterEach(() => {
    setSettings('keybindings', 'ui-dismiss', originalDismiss)
    setSettings('keybindings', 'ui-confirm', originalConfirm)
})

describe('createMenuNav keys', () => {
    it('closes on Escape and picks on Enter by default', () => {
        const { nav, log } = menu()
        expect(press(nav, 'ArrowDown')).toBe(true)
        expect(press(nav, 'Enter')).toBe(true)
        expect(press(nav, 'Escape')).toBe(true)
        expect(log).toEqual(['select 1', 'dismiss'])
    })

    it('closes on a rebound ui-dismiss, which replaces Escape', () => {
        setSettings('keybindings', 'ui-dismiss', 'Mod+.')
        const { nav, log } = menu()
        expect(press(nav, 'Escape')).toBe(false)
        expect(log).toEqual([])
        expect(press(nav, '.', 'Period', true)).toBe(true)
        expect(log).toEqual(['dismiss'])
    })

    it('picks on a rebound ui-confirm, which replaces Enter', () => {
        setSettings('keybindings', 'ui-confirm', 'Mod+.')
        const { nav, log } = menu()
        expect(press(nav, 'Enter')).toBe(false)
        expect(log).toEqual([])
        expect(press(nav, '.', 'Period', true)).toBe(true)
        expect(log).toEqual(['select 0'])
    })
})
