import { expect, test } from 'bun:test'
import { createMenuItems } from './createMenu'
import { COMMAND_CATALOG } from '../../core/src/commands'

const commands = new Map<string, { label: string; icon: string; action: () => unknown }>(
    COMMAND_CATALOG.map(c => [c.id, { label: c.label, icon: c.icon, action: () => c.id }]),
)

test('the [+] menu offers everything that makes or brings in a file, daily notes last', () => {
    commands.set('daily-note:journal', { label: 'Journal', icon: 'BookOpen', action: () => {} })
    const made: string[] = []
    const items = createMenuItems({
        command: id => commands.get(id),
        newBase: v => made.push(v),
        dailyNoteIds: ['unbound', 'journal'],
    })
    expect(items.map(i => i.label)).toEqual([
        'New note',
        'New note from a template',
        'New folder',
        'New base',
        'New spreadsheet',
        'New drawing',
        'New chat',
        'Import from Anki…',
        'Journal',
    ])
    expect(items.filter(i => i.separatorBefore).map(i => i.label)).toEqual(['Journal'])
    items[3].submenu![0].onSelect!()
    expect(made).toEqual(['table'])
})
