// The made-up awkward theme (a wide face, large text, an uneven row, a light page, a pale accent, joined
// lines), for Storybook and `bench/themeLayout.ts` only: the app never lists it. Its file is the one
// core's theme tests read.
import text from '../../../core/test/theme/fixtures/awkward.yaml?raw'
import { buildThemesFeed, parseCustomTheme, type ThemesFeed } from '../../../core/src/theme/customTheme'
import { EXAMPLE_THEMES_FEED } from './_themeFixtures'

const awkward = buildThemesFeed([parseCustomTheme('awkward', text)])
if (!awkward.themes.length)
    throw new Error(`_awkwardTheme: the fixture does not validate: ${awkward.invalid[0]!.diagnostics.map(d => d.message).join('; ')}`)

/** The custom themes Storybook's vault has: the example one and the awkward one. */
export const STORYBOOK_THEMES_FEED: ThemesFeed = {
    themes: [...EXAMPLE_THEMES_FEED.themes, ...awkward.themes],
    invalid: [],
}
