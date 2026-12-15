import { test, expect } from 'bun:test'
import { registerSidecarFlush } from '../editorRegistry'
import { applyExternalMove, parseMoveArgs } from './externalMove'

test('parseMoveArgs takes two different paths and refuses anything else', () => {
    expect(parseMoveArgs({ from: 'a.md', to: 'b/a.md' })).toEqual({ from: 'a.md', to: 'b/a.md' })
    expect(typeof parseMoveArgs({ from: 'a.md' })).toBe('string')
    expect(typeof parseMoveArgs({ from: 'a.md', to: 'a.md' })).toBe('string')
    expect(typeof parseMoveArgs(undefined)).toBe('string')
})

test('applyExternalMove saves pending writes under the old path before repointing the tabs', async () => {
    const order: string[] = []
    const unregister = registerSidecarFlush('ext/move.png', async () => {
        order.push('flush')
    })
    const target = new EventTarget()
    target.addEventListener('bismuth-moved', e => {
        order.push(`moved ${JSON.stringify((e as CustomEvent).detail)}`)
    })
    await applyExternalMove('ext', 'elsewhere/ext', target)
    unregister()
    expect(order).toEqual(['flush', 'moved {"from":"ext","to":"elsewhere/ext"}'])
})
