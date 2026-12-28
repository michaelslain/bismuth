// app/src/export/mathCss.ts
// The equations of an exported document whose theme has letters of its own: the same rules as
// global.css's data-math="own" block, which mathCss.test.ts compares them with. An export is one
// theme's, so its rules need no switch; KaTeX's stylesheet comes first and is outranked.
import { cssValue, tokenDef } from '../../../core/src/theme/designTokens'
import { namedFaces } from '../../../core/src/theme/fontFamilies'
import type { ThemeLook } from '../../../core/src/theme/looks'

export const MATH_VARS = [
    'math-font',
    'math-sum-font',
    'math-bracket-1-font',
    'math-bracket-2-font',
    'math-size',
    'math-display-size',
    'math-sum-shift',
    'math-bracket-1-shift',
    'math-bracket-2-shift',
    'math-bracket-1-margin',
    'math-bracket-2-margin',
    'math-inline-pad',
] as const

/** The `--math-*` values an export is set with, as the root holds them. */
export type MathVars = Record<(typeof MATH_VARS)[number], string>

/** What a look gives its equations. `stack` is its math face's CSS font stack. */
export function lookMath(look: ThemeLook, stack: string): MathVars {
    return Object.fromEntries(
        MATH_VARS.map(key => [
            key,
            key === 'math-font' ? namedFaces(stack) : cssValue(key, look.sizes?.[key] ?? tokenDef(key)!.default),
        ]),
    ) as MathVars
}

/** The families `math` names, for the document faces an export embeds. */
export const mathFaces = (math: MathVars): string =>
    [math['math-font'], math['math-sum-font'], math['math-bracket-1-font'], math['math-bracket-2-font']].join(', ')

export const MATH_RULES: readonly (readonly [selector: string, declarations: string])[] = [
    ['.katex', 'font-family: var(--math-font), KaTeX_Main; font-size: var(--math-size);'],
    ['.katex-display > .katex', 'font-size: var(--math-display-size);'],
    ['.katex :is(.mathrm, .textrm, .amsrm, .mathbf, .textbf)', 'font-family: var(--math-font), KaTeX_AMS;'],
    ['.katex :is(.mathnormal, .mathit, .textit)', 'font-family: var(--math-font), KaTeX_Math; font-style: italic;'],
    ['.katex :is(.mathnormal, .mathit, .textit)', 'margin-right: 0 !important;'],
    ['.katex .op-symbol.small-op', 'font-family: var(--math-font), KaTeX_Size1; top: 0.02em !important;'],
    ['.katex .op-symbol.large-op', 'font-family: var(--math-sum-font), KaTeX_Size2; top: var(--math-sum-shift) !important;'],
    ['.katex .delimsizing.size1', 'font-family: var(--math-bracket-1-font), KaTeX_Size1; position: relative; top: var(--math-bracket-1-shift); margin-inline: var(--math-bracket-1-margin);'],
    ['.katex .delimsizing.size2', 'font-family: var(--math-bracket-2-font), KaTeX_Size2; position: relative; top: var(--math-bracket-2-shift); margin-inline: var(--math-bracket-2-margin);'],
]

export function mathCss(math: MathVars): string {
    const vars = MATH_VARS.map(key => `--${key}: ${math[key]};`).join(' ')
    return [
        `:root { ${vars} }`,
        ...MATH_RULES.map(([selector, declarations]) => `:root ${selector} { ${declarations} }`),
        // an inline equation keeps its air from the words beside it, as in a note
        ':root :not(.katex-display) > .katex { padding-inline: var(--math-inline-pad); }',
    ].join('\n')
}
