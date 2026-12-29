# Design tokens

A **token** is one named design choice: a colour, a length, a duration, a font. Every token has a kind, a group, a default and a line saying what it paints, and you can override any of them in YAML with no code change.
Read this page to restyle part of Bismuth, or to find the key for the thing you want to change.

The key is the CSS variable name without the leading `--`. `--accent` is `accent`, `--sp-3` is `sp-3`, `--r-card` is `r-card`. Keys are lowercase and case-sensitive. To list them all from the shell: `bismuth theme tokens` (see [the CLI reference](../cli/reference.md)).

## Where to set a token

There are two places. Both take the same `tokens:` map and check every value the same way.

1. In the vault's `.settings`, under `appearance.tokens`. It applies to this vault, whatever theme is selected:

```yaml
appearance:
  tokens:
    accent: '#ff6b6b'
    r-card: 0
    sp-3: 10px
```

2. In a theme file, `<vault>/.themes/<name>.yaml`, under `tokens:`. It applies whenever that theme is selected (`appearance.theme: <name>`). A theme can also say `extends: paper` to start from a built-in. See [the custom themes guide](../guides/custom-themes.md).

```yaml
label: 'Dusk'
extends: paper
tokens:
  accent: '#7a3cff'
  r-card: 4px
```

Quote colours (`'#ff6b6b'`): an unquoted `#` starts a YAML comment and the value is lost. A bare number is fine where a number or a px length is expected (`r-card: 0`, `sp-3: 10`).

Changes repaint the running app live. Deleting a line puts the default (or the theme's value) back.

## Precedence

Lowest to highest: the built-in default, then the theme's `extends` built-in (its colours, fonts and sizes), then the theme's `tokens:`, then `.settings` `appearance.tokens`. A key that is present beats one that is absent.

The `.settings` keys in [the next section](#settings-keys-that-set-a-token) each set one token. A key of that kind that is present in `.settings` beats the theme, and an explicit `appearance.tokens` entry beats its matching key. Examples:

1. The theme sets `accent: '#111111'` and `.settings` `appearance.tokens` sets `accent: '#ff6b6b'`. Red wins.
2. The theme sets `editor-font-size: 14px` and `.settings` has `appearance.editorFontSize: 16`. The editor is 16px.
3. The same `.settings` also has `appearance.tokens.editor-font-size: 18px`. The editor is 18px.
4. `.settings` has neither. The theme's value applies, because an absent key never pins its default over a theme.

## Settings keys that set a token

Some ordinary `.settings` keys are shortcuts for a token. Each is valid on its own and sets the token in the same row.

| token | settings key | kind |
|---|---|---|
| `ui-font-stack` | `appearance.uiFont` | font-mono |
| `prose-font` | `appearance.proseFont` | font-prose |
| `mono-scale` | `appearance.monoScale` | number |
| `editor-font-size` | `appearance.editorFontSize` | length |
| `fs-ui` | `appearance.uiFontSize` | length |
| `prose-line-height` | `editor.lineHeight` | number |
| `icon` | `appearance.iconSize` | length |
| `cursor-width` | `appearance.cursorWidth` | length |
| `cursor-glide` | `appearance.cursorGlideMs` | duration |
| `cursor-blink` | `appearance.cursorBlinkSeconds` | duration |

A value outside the key's minimum and maximum in the [settings reference](reference.md#appearance) is skipped. A font key holds the family name, or `theme` (its default) for the theme's own font; `theme` is not a token value.

## What a value may be

Each token has a **kind**, which fixes what a valid value looks like. A value that fails is an error. In `.settings` the bad key is dropped and the rest apply. In a theme file the theme is invalid and the app paints `ink` until it validates.
An unknown key is only a warning, with a did-you-mean hint, and is ignored. In `.settings` the warning reads `unknown token: <key>`; in a theme file it reads `<key>: unknown token, ignored (did you mean <key>?)`.

Nothing that could escape a declaration is accepted: no `;`, braces, `<`, `>`, `!`, `@`, quotes, backslashes, comments, `url(...)` or `expression`.

| kind | accepts | valid | invalid |
|---|---|---|---|
| `color` | `#rgb`, `#rgba`, `#rrggbb`, `#rrggbbaa`, numeric `rgb()` / `rgba()` / `hsl()` / `hsla()`, `transparent` | `'#93BDB0'`, `rgba(147, 189, 176, 0.12)` | `purple`, `var(--x)` on a field token |
| `length` | a number plus `px`, `rem`, `em`, `%`, `ch`, `vh` or `vw`; a bare number means px; `var(--registered)`; `calc()` / `min()` / `max()` / `clamp()` / `round()` over registered vars | `6px`, `0.5em`, `10` | `big`, `6pt` |
| `number` | a plain number; `var(--registered)` | `1.5` | `1.5x` |
| `duration` | a number plus `ms` or `s`; a bare number means ms; `var(--registered)`; `calc()` / `min()` / `max()` / `clamp()` / `round()` over registered vars | `120ms`, `0.2s`, `70` | `fast` |
| `easing` | `linear`, `ease`, `ease-in`, `ease-out`, `ease-in-out`, `step-start`, `step-end`, `cubic-bezier(x1, y1, x2, y2)` with `x1` and `x2` between 0 and 1; a whole `var(--registered)` | `cubic-bezier(0.2, 0, 0, 1)` | `bouncy` |
| `shadow` | `none`, a CSS shadow (offsets, optional blur and spread, a colour), several layers joined by commas; a whole `var(--registered)` | `2px 2px 0 rgba(0, 0, 0, 0.4)` | `2px 2px` (no colour) |
| `border` | `none`, `<length> <solid\|dashed\|dotted\|double> <colour>`; a whole `var(--registered)` | `1px solid #3a3e4a` | `thick red` |
| `gradient` | a `linear-gradient(...)` / `radial-gradient(...)` of at least two stops: plain colours, `var(--registered)`, angles and percentages | `linear-gradient(120deg, #c98ca8, #8296c6)` | `url(a.png)` |
| `font-mono` | one bundled [mono family](themes.md#pick-fonts) | `Monaspace Neon` | `Comic Sans` |
| `font-prose` | one bundled [prose family](themes.md#pick-fonts), the monos among them | `Lora` | `Georgia` |
| `font-heading` | `Share Tech Mono` or a prose family | `Share Tech Mono` | `Georgia` |
| `font-math` | a bundled big-sign face: `KaTeX_Size1`, `KaTeX_Size2`, `Krypton Sum`, `Krypton Bracket 1` or `2`, `Playpen Sum`, `Playpen Big 1` or `2` | `Playpen Sum` | `KaTeX_Main` |
| `scheme` | `light` or `dark` | `light` | `auto` |

Colour tokens come in two flavours:

- Field tokens are read by JavaScript (the graph canvas, the terminal, Google Calendar), so they accept plain colours only.
- CSS-only colour tokens also accept `var(--registered)` and `color-mix(...)`.

Where a value references `var(--x)`, `x` must be a registered token.

In a theme file an error reads like `sp-3: not a length: big (6px, 0.5em, or a number of px)`. In `.settings` the message is the same, `not a length: big (6px, 0.5em, or a number of px)`, on the `appearance.tokens.sp-3` diagnostic with no key prefix, and every bad token is reported individually.

## Tokens by group

Every row below comes from `DESIGN_TOKENS`; `core/test/theme/tokensDoc.test.ts` fails if a row's kind, default or description disagrees with the registry. default is what Bismuth paints at default settings (the `ink` theme's value for a colour or a font). Another built-in theme has its own colours and fonts, and `blueprint` and `chalkboard` their own sizes ([themes](themes.md#pick-a-theme)).

### surface

| key | kind | default | what it paints |
|---|---|---|---|
| `bg` | color | `#141519` | Canvas behind everything. |
| `surface-1` | color | `#1e2027` | First raised surface: cards, panels. |
| `surface-2` | color | `#2a2d36` | Second raised surface: inputs, wells. |
| `surface-3` | color | `#373a41` | Third raised surface: pressed and selected fills. |
| `code-bg` | color | `var(--surface-1)` | Code block and frontmatter fill. |
| `fence-ink` | color | `var(--faint)` | Fence text: a code block's language label and the frontmatter and closing fence rows. |
| `panel` | color | `#1e2027` | Panel fill (same as surface-1 in every built-in theme). |
| `rail` | color | `#141519` | Sidebar and top strip, a notch under the canvas. |
| `editor` | color | `#141519` | Main note pane. |
| `menu-bg` | color | `#141519` | Menus and dropdown lists: well under the rail on dark themes, the canvas on light. |
| `pop-bg` | color | `rgba(20,21,25,0.9)` | Floating cards: legends, graph cards, pickers. |
| `pop-bg-strong` | color | `rgba(20,21,25,0.96)` | Floating cards that must stay legible over busy content. |
| `scrim-bg` | color | `rgba(20,21,25,0.66)` | Veil behind command, quick and template overlays. |
| `overlay-bg` | color | `rgba(20,21,25,0.66)` | Backdrop behind modals. |
| `hover-bg` | color | `rgba(232,227,214,0.06)` | Hover tint on rows and buttons. |
| `border` | color | `#3f4350` | The standard line between regions. |
| `border-soft` | color | `#2e313a` | A hairline one notch softer than border. |
| `term-bg` | color | `#141519` | Terminal background (a dark panel in every theme). |
| `color-scheme` | scheme | `dark` | light or dark: the browser color-scheme and the light/dark branch of derived surfaces. |
| `skeleton-ink` | color | `color-mix(in srgb, var(--faint) 22%, transparent)` | Loading placeholder ink: the bars and blocks of a skeleton. |
| `skeleton-ink-faint` | color | `color-mix(in srgb, var(--faint) 16%, transparent)` | The quieter second step of placeholder ink, for a skeleton's secondary blocks. |
| `table-edge` | color | `color-mix(in srgb, var(--faint) 60%, var(--border))` | Table grid ink: the typed edges of every table, at least 3:1 against the pane in every built-in theme. |
| `paper-line` | color | `color-mix(in srgb, var(--blue) 5%, transparent)` | The lines of a grid paper, in a theme whose page is ruled. |
| `paper-grain` | color | `color-mix(in srgb, var(--fg) 82%, var(--green))` | The ink of a grain paper, such as a board's; the noise sets how much of it each pixel takes. |

### text

| key | kind | default | what it paints |
|---|---|---|---|
| `fg` | color | `#e8e3d6` | Primary text. |
| `text-muted` | color | `#a5a297` | Secondary text and graph edges. |
| `faint` | color | `#8e8b83` | Tertiary and disabled text. |
| `term-fg` | color | `#e8e3d6` | Terminal text. |
| `label-halo` | color | `#141519` | Halo behind graph labels. |
| `on-accent` | color | `#141519` | Text on a solid accent fill. |
| `on-scrim` | color | `#e8e3d6` | Text over a photo scrim. |

### accent

| key | kind | default | what it paints |
|---|---|---|---|
| `accent` | color | `#93bdb0` | The one accent: focus, selection, links, primary buttons. |
| `accent-soft` | color | `rgba(147,189,176,0.14)` | Accent tint behind a selected tab or row. |
| `accent-purple` | color | `#ab9acd` | Editor syntax and task accent; the graph ramp violet. |
| `grad` | gradient | `linear-gradient(90deg, #ce93ae, #ab9acd, #8fa3d3, #a3be8c, #cbb27e, #ce93ae)` | The iridescent gradient on the wordmark and hero marks. |
| `selection` | color | `color-mix(in srgb, var(--accent) 28%, transparent)` | Text selection highlight. |

### graph

| key | kind | default | what it paints |
|---|---|---|---|
| `graph-0` | color | `#ce93ae` | Graph node ramp, slot 0 (rose). |
| `graph-1` | color | `#ab9acd` | Graph node ramp, slot 1 (violet). |
| `graph-2` | color | `#8fa3d3` | Graph node ramp, slot 2 (blue). |
| `graph-3` | color | `#cbb27e` | Graph node ramp, slot 3 (gold). |
| `graph-4` | color | `#a3be8c` | Graph node ramp, slot 4 (green). |
| `graph-bg` | color | `#141519` | Graph canvas ground. |
| `graph-edge` | color | `#636367` | Graph edges. |
| `node-cold` | color | `#5d5c59` | Graph nodes with no hue: untagged and far. |
| `node-self` | color | `#e8e3d6` | The open note in the local graph. |
| `vignette-edge` | color | `#141519` | Graph depth vignette, at the edge. |
| `map-sea` | color | `var(--bg)` | Bases offline map: water. |
| `map-land` | color | `var(--surface-2)` | Bases offline map: land. |
| `map-coast` | color | `var(--border)` | Bases offline map: coastline. |

### category

| key | kind | default | what it paints |
|---|---|---|---|
| `teal` | color | `#a3be8c` | A locked fold arrow and a teal badge. The same as green in the built-in themes; a color saved as teal paints green. |
| `blue` | color | `#8fa3d3` | Category hue: blue. |
| `violet` | color | `#ab9acd` | Category hue: violet. |
| `green` | color | `#a3be8c` | Category hue: green. |
| `gold` | color | `#cbb27e` | Category hue: gold. |
| `rose` | color | `#ce93ae` | Category hue: rose. |

### semantic

| key | kind | default | what it paints |
|---|---|---|---|
| `danger` | color | `#d28b7e` | Destructive actions and errors. |
| `success` | color | `#a3be8c` | Success and done. |
| `warning` | color | `#cbb27e` | Caution. |

### state

| key | kind | default | what it paints |
|---|---|---|---|
| `state-hover-bg` | color | `color-mix(in srgb, var(--fg) 8%, transparent)` | Row or button under the pointer. |
| `state-active-bg` | color | `color-mix(in srgb, var(--fg) 14%, transparent)` | Row or button being pressed: the one pressed fill for list rows and chips. |
| `state-selected-bg` | color | `var(--accent-soft)` | Selected row or tab fill. |
| `state-selected-fg` | color | `var(--accent)` | Selected row or tab text. (no consumer yet) |
| `btn-bg` | color | `color-mix(in srgb, var(--fg) 9%, transparent)` | The quiet block of a button: a worded button at rest, an icon or unselected button under the pointer. |
| `btn-bg-hover` | color | `color-mix(in srgb, var(--fg) 17%, transparent)` | A worded button under the pointer. |
| `btn-bg-on` | color | `color-mix(in srgb, var(--accent) 16%, transparent)` | The tint of a button or picked day that is on. |
| `state-focus-ring` | shadow | `inset 0 0 0 1px var(--accent)` | Keyboard focus drawn inside a control. (no consumer yet) |
| `state-disabled-op` | number | `0.45` | The one sanctioned opacity-as-state: it dims the sidebar toolbar while the switcher is active (`shell/AppFrame.module.css`), a whole non-interactive region. The text of a disabled control is still `--faint` ink alone, because any opacity over `--faint` falls under the 3:1 UI floor. No other state is shown by opacity. |
| `focus-ring` | border | `2px solid var(--accent)` | Keyboard focus outline. |
| `focus-ring-offset` | length | `1px` | Gap between a control and its focus outline. (no consumer yet) |

### effect

| key | kind | default | what it paints |
|---|---|---|---|
| `glow-accent` | shadow | `0 0 0 1px rgba(147,189,176,0.16)` | Accent bloom; only cathode really glows. |
| `glow-text` | shadow | `none` | Text bloom; only cathode uses it. |
| `shadow-hard` | color | `rgba(0,0,0,.45)` | The flat shadow colour that lift composites against. |
| `lift` | shadow | `2px 2px 0 var(--shadow-hard)` | Hard-offset drop shadow under menus, popups and cards. |
| `lift-start` | shadow | `-2px 2px 0 var(--shadow-hard)` | The mirror of lift for a panel on the right edge, so its depth cue falls inside the window. |
| `hud-fps-good` | color | `#3fb950` | FPS meter: healthy frame rate. Theme-independent. |
| `hud-fps-ok` | color | `#d29922` | FPS meter: borderline frame rate. Theme-independent. |
| `hud-fps-bad` | color | `#f85149` | FPS meter: slow frame rate. Theme-independent. |
| `field-noise-op` | number | `.45` | Opacity of the graph field texture. |
| `intro-glyph-scale` | number | `1` | Largest scale the first-run intro's glyph art is drawn at. A glyph scene draws at the token's scale when the window holds it, else at 1. GlyphCanvas caps its fit here, then snaps down onto whole device pixels. |
| `z-local` | number | `1` | Stacking inside one component: a handle over its sibling. |
| `z-overlay` | number | `20` | Pane overlays: the chat panel, the switcher, drop cues. |
| `z-shell` | number | `100` | Shell chrome over the panes: the tab rail and the sidebar edge. |
| `z-modal` | number | `1000` | The modal band: scrim and panel, shared with the drag ghost. A modal sits over the shell. |
| `z-toast` | number | `1050` | Toasts: above a modal, because a notification must be seen, and below a popover, so a toast never covers an open menu. |
| `z-popover` | number | `1100` | Popovers and menus: above a modal, because a menu can open inside one. Only the symbol library, which a menu opens, sits a step higher. |

### callout

| key | kind | default | what it paints |
|---|---|---|---|
| `callout-note` | color | `color-mix(in srgb, var(--blue) 70%, light-dark(var(--fg), var(--blue)))` | The word a [!note] callout is marked with. |
| `callout-tip` | color | `color-mix(in srgb, var(--rose) 70%, light-dark(var(--fg), var(--rose)))` | The word a [!tip] callout is marked with. |
| `callout-success` | color | `color-mix(in srgb, var(--success) 70%, light-dark(var(--fg), var(--success)))` | The word a [!success] callout is marked with. |
| `callout-question` | color | `color-mix(in srgb, var(--violet) 70%, light-dark(var(--fg), var(--violet)))` | The word a [!question] callout is marked with. |
| `callout-warning` | color | `color-mix(in srgb, var(--warning) 70%, light-dark(var(--fg), var(--warning)))` | The word a [!warning] callout is marked with. |
| `callout-failure` | color | `color-mix(in srgb, var(--danger) 70%, light-dark(var(--fg), var(--danger)))` | The word a [!failure] callout is marked with. |
| `callout-danger` | color | `color-mix(in srgb, var(--danger) 70%, light-dark(var(--fg), var(--danger)))` | The word a [!danger] callout is marked with. |
| `callout-bug` | color | `color-mix(in srgb, var(--danger) 70%, light-dark(var(--fg), var(--danger)))` | The word a [!bug] callout is marked with. |
| `callout-example` | color | `color-mix(in srgb, var(--violet) 70%, light-dark(var(--fg), var(--violet)))` | The word a [!example] callout is marked with. |
| `callout-quote` | color | `color-mix(in srgb, var(--text-muted) 70%, light-dark(var(--fg), var(--text-muted)))` | The word a [!quote] callout is marked with. |
| `callout-abstract` | color | `color-mix(in srgb, var(--rose) 70%, light-dark(var(--fg), var(--rose)))` | The word a [!abstract] callout is marked with. |
| `callout-todo` | color | `color-mix(in srgb, var(--blue) 70%, light-dark(var(--fg), var(--blue)))` | The word a [!todo] callout is marked with. |
| `callout-important` | color | `color-mix(in srgb, var(--warning) 70%, light-dark(var(--fg), var(--warning)))` | The word a [!important] callout is marked with. |

### font

| key | kind | default | what it paints |
|---|---|---|---|
| `ui-font-stack` | font-mono | `Chivo Mono` | UI + mono font family (all chrome, code, frontmatter, tags). Each built-in theme brings its own. Also set by appearance.uiFont. |
| `prose-font` | font-prose | `Libron` | Prose font family (note body, tables, chat). Each built-in theme brings its own. Also set by appearance.proseFont. |
| `heading-font` | font-heading | `Libron` | Font family of note titles and of level 1 and 2 headings. Follows prose-font unless set. |
| `math-sum-font` | font-math | `KaTeX_Size2` | Face of the big ∑, ∏ and ∫ of a theme with its own equation letters. |
| `math-bracket-1-font` | font-math | `KaTeX_Size1` | Face of the first size of big bracket in a theme with its own equation letters. |
| `math-bracket-2-font` | font-math | `KaTeX_Size2` | Face of the second size of big bracket in a theme with its own equation letters. |
| `prose-scale` | number | `0.97` | Size correction measured for the prose face, so prose reads at one optical size. |
| `mono-scale` | number | `1` | Optical-size factor for the mono font, 0.6 to 1. Also set by appearance.monoScale. |
| `glyph-scale` | number | `1.25` | Size of glyph art relative to its cell. |
| `code-scale` | number | `0.95` | Mono text size relative to the prose around it. |

### type-scale

| key | kind | default | what it paints |
|---|---|---|---|
| `fs-nano` | length | `9.5px` | Smallest text. |
| `fs-micro` | length | `10.5px` | Fine print and captions. |
| `fs-ui` | length | `11.5px` | Chrome text: tabs, menus, rows, 11 to 16px. Also scales the ASCII cell width. Also set by appearance.uiFontSize. |
| `fs-ui-prose` | length | `calc(var(--fs-ui) * var(--prose-scale) * 1.06)` | The prose face set at the chrome step: user-written text inside chrome, such as a chip or card title, at the optical size of --fs-ui. |
| `fs-body` | length | `13px` | Dense body text. |
| `fs-body-lg` | length | `13.5px` | Prose body text. |
| `fs-lead` | length | `15px` | Lead paragraphs. |
| `fs-title` | length | `19px` | Titles. |
| `fs-display` | length | `24px` | Display headings. |
| `fs-hero` | length | `40px` | Hero text. |
| `fs-hero-xl` | length | `48px` | Largest hero text. |
| `fs-wordmark-display` | length | `96px` | The brand wordmark as a slide's whole picture (the first-run intro). |
| `fs-h1` | length | `max(var(--fs-display), var(--editor-font-size))` | Note heading 1. |
| `fs-h2` | length | `max(var(--fs-title), var(--editor-font-size))` | Note heading 2. |
| `fs-h3` | length | `var(--editor-font-size)` | Note heading 3. |
| `fs-h4` | length | `var(--editor-font-size)` | Note heading 4. |
| `fs-h5` | length | `min(var(--fs-body), var(--editor-font-size))` | Note heading 5. |
| `fs-h6` | length | `min(var(--fs-body), var(--editor-font-size))` | Note heading 6. |
| `editor-font-size` | length | `13.5px` | Note prose size, 11 to 28px. Also set by appearance.editorFontSize. |
| `math-size` | length | `1.21em` | Size of equations beside their text, in a theme with its own equation letters. |
| `math-display-size` | length | `1.21em` | Size of an equation on its own line, in a theme with its own equation letters. |

### weight

| key | kind | default | what it paints |
|---|---|---|---|
| `fw-regular` | number | `400` | Regular weight. |
| `fw-medium` | number | `500` | Medium weight. |
| `fw-bold` | number | `600` | Bold weight. |
| `fw-h1` | number | `var(--fw-bold)` | Heading 1 weight. |
| `fw-h2` | number | `var(--fw-bold)` | Heading 2 weight. |
| `fw-h3` | number | `var(--fw-bold)` | Heading 3 weight. |
| `fw-h4` | number | `var(--fw-medium)` | Heading 4 weight. |
| `fw-h5` | number | `var(--fw-medium)` | Heading 5 weight. |
| `fw-h6` | number | `var(--fw-medium)` | Heading 6 weight. |

### line-height

| key | kind | default | what it paints |
|---|---|---|---|
| `lh-tight` | number | `1.4` | Tight line height. |
| `lh-h1` | length | `calc(var(--lh-tight) * 1em)` | Line of a note title and of a level 1 heading. |
| `lh-h2` | length | `calc(var(--lh-tight) * 1em)` | Line of a level 2 heading. |
| `lh-snug` | number | `1.3` | Dense prose titles in cards and chips. |
| `lh-display` | number | `1.02` | Hero display steps. |
| `lh-ui` | number | `1.7` | Chrome line height. |
| `lh-prose` | number | `1.6` | Prose line height where the editor setting does not apply. |
| `lh-grid` | number | `1` | Character-grid line height; one cell tall. |
| `prose-line-height` | number | `1.25` | Note prose line height, 0.8 to 1.8. Also set by editor.lineHeight. |

### spacing

| key | kind | default | what it paints |
|---|---|---|---|
| `sp-1` | length | `2px` | Spacing step 1. |
| `sp-2` | length | `4px` | Spacing step 2. |
| `sp-3` | length | `6px` | Spacing step 3. |
| `sp-4` | length | `8px` | Spacing step 4. |
| `sp-5` | length | `12px` | Spacing step 5. |
| `sp-6` | length | `16px` | Spacing step 6. |
| `sp-7` | length | `24px` | Spacing step 7. |
| `optical-nudge` | length | `1px` | One-pixel nudge that centres glyphs optically. |
| `bar-icon-gap` | length | `var(--sp-4)` | Gap between worded controls side by side; icons in a toolbar touch. |
| `bar-crumb-gap` | length | `var(--sp-5)` | Gap between breadcrumbs in a toolbar. |

### size

| key | kind | default | what it paints |
|---|---|---|---|
| `row-h` | length | `18px` | The app row unit: tree rows, tabs, prose lines land on it. |
| `h-row` | length | `18px` | Height of a list row. |
| `h-control` | length | `24px` | Height of a button or field. |
| `btn-block` | length | `min(calc(var(--h-control) - 2 * var(--sp-1)), calc(var(--row-h) + var(--sp-1)))` | Painted height of a button inside its control: 20px in a 24px one, never more than a row where the small spacing steps are zero. |
| `code-row` | length | `calc(var(--row-h) * var(--prose-line-height))` | Height of a line of a code block in a note. |
| `pair-gap` | length | `var(--sp-2)` | Space between a glyph and its words, and between stacked pills. |
| `h-table-row` | length | `round(calc(var(--row-h) * 16 / 9), 1px)` | Height of one row of a typed table and of the calendar head row, the same in every font. |
| `h-status` | length | `var(--row-h)` | Height of the one-line band at the foot of a surface. |
| `list-lead` | length | `0px` | Air between a bar and the first row of the list under it. |
| `card-gap` | length | `2ch` | Space between two cards of a board; at 0 they share a line. |
| `card-lead` | length | `var(--card-gap)` | Space from a board column head to its first card. |
| `h-band` | length | `36px` | Height of a header band. |
| `inset-traffic-lights` | length | `78px` | Start inset of a band that clears the macOS traffic lights (Band inset). |
| `note-column` | length | `620px` | Reading width of a note. |
| `note-gutter` | length | `40px` | Side padding of a note: the editor content inset that the title, frontmatter and chat transcript line up with. |
| `chat-column` | length | `680px` | Reading width of a chat transcript and its composer. |
| `daemon-list-max` | length | `100ch` | Widest a daemon list (crons, services, inbox, log) grows, so all four end at one x. |
| `view-gutter` | length | `var(--sp-5)` | Side gutter of a base layout body; matches the toolbar. |
| `rail-w-collapsed` | length | `46px` | Width of the tab rail when collapsed. |
| `skeleton-bar-h` | length | `var(--sp-5)` | Height of one placeholder bar in a skeleton. |
| `list-max-h` | length | `320px` | Tallest a dropdown list grows before scrolling. |
| `icon` | length | `12px` | Size of every icon, 11 to 20px. Also set by appearance.iconSize. |
| `bar-icon-size` | length | `18px` | Size of icons in a toolbar. |
| `ascii-dash-pitch` | number | `2` | Cells between dashes of an ASCII dashed line. |
| `math-sum-shift` | length | `0em` | How far down the big ∑ of math-sum-font sits. |
| `math-bracket-1-shift` | length | `0em` | How far down the first size of big bracket sits. |
| `math-bracket-2-shift` | length | `0em` | How far down the second size of big bracket sits. |
| `math-bracket-1-margin` | length | `0em` | Space either side of the first size of big bracket; negative draws its contents closer. |
| `math-bracket-2-margin` | length | `0em` | Space either side of the second size of big bracket; negative draws its contents closer. |
| `math-inline-pad` | length | `0px` | Space either side of an equation inside a line of a note. |

### radius

| key | kind | default | what it paints |
|---|---|---|---|
| `r-0` | length | `0` | Square corners. |
| `r-mark` | length | `1px` | Marks and ticks. |
| `r-chip` | length | `2px` | Chips and badges. |
| `r-control` | length | `3px` | Buttons and fields. |
| `r-card` | length | `4px` | Cards. |
| `r-panel` | length | `5px` | Panels. |
| `r-dot` | length | `50%` | Status dots, colour dots, pager dots. |

### rule

| key | kind | default | what it paints |
|---|---|---|---|
| `rule` | border | `1px solid var(--border)` | The standard line. |
| `rule-soft` | border | `1px solid var(--border-soft)` | A hairline. |
| `rule-accent` | border | `1px solid var(--accent)` | An accent line. (no consumer yet) |
| `grid-ink` | color | `var(--border-soft)` | The ink of the ground grids drawn in CSS: the drawing stage backdrop and the image transparency checker. Drawing paper (lines, grid, dots) takes the theme's border-soft, and the map graticule takes border because its ground is the lighter sea. Opacity lives in the ink, never a second alpha. |
| `grid-pitch` | length | `14px` | The repeat of a ground grid where the spacing is free: equal to the drawing paper grid gap. |
| `accent-edge` | border | `2px solid var(--accent)` | The accent bar on the edge of a selected block. |

### motion

| key | kind | default | what it paints |
|---|---|---|---|
| `motion-scale` | number | `1` | Multiplies every CSS transition and animation duration and the length of a smooth scroll's glide; 0 turns CSS motion off and makes smooth scrolls jump. Not scaled: cursor-blink, cursor-glide and the graph renderer's own morph timings. |
| `dur-fast` | duration | `calc(80ms * var(--motion-scale))` | Fast transitions: hover, press, a popover, menu, dialog or tooltip closing. |
| `dur` | duration | `calc(120ms * var(--motion-scale))` | Standard transitions: a popover, menu, dialog, the command palette or a tooltip opening. |
| `dur-grow` | duration | `calc(140ms * var(--motion-scale))` | A surface growing into place: a quick ask step, an attachment, a drop cue. |
| `dur-pop` | duration | `calc(260ms * var(--motion-scale))` | Popovers and larger movements. |
| `dur-emanate` | duration | `calc(450ms * var(--motion-scale))` | A one-shot cue that spreads from its source across a page and clears: the wave a sent skill sends across the chat. |
| `dur-tooltip` | duration | `calc(400ms * var(--motion-scale))` | The hover delay before an icon button's name bubble shows. |
| `ease` | easing | `cubic-bezier(0.22, 1, 0.36, 1)` | The standard ease-out. |
| `ease-spring` | easing | `cubic-bezier(0.34, 1.56, 0.64, 1)` | A small overshoot. |
| `ease-std` | easing | `ease` | The browser ease curve many components use. |
| `sheen` | duration | `calc(8s * var(--motion-scale))` | Cycle of the idle sheen sweep. |

### popover

| key | kind | default | what it paints |
|---|---|---|---|
| `popover-radius` | length | `var(--r-0)` | Corner radius of menus and popovers. |
| `popover-gap` | length | `calc((var(--row-h) - 1cap) / 2)` | Space around a menu row's letters: above the capitals, below the baseline and at the sides. |
| `popover-pad` | length | `0px` | Space above the first row and below the last. |
| `popover-row-pad-y` | length | `0px` | Vertical padding of a popover row (the row is --row-h tall, its letters centred). |
| `popover-row-pad-x` | length | `var(--popover-gap)` | Horizontal padding of a popover row. |
| `popover-row-radius` | length | `0` | Corner radius of a popover row. |
| `popover-row-gap` | length | `var(--sp-4)` | Gap between parts of a popover row. |
| `popover-font-size` | length | `var(--fs-ui)` | Popover text size. |
| `popover-min-width` | length | `170px` | Narrowest a popover gets. |
| `popover-selected-bg` | color | `var(--state-selected-bg)` | Fill of the selected popover row. |
| `popover-detail-opacity` | number | `0.5` | Opacity of the secondary text in a popover row. |
| `popover-shadow` | shadow | `none` | Shadow under a popover. |

### cursor

| key | kind | default | what it paints |
|---|---|---|---|
| `cursor-width` | length | `2px` | Text cursor bar width, 1 to 4px. Also set by appearance.cursorWidth. |
| `cursor-glide` | duration | `70ms` | Cursor glide between positions, 20 to 200ms. Also set by appearance.cursorGlideMs. |
| `cursor-blink` | duration | `1.2s` | Cursor blink cycle, 0.6 to 2s. Also set by appearance.cursorBlinkSeconds. |

## What is not a token

These are deliberate. Each is either product identity, algorithm tuning or data, not a design choice. Writing one of them under `tokens:` produces an `unknown token` warning and changes nothing.

| group | where | why |
|---|---|---|
| ASCII glyph choices | `app/src/ui/ascii/ (glyph tables and tiles)` | which character draws a rule, corner or marker is the product identity, not a design choice to override |
| Graph-renderer tuning constants | `app/src/graph/AsciiGraphRenderer.ts, asciiGrid.ts, lod.ts` | alphas, the zoom ladder and level-of-detail thresholds are algorithm tuning; changing one changes how the graph reads, not how it is themed |
| Component geometry | `app/src/**/*.module.css` | widths, heights, z-index and component-local --x props belong to one component and are not shared design choices |
| color-mix percentages | `app/src/**/*.module.css, app/src/global.css` | the percentage in a tint is part of the formula that makes the tint; override the colours it mixes instead |
| Terminal glyph-fallback font list | `app/src/Terminal.tsx` | the Nerd Font fallback list is what terminal programs expect to find; the sixteen ANSI colours are NOT listed here because they are derived from tokens (--term-bg, --term-fg, --danger, --green and the rest), so a token edit already moves the terminal |
| Export and drawing palettes | `app/src/export/, core/src/drawing/` | a headless export and a drawing keep fixed light and dark palettes, so they look the same wherever they are opened; a note exported from the app reads the live theme |
| Google event colours | `core/src/gcal/colors.ts` | Google defines these; they are data from another system |
| Chat tab colour swatches | `app/src/chat/chatColors.ts` | per-chat identity colours chosen by the person, stored as data |
| Univer sheet theme variables | `app/src/global.css (--univer-* on .bismuth-sheet, not :root)` | Univer's own --univer-* vars are scoped to the sheet and already derived from tokens (--accent and friends) in CSS, so a token edit reaches the sheet without a token of their own |
| Graph hub-label pill colours | `app/src/GraphView.tsx (labelTextColor, labelBgColor)` | the translucent rgba pill behind graph hub labels is chosen per light or dark theme as a legibility pair over the graph canvas, not a themed colour; label text on light themes does follow --fg |
| PDF page constants | `core/src/theme/tokens.ts (PDF_PAGE_PAPER, PDF_PAGE_RULE, PDF_HIGHLIGHT_YELLOW, PDF_HIGHLIGHT_COLORS, BOOK_TEXT_INK, BOOK_TEXT_MUTED)` | a PDF page is white paper and a highlight is a highlighter ink in every theme; the margin and highlight fill must match that fixed page, not a theme surface, and the book reader sets a transcription on that same paper so text mode reads as the scan it came from |
| Font metrics | `app/src/global.css (--cell-w, --cell-w-dense, --cell-h-dense)` | they must equal the font's own advance width and line box, so they follow the font and are never a free choice |
| Layout preferences | `.settings (appearance.sidebarWidth, sidebarGraphHeight, tabRailWidth; ui.* widths; calendar.* sizes)` | per-person layout already owned by .settings; a theme setting a drag width would fight the drag |

### `:root` variables that are not tokens

Each of these is set on `:root` but is a font metric, a formula over tokens, or a per-person layout preference. `app/src/tokenRegistry.test.ts` requires every `:root` variable to be either a token or listed here. A trailing `*` is a prefix.

| variable | why |
|---|---|
| `--cell-w` | font metric: the mono advance width, derived from --fs-ui (6.3px at 11.5px), must track the font |
| `--cell-w-dense` | font metric: the advance width at 7px, must track the font |
| `--cell-h-dense` | font metric: the dense line-box height, must track the font |
| `--cell-h` | constraint formula: always equals --row-h; set the row unit instead |
| `--label-col` | constraint formula: 20 cells wide; set the cell metric instead |
| `--prose-font-size` | constraint formula: editor size times the prose scale; set those instead |
| `--code-font-size` | constraint formula: prose size times code scale times mono scale; set those instead |
| `--fs-rel-code` | constraint formula: 1em times code scale times mono scale; set those instead |
| `--prose-row` | constraint formula: the row unit times the prose line height; set those instead |
| `--paper-layer` | runtime: the paper's background layer, painted by ui/Paper from --paper-line or --paper-grain |
| `--window-veil` | runtime: set only while the window is see-through (theme/seeThrough.ts) |
| `--clear-*` | runtime: what a ground, a menu and the terminal paint while the window is see-through (theme/seeThrough.ts) |
| `--sidebar-width` | layout preference: .settings (appearance.sidebarWidth) owns it, and a theme would fight the drag |
| `--sidebar-graph-height` | layout preference: .settings (appearance.sidebarGraphHeight) owns it |
| `--tab-rail-width` | layout preference: .settings (appearance.tabRailWidth) owns it, set by dragging |
| `--palette-top-offset` | layout preference: .settings (ui.paletteTopOffset) owns it |
| `--pane-divider-width` | layout preference: .settings (ui.paneDividerWidth) owns it |
| `--month-cell-min-h` | layout preference: .settings (calendar.monthCellMinHeight) owns it |
| `--time-gutter-width` | layout preference: .settings (calendar.timeGutterWidth) owns it |
| `--card-grid-min` | layout preference: .settings (ui.cardGridMinWidth) owns it |
| `--kanban-col-min` | layout preference: .settings (ui.kanbanColumnMinWidth) owns it |
| `--kanban-col-max` | layout preference: .settings (ui.kanbanColumnMaxWidth) owns it |
| `--map-min-height` | layout preference: .settings (ui.mapMinHeight) owns it |
| `--math-font` | follows the prose font: a theme gives equations their letters, and a prose font of your own sets them |
| `--ascii-line` | the built-in theme decides: dashed or joined strokes; extend a theme to take its lines |
| `--h2-mark` | the built-in theme decides: the marks drawn before a section heading; extend a theme to take them |
| `--h3-mark` | follows --h2-mark |
| `--ascii-repeat` | constraint formula: follows --ascii-line |
| `--popover-font` | alias of --ui-font-stack: a font stack is set through the font token, not per surface |

## How it works

`DESIGN_TOKENS` in `core/src/theme/designTokens.ts` is the registry. Each entry has a key, kind, group, default and doc, and some carry a `setting` alias or a `field` flag.
A token is a custom property on `:root` in `app/src/global.css`; a new one is a `:root` line there plus a registry entry plus its row in the group tables above.

`core/test/theme/tokensDoc.test.ts` fails when a group table disagrees with the registry on kind, default or description, and when this page omits a group, a not-a-token group, an unregistered `:root` variable or a settings alias.
`app/src/tokenRegistry.test.ts` fails on a `:root` variable that is neither registered nor listed under [`:root` variables that are not tokens](#root-variables-that-are-not-tokens).

Values are checked by `checkTokenValue` per kind; `parseTokenMap` validates a whole map and returns the accepted values with diagnostics.
A **field token** is a colour that JavaScript reads through `ColorTokens` (the graph canvas, the terminal, Google Calendar), so it is applied by `applyColorTokens` over the resolved theme.
Every other token is projected straight onto `:root` by `overrideVars` in `app/src/effectiveTokens.ts`, with `settings.appearance.tokens` over the active theme's tokens.
`legacyTokens` reads the settings keys above out of the raw `.settings` document, and `GET /settings` folds them into `appearance.tokens` with an explicit entry winning. A font token holds a family name, which the app maps to a font stack.

[Themes and fonts](themes.md) covers how a theme resolves, and the [custom themes guide](../guides/custom-themes.md) covers the `.themes/<name>.yaml` format.

Source: `core/src/theme/designTokens.ts`, `core/src/theme/customTheme.ts`, `core/src/settingsSerialize.ts`, `app/src/effectiveTokens.ts`, `app/src/settingsCssVars.ts`, `app/src/global.css`, `app/src/tokenRegistry.test.ts`, `core/test/theme/tokensDoc.test.ts`
