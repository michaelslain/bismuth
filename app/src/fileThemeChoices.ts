// The themes one file can be given, in the order its menu and the command list them.
import { customThemeLabels } from './customThemes'
import { themeOfFile } from './fileTheme'
import { THEME_LABELS, THEME_NAMES } from './themes'

/** `theme` null is the app's own. */
export type FileThemeChoice = { theme: string | null; label: string; current: boolean }

/** The theme the file at `path` shows in is the `current` one. */
export function fileThemeChoices(path: string): FileThemeChoice[] {
    const now = themeOfFile(path)
    const choices: [string | null, string][] = [
        [null, 'Same as the app'],
        ...THEME_NAMES.map((name): [string, string] => [name, THEME_LABELS[name]]),
        ...Object.entries(customThemeLabels()),
    ]
    return choices.map(([theme, label]) => ({ theme, label, current: theme === now }))
}
