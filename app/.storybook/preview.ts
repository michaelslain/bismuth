import type { Preview } from 'storybook-solidjs-vite'

// ── Fonts ─────────────────────────────────────────────────────────────────────
// The same faces the app entry loads, from one shared module (src/fonts.ts). Without them
// the components fall back to the browser default.
import '../src/fonts'

// ── Stylesheets ───────────────────────────────────────────────────────────────
// ONE global stylesheet (one-global-stylesheet, Task 14). It used to be ui.css + App.css +
// popover.css imported separately here, in an order that did NOT match the shipping bundle's own
// cascade — App.tsx's chunk graph put ui.css's <link> before App.css's, while this file imported
// App.css first. That inversion was safe only because nothing was ever declared in both files.
// One file removes the two-orderings-to-keep-in-sync problem outright (there is only one order
// now, textual position in global.css), but the underlying hazard — two sections declaring the
// same selector or the same :root custom property, with whichever is textually LATER silently
// winning — is still real, just moved from "two files that can drift" to "two sections in one
// file that can collide". `globalCssSections.test.ts` is what makes it safe now: it parses
// global.css into its sections and fails if any class selector or :root property is declared in
// more than one, so a collision here is a red test, not a silent cascade flip.
import '../src/global.css'

// ── Runtime theme tokens ──────────────────────────────────────────────────────
// THE crucial step. The primitives are almost entirely driven by CSS custom
// properties (--fg, --bg, --accent, --surface-2, --border-soft, --hover-bg, …) that
// global.css's `App.css` section only defines as dark first-paint *fallbacks*. In the real app, App.tsx
// projects the SELECTED theme's palette onto :root at runtime via
// settingsToCssVars(settings). We replicate that here with the schema DEFAULTS so the
// catalog renders in the real default theme (ink) — identical to a fresh app.
import { settingsToCssVars, setCssVars } from '../src/settingsCssVars'
import { DEFAULTS } from '../../core/src/schema/settingsSchema'
import { THEME_NAMES, THEME_LABELS } from '../../core/src/theme/tokens'
import type { Settings } from '../src/settings'
import { seeThroughVars } from '../../core/src/theme/seeThrough'
import { DESKTOPS, showDesktop, type Desktop } from '../src/ui/_storyDesktop'
import { setCustomThemesFeed } from '../src/customThemes'
import { STORYBOOK_THEMES_FEED } from '../src/ui/_awkwardTheme'

// The custom themes (dusk, and the awkward one) from the real parser, registered BEFORE the first
// projection so their Theme toolbar entries resolve through the same path the app uses for a vault theme.
setCustomThemesFeed(STORYBOOK_THEMES_FEED)

/** Project one theme's palette onto :root, exactly as App.tsx does at runtime. */
const applyTheme = (theme: string, tokens: Record<string, string> = {}, desktop: Desktop | null = null) => {
    const vars = settingsToCssVars({
        ...DEFAULTS,
        appearance: { ...(DEFAULTS as any).appearance, theme, tokens },
    } as unknown as Settings)
    // as useSettingsCssVars does over a cleared window
    setCssVars(desktop ? { ...vars, ...seeThroughVars(vars, (DEFAULTS as any).appearance.transparency) } : vars)
    showDesktop(desktop)
}

applyTheme((DEFAULTS as any).appearance.theme)

// ── The app-shell font ────────────────────────────────────────────────────────
// THIRD crucial step, same spirit as the theme tokens above. shell/AppFrame.module.css declares the interface font
// on `.app-shell` / `.layout`, and global.css on `body` for whatever is portalled there. Storybook
// loads global.css, so this rule repeats the body one; it stays so a story never depends on
// global.css's order to get the font.
//
// That is not a cosmetic gap: it makes a story actively lie. ChatView's AskUserQuestion card
// (`.chat-question-option { font: inherit }`) rendered its labels and descriptions in Times in the
// catalog while being correct Monaspace in the app — a reviewer comparing them would "fix" a bug
// that does not exist, or distrust the surface. Components that DO name a family (--ui-font-stack)
// looked right, so the breakage was partial and easy to misread.
//
// Mirrors `.app-shell`'s own declaration in shell/AppFrame.module.css. Global, so no story has to re-solve it — the
// same reason the theme tokens and the fake transport are installed here rather than per story.
const appFont = document.createElement('style')
appFont.textContent = `body { font: var(--fs-ui, 11.5px)/var(--row-h, 18px) var(--ui-font-stack, ui-monospace, monospace); }`
document.head.appendChild(appFont)

// ── Backend seam ──────────────────────────────────────────────────────────────
// The SECOND crucial step, for the same reason as the theme tokens above: several components
// fetch on mount (CardEditor's `api.read()`, QueryBuilder's `resolveRows`/`tree`, the daemon and
// gcal status panels). With no backend those reads fail and the component sits in its loading
// state forever — a story that renders only a "Loading…" chip verifies nothing about the
// component, while looking like it passed.
//
// `setTransport` is the same seam mobile uses to run the whole app in-process with no HTTP server
// (app/src/inProcessTransport.ts), so an in-memory implementation is a supported configuration,
// not a hack. Seeded from the shared fixture rows so a card reads back the note it claims to show.
import { setTransport } from '../src/api'
import { fakeTransport } from '../src/ui/_fakeTransport'
import { SAMPLE_ROWS } from '../src/ui/_baseFixtures'

setTransport(
    fakeTransport({
        files: Object.fromEntries(
            SAMPLE_ROWS.map(r => [
                r.file.path,
                `# ${r.file.name}\n\nNotes for **${r.file.name}**.\n\n- [ ] first checklist item\n- [x] second, already done\n`,
            ]),
        ),
    }),
)

// ── Tooltip host ──────────────────────────────────────────────────────────────
// The app mounts ONE TooltipHost at its shell root (App.tsx); a story has no shell, so it is
// mounted once here for every story. Rendered into <body> as a sibling of the story root, and it
// renders nothing until a `data-tooltip` element is hovered or focus-visible, so no story's DOM
// changes.
import { render } from 'solid-js/web'
import { createComponent } from 'solid-js'
import TooltipHost from '../src/ui/TooltipHost'

// Idempotent under hot reload: the disposer of the previous mount runs before this module re-evaluates.
// Mounted into a container the host owns: Solid's disposer sets `textContent = ''` on its mount
// element, which for document.body would wipe #storybook-root. The bubble portals to body itself.
const tooltipRoot = document.body.appendChild(document.createElement('div'))
const disposeTooltipHost = render(() => createComponent(TooltipHost, {}), tooltipRoot)

// The app glides every mouse-wheel notch through one window listener (index.tsx); every story
// gets the same, so a scrolling surface feels here as it does in the app.
import { installSmoothWheel } from '../src/smoothScroll'
import { installExternalLinkGuard } from '../src/externalLinks'
import { openExternalUrl } from '../src/appWindow'
const uninstallSmoothWheel = installSmoothWheel()
// As app/src/index.tsx does: a web link opens a new tab instead of replacing the story.
installExternalLinkGuard(url => void openExternalUrl(url))

// The paper under the page, as the app's shell mounts it (shell/AppFrame.tsx); the toolbar's theme
// decides it. A story that mounts its own sets `parameters.paper: 'own'`.
import Paper from '../src/ui/Paper'
import type { PaperKind } from '../src/ui/paperTiles'
import { lookOf } from '../src/themes'
import { createSignal } from 'solid-js'
const [paper, setPaper] = createSignal<PaperKind>('none')
const disposePaper = render(() => createComponent(Paper, { get kind() { return paper() } }), document.createElement('div'))

// Vite keeps ONE dispose callback per module (a second call replaces the first), so every
// cleanup of this file goes in this one.
import.meta.hot?.dispose(() => {
    disposePaper()
    disposeTooltipHost()
    tooltipRoot.remove()
    uninstallSmoothWheel()
})

const preview: Preview = {
    // ── Theme axis ────────────────────────────────────────────────────────────────────────────
    // The catalog used to project ONE theme (the schema default, `ink`) at module scope, so all 465
    // stories rendered `ink` and the other three shipped with zero visual verification. That is not
    // a coverage gap in the abstract — it is why `UpdateBanner.css` shipped `color: #fff`, which
    // measures 2.07:1 on ink and 1.43:1 on cathode: nothing could see it. Every light/dark-branching
    // token (--editor, --pop-bg, --label-halo, --on-accent, SHADOW_LIGHT) was equally unverified.
    //
    // The toolbar drives the SAME projection the app performs (settingsToCssVars over the real
    // schema defaults with one key changed), so a story cannot be looking at an invented palette —
    // the failure mode this file's own header warns about.
    globalTypes: {
        theme: {
            description: 'Bismuth color theme',
            defaultValue: (DEFAULTS as any).appearance.theme,
            toolbar: {
                title: 'Theme',
                icon: 'paintbrush',
                items: [
                    ...THEME_NAMES.map(name => ({
                        value: name,
                        title: THEME_LABELS[name],
                    })),
                    ...STORYBOOK_THEMES_FEED.themes.map(t => ({
                        value: t.name,
                        title: t.label,
                    })),
                ],
                dynamicTitle: true,
            },
        },
        // Transparent mode: the story over a drawn desktop, as the Mac app shows it.
        desktop: {
            description: 'The desktop behind a see-through window',
            defaultValue: 'none',
            toolbar: {
                title: 'Desktop',
                icon: 'photo',
                items: [{ value: 'none', title: 'Solid window' }, ...DESKTOPS.map(d => ({ value: d, title: `See-through over ${d}` }))],
                dynamicTitle: true,
            },
        },
    },
    // Re-projects on every render, so switching the toolbar re-tints the story in place. Runs as a
    // side effect and returns the story untouched — a wrapper element would change the DOM every
    // story is measured against by bench/cssBaseline.ts and bench/invariants.ts.
    decorators: [
        (Story, context) => {
            // `parameters.tokens` is the story's `appearance.tokens` override (the registry seam);
            // a story without it projects none, so setCssVars removes a previous story's overrides.
            applyTheme(
                context.globals.theme,
                context.parameters.tokens,
                DESKTOPS.find(d => d === context.globals.desktop) ?? null,
            )
            setPaper(context.parameters.paper === 'own' ? 'none' : lookOf(context.globals.theme).paper)
            return Story()
        },
    ],
    parameters: {
        // We paint the page from --bg (via global.css's `App.css` section `body`), so disable Storybook's own
        // backgrounds toolbar to avoid a competing white/dark swatch behind components.
        backgrounds: { disable: true },
        layout: 'centered',
        controls: {
            matchers: {
                color: /(background|color)$/i,
                date: /Date$/i,
            },
        },
    },
}

export default preview
