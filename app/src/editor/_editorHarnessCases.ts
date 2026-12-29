import { afterAll, afterEach, describe, expect, test } from 'bun:test'
import type { EditorView } from '@codemirror/view'
import { undo } from '@codemirror/commands'
import { writeColumns } from '../../../core/src/noteColumns'
import { stillThere } from './columnHost'
import { columnsIn } from './columnsDoc'
import { columnMenuItems } from './columnsMenu'
import { moveText } from './moveText'
import { mountEditor, removeDom, type EditorHarness } from './_editorHarness'

afterAll(() => removeDom())

/** The unsaved-text slots in `localStorage`, by their key. */
function stashKeys(): string[] {
    const keys: string[] = []
    for (let i = 0; i < localStorage.length; i++) {
        const key = localStorage.key(i)
        if (key?.startsWith('bismuth-pending-edit')) keys.push(key)
    }
    return keys
}

let h: EditorHarness | undefined
afterEach(() => {
    h?.dispose()
    h = undefined
    localStorage.clear()
})

describe('save', () => {
    test('typing then the autosave writes the text', async () => {
        h = await mountEditor({ path: 'a.md', files: { 'a.md': 'hello' }, initialText: 'hello' })
        h.type(' world')
        await h.until(() => h!.backend.files.get('a.md') === 'hello world', 'the write')
        expect(h.backend.writes.at(-1)).toEqual({ path: 'a.md', contents: 'hello world', baseText: 'hello' })
        await h.until(() => h!.saved() > 0, 'onSaved')
        // The first case pays for the cold Editor mount, which runs past 5s when the gate runs test
        // files in parallel on a loaded machine.
    }, 20_000)

    test('a disk change from outside reloads the buffer', async () => {
        h = await mountEditor({ path: 'a.md', files: { 'a.md': 'hello' }, initialText: 'hello' })
        h.backend.change('a.md', 'hello there')
        await h.until(() => h!.text() === 'hello there', 'the reload')
        expect(h.backend.writes).toEqual([])
    })

    test("the editor's own write echo does not reload it over what was typed since", async () => {
        h = await mountEditor({
            path: 'a.md',
            files: { 'a.md': 'hello' },
            initialText: 'hello',
            editor: { autoSaveDelay: 150 },
        })
        h.type('A')
        await h.until(() => h!.backend.files.get('a.md') === 'helloA', 'the first write')
        h.type('B') // typed after the write, before the next autosave
        const readsBefore = h.backend.reads.length
        h.echo('a.md') // the watcher reports the first write
        await h.settle()
        expect(h.text()).toBe('helloAB')
        expect(h.backend.reads.length).toBe(readsBefore) // the typed-since buffer is not read against disk
        await h.until(() => h!.backend.files.get('a.md') === 'helloAB', 'the second write')
        h.echo('a.md')
        await h.settle()
        expect(h.text()).toBe('helloAB')
    })
})

describe('recovery', () => {
    test('an autosave that fails says so and leaves the typing pending, then writes it once the disk takes it', async () => {
        h = await mountEditor({ path: 'a.md', files: { 'a.md': 'hello' }, initialText: 'hello' })
        h.backend.failWrites(new Error('disk full'))
        h.type(' world')
        await h.until(() => h!.toasts().some(t => t.includes("Couldn't save a.md")), 'the failure toast')
        expect(h.backend.files.get('a.md')).toBe('hello')
        h.backend.failWrites(null)
        h.type('!') // the next autosave carries both
        await h.until(() => h!.backend.files.get('a.md') === 'hello world!', 'the write')
    })

    test('a rename asked for again after a save that failed is refused again, then takes the typing along', async () => {
        const { flushEditorByPath } = await import('../editorRegistry')
        h = await mountEditor({ path: 'a.md', files: { 'a.md': 'one\n' }, initialText: 'one\n', editor: { autoSaveDelay: 60_000 } })
        h.type('two')
        h.backend.failWrites(new Error('disk full'))
        await expect(flushEditorByPath('a.md')).rejects.toThrow('disk full')
        await expect(flushEditorByPath('a.md')).rejects.toThrow('disk full')
        h.backend.failWrites(null)
        await flushEditorByPath('a.md')
        expect(h.backend.files.get('a.md')).toBe('one\ntwo')
    })

    test('a second move asked for while the first is still saving waits for it, and is refused with it', async () => {
        const { flushEditorByPath } = await import('../editorRegistry')
        h = await mountEditor({ path: 'a.md', files: { 'a.md': 'one\n' }, initialText: 'one\n', editor: { autoSaveDelay: 60_000 } })
        const hold = h.backend.hold()
        h.type('two')
        const first = flushEditorByPath('a.md').then(() => 'saved', () => 'refused')
        await h.until(() => h!.backend.writing() > 0, 'the write to start')
        let over = false
        const second = flushEditorByPath('a.md').then(() => 'saved', () => 'refused').finally(() => (over = true))
        await h.settle()
        expect(over).toBe(false)
        h.backend.failWrites(new Error('disk full'))
        hold.fail(new Error('disk full'))
        expect(await Promise.all([first, second])).toEqual(['refused', 'refused'])
        h.backend.failWrites(null)
        await flushEditorByPath('a.md')
        expect(h.backend.files.get('a.md')).toBe('one\ntwo')
    })

    test('typing from a save that failed is kept and written when the note opens again', async () => {
        h = await mountEditor({
            path: 'a.md',
            files: { 'a.md': 'hello' },
            initialText: 'hello',
            editor: { autoSaveDelay: 60_000 },
        })
        h.backend.failWrites(new Error('disk full'))
        h.type(' world')
        h.hidePage() // the page hides: the buffer is stashed and written in place, and the write fails
        const refused = () => h!.toasts().filter(t => t.includes("Couldn't save a.md")).length
        await h.until(() => refused() > 0, 'the failure toast')
        expect(h.backend.files.get('a.md')).toBe('hello')
        expect(stashKeys()).toHaveLength(1)
        const before = refused()
        h.dispose()
        // Closing saves once more. The next editor brings a disk of its own, which would take that save.
        await h.until(() => refused() > before, 'the closing save to be refused too')
        expect(stashKeys()).toHaveLength(1)

        h = await mountEditor({ path: 'a.md', files: { 'a.md': 'hello' }, initialText: 'hello' })
        await h.until(() => h!.text() === 'hello world', 'the stash to be merged in')
        await h.until(() => h!.backend.files.get('a.md') === 'hello world', 'the recovered text to be written')
        await h.until(() => stashKeys().length === 0, 'the stash to be cleared')
    })

    for (const slow of [false, true])
        test(`a note left and opened again while its last save is ${slow ? 'still writing' : 'on its way'} shows the typing and keeps it`, async () => {
            h = await mountEditor({ path: 'a.md', files: { 'a.md': 'hello', 'b.md': 'other' }, editor: { autoSaveDelay: 60_000 } })
            await h.until(() => h!.text() === 'hello')
            const hold = slow ? h.backend.hold() : undefined
            h.type(' world')
            h.setPath('b.md')
            if (slow) await h.until(() => h!.backend.writing() > 0, 'the save to start')
            h.setPath('a.md')
            if (slow) await h.until(() => h!.text() === 'hello world', 'the stash to be merged in')
            hold?.release()
            await h.until(() => h!.backend.files.get('a.md') === 'hello world', 'the save to land')
            h.echo('a.md')
            await h.until(() => h!.text() === 'hello world', 'the typing to be shown')
            await h.until(() => stashKeys().length === 0, 'the stash to be cleared')
            expect(h.backend.files.get('a.md')).toBe('hello world')
            expect(h.backend.files.get('b.md')).toBe('other')
        })

    test('a window that closes with typing pending stashes it and sends a keep-alive write', async () => {
        h = await mountEditor({
            path: 'a.md',
            files: { 'a.md': 'hello' },
            initialText: 'hello',
            editor: { autoSaveDelay: 60_000 },
        })
        h.type(' world')
        h.backend.hold() // the page is gone before any write finishes
        h.windowEvent('beforeunload')
        expect(h.backend.keepalives).toHaveLength(1)
        expect(h.backend.keepalives[0]!.body).toMatchObject({ path: 'a.md', contents: 'hello world', baseText: 'hello' })
        expect(stashKeys()).toHaveLength(1)
        h.dispose()

        // the keep-alive write never landed: the next open finds the stash
        h = await mountEditor({ path: 'a.md', files: { 'a.md': 'hello' }, initialText: 'hello' })
        await h.until(() => h!.text() === 'hello world', 'the stash to be merged in')
    })

    test('a stash that the file already holds is dropped', async () => {
        h = await mountEditor({
            path: 'a.md',
            files: { 'a.md': 'hello' },
            initialText: 'hello',
            editor: { autoSaveDelay: 60_000 },
        })
        h.type(' world')
        h.backend.hold()
        h.windowEvent('beforeunload')
        h.dispose()

        h = await mountEditor({ path: 'a.md', files: { 'a.md': 'hello world' }, initialText: 'hello world' })
        await h.until(() => stashKeys().length === 0, 'the stash to be dropped')
        expect(h.text()).toBe('hello world')
    })
})

describe('settings rebuild', () => {
    const LEAVES = ['lineNumbers', 'livePreview', 'spellcheck', 'grammarCheck'] as const
    for (const handed of [true, false]) {
        for (const leaf of LEAVES) {
            test(`${leaf} rebuilds the view, text ${handed ? 'handed in' : 'loaded by the editor'}`, async () => {
                h = await mountEditor({
                    path: 'a.md',
                    files: { 'a.md': 'hello' },
                    ...(handed ? { initialText: 'hello' } : {}),
                })
                await h.until(() => h!.text() === 'hello')
                const before = h.view()
                h.setEditorSetting(leaf, !h.editorSetting(leaf))
                await h.until(() => h!.view() !== before, 'a rebuilt view')
                expect(h.text()).toBe('hello')
            })
        }
    }

    for (const path of ['a.md', '.settings']) {
        for (const leaf of ['wrapSelection', 'lineWrapping'] as const) {
            test(`${leaf} switches in place and keeps the undo history, in ${path}`, async () => {
                h = await mountEditor({ path, files: { [path]: 'a: 1' }, initialText: 'a: 1' })
                h.type('2')
                const before = h.view()
                const wraps = () => h!.view().contentDOM.classList.contains('cm-lineWrapping')
                const wrapped = wraps()
                h.setEditorSetting(leaf, !h.editorSetting(leaf))
                await h.settle()
                expect(h.view()).toBe(before)
                expect(wraps()).toBe(leaf === 'lineWrapping' ? !wrapped : wrapped)
                undo(h.view())
                expect(h.text()).toBe('a: 1')
            })
        }
    }

    test('a setting changed in `.settings` leaves its editor as it is, with the way back to its default on the line', async () => {
        const text = 'editor:\n  lineHeight: 1.4'
        h = await mountEditor({ path: '.settings', files: { '.settings': text }, initialText: text })
        const before = h.view()
        before.dispatch({ selection: { anchor: text.length } })
        const button = () => before.dom.querySelector('[aria-label^="back to the default"]')
        expect(button()).not.toBeNull()
        h.setEditorSetting('lineHeight', 1.6)
        const { setCustomThemesFeed } = await import('../customThemes')
        setCustomThemesFeed({ themes: [], invalid: [] }) // read again at every save of the settings
        await h.settle()
        expect(h.view() === before).toBe(true)
        expect(button()).not.toBeNull()
    })
})

describe('a write in flight', () => {
    test('a late echo of an earlier write does not reload the buffer once a flush has asked for the next one', async () => {
        const { flushEditorByPath } = await import('../editorRegistry')
        h = await mountEditor({ path: 'a.md', files: { 'a.md': 'hello' }, initialText: 'hello' })
        h.type('A')
        await h.until(() => h!.backend.files.get('a.md') === 'helloA', 'the first write')
        const hold = h.backend.hold()
        h.type('B')
        await h.until(() => h!.backend.writing() > 0, 'the second write to start')
        const flush = flushEditorByPath('a.md') // what a rename does first: asks for the buffer to be on disk
        h.echo('a.md') // the watcher's notice of the first write arrives late
        await h.settle()
        expect(h.text()).toBe('helloAB')
        hold.release()
        await flush
        await h.settle()
        expect(h.text()).toBe('helloAB')
        expect(h.backend.files.get('a.md')).toBe('helloAB')
    })

    test('a change that arrives during an autosave is looked at once the write lands', async () => {
        h = await mountEditor({ path: 'a.md', files: { 'a.md': 'hello' }, initialText: 'hello' })
        await h.settle()
        const hold = h.backend.hold()
        h.type('A')
        await h.until(() => h!.backend.writing() > 0, 'the write to start')
        const readsBefore = h.backend.reads.length
        h.echo('a.md')
        await h.settle()
        expect(h.backend.reads.length).toBe(readsBefore) // the echo's read waits
        hold.release()
        await h.until(() => h!.backend.reads.length > readsBefore, 'the held change to be read')
        expect(h.text()).toBe('helloA')
    })

    test('typing whose write is out when the note is renamed outside the app lands in the renamed note', async () => {
        h = await mountEditor({ path: 'a.md', files: { 'a.md': 'hello' }, initialText: 'hello' })
        await h.settle()
        const hold = h.backend.hold()
        h.type('A')
        await h.until(() => h!.backend.writing() > 0, 'the write to start')
        // `bismuth move a.md b.md`: the app hears of it, then the file moves while the write is out
        const win = document.defaultView!
        win.dispatchEvent(new win.CustomEvent('bismuth-moved', { detail: { from: 'a.md', to: 'b.md' } }))
        h.setPath('b.md')
        h.backend.rename('a.md', 'b.md')
        await h.settle()
        hold.release()
        await h.until(() => h!.backend.files.get('b.md') === 'helloA', 'the typing to land in b.md')
        await h.settle()
        expect(h.backend.files.has('a.md')).toBe(false)
        expect(h.text()).toBe('helloA')
    })

    test('typing waiting to be saved goes to its note, not to the file that took its name in Finder', async () => {
        // no `initialText`: the editor reads the note, as the note cache does for it in the app
        h = await mountEditor({ path: 'a.md', files: { 'a.md': 'hello\n' } })
        await h.until(() => h!.text() === 'hello\n', 'the note')
        const win = document.defaultView!
        const follow = (e: Event) => {
            const d = (e as unknown as CustomEvent<{ from: string; to: string }>).detail
            if (d.from === 'a.md') h!.setPath(d.to) // what the tab does
        }
        win.addEventListener('bismuth-moved', follow as never)
        try {
            h.type('typed\n')
            h.backend.swap('a.md', 'b.md', 'another note\n')
            h.echo('a.md', 'b.md')
            await h.until(() => h!.backend.files.get('b.md') === 'hello\ntyped\n', 'the typing to land in b.md')
            await h.settle()
            expect(h.backend.files.get('a.md')).toBe('another note\n')
            await h.until(() => h!.text() === 'hello\ntyped\n', 'the tab to show its note')
            // and the next typing too
            h.type('more\n')
            await h.until(() => h!.backend.files.get('b.md') === 'hello\ntyped\nmore\n', 'the next save')
            expect(h.backend.files.get('a.md')).toBe('another note\n')
        } finally {
            win.removeEventListener('bismuth-moved', follow as never)
        }
    })

    test('the caret, and letters typed meanwhile, stay in a note renamed in Finder', async () => {
        h = await mountEditor({ path: 'a.md', files: { 'a.md': 'one\ntwo\n' } })
        await h.until(() => h!.text() === 'one\ntwo\n', 'the note')
        const win = document.defaultView!
        const key = (k: string) =>
            void document.body.dispatchEvent(new win.KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true }) as never)
        let heard = 0
        const follow = (e: Event) => {
            const d = (e as unknown as CustomEvent<{ from: string; to: string }>).detail
            // the save and the change notice may both report it
            if (d.from !== 'a.md' || heard++) return
            h!.setPath(d.to)
            key('X')
            key('Enter')
            key('Y')
        }
        win.addEventListener('bismuth-moved', follow as never)
        try {
            const old = h.view()
            old.focus()
            old.dispatch({ changes: { from: 3, insert: '!' }, selection: { anchor: 4 }, userEvent: 'input.type' })
            h.backend.swap('a.md', 'b.md', 'another note\n')
            h.echo('a.md', 'b.md')
            await h.until(() => h!.view() !== old && h!.text() === 'one!X\nY\ntwo\n', 'the letters in the renamed note')
            expect(document.activeElement).toBe(h.view().contentDOM as never)
            expect(h.view().state.selection.main.head).toBe(7)
            await h.until(() => h!.backend.files.get('b.md') === 'one!X\nY\ntwo\n', 'the letters on disk')
            expect(h.backend.files.get('a.md')).toBe('another note\n')
        } finally {
            win.removeEventListener('bismuth-moved', follow as never)
        }
    })

    /** Rename a.md to b.md in Finder with the caret after `one!`, and run `then` as soon as the app hears of it. */
    async function renameUnderCaret(then: (key: (k: string) => void) => void): Promise<void> {
        h = await mountEditor({ path: 'a.md', files: { 'a.md': 'one\ntwo\n' } })
        await h.until(() => h!.text() === 'one\ntwo\n', 'the note')
        const win = document.defaultView!
        const key = (k: string) =>
            void document.activeElement!.dispatchEvent(new win.KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true }) as never)
        const follow = () => {
            win.removeEventListener('bismuth-moved', follow as never)
            h!.setPath('b.md')
            then(key)
        }
        win.addEventListener('bismuth-moved', follow as never)
        h.view().focus()
        h.view().dispatch({ changes: { from: 3, insert: '!' }, selection: { anchor: 4 }, userEvent: 'input.type' })
        h.backend.swap('a.md', 'b.md', 'another note\n')
        await h.until(() => h!.backend.files.get('b.md') === 'one!\ntwo\n', 'the save')
    }

    test('Backspace typed while the renamed note opens again takes back a letter', async () => {
        await renameUnderCaret(key => ['t', 'e', 'Backspace', 'Backspace', 'Backspace', 'h'].forEach(key))
        await h!.until(() => h!.text() === 'oneh\ntwo\n', 'the keys in order')
        await h!.until(() => h!.backend.files.get('b.md') === 'oneh\ntwo\n', 'the keys on disk')
    })

    test('letters typed before the focus went elsewhere still land, and the focus stays there', async () => {
        const field = document.createElement('input')
        try {
            await renameUnderCaret(key => {
                key('X')
                document.body.appendChild(field)
                field.focus()
            })
            await h!.until(() => h!.text() === 'one!X\ntwo\n', 'the letter')
            expect(document.activeElement).toBe(field as never)
        } finally {
            field.remove()
        }
    })

    test('a note renamed twice before it opens again keeps the caret and the letters', async () => {
        await renameUnderCaret(key => {
            key('X')
            h!.backend.swap('b.md', 'c.md', '')
            h!.backend.files.delete('b.md')
            const win = document.defaultView!
            win.dispatchEvent(new win.CustomEvent('bismuth-moved', { detail: { from: 'b.md', to: 'c.md', outside: true } }) as never)
            h!.setPath('c.md')
        }).catch(() => {}) // b.md is gone again before the save is looked for
        await h!.until(() => h!.text() === 'one!X\ntwo\n', 'the letter in c.md')
        expect(document.activeElement).toBe(h!.view().contentDOM as never)
    })

    test('another note opened while the renamed one is on its way gets no key and no caret', async () => {
        await renameUnderCaret(key => {
            h!.backend.files.set('d.md', 'other\n')
            key('X')
            h!.setPath('d.md')
        })
        await h!.until(() => h!.text() === 'other\n', 'the other note')
        await h!.settle()
        expect(h!.text()).toBe('other\n')
        expect(document.activeElement).not.toBe(h!.view().contentDOM as never)
    })

    test('a pane that goes to something else than a note keeps no key', async () => {
        await renameUnderCaret(() => h!.setPath(null))
        await new Promise(resolve => setTimeout(resolve, 1200))
        const win = document.defaultView!
        const e = new win.KeyboardEvent('keydown', { key: 'g', bubbles: true, cancelable: true })
        document.body.dispatchEvent(e as never)
        expect(e.defaultPrevented).toBe(false)
    })

    test('a setting changed while the renamed note opens again leaves one editor', async () => {
        await renameUnderCaret(() => h!.setEditorSetting('lineNumbers', !h!.editorSetting('lineNumbers')))
        await h!.until(() => h!.text() === 'one!\ntwo\n', 'the note')
        await h!.settle()
        expect(document.querySelectorAll('.cm-editor')).toHaveLength(1)
        expect(h!.view().state.selection.main.head).toBe(4)
    })

    test('a note moved by the app or a shell keeps the text handed down, as the move comes after the notice', async () => {
        h = await mountEditor({ path: 'a.md', files: { 'a.md': 'one\n' }, initialText: 'one\n' })
        h.view().focus()
        const win = document.defaultView!
        win.dispatchEvent(new win.CustomEvent('bismuth-moved', { detail: { from: 'a.md', to: 'b.md' } }) as never)
        h.setPath('b.md')
        await h.settle()
        expect(h.text()).toBe('one\n')
    })

    test('a note in a folder that moves keeps its text and its unsaved typing at the new path', async () => {
        const { peekNoteCache } = await import('../noteCache')
        h = await mountEditor({ path: 'a/n.md', files: { 'a/n.md': 'one\n' }, initialText: 'one\n' })
        h.type('two')
        const win = document.defaultView!
        win.dispatchEvent(new win.CustomEvent('bismuth-moved', { detail: { from: 'a', to: 'b/a' } }) as never)
        // what FileView opens the note at its new path with, before the file is there
        expect(peekNoteCache('b/a/n.md')).toBe('one\ntwo')
        expect(peekNoteCache('a/n.md')).toBeUndefined()
    })

    test('a pane with nothing unsaved leaves the newer text another pane saved', async () => {
        const { peekNoteCache, primeNoteCache } = await import('../noteCache')
        h = await mountEditor({ path: 'c/n.md', files: { 'c/n.md': 'one\n' }, initialText: 'one\n' })
        primeNoteCache('c/n.md', 'one\ntwo')
        const win = document.defaultView!
        win.dispatchEvent(new win.CustomEvent('bismuth-moved', { detail: { from: 'c', to: 'd' } }) as never)
        expect(peekNoteCache('d/n.md')).toBe('one\ntwo')
    })

    test('a move that failed carries nothing back from a name that was taken', async () => {
        const { peekNoteCache } = await import('../noteCache')
        h = await mountEditor({ path: 'b.md', files: { 'b.md': 'the other note\n' }, initialText: 'the other note\n' })
        const win = document.defaultView!
        win.dispatchEvent(new win.CustomEvent('bismuth-moved', { detail: { from: 'b.md', to: 'a.md', failed: true } }) as never)
        expect(peekNoteCache('a.md')).toBeUndefined()
    })

    test('a page keeps its text when the folder it was in has left', async () => {
        h = await mountEditor({ path: 'a/n.md', files: { 'a/n.md': 'one\n' }, initialText: 'one\n' })
        h.backend.files.delete('a/n.md')
        h.echo('a', 'b/a')
        await h.settle()
        expect(h.text()).toBe('one\n')
    })

    test('a change that names only the folder of the note reaches it', async () => {
        h = await mountEditor({ path: 'b/a/n.md', files: { 'b/a/n.md': '' }, initialText: '' })
        h.backend.files.set('b/a/n.md', 'one\n')
        h.echo('a', 'b/a')
        await h.until(() => h!.text() === 'one\n', 'the note as it landed')
    })

    test('an edit made elsewhere while the folder moved shows once it lands', async () => {
        h = await mountEditor({ path: 'b/a/n.md', files: { 'b/a/n.md': 'one\n' }, initialText: 'one\n' })
        h.backend.files.set('b/a/n.md', 'one\nadded\n')
        h.echo('a', 'b/a')
        await h.until(() => h!.text() === 'one\nadded\n', 'the edit')
    })

    test('another note opened in the pane does not take the caret', async () => {
        h = await mountEditor({ path: 'a.md', files: { 'a.md': 'one\n', 'b.md': 'two\n' } })
        await h.until(() => h!.text() === 'one\n', 'the note')
        h.view().focus()
        h.setPath('b.md')
        await h.until(() => h!.text() === 'two\n', 'the other note')
        await h.settle()
        expect(document.activeElement).not.toBe(h.view().contentDOM as never)
    })

    test('typing left by a closed window goes to its note when another file took the name meanwhile', async () => {
        h = await mountEditor({ path: 'a.md', files: { 'a.md': 'hello\n' } })
        await h.until(() => h!.text() === 'hello\n', 'the note')
        h.type('typed\n')
        h.windowEvent('beforeunload')
        const id = (h.backend.keepalives.at(-1)!.body as { from?: string }).from!
        expect(typeof id).toBe('string')
        h.backend.swap('a.md', 'b.md', 'another note\n')
        const { files } = h.backend
        const key = stashKeys()[0]!
        const stash = localStorage.getItem(key)!
        expect(JSON.parse(stash).file).toBe(id)
        const moved: unknown[] = []
        const win = document.defaultView!
        const hear = (e: Event) => void moved.push((e as unknown as CustomEvent).detail)
        win.addEventListener('bismuth-moved', hear as never)
        try {
            h.setPath(null)
            await h.settle()
            files.set('b.md', 'hello\n') // the window closed before any save landed
            files.set('a.md', 'another note\n')
            localStorage.setItem(key, stash)
            moved.length = 0
            h.setPath('a.md')
            await h.until(() => moved.length > 0, 'the rename to be found')
            expect(moved).toEqual([{ from: 'a.md', to: 'b.md', outside: true }])
            h.setPath('b.md')
            await h.until(() => h!.text() === 'hello\ntyped\n', 'the typing to come back in b.md')
            expect(files.get('a.md')).toBe('another note\n')
        } finally {
            win.removeEventListener('bismuth-moved', hear as never)
        }
    })

    test('a note that changes path keeps the guard until the write lands', async () => {
        h = await mountEditor({ path: 'a.md', files: { 'a.md': 'hello', 'b.md': 'hello' }, initialText: 'hello' })
        await h.settle()
        const hold = h.backend.hold()
        h.type('A')
        await h.until(() => h!.backend.writing() > 0, 'the write to start')
        h.setPath('b.md') // the tab follows a rename while the write is out
        await h.settle()
        const readsBefore = h.backend.reads.filter(p => p === 'b.md').length
        h.echo('a.md', 'b.md') // the watcher reports the rename
        await h.settle()
        expect(h.backend.reads.filter(p => p === 'b.md').length).toBe(readsBefore)
        hold.release()
        await h.until(() => h!.backend.writing() === 0)
        await h.until(() => h!.backend.reads.filter(p => p === 'b.md').length > readsBefore, 'the held change to be read')
    })
})

describe('opening a note', () => {
    const stale = '---\na: 1\n---\nbody'

    test('the frontmatter reformat never writes over text the buffer has not seen', async () => {
        const onDisk = '---\na: 1\n---\nbody\nadded by an agent'
        h = await mountEditor({ path: 'a.md', files: { 'a.md': onDisk }, initialText: stale })
        await h.until(() => h!.text().includes('body'), 'the view')
        await h.settle()
        expect(h.backend.files.get('a.md')).toBe(onDisk)
    })

    test('the frontmatter reformat reaches a file the buffer is current with', async () => {
        h = await mountEditor({ path: 'a.md', files: { 'a.md': stale }, initialText: stale })
        await h.until(() => h!.backend.files.get('a.md') === '---\na: 1\n---\n\nbody', 'the write')
    })
})

describe('settings completion', () => {
    test('the folder list is read again after a change, and a failed template fetch is retried', async () => {
        h = await mountEditor({ path: '.settings', files: { '.settings': 'a: 1\n' }, initialText: 'a: 1\n' })
        const asked = (route: string) => h!.backend.gets.filter(g => g.startsWith(route)).length
        const rebuild = async () => {
            const before = h!.view()
            h!.setPath('a.md')
            await h!.until(() => h!.view() !== before, 'the other note')
            h!.setPath('.settings')
            await h!.until(() => h!.text() === 'a: 1\n', 'the rebuild')
            await h!.settle()
        }
        await h.until(() => !!h!.view(), 'the view')
        await h.settle()
        const trees = asked('/tree')
        const templates = asked('/templates')
        h.backend.change('newfolder', '')
        await h.settle()
        await rebuild()
        expect(asked('/tree')).toBeGreaterThan(trees)
        expect(asked('/templates')).toBeGreaterThan(templates)
    })
})

describe('side by side columns', () => {
    const note = `top\n\n${writeColumns(['left', 'right'])}\n\nend\n`
    const columns = (): EditorView[] => {
        const v = h!.view()
        const find = (v.constructor as typeof EditorView).findFromDOM
        return [...v.dom.querySelectorAll<HTMLElement>('[data-note-column] > .cm-editor')].map(el => find(el)!)
    }
    const typeIn = (i: number, text: string, from = columns()[i]!.state.doc.length, to = from) =>
        columns()[i]!.dispatch({
            changes: { from, to, insert: text },
            selection: { anchor: from + text.length },
            userEvent: 'input.type',
        })
    const open = async (text: string) => {
        h = await mountEditor({ path: 'a.md', files: { 'a.md': text }, initialText: text })
        await h.until(() => columns().length > 0, 'the columns')
    }

    test('typing in a column is saved, and only that column changes', async () => {
        await open(note)
        typeIn(1, ' side')
        await h!.until(() => h!.backend.files.get('a.md') !== note, 'the write')
        expect(h!.backend.files.get('a.md')).toBe(note.replace('right', 'right side'))
        expect(h!.view().state.selection.main.head).toBe(note.indexOf('right') + 'right side'.length)
    })

    test('a change on disk reaches the open column', async () => {
        await open(note)
        const [left] = columns()
        h!.backend.change('a.md', note.replace('right', 'from an agent'))
        await h!.until(() => columns()[1]!.state.doc.toString() === 'from an agent', 'the reload')
        expect(columns()[0]).toBe(left!)
        expect(h!.backend.writes).toEqual([])
    })

    test('a note with columns is not rewritten by being opened', async () => {
        const loose = '<!-- columns 2:1 -->\nleft\n<!-- column -->\n<!-- /columns -->'
        await open(loose)
        columns()[1]!.focus()
        await h!.settle()
        expect(h!.text()).toBe(loose)
        expect(h!.backend.writes).toEqual([])
    })

    test('the right-click rows write the note, and undo gives it back', async () => {
        const start = `top\n\nmove me\n\n${writeColumns(['left', 'right'])}\n`
        await open(start)
        h!.view().dispatch({ selection: { anchor: start.indexOf('move me') + 2 } })
        pick(h!.view(), 'Column right')()
        expect(columns().map(c => c.state.doc.toString())).toEqual(['', 'move me', 'left', 'right'])
        await h!.until(() => h!.backend.files.get('a.md') === h!.text() && h!.text() !== start, 'the write')
        undo(h!.view())
        expect(h!.text()).toBe(start)
        columns()[1]!.dispatch({ selection: { anchor: 1 } })
        pick(columns()[1]!, 'Move left')()
        expect(columns().map(c => c.state.doc.toString())).toEqual(['left\n\nright', ''])
        pick(columns()[0]!, 'Merge columns')()
        expect(h!.text()).toBe('top\n\nmove me\n\nleft\n\nright\n')
        while (undo(h!.view()));
        expect(h!.text()).toBe(start)
    })

    test('deleting one column leaves the others, and undo gives it back', async () => {
        const start = `top\n\n${writeColumns(['a', 'b', 'c'], [2, 1, 1])}\n\nend\n`
        await open(start)
        const drop = (i: number) =>
            columnMenuItems(columns()[i]!).find(r => r.label === 'Delete column')!.onSelect()
        drop(1)
        expect(h!.text()).toBe(`top\n\n${writeColumns(['a', 'c'], [2, 1])}\n\nend\n`)
        drop(0)
        expect(h!.text()).toBe('top\n\nc\n\nend\n')
        undo(h!.view())
        undo(h!.view())
        expect(h!.text()).toBe(start)
    })

    const pick = (view: EditorView, label: string) => columnMenuItems(view).find(i => i.label === label)!.onSelect
    const focused = () => columns().findIndex(c => c.contentDOM === document.activeElement)

    test('a menu left open while the note changes acts on the note as it is now', async () => {
        const next = `A LINE\n${note.replace('right', 'right, and more')}`
        for (const [label, view, result] of [
            ['Merge columns', () => columns()[0]!, 'A LINE\ntop\n\nleft\n\nright, and more\n\nend\n'],
            ['Move right', () => columns()[0]!, next.replace('left', '').replace('and more', 'and more\n\nleft')],
            ['Column left', () => h!.view(), next.replace('top', writeColumns(['A LINE\ntop', ''])).replace('A LINE\n<', '<')],
        ] as const) {
            await open(note)
            const select = pick(view(), label)
            h!.backend.change('a.md', next)
            await h!.until(() => h!.text() === next, 'the reload')
            select()
            expect(h!.text()).toBe(result)
            h!.dispose()
        }
    })

    test('text dragged out of a column moves, and one undo puts it back', async () => {
        const start = `---\ntags: x\n---\n\n${note}`
        await open(start)
        moveText({ view: columns()[1]!, from: 0, to: 3 }, h!.view(), start.length - 1)
        expect(h!.text()).toBe(start.replace('right', 'ht').replace('end', 'endrig'))
        undo(h!.view())
        expect(h!.text()).toBe(start)
        moveText({ view: h!.view(), from: start.indexOf('end'), to: start.length - 1 }, columns()[0]!, 4)
        expect(columns().map(c => c.state.doc.toString())).toEqual(['leftend', 'right'])
        undo(h!.view())
        moveText({ view: columns()[0]!, from: 0, to: 4 }, columns()[1]!, 5)
        expect(columns().map(c => c.state.doc.toString())).toEqual(['', 'rightleft'])
        undo(h!.view())
        // a selection that holds the whole block cannot go into it
        moveText({ view: h!.view(), from: 0, to: start.length }, columns()[0]!, 1)
        expect(h!.text()).toBe(start)
    })

    test('a marker pasted into a column leaves every column showing what the note holds', async () => {
        for (const [i, text, at] of [
            [0, '<!-- columns -->\n', 0],
            [1, '\n<!-- /columns -->', 5],
        ] as const) {
            await open(note)
            typeIn(i, text, at)
            expect(columns().map(c => c.state.doc.toString())).toEqual(['left', 'right'])
            typeIn(i, 'X')
            expect(columns()[i]!.state.doc.toString()).toBe(['leftX', 'rightX'][i]!)
            expect(h!.text().match(/<!-- column -->\n/g)).toHaveLength(1)
            h!.dispose()
        }
    })

    test('undo right after a new column keeps the caret in the columns', async () => {
        await open(note)
        columns()[1]!.focus()
        h!.view().dom.querySelector<HTMLElement>('.cm-column-edge [data-column-add] button')!.click()
        expect(focused()).toBe(2)
        undo(h!.view())
        await h!.settle()
        expect(h!.text()).toBe(note)
        expect(focused()).toBe(1)
    })

    test('undo takes back a cell merge made in a column, not the typing before it', async () => {
        const { setTableMergesEffect } = await import('./tableWidget')
        await open(note)
        typeIn(1, ' typed')
        await new Promise(r => setTimeout(r, 600))
        const change = { path: 'a.md', key: 'k', prev: [], next: [{ r: 0, c: 0, rowspan: 1, colspan: 2 }] }
        const stored = () => JSON.stringify(Object.entries(localStorage)).includes('colspan')
        columns()[0]!.dispatch({ effects: setTableMergesEffect.of(change as never) })
        expect(stored()).toBe(true)
        undo(h!.view())
        expect(stored()).toBe(false)
        expect(h!.text()).toBe(note.replace('right', 'right typed'))
    })

    test('what a file dropped on a column ends in, once that column is gone, is the note', async () => {
        await open(note)
        const [left] = columns()
        expect(stillThere(left!)).toBe(left!)
        pick(left!, 'Merge columns')()
        expect(stillThere(left!)).toBe(h!.view())
    })

    test('a code block that shows a marker line is not cut by a column', async () => {
        const code = '```md\nbefore\n<!-- column -->\nafter\n```'
        const start = `${code}\n\n${note}`
        await open(start)
        h!.view().dispatch({ selection: { anchor: 8 } })
        expect(columnMenuItems(h!.view())).toEqual([])
    })

    test('a page that is only shown offers no way to change its columns', async () => {
        h = await mountEditor({ path: 'a.md', files: { 'a.md': note }, initialText: note, readOnly: true })
        await h.until(() => columns().length > 0, 'the columns')
        expect(columnMenuItems(h.view())).toEqual([])
        expect(columnMenuItems(columns()[0]!)).toEqual([])
        expect(h.view().dom.querySelector('[data-note-columns]')!.hasAttribute('data-frozen')).toBe(true)
    })

    test('an open formula in a column hides nothing below the block', async () => {
        await open(`${writeColumns(['a\n\n$$\nx', 'right'])}\n\nprose between\n\n$$\ny\n$$\n\ntail\n`)
        expect(h!.view().contentDOM.textContent).toContain('prose between')
    })

    test('a rename in finder while typing in a column keeps the caret and the keys', async () => {
        h = await mountEditor({ path: 'c.md', files: { 'c.md': note } })
        await h.until(() => columns().length > 0, 'the columns')
        const win = document.defaultView!
        const key = (k: string) =>
            document.activeElement!.dispatchEvent(new win.KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true }) as never)
        const follow = () => {
            win.removeEventListener('bismuth-moved', follow as never)
            h!.setPath('d.md')
            for (const k of ['X', 'Backspace', 'Y']) key(k)
        }
        win.addEventListener('bismuth-moved', follow as never)
        columns()[0]!.focus()
        typeIn(0, '!')
        h.backend.swap('c.md', 'd.md', 'another note\n')
        await h.until(() => (h!.backend.files.get('d.md') ?? '').includes('left!Y'), 'the keys')
        expect(h.backend.files.get('d.md')).toBe(note.replace('left', 'left!Y'))
    }, 20_000)

    test('after any run of edits the note holds what the columns show, and undo gives it all back', async () => {
        const start = `top\n\n${writeColumns(['left\n\n- a\n- b', 'right', ''])}\nmid\n${writeColumns(['x', writeColumns(['y', 'z'])])}`
        for (const seed of [7, 19, 31, 43]) {
            await open(start)
            await run(start, seed)
            h!.dispose()
        }
    }, 30_000)

    async function run(start: string, seed: number) {
        const rnd = (n: number) => (seed = (seed * 48271) % 2147483647) % n
        const words = ['a', '\n', '\n\n', '```', '# ', '- [ ] t', '| a |', '', '  ', 'word word', '$$', '<!-- column -->', '\n<!-- columns -->\n', '\n<!-- /columns -->\n']
        for (let step = 0; step < 80; step++) {
            const views = [h!.view(), ...columns()]
            const v = views[rnd(views.length)]!
            const from = rnd(v.state.doc.length + 1)
            const to = Math.min(v.state.doc.length, from + (v === h!.view() ? 0 : rnd(4)))
            const insert = words[rnd(words.length)]!
            const before = v.state.doc.toString()
            // typing around a block stays beside it, as a caret does
            if (columnsIn(v.state.doc).some(s => to > s.from && from < s.to)) continue
            v.dispatch({ changes: { from, to, insert }, selection: { anchor: from + insert.length }, userEvent: 'input.type' })
            // beside a block, a line break keeps its marker's line whole
            const beside = columnsIn(v.state.doc).length > 0
            // a marker line typed into a column ends it there
            if (!beside && !v.state.doc.toString().includes('<!--') && !before.includes('<!--') && !insert.includes('<!--')) expect(v.state.doc.toString()).toBe(before.slice(0, from) + insert + before.slice(to))
            const check = (host: EditorView) => {
                const shown = [...host.contentDOM.querySelectorAll<HTMLElement>('[data-note-column]')].filter(
                    el => el.parentElement!.closest('.cm-content') === host.contentDOM,
                )
                const own = shown.map(el => columns().find(c => el.contains(c.dom) && c.dom.parentElement === el)!)
                const texts = columnsIn(host.state.doc).flatMap(s => s.columns.map(c => c.text))
                expect(own.map(c => c.state.doc.toString())).toEqual(texts)
                own.forEach(check)
            }
            check(h!.view())
        }
        // the note's own history keeps at least the last 100 edits
        while (undo(h!.view()));
        expect(h!.text()).toBe(start)
    }
})
