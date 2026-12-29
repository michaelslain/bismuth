// A file with a theme of its own (its `theme` property, or for a sheet `.settings`' `fileThemes`), in the real <PaneLeaf>: the pane beside
// it and everything around it stay on the app's theme.
import type { Meta, StoryObj } from 'storybook-solidjs-vite'
import { createEffect, onCleanup } from 'solid-js'
import { expect, waitFor } from 'storybook/test'
import { useSettingsCssVars } from './app/useSettingsCssVars'
import { setWindowClear } from './app/useTransparentWindow'
import { PaneLeaf } from './PaneLeaf'
import { markSettingsHydrated } from './settings'
import { EXPORT_PREFIX } from './tabIds'
import FileThemePanes, { paneGround } from './ui/_fileThemePanes'
import { showDesktop } from './ui/_storyDesktop'

const meta = {
    title: 'App/File themes',
    component: PaneLeaf,
    parameters: { layout: 'fullscreen' },
} satisfies Meta<typeof PaneLeaf>

export default meta
type Story = StoryObj<typeof meta>

/** The same note twice: on the app's theme, and on a theme of its own. */
export const Notes: Story = {
    render: () => <FileThemePanes contents={['Left.md', 'Right.md']} themes={{ 'Right.md': 'chalkboard' }} />,
    play: async ({ canvasElement }) => {
        await waitFor(() => expect(paneGround(canvasElement, 'Right.md')).not.toBe(paneGround(canvasElement, 'Left.md')))
        const root = getComputedStyle(document.documentElement).getPropertyValue('--bg').trim()
        expect(paneGround(canvasElement, 'Left.md')).toBe(root)
    },
}

/** The same note in each of the other themes. */
export const EveryTheme: Story = {
    render: () => {
        const themes = ['paper', 'cathode', 'riso', 'blueprint', 'chalkboard', 'dusk']
        return (
            <FileThemePanes
                contents={themes.map(t => `${t}.md`)}
                themes={Object.fromEntries(themes.map(t => [`${t}.md`, t]))}
                columns={3}
                height="620px"
            />
        )
    },
}

/** A sheet and a board, each beside its twin on the app's theme. */
export const SheetAndBoard: Story = {
    render: () => (
        <FileThemePanes
            contents={['left.sheet', 'right.sheet', 'left.base.jsonl', 'right.base.jsonl']}
            themes={{ 'right.sheet': 'riso', 'right.base.jsonl': 'blueprint' }}
            columns={2}
            height="400px"
        />
    ),
    play: async ({ canvasElement }) => {
        // a bar is as tall as the one beside it, whatever the themes
        const bars = () => [...canvasElement.querySelectorAll<HTMLElement>('[data-viewbar]')].map(bar => bar.offsetHeight)
        await waitFor(() => expect(bars().length).toBeGreaterThanOrEqual(2), { timeout: 8000 })
        expect(new Set(bars()).size).toBe(1)
    },
}

/** The export page wears the theme of the file it exports, and the page it draws is in it. */
export const Exported: Story = {
    render: () => <FileThemePanes contents={[`${EXPORT_PREFIX}Left.md`, `${EXPORT_PREFIX}Right.md`]} themes={{ 'Right.md': 'chalkboard' }} />,
}

/** Transparent mode: a light and a dark theme of their own beside the app's, each as clear as the page and
 *  each with inks that read over a desktop. */
export const SeeThrough: Story = {
    render: () => {
        markSettingsHydrated()
        useSettingsCssVars()
        createEffect(() => {
            setWindowClear(true)
            showDesktop('hills', 30)
        })
        onCleanup(() => {
            setWindowClear(false)
            showDesktop(null)
        })
        return <FileThemePanes clear contents={['Left.md', 'Paper.md', 'Board.md']} themes={{ 'Paper.md': 'paper', 'Board.md': 'chalkboard' }} />
    },
    play: async ({ canvasElement }) => {
        const pane = (name: string) => getComputedStyle(canvasElement.querySelector(`[data-testid="${name}"] [data-pane-leaf]`)!)
        const isClear = (c: string) => /\/ 0?\.\d+\)|rgba\(.*, 0?\.\d+\)/.test(c)
        await waitFor(() => expect(isClear(pane('Paper.md').backgroundColor)).toBe(true))
        expect(isClear(pane('Board.md').backgroundColor)).toBe(true)
        // the veil is the file's own page colour
        expect(pane('Paper.md').getPropertyValue('--window-veil')).not.toBe(pane('Left.md').getPropertyValue('--window-veil'))
    },
}
