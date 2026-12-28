// app/src/createMenu.ts
// The sidebar `+` menu's rows: what can be made or brought into the vault, then the daily notes.
// Pure, so the app and its stories show the same menu.
import { BASE_VIEW_KINDS } from './baseViews'
import { keybindingForCommand } from './commandKeybindings'
import type { MenuItem } from './ui/ContextMenu'

type MenuCommand = { label: string; icon: string; action: () => unknown }

const CREATE_COMMANDS = ['new-spreadsheet', 'new-drawing', 'new-chat', 'import-anki']

export function createMenuItems(deps: {
    /** A bound command by id; an id with none is left out. */
    command: (id: string) => MenuCommand | undefined
    /** Make a base that opens in this layout. */
    newBase: (view: string) => void
    dailyNoteIds: readonly string[]
}): MenuItem[] {
    const row = (id: string): MenuItem[] => {
        const c = deps.command(id)
        return c ? [{ label: c.label, icon: c.icon, keybinding: keybindingForCommand(id), onSelect: () => c.action() }] : []
    }
    const items = [
        ...['new-note', 'new-note-from-template', 'new-folder'].flatMap(row),
        {
            label: 'New base',
            icon: 'Database',
            submenu: BASE_VIEW_KINDS.map(v => ({
                label: v.label,
                icon: v.icon,
                onSelect: () => deps.newBase(v.view),
            })),
        },
        ...CREATE_COMMANDS.flatMap(row),
    ]
    // The divider goes before the first daily note that is bound, not the first configured.
    const daily = deps.dailyNoteIds.flatMap(id => row(`daily-note:${id}`))
    if (daily.length) daily[0] = { ...daily[0], separatorBefore: true }
    return [...items, ...daily]
}
