// core/src/theme/fontFamilies.ts
// The font families a theme, a token or a setting may name. Bundle-safe (pure data) so the schema, the
// token registry and the app all read ONE list.
import type { ThemeLook } from './looks'

/** What `appearance.uiFont` and `appearance.proseFont` say when the person has not picked a font: the
 *  theme brings its own. */
export const THEME_FONT = 'theme'

/** Faces whose letters are all one cell wide: chrome, code, the terminal and the graph. */
export const MONO_FONTS: readonly string[] = [
    'Chivo Mono',
    'Anonymous Pro',
    'IBM Plex Mono',
    'Azeret Mono',
    'Monaspace Xenon',
    'Monaspace Neon',
    'Monaspace Argon',
    'Monaspace Krypton',
    'Monaspace Radon',
]

/** Faces for the person's own writing: any mono too, for an all-mono editor. */
export const PROSE_FONTS: readonly string[] = [
    'Libron',
    'Brygada 1918',
    'Besley',
    'Shantell Sans',
    'IBM Plex Serif',
    'Lora',
    ...MONO_FONTS,
]

/** Faces only a theme uses, for its titles. */
export const HEADING_FONTS: readonly string[] = ['Share Tech Mono', ...PROSE_FONTS]

/** Faces that draw the big signs of equations: KaTeX's own, and a hand or mono face drawn larger. */
export const MATH_FONTS: readonly string[] = [
    'KaTeX_Size1',
    'KaTeX_Size2',
    'Krypton Sum',
    'Krypton Bracket 1',
    'Krypton Bracket 2',
    'Playpen Sum',
    'Playpen Big 1',
    'Playpen Big 2',
]

/** The quoted families of a CSS font stack, without the generic ones: a sign none of them draws
 *  falls to the face named after this, never to a system font. */
export function namedFaces(stack: string): string {
    return stack
        .split(',')
        .map(f => f.trim())
        .filter(f => f.startsWith("'"))
        .join(', ')
}

export type ThemeFonts = { ui: string; prose: string; heading: string; math?: string }

/** The families on screen: what the person picked, else the theme's. A prose font they picked sets the
 *  headings and equations too, so one choice never leaves half a note in another face. */
export function fontsOf(picked: { uiFont?: string; proseFont?: string }, look: ThemeLook): ThemeFonts {
    const own = (name: string | undefined, list: readonly string[]) =>
        name !== undefined && list.includes(name) ? name : undefined
    const prose = own(picked.proseFont, PROSE_FONTS)
    return {
        ui: own(picked.uiFont, MONO_FONTS) ?? look.uiFont,
        prose: prose ?? look.proseFont,
        heading: prose ?? look.headingFont ?? look.proseFont,
        math: prose ? undefined : look.mathFont,
    }
}
