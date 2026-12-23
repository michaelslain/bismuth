// Cases of createFileText.test.ts.
import { expect, test } from 'bun:test'
import { changed, files, sleep } from '../drawing/_dom'

const { createRoot } = await import('solid-js')
const { default: createFileText } = await import('./createFileText')

test('the text follows the file, and only that file', async () => {
    files.set('s.py', 'one')
    const { text, dispose } = createRoot(dispose => ({ text: createFileText(() => 's.py'), dispose }))
    await sleep(20)
    expect(text()).toBe('one')
    files.set('s.py', 'two')
    changed('other.py')
    await sleep(20)
    expect(text()).toBe('one')
    changed('s.py')
    await sleep(20)
    expect(text()).toBe('two')
    files.set('s.py', 'three')
    changed()
    await sleep(20)
    expect(text()).toBe('three')
    dispose()
})
