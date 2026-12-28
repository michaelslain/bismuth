// app/src/saveSettings.test.ts
import { beforeEach, expect, test } from 'bun:test'
import saveChanges from './saveSettings'
import { dismissToast, toasts } from './ui/toastStore'

beforeEach(() => toasts().forEach(t => dismissToast(t.id)))

const changes = [
    { path: ['editor', 'vimMode'], value: true },
    { path: ['graph', 'spin'], value: false },
]

test('settings that could not be saved show one toast with the reason', async () => {
    await saveChanges(changes, () => Promise.reject(new Error('nothing was saved: .settings has a YAML error')))
    expect(toasts().map(t => t.message)).toEqual(['Could not save a setting: nothing was saved: .settings has a YAML error'])
})

test('saved settings show nothing', async () => {
    const sent: string[][] = []
    await saveChanges(changes, async path => void sent.push(path))
    expect(sent).toEqual(changes.map(c => c.path))
    expect(toasts()).toEqual([])
})
