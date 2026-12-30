---
name: Bismuth
description: A local-first markdown vault drawn on a monospace character grid, in six themes
colors:
  page: "#141519"
  panel: "#1e2027"
  raised: "#2a2d36"
  line: "#3f4350"
  ink-paper: "#e8e3d6"
  ink-muted: "#a5a297"
  ink-faint: "#8e8b83"
  accent: "#93bdb0"
  on-accent: "#141519"
  category-rose: "#ce93ae"
  category-violet: "#ab9acd"
  category-blue: "#8fa3d3"
  category-green: "#a3be8c"
  category-gold: "#cbb27e"
  danger: "#d28b7e"
  success: "#a3be8c"
  warning: "#cbb27e"
typography:
  display:
    fontFamily: "Chivo Mono, ui-monospace, monospace"
    fontSize: "24px"
    fontWeight: 600
    lineHeight: 1.4
  title:
    fontFamily: "Chivo Mono, ui-monospace, monospace"
    fontSize: "19px"
    fontWeight: 600
    lineHeight: 1.4
  lead:
    fontFamily: "Chivo Mono, ui-monospace, monospace"
    fontSize: "15px"
    fontWeight: 500
    lineHeight: 1.4
  body:
    fontFamily: "Chivo Mono, ui-monospace, monospace"
    fontSize: "13px"
    fontWeight: 400
    lineHeight: 1.6
  ui:
    fontFamily: "Chivo Mono, ui-monospace, monospace"
    fontSize: "11.5px"
    fontWeight: 400
    lineHeight: 1.7
  label:
    fontFamily: "Chivo Mono, ui-monospace, monospace"
    fontSize: "10.5px"
    fontWeight: 500
    lineHeight: 1.4
  nano:
    fontFamily: "Chivo Mono, ui-monospace, monospace"
    fontSize: "9.5px"
    fontWeight: 400
    lineHeight: 1.3
  ui-prose:
    fontFamily: "Libron, Georgia, serif"
    fontSize: "calc(var(--fs-ui) * var(--prose-scale) * 1.06)"
    fontWeight: 400
    lineHeight: 1.7
  prose:
    fontFamily: "Libron, Georgia, serif"
    fontSize: "calc(var(--editor-font-size) * var(--prose-scale))"
    fontWeight: 400
    lineHeight: 1.25
  code:
    fontFamily: "Chivo Mono, ui-monospace, monospace"
    fontSize: "calc(var(--prose-font-size) * var(--code-scale))"
    fontWeight: 400
    lineHeight: 1.25
rounded:
  none: "0"
  dot: "50%"
spacing:
  sp-1: "2px"
  sp-2: "4px"
  sp-3: "6px"
  sp-4: "8px"
  sp-5: "12px"
  sp-6: "16px"
  sp-7: "24px"
  row: "18px"
  control: "24px"
  band: "36px"
components:
  button-text:
    backgroundColor: "color-mix(in srgb, {colors.ink-paper} 9%, transparent)"
    textColor: "{colors.ink-paper}"
    typography: "{typography.ui}"
    rounded: "{rounded.none}"
    padding: "0 8px"
    height: "{spacing.control}"
  button-text-unselected:
    backgroundColor: "transparent"
    textColor: "{colors.ink-muted}"
  button-text-selected:
    backgroundColor: "color-mix(in srgb, {colors.accent} 16%, transparent)"
    textColor: "{colors.accent}"
    fontWeight: 600
  button-text-primary:
    backgroundColor: "{colors.accent}"
    textColor: "{colors.on-accent}"
    fontWeight: 600
  button-text-danger:
    backgroundColor: "color-mix(in srgb, {colors.danger} 12%, transparent)"
    textColor: "{colors.danger}"
  chip-toggle:
    backgroundColor: "transparent"
    textColor: "{colors.ink-muted}"
    typography: "{typography.ui}"
    rounded: "{rounded.none}"
    padding: "0 8px"
    height: "{spacing.control}"
  icon-button:
    backgroundColor: "transparent"
    textColor: "{colors.ink-paper}"
    rounded: "{rounded.none}"
    height: "{spacing.control}"
  card:
    backgroundColor: "{colors.panel}"
    rounded: "{rounded.none}"
    padding: "12px 16px"
  modal:
    backgroundColor: "{colors.page}"
    borderColor: "{colors.line}"
    rounded: "{rounded.none}"
  popover:
    backgroundColor: "{colors.page}"
    rounded: "{rounded.none}"
    padding: "0"
  input:
    backgroundColor: "transparent"
    textColor: "{colors.ink-paper}"
    typography: "{typography.ui}"
    rounded: "{rounded.none}"
    height: "{spacing.control}"
    borderColor: "{colors.line}"
  status-dot:
    rounded: "{rounded.dot}"
governance:
  framework: solid
  source: [app/src]
  components:
    match: "**/*.tsx"
    exclude: ["**/*.stories.tsx", "**/*.test.tsx", "**/_*"]
  stylesheets:
    match: "**/*.module.css"
    importersExempt: ["**/*.stories.*", "**/*.test.*", "**/_*"]
  tokens:
    # tokens.ts owns every colour; global.css holds the first-paint copy of the ink theme plus the
    # whole geometry / type / motion scale; settingsCssVars.ts projects the selected theme at runtime
    files: [core/src/theme/tokens.ts, core/src/theme/designTokens.ts, app/src/global.css, app/src/settingsCssVars.ts]
    use: "var(--"
  # classes built OUTSIDE the bundler, so :global() is the only spelling available —
  # RUNTIME_CLASS_PREFIXES in app/src/cssLayering.test.ts, the same list, plus xterm's own DOM
  externalClasses: ["bismuth-*", "callout-*", "cm-*", "xterm*"]
  global:
    - app/src/global.css           # the ONE global stylesheet — tokens, reset, runtime-HTML
                                    # classes, app shell chrome, the ASCII (asc-*) register,
                                    # CodeMirror/xterm/Univer theming, the switcher and
                                    # popover runtime literals — each former file its own
                                    # clearly commented section (one-global-stylesheet, Task 14)
  primitives:
    dir: app/src/ui
    elements:
      p: Text
      span: Text
      h1: Heading
      h2: Heading
      h3: Heading
      h4: Heading
      h5: Heading
      h6: Heading
      button: Button
      input: Field
      textarea: Field
      select: Field
      label: Label
  stories:
    sibling: "{name}.stories.tsx"
    exempt:
      - app/src/index.tsx          # boot entry; mounts the app, nothing to render in isolation
      - app/src/bases/openRowEditor.tsx   # imperative modal mount helper, no rendered surface of its own; covered by CardEditModal stories
      - app/src/bases/openTaskEditor.tsx  # same, covered by TaskEditModal stories
      - app/src/editor/openQueryBuilder.tsx  # same, covered by QueryBuilder stories
      - app/src/editor/datePickerExtension.tsx  # a CodeMirror widget, plain-DOM library territory
      - app/src/editor/noteTitleWidget.tsx      # a CodeMirror widget
      - app/src/editor/settingsFind.tsx         # a CodeMirror extension that mounts FoundSetting and UnsetSettings; covered by theirs and Editor stories
      - app/src/editor/mathBoxHost.tsx          # a CodeMirror plugin that mounts MathBox; covered by MathBox and Editor stories
      - app/src/bases/PagedNeighbour.tsx        # an unseen sheet in a portal, never painted; PagedBook's DragTurnReady story covers it
  # Shape rules: what the surfaces must look like, which no token or structure check can see.
  # Schema in ~/.claude/skills/design-system/reference/manifest.md (`shape:`).
  shape:
    typedGridBox:
      # The typed grid draws a box with glyphs (`+ - |`), never with a CSS border or outline.
      # CardFrame.module.css is not listed: its default variant is CardsView's drawn card.
      files: ["app/src/bases/Kanban*.module.css"]
      exclude: ["**/*.stories.*"]
      pattern: "(?<![\w-])(?:border(?:-(?:top|right|bottom|left|block|inline)(?:-(?:start|end))?)?|outline)\s*:(?!\s*(?:none|0)\s*(?:;|}|$))\s*[^;}\n]+"
      flags: "m"
      reason: "the typed grid draws edges as glyphs, not a CSS border or outline (DESIGN.md, The Typed Grid Rule)"
    typedKanbanCard:
      # A kanban card is a typed box: every <CardFrame> a kanban component opens passes `typed`.
      # Matches an opening tag that closes on its own `>` line with no `typed` prop before it.
      files: ["app/src/bases/Kanban*.tsx"]
      exclude: ["**/*.stories.*"]
      pattern: "<CardFrame\b(?:(?!\btyped\b)[^<])*?\n\s*>"
      reason: "a kanban card is a typed + - - + box, so its CardFrame passes `typed` (DESIGN.md, The Typed Grid Rule)"
    bracketCheckbox:
      # A task status is a bracket glyph (`[ ]` `[/]` `[x]` `[-]`), never a Lucide square icon.
      # Not task status, so left out of the globs: the icon registries and manifest (app/src/icons,
      # app/src/assets), stories and tests. ChatComposerBar and EmbeddedGraph use `Square` as a
      # stop button and are baselined.
      files: ["app/src/**/*.ts", "app/src/**/*.tsx"]
      exclude: ["**/*.stories.*", "**/*.test.*", "app/src/icons/**"]
      pattern: "([\x27\x22\x60])Square(?:Check\w*|X|Slash|Minus|Dot|Dashed\w*)?\1"
      reason: "a task status is a bracket glyph, not a Lucide square checkbox icon (DESIGN.md, task boxes keep their brackets)"
  checks: {}
---

# Design System: Bismuth

## Overview

**Creative North Star: "Typed, Not Drawn"**

Bismuth is a markdown vault whose whole interface sits on a monospace character grid. Structure that
another product would draw as graphics is typed from plain characters: `|--` and `` `-- `` for trees,
`[####......]` for meters, `[x]` for tasks, `. o @` for graph nodes. A line chart is the
exception: it is drawn (The Drawn Line Rule). The note is the one place that
changes register: prose, note headings, note tables and chat bodies are set in the theme's prose font.
Everything that is mechanism (code, frontmatter, tags) stays mono. The system is dense and quiet:
three ink steps, one accent per view, hairline rules instead of shadows, square corners.

This file is the whole look. The app, the website and any new theme follow it.

**Six themes, one system.** A theme is colours, fonts, a line style and a paper; layout, components
and behaviour are the same in all of them. None has a second light or dark mode.

| theme | scheme | character | lines | paper |
|---|---|---|---|---|
| `ink` (default) | dark | warm paper ink on charcoal | dashed | none |
| `paper` | light | dark ink on warm paper | dashed | none |
| `cathode` | dark | hot phosphor, the only glow | dashed | none |
| `riso` | light | cream paper and indigo ink, print-flat | dashed | none |
| `blueprint` | dark only | cream ink on navy drafting paper, drawn on 8px cells | joined | grid |
| `chalkboard` | dark only | chalk on a green board, handwritten, drawn on 8px cells | joined | grain |

`core/src/theme/` holds them: `palette.ts` and `tokens.ts` the colours, `looks.ts` the fonts, lines,
paper and sizes. A vault can override any token, or add a theme of its own that extends one of these.

**Key characteristics:**
- Fonts by role, and each theme brings its own. Interface and code are one monospace font.
- One row height; controls and bands are set from it.
- Three ink steps: read (`--fg`), scan (`--text-muted`), structure (`--faint`).
- One accent per view. The five hues mean *category*, never decoration.
- Square corners everywhere. The only curve is the round status dot.
- No blur and no soft shadow, but for transparent mode. The one depth cue is a hard 2px offset (`--lift`).

## Colors

### Fourteen colours a theme

A theme is written as fourteen colours. Every other colour in the app is a mix of them
(`colorsFromPalette`), so a theme cannot miss one. A new colour is a mix first, and a new palette
entry only when no mix does.

| name | what it is | ink | paper | cathode | riso | blueprint | chalkboard |
|---|---|---|---|---|---|---|---|
| `page` | the ground: canvas, note, rail, menus, graph | `#141519` | `#f0ede7` | `#05070a` | `#ede7d8` | `#151c49` | `#194539` |
| `panel` | cards and panels (`--surface-1`) | `#1e2027` | `#e7e3db` | `#0c1217` | `#e3dbc7` | `#1e2554` | `#255044` |
| `raised` | inputs and wells (`--surface-2`) | `#2a2d36` | `#dcd7cd` | `#15202a` | `#d8cfb8` | `#2d3566` | `#396255` |
| `line` | borders | `#3f4350` | `#c0b9ad` | `#1f4441` | `#b5aa8d` | `#515a92` | `#688d80` |
| `text` | read ink | `#e8e3d6` | `#2e2c29` | `#ddf3ea` | `#22285e` | `#f0ead9` | `#f4f2ea` |
| `muted` | scan ink | `#a5a297` | `#57534d` | `#7db3a7` | `#494c74` | `#aeb5dc` | `#dfe8e1` |
| `faint` | structure ink | `#8e8b83` | `#69645c` | `#6d8f88` | `#5f5d71` | `#959fd8` | `#c3d4c9` |
| `accent` | the one voice | `#93bdb0` | `#375d54` | `#35f0e0` | `#2e36a8` | `#8fdcff` | `#fdec9a` |
| `red` | danger | `#d28b7e` | `#8a3828` | `#ff6b5a` | `#96241a` | `#f2a093` | `#f8bfae` |
| `gold` | warning, category | `#cbb27e` | `#6f4d08` | `#ffc23d` | `#734200` | `#efd488` | `#f0d27c` |
| `green` | success, category | `#a3be8c` | `#46632f` | `#5cfa8a` | `#41662a` | `#bfe39a` | `#c3dd94` |
| `blue` | category | `#8fa3d3` | `#475a8a` | `#7397ff` | `#2f5490` | `#9db6ff` | `#b3cdf2` |
| `violet` | category | `#ab9acd` | `#655588` | `#b581ff` | `#63489e` | `#c3aef2` | `#d3c2f0` |
| `pink` | category (`--rose`) | `#ce93ae` | `#8a4461` | `#ff66ae` | `#9f2963` | `#f0a5c8` | `#f3b6c4` |

The main mixes: the third surface is 7% `text` over `raised`, a soft border 60% `line` over `page`,
a hover tint `text` at 6%, the accent wash `accent` at 14%, graph edges 45% `faint` over `line`. The
terminal is dark in every theme: a light theme paints it in its `text` colour.

### Roles
- **Accent** (`--accent`): selected, the confirming action, links, focus of a field. `--on-accent`
  sits on a solid accent fill, `--accent-soft` and `--btn-bg-on` are its washes.
- **Category hues** (`--rose` `--violet` `--blue` `--green` `--gold`): statuses, calendar categories,
  map pins, chart series, graph clusters. There is one green; a stored `teal` paints green.
- **Semantic** (`--danger` `--success` `--warning`): status only. They are tokens apart from the
  category hues, so recolouring a category never recolours a destructive button.

### The rainbow
The iridescence of a bismuth crystal is `--grad`, always at 90 degrees so the end of one round meets
the start of the next. It belongs to the mark (the wordmark, the word "bismuth" in text), to a few big
moments and to what ai wrote in a note: a 2px line under each such line, one round every 360px. It
never belongs to a surface or a control.

| themes | stops |
|---|---|
| ink, cathode, blueprint, chalkboard | the theme's own pink, violet, blue, green, gold, pink |
| paper | `#c0296a` `#8443c4` `#3560d0` `#0a7379` and back |
| riso | `#bb3818` `#c61f58` `#8b36a8` `#2e36a8` and back |

The light themes have rainbows of their own because green and gold dark enough to read on paper turn
to mud in a gradient.

### The crystal
The daemon's crystal has two colorings, one hue a square. Ready is violet, blue, green,
gold from the outside in, as in the dock icon; working is the same turned around, gold outside, and
each color moves out a square at a time, then starts over in the middle; replying holds it still. Every square is whole. The
hues are the category tokens. Off, to review and failed are one ink each. The menu bar icon is one ink in
every state, so its shape alone tells the states apart: working fills a square, failed breaks a corner.

### Paper
`blueprint` has a square grid of 16px cells, its lines at 5% (`--paper-line`). `chalkboard` has a
flat, fine grain with no gradient (`--paper-grain`). The other themes have none. A paper is one
tile fixed to the window, under everything: lines run on across panes and content scrolls over them.

### Named Rules
**The Paper Under The Text Rule.** A paper is a background layer beneath the content, one strength
across the whole window. Letters never carry a texture.

**The Three Inks Rule.** Text has exactly three steps. `--fg` is read, `--text-muted` is scanned,
`--faint` is structure and quiet text.

**The One Voice Rule.** One accent per view, and at most one `primary` button per view.

**The Categorical Ramp Rule.** A hue means "this belongs to group N". It is never used to make
something prettier, and never for danger or success.

**The Single Source Rule.** A token's default is defined once: colours in `core/src/theme/`,
everything else on `:root` in `app/src/global.css`. `core/src/theme/designTokens.ts` registers every
token, and `docs/settings/tokens.md` is the reference. A vault overrides tokens through a theme's
`tokens:` or `.settings` `appearance.tokens`, never by editing defaults. A component stylesheet only
reads `var(--…)`.

## Typography

A theme names its fonts by role, and a component asks for a role, never for a font:

| role | what it sets |
|---|---|
| **Interface** (`--ui-font-stack`) | bars, lists, tables, buttons, menus, code, terminal, graph; always monospace |
| **Prose** (`--prose-font`) | note text, card and event titles, chat |
| **Heading** (`--heading-font`) | a note's title and level 1 and 2 headings, panel titles; the prose font when a theme names none |
| **Equations** | KaTeX, or in a theme with its own equation letters that face, with KaTeX for each sign it lacks |

| theme | interface and code | prose | heading | equations |
|---|---|---|---|---|
| ink | Chivo Mono | Libron | (prose) | KaTeX |
| paper | Anonymous Pro | Brygada 1918 | (prose) | KaTeX |
| cathode | IBM Plex Mono | IBM Plex Mono | (prose) | KaTeX |
| riso | Azeret Mono | Besley | (prose) | KaTeX |
| blueprint | Monaspace Krypton | Monaspace Krypton | Share Tech Mono | Monaspace Krypton |
| chalkboard | Monaspace Radon | Shantell Sans | (prose) | Shantell Sans |

A font set by hand (`appearance.uiFont`, `appearance.proseFont`) stays over the theme's, in every
theme; a prose font set that way sets the headings and equations too. Every bundled mono is one cell
wide (0.62em) and the prose faces are scaled to one letter height, through their `@font-face`
declarations and the per-face scales in `app/src/settings.ts`, so changing a font moves no layout.

### Hierarchy
Sizes are ink's; Any theme stays right says where another theme differs.

- **Hero** (`--fs-hero` 40px, `--fs-hero-xl` 48px): the intro and the wordmark only.
- **Display** (600, `--fs-display` 24px): note titles.
- **Title** (600, `--fs-title` 19px): panel titles.
- **Lead** (`--fs-lead` 15px): section heads in chrome.
- **Body** (`--fs-body` 13px): text inside panels.
- **UI** (`--fs-ui` 11.5px): the workhorse: rail, tabs, tables, menus, buttons.
- **Label** (`--fs-micro` 10.5px): eyebrows, status bar, legends. The floor.
- **Nano** (`--fs-nano` 9.5px): avoid. Its one use is a calendar chip's location line.
- **Prose** (`--prose-font-size` = editor size x `--prose-scale`): note body, tables, chat.
- **Code** (`--code-font-size` = prose size x `--code-scale` x `--mono-scale`): every mono run inside
  a note or a chat message.

### The three registers
Text is set in exactly one of three registers:

1. **Chrome:** mono at `--fs-ui` (meta at `--fs-micro`). Anything the app or an agent emits as
   mechanism, such as a tool name, a command or a path, is chrome.
2. **The person's words inside chrome:** the prose face at `--fs-ui-prose`, such as a card or event
   title. Task text (`TaskChip`, `TaskRow`) stays mono beside its mark and fields, and a compact
   calendar chip keeps one line at `--fs-micro`.
3. **Reading prose:** the prose face at `--prose-font-size`, mono runs at `--code-font-size`.

`FontSpecimen` → `Registers` shows the three side by side.

### The content heading ramp
Markdown headings read `--fs-h1` to `--fs-h6`. h1 and h2 are never smaller than prose, h3 and h4 sit
at prose size and separate by weight, h5 and h6 are muted labels in lowercase. `blueprint` and
`chalkboard` size their own h1 and h2, set h3 and below in bold at text size, and keep faint `##` and
`###` marks before section headings.

### Named Rules
**The Heading-Never-Shrinks Rule.** A heading is never smaller than the prose it heads. Consume
`--fs-h*`; never copy the numbers.

**The Register Rule.** Anything pulled back out of prose (code, frontmatter, `#tags`, math source)
returns to the interface font at `--code-font-size`. Outside the editor, `<Text register="prose">`
puts written text in the prose face.

**The One Fence Rule.** A frontmatter `---` and a code fence keep their own characters but are one
row style: same size, height and dim tone. YAML keys read muted in both.

**The Untracked, No-Caps Rule.** No text is letter-spaced and UI text is never uppercased; a label
reads in the case it is written in. The wordmark is the one exception.

## Layout

**Condensed.** Few sections, little padding, and no heavy contrast between sections: the sidebar,
rail, note and menus share the page colour and a hairline separates them.

Rows are one `--row-h` (18px): a tree row, a tab, a graph list row, a terminal line. A control
(`--h-control`, 24px) holds a button's painted block. Bands (the top strip and toolbars) are
`--h-band` (36px). Every toolbar is one primitive, `ui/Band`: `--sp-5` side padding and a soft bottom
hairline, so bars stacked in a column start their first control on one x. A band never sets its own
padding.

Spacing runs on 2/4/6/8/12/16/24px (`--sp-1` … `--sp-7`).

The sidebar collapses by animating `--sidebar-w`; the vertical tab rail overlays the editor on hover
rather than reflowing it. The arrangement is a setting (`layout:` in `.settings`,
`docs/settings/layout.md`): each of sidebar and tab rail sits on either edge.

**`ViewBar` is every pane's toolbar**, with six slots: `identity` `locus` `facet` lead, `readouts`
`config` `actions` trail. A control opts into dropping with `data-bar-drop` (level 4 goes first); it
drops only when the bar cannot hold it, into the panel behind the bar's `≡` button under its
`data-bar-menu-label`. Controls drop before the title is cut. Words go to the one switch for what the
view shows (day/week/month), tools are icons, and settings changed rarely are rows of
`ui/BarSettings`.

### The intro frame
Every intro slide is one frame: a hero box 96 cells wide by 16 rows tall, scaled by
`--intro-glyph-scale`, a text slot under it and the nav pinned to the bottom, so headline, body and
nav sit at one y on every slide. A scene is authored for that box, never fit-scaled.

### Named Rules
**The Row Unit Rule.** Every repeated row is `--row-h`, and a table row is one height
(`--h-table-row`) in every theme.

**The Zoom-Is-Resolution Rule.** In the graph a character never changes size; zooming re-rasterizes
the field on a finer grid.

## Any theme stays right

A theme, custom ones too, keeps rows at one height, text inside its row, lines meeting and text
readable.

- **Sizes are tokens, the same in every theme** unless its letters sit on another cell. A theme that
  extends `blueprint` or `chalkboard` takes their 8px cells: one letter 8px wide, one size of letter
  in chrome, every width whole letters and every height whole rows.
- **Lines meet at every corner.** Two cells share one line; the last row and column close the box.
- **Contrast** holds for every ink on every ground it is drawn on, not only the window's: 4.5:1 for
  text, 3:1 for lines and marks. The terminal lifts its sixteen colours until each reads at 4.5:1.
- **The graph, the terminal and the map read the theme's tokens** and change when a token changes.
- **A control keeps its meaning:** red deletes, faint is unavailable, a category keeps its hue.

`bismuth theme validate` warns about contrast and about sizes that cut or misalign text
(`themeChecks.ts`). `bench/themeLayout.ts` draws the main surfaces in every theme and in an awkward
made-up one and measures them, as part of `bun run visual`. The `Design system` stories show each
theme whole.

| | ink, paper, cathode, riso | blueprint | chalkboard |
|---|---|---|---|
| UI size | 11.5px | 12.9px (8px a letter) | 12.9px (8px a letter) |
| row | 18px | 16px | 20px |
| bar | 36px | 32px | 32px |
| table row | 32px | 32px | 32px |
| note line | prose size x 1.25 rows | 24px | 24px |
| h1 / h2 | 24px / 19px | 29.6px / 20px | 30px / 20px |

## Elevation & Depth

Flat. Depth comes from the surface mixes and hairline borders. Nothing is blurred.

- **Lift** (`--lift`, `2px 2px 0 var(--shadow-hard)`): a hard offset for a box floating over live
  content, such as a tooltip or an autocomplete info card. `--lift-start` mirrors it for a panel on
  the right edge. Menus take none: one hairline sets them apart.
- **Transparent mode** (`appearance.transparentMode`, off by default) is the one place that blurs. The page is
  one veil of `--bg` over the blurred desktop, and nothing page-level paints over it:
  - a page ground is `var(--clear-ground, var(--paper-layer) var(--bg))`;
  - a menu or dialog is `var(--clear-menu, …)` with `backdrop-filter: var(--clear-blur, none)`;
  - a header or button the page scrolls under is `var(--clear-stick, var(--bg))` with the same blur, set only while it shows when it is hidden at rest;
  - a chosen row is `var(--clear-fill, …)`, a tint of the ink.
  Cards, chips, pictures and toasts stay solid. Every variable is unset outside the mode.
- **Glow** (`--glow-accent`, `--glow-text`): a theme decision. Only cathode blooms.
- **Modals** sit on a scrim (`--overlay-bg`) with no shadow.

**The Token-Not-Shadow Rule.** A component reads `--lift`, `--lift-start` or `--glow-*`, never a
shadow literal.

**The Z-Ladder Rule.** Stacking is a named ladder, never a raw `z-index`: `--z-local`, `--z-overlay`,
`--z-shell`, `--z-modal`, `--z-toast`, `--z-popover`. A popover is on top because a menu can open
inside a modal; a toast sits above a modal and below a popover.

## Shapes

Every corner is square (`--r-0`); the only curve is a status dot. The `--r-chip`, `--r-control`,
`--r-card` and `--r-panel` steps are aliases new code never reads. Lines are `--rule`, `--rule-soft`
and `--rule-accent`. A dashed line is `DashRule`, a dashed box is a typed box (`AsciiCellEdges`,
`DropCue`). A ground grid (drawing stage, image checker) is `--grid-ink` at `--grid-pitch`. A 2px
accent left edge (`--accent-edge`) marks the frontmatter block and a proposal card.

Icons are Phosphor Regular outlines, inline SVG filled with `currentColor`, at one size (`--icon`,
the `appearance.iconSize` setting).

**The Typed Grid Rule.** A table, calendar or card edge is a typed `+ - | =` grid drawn by
`AsciiCellEdges` in `--table-edge`, never a CSS `border`. `=` marks a header underline or a summary
line. A theme picks one line style, and both directions share one thickness, colour and pitch:

- **dashed** (ink, paper, cathode, riso): the interface font's own `+ - | =`, one dash length on both
  axes at one pitch (`--ascii-dash-pitch`). A face whose glyph cannot frame is drawn as strokes.
- **joined** (blueprint, chalkboard): unbroken strokes from corner to corner.

Lines always meet at corners, and one cell owns each boundary. Text sits about `1ch` in from a `|`.

## Components

Borderless at rest; state is shown by a block of colour and ink, never by typed marks around a label.

### Buttons
- **One family:** `TextButton`, `IconButton`, `IconTextButton`, `SegmentedToggle`, `ChipToggle`,
  never a raw `<button>` or `ui/Button` directly (`ui/oneButton.test.ts`).
- **A block, not a bracket.** A button is `--h-control` tall and paints the middle `--btn-block` of
  it, so two rows of buttons never touch. No border, no brackets, square.
- **States:**

| state | paint |
|---|---|
| normal, worded | quiet block (`--btn-bg`), stronger under the pointer (`--btn-bg-hover`) |
| normal, icon | the bare icon; a block and accent ink under the pointer |
| unselected (a toggle that is off) | no block, muted ink |
| selected (on) | tinted block (`--btn-bg-on`) and accent ink; a toggle may pass its category colour |
| primary (the one confirming action) | filled accent, `--on-accent` ink, bold |
| danger | red ink; a worded button on a red wash |
| disabled | no block, `--faint` ink, no opacity |

- **A command is never "selected".** Emphasis is `primary`; `cancel` is normal.
- **Close is `x`:** every close, dismiss and list-row remove is a `CloseButton` or `RemoveRowButton`,
  a worded `x`. Deleting a real object from its own dialog is a worded `delete` with `danger`.
- **Toggles:** a `SegmentedToggle` is a mutually exclusive set whose options touch; independent
  commands are plain icon buttons in an `IconBar`. One glyph per toggle: the tint carries the state.
  An armed tool and the trigger of an open menu are selected while active.
- **Disclosure is not a toggle:** `DisclosureChevron`, one bare chevron that turns when open.
- **Zoom** is one cluster, `‹ 100% ›` (`ZoomSteps`).
- **Focus:** no ring or outline on any button, row, chip or field.

### Typed marks
Brackets belong to what is typed, not to buttons:
- **Task and checkbox marks:** `[ ]` `[/]` `[x]` `[-]` (`BracketToggle`, `ToggleRow`), and `[!]` for
  one that cannot be switched on.
- **Meters:** `[####....]` (`AsciiMeter`).
- **Trees** (`AsciiTree`), **charts** (`AsciiChart`), **keys** (`Kbd`: mono text at `--fs-micro`, no
  box; `⌘K`, alternatives joined with `or`), **glyph scenes** (`GlyphArt`).

### Charts
**The Drawn Line Rule.** A base's line chart is drawn by the plot library (Vega-Lite), as a plot in a
note is. `vegaTheme.ts` gives it the theme: the interface font, axes in `--text-muted`, grid in
`--border`, the series in `--green`. `ChartPlot` draws it at `--fs-ui`, and the picked point is a `--fg`
dot. Bars, meters, sparklines and the heatmap are typed.

### The daemon's crystal
The daemon is a bismuth crystal seen from above: square terraces, four of them when large and three
inside a line of text, in the two colorings of [The crystal](#the-crystal). A line is a 22nd of a large
crystal's width, as in the dock icon, and 1px in a small one. Off, to review and failed take one flat ink. It
is a tool's indicator: never a face, an eye, a mouth or any other human feature.

### The graph
`AsciiGraphRenderer` types nodes on the character grid (`.` leaf, `o` linked, `@` hub), coloured by
cluster from the five hues, and draws edges as thin vector strokes in `--graph-edge`. The noise field
behind it is off unless `graph.backgroundNoise` is on.

With `clusters` on, the full pane types each group as a box, `+-- kitchen 25 --+`, in the group's hue:
the frame, the bold name and the note characters wear it, the count is muted, note names stay `text`.
The boxes are one map under one camera: nearer, a box shows a list, then the boxes inside it, then its
notes, and never jumps to another screen. Text and frame keep their size at every zoom, and a box larger
than the pane keeps its name at the pane's top. A box inside
another wears the outermost one's hue. The path back is plain UI text in the toolbar. Hover underlines
a box's name and dims the boxes it has no link to. Lines are 1 to 2px in `--graph-edge` and
stop at a box or a name, since in transparent mode no ground covers them. With `clusters`
off a group's name is bold in its hue over its notes, beside the note it is named for. At 0 groups
each note takes one of the five hues by its id. The mini graph's `clusters` draws each group as a plain mass with
its name, no box and no list, and the open note over it as `@ name` in accent.

### Tooltip
`TooltipHost` names an icon-only control from `data-tooltip`: `--fs-ui` on the page colour with a
hairline and `--lift`, one line, under the control. It shows after `--dur-tooltip`, at once on
keyboard focus, and takes no pointer events.

### Cards and callouts
- **Card:** `--surface-1`, a hairline, square, no shadow. A proposal card adds the accent edge.
- **Callout:** a typed box with no fill and no icon, its type a lowercase word set into the top edge
  in that type's `--callout-<type>` hue.

### Inputs and fields
- **Underline fields:** every input, select trigger and prompt is transparent with a soft underline
  that firms to `--rule` on focus. `Select` reads `value ▾`.
- **Message box** (`MessageBox`): the one boxed field, for writing to the ai: a hairline that turns
  accent while you write.
- **Search field** (`SearchBar`): a `/` prompt (`>` in the palette) in accent, the field at the size
  of the results under it.
- **Forms:** `SettingsField` rows on one `--label-col`; `SettingsSection` reads `── name ──────`;
  a hint is `--faint` under its control; `req` and `opt` are words beside the label.

### Overlays and lists
- **Modal** (`FormModal`): one hairline frame, square, no shadow, over the scrim. Its header is the
  frame's top edge, `title // subtitle` set into the rule and `x` at the end. The footer is a divider
  with actions, and no keybinding hints.
- **Lists** (`RowList` + `ListRow`): rows sit directly on the ground with no fill, box or rule
  between them; a colour is a `StatusDot`; a row's remove `x` shows on hover.
- **Delete from a log or history row** (`RowActions`): the `x` floats over the row's end without
  reserving a column; delete is immediate, with an undo toast.
- **Menus and popovers:** the page colour, one soft hairline, flat. Rows are cells one `--row-h`
  tall, edge to edge, the letters centred; `--popover-gap` is the one space around them.

### Navigation
The tab rail, top strip and sidebar set `--fs-ui` mono on the rail, rows at `--row-h`. The active tab
and the open file are a tinted row with accent ink.

## Do's and Don'ts

### Do:
- **Do** compose `app/src/ui/` primitives; if none fits, add the primitive.
- **Do** read every colour, font, size and duration through a token.
- **Do** name a font by its role and let the theme choose it.
- **Do** write rules that read a token or the theme's look, so a custom theme gets them too.
- **Do** size rows to `--row-h`, controls to `--h-control` and bands to `--h-band`.
- **Do** type structure rather than drawing it, and use `//` as the separator in chrome.
- **Do** aim for a technical print: ink on paper or phosphor on black, hairlines, mono.
- **Do** give every component a colocated `.module.css` imported by it alone, and a story.
- **Do** let every list row be deleted from the row itself.
- **Do** move with `--dur-fast` / `--dur` on `--ease`, and let floating surfaces fade through their
  primitive (`Popover`, `Modal`, `TooltipHost`). `--motion-scale: 0` and reduced motion turn it off.

### Don't:
- **Don't** write a hex, `rgb()` or named colour in a component stylesheet.
- **Don't** name a theme in a rule (`if theme === …`).
- **Don't** put brackets around a button.
- **Don't** round a corner, blur anything (transparent mode aside) or add a soft shadow.
- **Don't** add a glow, a gradient or gloss to a surface, or texture to letters.
- **Don't** show a state with opacity. The one exception is `--state-disabled-op` on the sidebar
  toolbar while the switcher is open.
- **Don't** use a hue decoratively, or a semantic colour as a category.
- **Don't** use more than one accent or `primary` button in a view.
- **Don't** use emoji in chrome, photography or illustration.
- **Don't** give the daemon a face or any human feature.
- **Don't** set anything under 10.5px (except `--fs-nano`) or track text.
- **Don't** import another component's stylesheet.
