// Cases of quitSave.test.ts on the real note editor. Apart from _editorHarnessCases.ts, whose writes held
// back for good would keep a quit waiting.
import { afterAll, afterEach, expect, test } from 'bun:test'
import type { EditorView } from '@codemirror/view'
import { mountEditor, removeDom, type EditorHarness } from './editor/_editorHarness'

let h: EditorHarness | undefined
afterEach(() => {
    h?.dispose()
    h = undefined
    localStorage.clear()
})
afterAll(() => removeDom())

const slow = { autoSaveDelay: 60_000 }
const save = async () => {
    globalThis.Event = window.Event as typeof Event // the harness leaves Bun's own, which its window refuses
    return (await import('./quitSave')).saveEverything()
}

const md = 'top\n\n| a | b |\n| --- | --- |\n| one | two |\n\nend\n'

/** Type ` typed` after the `one` of the table in `host`, and stay in its cell. */
async function typeInCell(host: HTMLElement) {
    const cell = [...host.querySelectorAll<HTMLElement & { _cellCM?: EditorView }>('[data-cell]')].find(c =>
        c.textContent?.includes('one'),
    )!
    for (const type of ['pointerdown', 'mousedown', 'mouseup', 'click'])
        cell.dispatchEvent(new window.MouseEvent(type, { bubbles: true, cancelable: true, button: 0 }))
    cell.focus()
    await h!.until(() => !!cell._cellCM, 'the cell editor')
    const typing = cell._cellCM!
    typing.focus()
    typing.dispatch({ changes: { from: typing.state.doc.length, insert: ' typed' } })
}

test('text still being typed in a table cell is on disk before the window goes', async () => {
    h = await mountEditor({ path: 't.md', files: { 't.md': md }, initialText: md, editor: slow })
    await h.until(() => !!document.querySelector('[data-cell]'), 'a cell')
    await typeInCell(document.body)
    await save()
    expect(h.backend.files.get('t.md')).toContain('| one typed | two |')
})

test('what is typed while the last save is out is saved too', async () => {
    h = await mountEditor({ path: 'a.md', files: { 'a.md': 'hello' }, initialText: 'hello', editor: slow })
    h.type(' one')
    const hold = h.backend.hold()
    const quit = save()
    await h.until(() => h!.backend.writing() > 0, 'the write')
    h.type(' two')
    hold.release()
    await quit
    expect(h.backend.files.get('a.md')).toBe('hello one two')
})

test('the save of a tab just closed is waited for', async () => {
    h = await mountEditor({ path: 'a.md', files: { 'a.md': 'hello' }, initialText: 'hello', editor: slow })
    h.type(' one')
    const hold = h.backend.hold()
    h.setPath(null)
    await h.until(() => h!.backend.writing() > 0, 'the write')
    let gone = false
    const quit = save().then(() => (gone = true))
    await h.settle()
    expect(gone).toBe(false)
    hold.release()
    await quit
    expect(h.backend.files.get('a.md')).toBe('hello one')
})

test('the save of a tab just closed is waited for while it still reads the file', async () => {
    h = await mountEditor({ path: 'a.md', files: { 'a.md': 'hello' }, initialText: 'hello', editor: slow })
    const { api } = await import('./api')
    const read = api.read
    api.read = async (...a) => {
        await new Promise(r => setTimeout(r, 15))
        return read(...a)
    }
    h.type(' one')
    h.setPath(null)
    await save()
    api.read = read
    expect(h.backend.files.get('a.md')).toBe('hello one')
})

test('a half-typed title renames nothing', async () => {
    h = await mountEditor({ path: 'Meeting.md', files: { 'Meeting.md': 'body' }, initialText: 'body', editor: slow })
    const { api } = await import('./api')
    const { move } = api
    let moves = 0
    api.move = async () => {
        moves++
        return { notes: [], left: [] }
    }
    await h.until(() => !!document.querySelector('textarea'), 'the title')
    const title = document.querySelector('textarea')!
    title.focus()
    title.value = 'Meet'
    title.dispatchEvent(new window.Event('input', { bubbles: true }))
    await save()
    api.move = move
    expect(moves).toBe(0)
})

test('text still being typed in a table of a book page is saved', async () => {
    h = await mountEditor({ path: 'x.md', files: { 'x.md': '' }, initialText: '', editor: slow })
    const { render } = await import('solid-js/web')
    const { createComponent } = await import('solid-js')
    const { default: TranscriptPage } = await import('./bases/TranscriptPage')
    const host = document.body.appendChild(document.createElement('div'))
    let saved = ''
    const dispose = render(() => createComponent(TranscriptPage, { text: md, onSave: (t: string) => (saved = t) } as never), host)
    await h.until(() => !!host.querySelector('[data-cell]'), 'a cell')
    await typeInCell(host)
    await save()
    dispose()
    host.remove()
    expect(saved).toContain('| one typed | two |')
})
