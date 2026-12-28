// Every row of a right-click menu whose command has a keybinding shows its keys: the row names the
// keybinding and ui/ContextMenu.tsx reads the keys from the settings. A row that does what a key does
// and names none is found here by its words.
import { describe, expect, test } from 'bun:test'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { COMMAND_CATALOG } from '../../../core/src/commands'
import { KEYBINDING_CATALOG } from '../../../core/src/keybindings'
import { keybindingForCommand } from '../commandKeybindings'

const SRC = join(import.meta.dir, '..')

/** Rows that read like a keybinding and are not it. */
const OTHER: Record<string, string> = {
    'Move left': 'a side by side column, not a kanban card',
    'Move right': 'a side by side column, not a kanban card',
}

const words = (label: string) =>
    label
        .toLowerCase()
        .replace(/[^a-z ]/g, ' ')
        .split(/\s+/)
        .filter(Boolean)

const keyed = [
    ...KEYBINDING_CATALOG.map(k => k.label),
    ...COMMAND_CATALOG.filter(c => keybindingForCommand(c.id)).map(c => c.label),
].map(words)

/** The rows of the menus a file builds: an object with a label and what picking it does. */
function menuRows(source: string): { label: string; keybinding: boolean }[] {
    return [...source.matchAll(/\blabel:\s*(?:'([^']+)'|"([^"]+)"|[^,\n]*\?\s*'([^']+)'\s*:\s*'([^']+)')/g)].flatMap(m => {
        // the rest of its object: up to the brace that closes it
        let depth = 0
        let end = m.index
        for (; end < source.length; end++) {
            if ('{[('.includes(source[end])) depth++
            else if ('}])'.includes(source[end]) && --depth < 0) break
        }
        const row = source.slice(m.index, end)
        if (!/\bonSelect\b/.test(row)) return []
        return [m[1], m[2], m[3], m[4]].filter(Boolean).map(label => ({ label: label!, keybinding: /\bkeybinding\b/.test(row) }))
    })
}

const files = readdirSync(SRC, { recursive: true, encoding: 'utf8' }).filter(
    f => /\.tsx?$/.test(f) && !/\.(test|stories)\.tsx?$/.test(f),
)

describe('right-click menu rows', () => {
    const rows = files.flatMap(file =>
        menuRows(readFileSync(join(SRC, file), 'utf8')).map(row => ({ file, ...row })),
    )
    test('the menus are found', () => {
        const labels = rows.map(r => r.label)
        for (const label of ['Split right', 'Add comment', 'Start dictation', 'Rename', 'Delete chat', 'Insert row above'])
            expect(labels).toContain(label)
    })
    test('the clipboard rows of a text menu name theirs', () => {
        const clipboard = rows.filter(r => r.file.startsWith('editor/') && /^(Copy|Cut|Paste)$/.test(r.label))
        expect(clipboard.length).toBe(6)
        expect(clipboard.filter(r => !r.keybinding)).toEqual([])
    })
    test('a row a key also runs names that key', () => {
        const missing = rows
            .filter(r => !r.keybinding && !(r.label in OTHER))
            .filter(r => {
                const own = words(r.label)
                return own.length > 1 && keyed.some(k => own.every(w => k.includes(w)))
            })
            .map(r => `${r.file}: ${r.label}`)
        expect(missing).toEqual([])
    })
})
