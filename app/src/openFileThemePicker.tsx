// `Theme for this file…`: the themes a file can be given, in the palette.
import { fileThemeChoices } from './fileThemeChoices'
import { pickFileTheme } from './fileTheme'
import { PaletteModal } from './palette/PaletteModal'
import { mountModal } from './ui/mountModal'

/** Ask which theme the file at `path` shows in. `name` is what the person calls it. */
export function openFileThemePicker(path: string, name: string): void {
    const choices = fileThemeChoices(path)
    mountModal(close => (
        <PaletteModal
            placeholder={`theme for ${name}…`}
            emptyText="no theme of that name"
            items={choices.map((c, i) => ({
                id: String(i),
                label: c.label,
                icon: c.current ? 'Check' : 'Palette',
            }))}
            onSelect={item => {
                close()
                void pickFileTheme(path, choices[Number(item.id)]!.theme)
            }}
            onClose={close}
        />
    ))
}
