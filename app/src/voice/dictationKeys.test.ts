import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { EditorState, type TransactionSpec } from '@codemirror/state'
import type { EditorView } from '@codemirror/view'
import { dictationSpot } from '../editor/dictationSpot'
import { modalStack } from '../ui/modalStack'
import { dictating, setDictationDeps, startDictation, stopDictation } from './dictation'
import { handleDictationKey, stopOnDismiss } from './dictationKeys'

let told: string[]
const key = (init: Partial<KeyboardEvent>) => {
    const e = {
        key: '',
        code: '',
        altKey: false,
        ctrlKey: false,
        metaKey: false,
        shiftKey: false,
        defaultPrevented: false,
        target: null,
        preventDefault() {
            e.defaultPrevented = true
        },
        ...init,
    }
    return e as typeof e & KeyboardEvent
}
const optionD = (target: unknown = null) =>
    key({ key: '∂', code: 'KeyD', altKey: true, target: target as EventTarget })
const esc = (init: Partial<KeyboardEvent> = {}) => key({ key: 'Escape', code: 'Escape', ...init })

async function listen() {
    const v = {
        state: EditorState.create({ extensions: [dictationSpot] }),
        dispatch(spec: TransactionSpec) {
            v.state = v.state.update(spec).state
        },
        focus() {},
        dom: { style: { setProperty() {}, removeProperty() {} } },
    }
    await startDictation(v as unknown as EditorView)
    expect(dictating()).toBe(true)
}

beforeEach(() => {
    told = []
    setDictationDeps({
        microphone: async () => ({ close: async () => {} }),
        hear: async () => '',
        speech: async () => ({ ok: true }),
        tell: m => void told.push(m),
    })
})
afterEach(async () => {
    modalStack.length = 0
    await stopDictation()
    setDictationDeps(null)
})

describe('handleDictationKey', () => {
    test('the shortcut starts where a person writes a note, and nowhere else', () => {
        for (const target of [{ tagName: 'INPUT' }, { tagName: 'TEXTAREA' }, { tagName: 'DIV', closest: () => ({}) }])
            expect(handleDictationKey(optionD(target))).toBe(false)
        expect(told).toEqual([])
        // no note is focused here, which the start says
        expect(handleDictationKey(optionD())).toBe(true)
        expect(told).toEqual(['open a note to dictate into'])
    })

    test('the shortcut stops it from anywhere', async () => {
        await listen()
        expect(handleDictationKey(optionD({ tagName: 'INPUT' }))).toBe(true)
        expect(dictating()).toBe(false)
    })

    test('the dismiss key stops it, unless something on top has it', async () => {
        expect(handleDictationKey(esc())).toBe(false)
        await listen()
        expect(handleDictationKey(esc({ defaultPrevented: true }))).toBe(false)
        modalStack.push(Symbol('modal'))
        expect(handleDictationKey(esc())).toBe(false)
        // the note's own Escape binding leaves it to the modal too
        expect(stopOnDismiss()).toBe(false)
        modalStack.length = 0
        expect(dictating()).toBe(true)
        const e = esc()
        expect(handleDictationKey(e)).toBe(true)
        expect(e.defaultPrevented).toBe(true)
        expect(dictating()).toBe(false)
    })
})
