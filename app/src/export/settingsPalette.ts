// app/src/export/settingsPalette.ts
// The type an export wears when there is no page to read it from (the command line): the same projection
// the app paints with, its lengths worked out. Colours stay the document's own; resolvePalette.ts reads
// everything from the running app instead.
import { cssValue, tokenDef } from '../../../core/src/theme/designTokens'
import { pixelsOf } from '../../../core/src/theme/themeChecks'
import { textSizeOf } from '../../../core/src/theme/textSize'
import type { Settings } from '../settings'
import { rootSwitches, settingsToCssVars } from '../settingsCssVars'
import { DEFAULT_PALETTE, chromeScale } from './exportTheme'
import { MATH_VARS, type MathVars } from './mathCss'
import type { ThemePalette, TypeScale } from './types'

export function paletteOfSettings(s: Settings, base: ThemePalette): ThemePalette {
    const vars = settingsToCssVars(s)
    const read = (key: string) => vars[`--${key}`] ?? tokenDef(key)?.default
    const px = (key: string, fallback: number): number => {
        const v = read(key)
        const n = v === undefined ? null : pixelsOf(v, read)
        return n !== null && n > 0 ? n : fallback
    }
    const proseScale = px('prose-scale', 1)
    const chrome = chromeScale(textSizeOf(s.appearance), s.appearance.uiFontSize, proseScale)
    // the app's heading steps, or a theme's own title and section sizes, chosen as the app chooses
    const steps = DEFAULT_PALETTE.dark.type
    const marks = rootSwitches(vars)
    const sized = marks.headings?.includes('sized') ?? false
    const lead = (n: 1 | 2): number => {
        const lh = px(`lh-h${n}`, steps.lhTight)
        return lh > 4 ? lh / px(`fs-h${n}`, 1) : lh
    }
    const type: TypeScale = {
        stepDisplayPx: px(sized ? 'fs-h1' : 'fs-display', steps.stepDisplayPx),
        stepTitlePx: px(sized ? 'fs-h2' : 'fs-title', steps.stepTitlePx),
        lhHeading: sized ? [lead(1), lead(2)] : undefined,
        stepBodyPx: px('fs-body', steps.stepBodyPx),
        headingWeight: steps.headingWeight.map((w, i) => px(`fw-h${i + 1}`, w)) as TypeScale['headingWeight'],
        lhTight: px('lh-tight', steps.lhTight),
    }
    const math = marks.math
        ? (Object.fromEntries(MATH_VARS.map(k => [k, vars[`--${k}`] ?? cssValue(k, tokenDef(k)!.default)])) as MathVars)
        : undefined
    return {
        ...base,
        proseLeading:
            (px('row-h', chrome.rowPx) * px('prose-line-height', s.editor.lineHeight)) /
            (px('editor-font-size', s.appearance.editorFontSize) * proseScale),
        chrome: {
            uiPx: px('fs-ui', chrome.uiPx),
            microPx: px('fs-micro', chrome.microPx),
            nanoPx: px('fs-nano', chrome.nanoPx),
            uiProsePx: px('fs-ui-prose', chrome.uiProsePx),
            rowPx: px('row-h', chrome.rowPx),
            lhSnug: px('lh-snug', chrome.lhSnug),
        },
        codeScale: px('code-scale', 1) * px('mono-scale', 1),
        monoFont: vars['--ui-font-stack']!,
        font: vars['--ui-font-stack']!,
        proseFont: vars['--prose-font']!,
        headingFont: vars['--heading-font']!,
        type,
        math,
    }
}
