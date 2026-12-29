// app/src/export/resolvePalette.ts
// Read the LIVE app theme into a concrete ThemePalette so the export matches the app.
// Browser-only: the app's CSS vars (--bg/--fg/--accent/--teal/… + the font) are set at
// runtime by settingsCssVars from the active theme + settings, and many resolve through
// color-mix()/var() — which the export doc + html2canvas can't evaluate. So we resolve each
// to a literal rgb()/hex by applying it to a probe element and reading the computed color.
// Headless callers never reach this (they keep DEFAULT_PALETTE).
//
// The probe alone is NOT enough: Chrome serializes the computed value of a color-mix that
// carries alpha (every `color-mix(… X%, transparent)` var — --border/--faint/--panel/…) as
// a CSS Color 4 `color(srgb r g b / a)` function, which html2canvas can't parse either
// ("Attempting to parse an unsupported color function 'color'"). So every probed value is
// additionally normalized to rgb()/rgba() via cssColor.normalizeCssColor.
import { DEFAULT_PALETTE } from './exportTheme'
import { scopeOf } from '../themeScope'
import { normalizeCssColor } from './cssColor'
import { readSolid } from '../settingsCssVars'
import { MATH_VARS, type MathVars } from './mathCss'
import { paperTokens } from './paperHues'
import { PALETTE_TOKENS } from '../ui/palette'
import { CALLOUT_TYPES, calloutInk } from '../editor/callout'
import type { ChromeScale, ExportTheme, ThemePalette, TypeScale, PaletteToken } from './types'

const TOKENS: PaletteToken[] = [...PALETTE_TOKENS]

/**
 * Resolve the current app theme to a palette. `scheme === "dark"` mirrors the app's actual
 * chrome (bg/fg/border read live); `scheme === "light"` keeps the live font and
 * the live hues that read on paper (paperHues.ts) but swaps in light "paper" chrome. `at` is read where the
 * exported file may have a theme of its own (themeScope.ts).
 */
export function readThemePalette(scheme: ExportTheme, at: Element = document.documentElement): ThemePalette {
    return readSolid(() => readLive(scheme, at))
}

function readLive(scheme: ExportTheme, at: Element): ThemePalette {
    if (
        typeof document === 'undefined' ||
        typeof getComputedStyle === 'undefined'
    ) {
        return DEFAULT_PALETTE[scheme]
    }
    try {
        const root = scopeOf(at)
        const probe = document.createElement('span')
        probe.style.cssText =
            'position:absolute;visibility:hidden;pointer-events:none;width:0;height:0'
        const holder = root === document.documentElement ? document.body : root
        holder.appendChild(probe)
        const fallback = DEFAULT_PALETTE[scheme]
        // Resolve a CSS color expression (var()/color-mix/hex) to a literal rgb()/rgba() the
        // rasterizer can parse. The probe's computed color may still be a `color(srgb …)`
        // serialization (see header comment) — normalizeCssColor converts it; when even that
        // fails, the given palette default wins so an export never carries an unsafe color.
        const lit = (expr: string, dflt: string): string => {
            probe.style.color = ''
            probe.style.color = expr
            return normalizeCssColor(
                getComputedStyle(probe).color || expr,
                dflt,
            )
        }

        const live = Object.fromEntries(
            TOKENS.map(t => [t, lit(`var(--${t})`, fallback.tokens[t])]),
        ) as Record<PaletteToken, string>
        const tokens = scheme === 'light' ? paperTokens(live, fallback) : live
        // A callout's word is text on the page. The live hues are made for the app's ground, so
        // light paper takes the paper theme's instead, except a type the theme recolours itself.
        const callouts = Object.fromEntries(
            Object.entries(CALLOUT_TYPES).map(([type, { hue }]) => {
                const own = fallback.callouts[type]
                const live = lit(`var(--callout-${type})`, own)
                const recoloured = live !== lit(calloutInk(hue), own)
                return [type, scheme === 'dark' || recoloured ? live : own]
            }),
        )
        // --ui-font-stack, NOT getComputedStyle(document.body).fontFamily. Nothing sets a
        // font-family on <body> — shell/AppFrame.module.css puts the app's `font:` shorthand on `.app-shell` and
        // `.layout` — so reading the body resolved to the browser default (Times on macOS), and
        // every base/calendar/sheet export has been rendering in Times rather than the app's
        // Monaspace. Verified live off the running app: bodyFontFamily === "Times".
        const rootCs = getComputedStyle(root)
        const font =
            rootCs.getPropertyValue('--ui-font-stack').trim() ||
            getComputedStyle(document.body).fontFamily ||
            DEFAULT_PALETTE[scheme].font

        // The typography the app is CURRENTLY showing. --prose-font is a plain custom property
        // (global.css's `styles/tokens.css` section), so :root's computed value is already the
        // literal stack.
        const dp = DEFAULT_PALETTE[scheme]
        const proseFont =
            rootCs.getPropertyValue('--prose-font').trim() || dp.proseFont
        const headingFont =
            rootCs.getPropertyValue('--heading-font').trim() || dp.headingFont
        // --ui-font-stack. Used to be --editor-font — a separate token before appearance.editorFont
        // and appearance.uiFont were collapsed into the one appearance.uiFont setting; that var is
        // gone now, so this reads the same token `font` above does. monoFont stays its own field
        // regardless — see the ThemePalette comment for why.
        const monoFont =
            rootCs.getPropertyValue('--ui-font-stack').trim() || dp.monoFont
        // Leading as a RATIO of the type, read back from the app's own declaration rather than
        // recomputed from its parts. editor.lineHeight is a multiple of the 18px row unit, so the
        // raw setting means nothing at the export's font size — only the ratio transfers. Putting
        // the identical calc() on the probe is what keeps this from drifting when the app's
        // expression changes.
        probe.style.fontSize = 'var(--prose-font-size)'
        probe.style.lineHeight =
            'calc(var(--row-h, 18px) * var(--prose-line-height, 1))'
        const probed = getComputedStyle(probe)
        const probedSize = parseFloat(probed.fontSize)
        const probedLeading = parseFloat(probed.lineHeight)
        const proseLeading =
            probedSize > 0 && probedLeading > 0
                ? probedLeading / probedSize
                : dp.proseLeading

        // The app's NOTE TYPE SCALE. Numeric steps are resolved through a real property, because
        // getPropertyValue on a custom property returns its SPECIFIED text — custom properties are
        // substituted, not computed — so `--fs-title` could read back as a var() or calc() chain
        // rather than a number. Assigning it to fontSize and reading the computed value back is
        // what evaluates it, the same technique proseLeading above relies on.
        const px = (expr: string, dflt: number): number => {
            probe.style.fontSize = ''
            probe.style.fontSize = expr
            const v = parseFloat(getComputedStyle(probe).fontSize)
            return v > 0 ? v : dflt
        }
        const weight = (expr: string, dflt: number): number => {
            probe.style.fontWeight = ''
            probe.style.fontWeight = expr
            const v = parseFloat(getComputedStyle(probe).fontWeight)
            return v > 0 ? v : dflt
        }
        // A bare ratio, so read it back against a known size — then put the probe's font size
        // BACK, since later reads would otherwise inherit this one's 100px.
        const ratio = (expr: string, dflt: number): number => {
            const before = probe.style.fontSize
            probe.style.fontSize = '100px'
            probe.style.lineHeight = expr
            const lh = parseFloat(getComputedStyle(probe).lineHeight)
            probe.style.lineHeight = ''
            probe.style.fontSize = before
            return lh > 0 ? lh / 100 : dflt
        }
        const dt = dp.type
        // A theme that sizes its own title and section (data-headings, settingsCssVars.ts).
        const sized = root.getAttribute?.('data-headings')?.includes('sized') ?? false
        const headingLh = (n: 1 | 2): number => {
            const before = probe.style.fontSize
            probe.style.fontSize = `var(--fs-h${n})`
            probe.style.lineHeight = `var(--lh-h${n})`
            const c = getComputedStyle(probe)
            const r = parseFloat(c.lineHeight) / parseFloat(c.fontSize)
            probe.style.lineHeight = ''
            probe.style.fontSize = before
            return r > 0 ? r : dt.lhTight
        }
        const type: TypeScale = {
            stepDisplayPx: px(sized ? 'var(--fs-h1)' : 'var(--fs-display)', dt.stepDisplayPx),
            stepTitlePx: px(sized ? 'var(--fs-h2)' : 'var(--fs-title)', dt.stepTitlePx),
            lhHeading: sized ? [headingLh(1), headingLh(2)] : undefined,
            stepBodyPx: px('var(--fs-body)', dt.stepBodyPx),
            headingWeight: [1, 2, 3, 4, 5, 6].map((n, i) =>
                weight(`var(--fw-h${n})`, dt.headingWeight[i]),
            ) as TypeScale['headingWeight'],
            lhTight: ratio('var(--lh-tight)', dt.lhTight),
        }
        const dc = dp.chrome
        const chromeType: ChromeScale = {
            uiPx: px('var(--fs-ui)', dc.uiPx),
            microPx: px('var(--fs-micro)', dc.microPx),
            nanoPx: px('var(--fs-nano)', dc.nanoPx),
            uiProsePx: px('var(--fs-ui-prose)', dc.uiProsePx),
            rowPx: px('var(--row-h)', dc.rowPx),
            lhSnug: ratio('var(--lh-snug)', dc.lhSnug),
        }
        // Code size / prose size, read back against a known 100px through a real property for
        // the same reason the type steps are: a custom property reads back as its specified text.
        const codeScale =
            px(
                'calc(100px * var(--code-scale) * var(--mono-scale, 1))',
                dp.codeScale * 100,
            ) / 100

        const chrome =
            scheme === 'dark'
                ? {
                      bg: lit('var(--bg)', fallback.bg),
                      fg: lit('var(--fg)', fallback.fg),
                      muted: lit('var(--faint)', fallback.muted),
                      textMuted: lit('var(--text-muted)', fallback.textMuted),
                      faint: lit('var(--faint)', fallback.faint),
                      border: lit('var(--border)', fallback.border),
                      cell: lit('var(--panel)', fallback.cell),
                      head: lit('var(--surface-2)', fallback.head),
                  }
                : {
                      bg: fallback.bg,
                      fg: fallback.fg,
                      muted: fallback.muted,
                      textMuted: fallback.textMuted,
                      faint: fallback.faint,
                      border: fallback.border,
                      cell: fallback.cell,
                      head: fallback.head,
                  }

        const onAccent =
            tokens.accent === live.accent ? lit('var(--on-accent)', fallback.onAccent) : fallback.onAccent
        const math =
            root.getAttribute?.('data-math') === 'own'
                ? (Object.fromEntries(MATH_VARS.map(k => [k, rootCs.getPropertyValue(`--${k}`).trim()])) as MathVars)
                : undefined

        probe.remove()
        return {
            scheme,
            ...chrome,
            accent: tokens.accent,
            tokens,
            callouts,
            font,
            proseFont,
            headingFont,
            math,
            monoFont,
            proseLeading,
            codeScale,
            type,
            onAccent,
            chrome: chromeType,
        }
    } catch {
        return DEFAULT_PALETTE[scheme]
    }
}
