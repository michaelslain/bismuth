// app/src/ui/widgetKeys.test.ts
import { describe, it, expect, afterEach } from 'bun:test'
import {
    isDismissKey,
    isConfirmKey,
    isConfirmBackKey,
    isConfirmModKey,
    isActivateKey,
    isTabKey,
} from './widgetKeys'
import { settings, setSettings } from '../settings'

// Faithful synthetic KeyboardEvent — key AND code both set, matching what a real
// browser event carries for these named keys (matchesCombo reads both).
function ev(
    key: 'Escape' | 'Enter' | '.',
    mods: Partial<{ shift: boolean; meta: boolean; code: string }> = {},
): KeyboardEvent {
    return {
        key,
        code: mods.code ?? key,
        metaKey: !!mods.meta,
        ctrlKey: false,
        altKey: false,
        shiftKey: !!mods.shift,
    } as KeyboardEvent
}

// Mod+. as a real browser event actually reports it: key '.', physical code
// "Period", metaKey held.
const modPeriod = () => ev('.', { meta: true, code: 'Period' })

const originalDismiss = settings.keybindings['ui-dismiss']
const originalConfirm = settings.keybindings['ui-confirm']

afterEach(() => {
    setSettings('keybindings', 'ui-dismiss', originalDismiss)
    setSettings('keybindings', 'ui-confirm', originalConfirm)
})

describe('isDismissKey', () => {
    it('Escape dismisses under the default setting', () => {
        setSettings('keybindings', 'ui-dismiss', 'Escape')
        expect(isDismissKey(ev('Escape'))).toBe(true)
    })

    it('Enter is not a dismiss', () => {
        setSettings('keybindings', 'ui-dismiss', 'Escape')
        expect(isDismissKey(ev('Enter'))).toBe(false)
    })

    it('lockout guard: an EMPTY setting still falls back to Escape', () => {
        setSettings('keybindings', 'ui-dismiss', '')
        expect(isDismissKey(ev('Escape'))).toBe(true)
        // the fallback is for an EMPTY setting only — once the setting holds a
        // real combo, that combo governs and Escape is not also accepted
        setSettings('keybindings', 'ui-dismiss', 'Mod+.')
        expect(isDismissKey(modPeriod())).toBe(true)
        expect(isDismissKey(ev('Escape'))).toBe(false)
    })

    it('rebound to something else: Escape no longer dismisses, the new combo does', () => {
        setSettings('keybindings', 'ui-dismiss', 'Mod+.')
        expect(isDismissKey(ev('Escape'))).toBe(false)
        expect(isDismissKey(modPeriod())).toBe(true)
    })
})

describe('isConfirmKey', () => {
    it('Enter confirms under the default setting', () => {
        setSettings('keybindings', 'ui-confirm', 'Enter')
        expect(isConfirmKey(ev('Enter'))).toBe(true)
    })

    it('Shift+Enter is NOT a confirm', () => {
        setSettings('keybindings', 'ui-confirm', 'Enter')
        expect(isConfirmKey(ev('Enter', { shift: true }))).toBe(false)
    })

    it('empty setting means no confirm key at all', () => {
        setSettings('keybindings', 'ui-confirm', '')
        expect(isConfirmKey(ev('Enter'))).toBe(false)
    })
})

describe('isActivateKey', () => {
    const key = (k: string, mods: Partial<KeyboardEvent> = {}) =>
        ({
            key: k,
            code: k === ' ' ? 'Space' : k,
            metaKey: false,
            ctrlKey: false,
            altKey: false,
            shiftKey: false,
            ...mods,
        }) as KeyboardEvent

    it('Enter and Space activate', () => {
        expect(isActivateKey(key('Enter'))).toBe(true)
        expect(isActivateKey(key(' '))).toBe(true)
    })
    it('a modifier or another key does not', () => {
        expect(isActivateKey(key('Enter', { shiftKey: true }))).toBe(false)
        expect(isActivateKey(key('Enter', { metaKey: true }))).toBe(false)
        expect(isActivateKey(key('a'))).toBe(false)
    })
})

describe('isTabKey', () => {
    it('Tab only', () => {
        expect(isTabKey({ key: 'Tab' } as KeyboardEvent)).toBe(true)
        expect(isTabKey({ key: 'a' } as KeyboardEvent)).toBe(false)
    })
})

describe('isConfirmBackKey', () => {
    it('is Shift+Enter under the default, and plain Enter is not it', () => {
        expect(isConfirmBackKey(ev('Enter', { shift: true }))).toBe(true)
        expect(isConfirmBackKey(ev('Enter'))).toBe(false)
        expect(isConfirmBackKey(ev('Escape', { shift: true }))).toBe(false)
    })
    it('follows a rebound ui-confirm', () => {
        setSettings('keybindings', 'ui-confirm', 'Mod+.')
        expect(isConfirmBackKey(ev('Enter', { shift: true }))).toBe(false)
        expect(isConfirmBackKey({ ...modPeriod(), shiftKey: true } as KeyboardEvent)).toBe(true)
    })
    it('is nothing when ui-confirm is empty', () => {
        setSettings('keybindings', 'ui-confirm', '')
        expect(isConfirmBackKey(ev('Enter', { shift: true }))).toBe(false)
    })
})

describe('isConfirmModKey', () => {
    it('is Mod plus the confirm chord, and follows a rebinding', () => {
        expect(isConfirmModKey(ev('Enter', { meta: true }))).toBe(true)
        expect(isConfirmModKey(ev('Enter'))).toBe(false)
        setSettings('keybindings', 'ui-confirm', 'Shift+Enter')
        expect(isConfirmModKey(ev('Enter', { meta: true, shift: true }))).toBe(true)
        expect(isConfirmModKey(ev('Enter', { meta: true }))).toBe(false)
    })

    it('is no key when ui-confirm is empty or already holds the modifier', () => {
        setSettings('keybindings', 'ui-confirm', '')
        expect(isConfirmModKey(ev('Enter', { meta: true }))).toBe(false)
        setSettings('keybindings', 'ui-confirm', 'Mod+.')
        expect(isConfirmModKey(modPeriod())).toBe(false)
    })
})
