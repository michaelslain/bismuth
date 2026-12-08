import { expect, test } from 'bun:test'
import { modCommandTarget } from './modCommandTarget'

const pages = [{ modId: 'x', pageId: 'board', contentId: '::mod:x:board' }]

test('a page command opens the page pane', () => {
    expect(modCommandTarget(pages, 'mod:x:board')).toEqual({ open: '::mod:x:board' })
})

test('a declared command runs in the mod', () => {
    expect(modCommandTarget(pages, 'mod:x:sync')).toEqual({ run: 'mod:x:sync' })
})
