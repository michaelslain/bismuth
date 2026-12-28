---
name: Bismuth
description: A local-first markdown vault drawn on a monospace character grid
colors:
  ground-charcoal: "#15161A"
  editor-ground: "#121317"
  rail-ground: "#101116"
  menu-ground: "#0B0B0D"
  surface-1: "#20222A"
  surface-2: "#272A33"
  surface-3: "#31353F"
  border: "#3A3E4A"
  border-soft: "#282B34"
  ink-paper: "#E8E3D6"
  ink-muted: "#9C998E"
  ink-faint: "#827F78"
  accent-sage: "#93BDB0"
  on-accent: "#15161A"
  category-teal: "#83B4AE"
  category-blue: "#8296C6"
  category-violet: "#A190C4"
  category-green: "#A3BE8C"
  category-gold: "#CBB27E"
  category-rose: "#C98CA8"
  danger: "#C87F72"
  success: "#A3BE8C"
  warning: "#CBB27E"
typography:
  display:
    fontFamily: "Monaspace Xenon, ui-monospace, monospace"
    fontSize: "24px"
    fontWeight: 600
    lineHeight: 1.4
  title:
    fontFamily: "Monaspace Xenon, ui-monospace, monospace"
    fontSize: "19px"
    fontWeight: 600
    lineHeight: 1.4
  lead:
    fontFamily: "Monaspace Xenon, ui-monospace, monospace"
    fontSize: "15px"
    fontWeight: 500
    lineHeight: 1.4
  body:
    fontFamily: "Monaspace Xenon, ui-monospace, monospace"
    fontSize: "13px"
    fontWeight: 400
    lineHeight: 1.6
  ui:
    fontFamily: "Monaspace Xenon, ui-monospace, monospace"
    fontSize: "11.5px"
    fontWeight: 400
    lineHeight: 1.7
  label:
    fontFamily: "Monaspace Xenon, ui-monospace, monospace"
    fontSize: "10.5px"
    fontWeight: 500
    lineHeight: 1.4
  nano:
    fontFamily: "Monaspace Xenon, ui-monospace, monospace"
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
    lineHeight: 1.6
  code:
    fontFamily: "Monaspace Xenon, ui-monospace, monospace"
    fontSize: "calc(var(--prose-font-size) * 0.95)"
    fontWeight: 400
    lineHeight: 1.6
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
    backgroundColor: "transparent"
    textColor: "{colors.ink-paper}"
    typography: "{typography.ui}"
    rounded: "{rounded.none}"
    padding: "0"
    height: "24px"
  button-text-unselected:
    textColor: "{colors.ink-muted}"
  button-text-selected:
    textColor: "{colors.accent-sage}"
  button-text-primary:
    textColor: "{colors.accent-sage}"
    fontWeight: 600
  button-text-danger:
    textColor: "{colors.danger}"
  chip-toggle:
    backgroundColor: "transparent"
    textColor: "{colors.ink-muted}"
    typography: "{typography.label}"
    rounded: "{rounded.none}"
    padding: "0"
    height: "24px"
  card:
    backgroundColor: "{colors.surface-1}"
    rounded: "{rounded.none}"
    padding: "12px 16px"
  modal:
    backgroundColor: "{colors.editor-ground}"
    borderColor: "{colors.border}"
    rounded: "{rounded.none}"
  popover:
    backgroundColor: "{colors.editor-ground}"
    rounded: "{rounded.none}"
    padding: "4px"
  input:
    backgroundColor: "transparent"
    textColor: "{colors.ink-paper}"
    typography: "{typography.ui}"
    rounded: "{rounded.none}"
    height: "{spacing.control}"
    borderColor: "{colors.border-soft}"
  icon-button:
    backgroundColor: "transparent"
    textColor: "{colors.ink-faint}"
    rounded: "{rounded.none}"
    height: "{spacing.control}"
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
      reason: "a task status is a bracket glyph, not a Lucide square checkbox icon (DESIGN.md, brackets mean on)"
  checks: {}
---

# Design System: Bismuth

## Overview

**Creative North Star: "Typed, Not Drawn"**

Bismuth is a markdown vault whose whole interface sits on a monospace character grid. Anything
another product would draw as SVG (tree connectors, progress meters, charts, the knowledge graph
itself) is typed from plain characters: `|--` and `` `-- `` for trees, `[####......]` for meters,
`- | / \` with `+` at junctions for graph edges. The grid is the layout engine, so the chrome uses
one monospace family and a single 18px row unit, and every taller band is a whole multiple of it.

Inside that terminal chrome, the note is the one place that changes register: prose, note
headings, note tables and chat bodies are set in a serif on lined paper. Everything that is
mechanism (code, frontmatter, tags, math) goes back to mono. The system is dense and quiet: three
ink steps, one accent per view, hairline rules instead of shadows, square corners. The one
decorative flourish is the iridescent bismuth sheen, which appears only on the wordmark, the daemon's
crystal and a few chrome accents. On the intro's glyph wordmark the sheen is drawn as a band of `@` glyphs in the graph ramp.

The system ships as four themes over one set of token names: **Ink** (the default, dark: warm
paper ink on charcoal), **Paper** (its light counterpart), **Cathode** (hot phosphor terminal, the
only theme that glows) and **Riso** (cream paper and indigo ink, print-flat). The frontmatter
records Ink. `core/src/theme/tokens.ts` holds all four and is the only source of colour defaults; a vault can override any token on top of them.

**Key Characteristics:**
- One monospace family (Monaspace, Xenon by default) for all chrome; one serif (Libron by default, IBM Plex Serif and Lora selectable) for note prose.
- An 18px row unit (`--row-h`); controls are 24px, bands are 36px.
- Three ink steps: read (`--fg`), scan (`--text-muted`), structure (`--faint`).
- One accent per view. The six-hue ramp means *category*, never decoration.
- Square corners everywhere. The only curve is the round status dot.
- No blur and no soft shadow. The one depth cue is a hard 2px offset (`--lift`).

## Colors

A charcoal ground, a warm paper ink and one sage accent do all the work; the six category hues
are for data that genuinely has categories.

### Primary
- **Sage Teal** (`--accent`): the view's one voice. Selected state, the primary action, the focus
  ring, the frontmatter left edge (`--accent-edge`). Its 12% wash (`--accent-soft`) is
  the selected-row fill, and `--on-accent` is the ink that sits on a solid accent.

### Neutral
- **Charcoal Ground** (`--bg`): the canvas.
- **Editor Ground** (`--editor`): the note surface. On dark themes it IS the graph canvas tone, so the note pane, the graph and the HUD strips share one ground; light themes lift it toward white as the page.
- **Rail Ground** (`--rail`): the sidebar and terminal, one step sunk below it.
- **Surfaces 1 / 2 / 3** (`--surface-1`, `--surface-2`, `--surface-3`): cards, panels, and
  nested fills, in that order of depth.
- **Border** (`--border`): structural rules. **Soft Border** (`--border-soft`): hairline row rules for lists, bands and field underlines (a table or calendar cell grid is typed with glyphs instead, see The Typed Grid Rule).
- **Paper Ink** (`--fg`): anything you read.
- **Muted Ink** (`--text-muted`): anything you scan (metadata, secondary labels, graph edges).
- **Faint Ink** (`--faint`): structure only (rules, tree connectors, empty meter cells, resting glyphs).

### Category ramp
- **Teal, Blue, Violet, Green, Gold, Rose** (`--teal` `--blue` `--violet` `--green` `--gold`
  `--rose`): Bases statuses, calendar categories, map pins, chart series and graph clusters.
  The graph ramp is a fixed five of them: rose, violet, blue, teal, green.

### Semantic
- **Danger / Success / Warning** (`--danger` `--success` `--warning`): status only. They share
  hues with the category ramp in Ink but are separate tokens, so recolouring a category never
  recolours a destructive button.

### Named Rules
**The Three Inks Rule.** Text has exactly three steps. `--fg` is read, `--text-muted` is scanned,
`--faint` is structure and never carries content a user must read.

**The One Voice Rule.** One accent per view, and at most one `primary` button per view.

**The Categorical Ramp Rule.** A ramp hue means "this belongs to group N". It is never used to make
something prettier, and it is never used for danger or success.

**The Single Source Rule.** A token's default is defined once: colours in `core/src/theme/tokens.ts`,
everything else on `:root` in `app/src/global.css`. `core/src/theme/designTokens.ts` registers every
token (key, kind, group, default, what it paints), and `app/src/tokenRegistry.test.ts` fails on a
`:root` variable that is neither registered nor listed as a non-token. A vault overrides tokens
through a theme's `tokens:` (`.themes/<name>.yaml`) and `.settings` `appearance.tokens`, never by
editing the defaults; `docs/settings/tokens.md` is the reference. The literals in `global.css` are a
first-paint copy of Ink, which `themeGuard.test.ts` keeps byte-identical. A component stylesheet
only ever reads `var(--…)`.

## Typography

**Chrome Font:** Monaspace Xenon (with `ui-monospace, monospace`); the user may pick any of the
five metric-compatible Monaspace variants (`appearance.uiFont`), so the grid never reflows.
**Prose Font:** Libron (with `Georgia, serif`), via `appearance.proseFont`; IBM Plex Serif and
Lora Variable stay selectable.
**Icons:** drawn as inline SVG, not set in a font (see Shapes).

**Character:** a slab mono doing the work of a terminal, and a reading serif,
Libron, for the part a person actually wrote. The two never mix within one register.

### Hierarchy
- **Hero** (40px `--fs-hero`, 48px `--fs-hero-xl`, via `Heading size`; line-height `--lh-display`): the vault intro and the wordmark only; never in app chrome.
- **Display** (600, 24px `--fs-display`, line-height `--lh-tight`): note titles; the one big size in chrome.
- **Title** (600, 19px `--fs-title`, line-height `--lh-tight`): panel titles.
- **Lead** (15px `--fs-lead`, line-height `--lh-tight`): section heads in chrome; also the editor's first-paint size.
- **Body** (13px `--fs-body`): prose inside panels.
- **UI** (11.5px `--fs-ui`, line-height 1.7): the workhorse. Rail, tabs, tables, menus, popovers,
  and every `[text button]`.
- **Label / Micro** (10.5px `--fs-micro`, lowercase as written): eyebrows,
  status bar, legends. The floor: nothing in the app is set smaller, bar the one exception below.
- **Nano** (9.5px `--fs-nano`) — **avoid.** The single sanctioned exception to the 10.5px floor:
  a calendar event chip's location line, trailing the title inside a time-grid block too dense
  for `--fs-micro`. It is not a general "small" size. Its only consumer today is
  `EventChip.module.css`; a new one needs this entry amended first, naming the use and why
  `--fs-micro` cannot serve it.
- **UI prose** (`--fs-ui-prose` = `--fs-ui` × the face's `--prose-scale` × 1.06): the user's own
  words inside chrome, such as a calendar chip title or a card title, with line-height `--lh-snug`. The prose face at the chrome
  step, set 6% over x-height parity with the `--fs-ui` mono beside it, because a serif at matched
  x-height reads smaller than the mono.
- **Prose** (`--prose-font-size` = the user's editor size × the face's `--prose-scale`: 0.97 for
  Libron, 1.00 for Plex, 1.04 for Lora): note body, note headings,
  note tables, chat messages and the chat composer.
- **Code** (`--code-font-size` = prose × `--code-scale`, 0.95 for Libron and 0.89 for Plex and Lora, × the user's `monoScale`): every mono
  run inside a note or a chat message — code blocks and both fence rows, frontmatter, inline code
  (`--fs-rel-code`, the same ratio off `1em`), `#tags`, task checkboxes and fields, list and syntax
  marks. One step below prose because Monaspace at prose x-height is 24% wider and carries 16% more
  ink than Lora; 0.89 is ink parity for Lora and Plex (code/prose ink 1.10 vs Lora's 1.11). Libron's 0.95 is picked by eye between x-height parity, which reads oversized inline, and 0.89, which reads small in a fence. KaTeX output is not code and keeps its own size.

A heading or title reads its line-height from a `--lh-*` token (`--lh-display`, `--lh-tight`, `--lh-snug`), never the row's. Three exceptions: note-body headings h3–h6 take the editor's line, CardCover's title band sits on the character grid (`--cell-h`), and a compact in-grid event chip title keeps 1.25 so its time and title share one line.

### The three registers
Text is set in exactly one of three registers, each with one size:

1. **Chrome:** mono at `--fs-ui` (meta text at `--fs-micro`). Labels, rows, readouts, buttons.
   Anything the app or an agent emits as mechanism, such as a tool name, a command line or a path
   summary, is chrome even when it is mono.
2. **The user's words inside chrome:** the prose face at `--fs-ui-prose`. A chip title, a card title
   or a row label that is note or event text. Never `--fs-ui` and never a prose or body size.
   Two sanctioned exceptions. A compact in-grid event chip (a slot of 30 minutes or less) keeps its
   title at the chip's `--fs-micro`, so the time and the title fit one line. Task text (TaskChip,
   TaskRow) stays in the chrome register, mono, beside its mono bracket marker and fields.
3. **Reading prose:** the prose face at `--prose-font-size`, with mono runs inside it at
   `--code-font-size`.

`FontSpecimen` → `Registers` shows the three side by side.

### The content heading ramp
Markdown headings in every surface read `--fs-h1` … `--fs-h6`. h1/h2 are never smaller than prose,
h3/h4 sit *at* prose size and separate by weight, h5/h6 drop into label register (muted ink, lowercase, untracked — rendered note content,
pinned by `app/src/headingRamp.test.ts`; the muted ink is what licenses dropping below body size). The ramp is relative to the user's editor size, so it holds at every setting.

### Named Rules
**The Heading-Never-Shrinks Rule.** A heading is never smaller than the prose it heads. Consume
`--fs-h*`; never copy the numbers into a consumer.

**The Register Rule.** Prose is serif; anything pulled back out of prose (code, frontmatter,
`#tags`, math source) returns to `--ui-font-stack` at ONE size, `--code-font-size` — never the
prose size, never a per-construct size. Outside the editor, `<Text register="prose">` puts a
run of written text (a card title) in the prose face; the default `chrome` stays mono.

**The One Fence Rule.** A frontmatter `---` and a code block's ```` ``` ```` keep their own
characters but are one row style: same size, padding, height and dim fence tone; the code fence's
language label is fence text in that tone. YAML keys read muted in both blocks.

**The Untracked Text Rule.** No text is tracked: labels, headings, numbers and body all sit at the font's own letter spacing. The wordmark's lettering is the one exception. (User ruling, 2026-11-27.)

**The No All Caps Rule.** UI text is never uppercased: no `text-transform: uppercase`, and no text typed in capitals to get the effect. A label's case is the case it is written in. The rule governs UI **chrome**. Rendered note content is outside it: the editor's `.cm-h5`/`.cm-h6` label register (`editor/livePreview.ts`, pinned by `app/src/headingRamp.test.ts`) carries no caps either: it is **muted ink (`--text-muted`), in lowercase and untracked**, at the sub-body size (`--fs-h5`/`--fs-h6`), and that register is what licenses those two sitting below body size.

## Layout

Fixed desktop chrome on a vertical rhythm of 18px rows: a sidebar tree row, a tab's hit height,
a graph list row and a line of note prose are all one `--row-h`. Controls (buttons, selects,
inputs, chips) are `--h-control` (24px). Bands (the top strip, the toolbars)
are `--h-band` (36px, two rows), so a horizontal ruler through the app lands on a row boundary.
Every toolbar (a pane's, the sidebar's, the mini graph's, the tab rail's) is one primitive, `ui/Band`: `--h-band` tall, `--sp-5` (12px)
side padding, a `--rule-soft` bottom hairline. `ViewBar` and a `band` `IconBar` both render through
it, so the sidebar toolbar and a pane toolbar stacked in one column start their first control on the same x.
A band never sets its own padding; a caller that needs one is a missing `Band` prop.

Spacing runs on a dense 2/4/6/8 grid (`--sp-1` … `--sp-7`: 2, 4, 6, 8, 12, 16, 24px). It is denser
than an 8-grid product on purpose.

The sidebar is 266px wide and collapses by animating the registered `--sidebar-w` property; the
vertical tab rail overlays toward the editor on hover rather than reflowing it.

The arrangement is a setting (`layout:` in `.settings`, `docs/settings/layout.md`): each of the
sidebar and the tab rail sits on either window edge, the sidebar's sections (toolbar, files,
graph) show in a chosen order, and the status bar can be hidden. The default is sidebar left and
rail right; when both choose the same edge the sidebar is outermost and the rail sits between it
and the editor.

**`ViewBar` is every pane's toolbar** (graph, bases, chat, previews), with six named
slots: `identity` `locus` `facet` lead, `readouts` `config` `actions` trail. A control opts into dropping with `data-bar-drop`
(level 4 goes first, 1 last); it drops only when the bar cannot hold it, and a dropped control moves
into the bar's `[≡]` panel under its `data-bar-menu-label`. The `[≡]` shows only while something is
dropped, and only when dropping frees more room than the `[≡]` itself takes. Controls drop before the
bar's title is cut: the title shortens only once nothing is left to drop. A bar states its own UI
face and size, so a bar inside a note (a ` ```query ` block's toolbar) reads as chrome, not prose.

**A view bar stays short.** Words go to the one switch for what the view shows (the calendar's
day/week/month); tools are icons; settings a person sets once and
rarely changes are rows of the bar's settings panel, `ui/BarSettings`, behind one trigger at the
end of the trail (the book's sliders icon), not worded controls on the bar. The chat's controls row
under the composer follows the same split: the words for what answers (`opus 4.8 // bypass`) lead,
and its commands are icons at the trailing edge, the last one under the send icon.

### The intro frame
The first-run intro lays every slide out in one frame, identical on all of them: a hero box 96 cells wide by 16 rows tall on the graph's cell grid, scaled up 1.5x (`--intro-glyph-scale`, three quarters of that on windows 800px tall or less), a text slot under it, and the nav pinned to the bottom, so the headline, the body and the nav sit at the same y on every slide. The `hero` variant holds glyph art (`GlyphArt`), or nothing over the graph; the `setup` variant holds the slide's own control.

### Named Rules
**The Row Unit Rule.** Every repeated row is `--row-h`; every taller band is a whole multiple of it.

**The Zoom-Is-Resolution Rule.** In the graph, a character never changes size. Zooming re-rasterizes
the field at a finer grid.

**The Intro Glyph Scale Rule.** The intro's hero box is 96 cells by 16 rows, scaled by `--intro-glyph-scale` (1.5x; three quarters of that, 1.125x, on windows 800px tall or less). The scale is one token read by the glyph canvas, never a literal in a consumer, and it is chosen so a cell is a whole number of device pixels. A scene is authored for the 96x16 box, never fit-scaled to whatever room is left.

## Elevation & Depth

Flat by default. Depth comes from tonal steps (rail → editor/canvas → ground → surfaces 1–3 on dark) and hairline
borders, not shadows. Nothing in the app is blurred. Things that genuinely float get exactly one cue.

### Shadow Vocabulary
- **Lift** (`--lift`: `2px 2px 0 var(--shadow-hard)`): a zero-blur, hard-offset "TUI drop-shadow"
  for a box that floats over live content and needs a depth cue (a tooltip, the autocomplete's info
  card). Menus and popover panels take no lift: their darker `--menu-bg` and one hairline set them
  apart. `--shadow-hard` is projected per theme and is more opaque on light themes, since
  an unblurred shadow otherwise disappears.
- **Lift start** (`--lift-start`: `-2px 2px 0 var(--shadow-hard)`): the mirror of `--lift` for a
  surface anchored to the right edge (the default tab rail's flyout), whose `--lift` cue would land
  off-window. Same colour, same zero blur; only the horizontal offset flips.
- **Glow** (`--glow-accent`, `--glow-text`): a theme decision, not a component one. Ink, Paper and
  Riso set a flat 1px accent rim and no text glow; only Cathode blooms.

### Named Rules
**The No-Blur Rule.** No `blur()` in a shadow and no `backdrop-filter`. Modals sit on a scrim
(`--overlay-bg`) and need no shadow; tooltips and info cards get `--lift`, and nothing else does.

**The Token-Not-Shadow Rule.** Components read `--lift`, `--lift-start` or `--glow-*`; they never write a shadow literal.

**The Z-Ladder Rule.** Stacking is a six-step ladder, never a raw `z-index` number: `--z-local` (1, inside a component), `--z-overlay` (20, pane overlays: chat panel, switcher, drop cues), `--z-shell` (100, shell chrome: tab rail, sidebar edge), `--z-modal` (1000, the modal scrim and panel, and the drag ghost), `--z-toast` (1050) and `--z-popover` (1100, popovers and menus). A component reads the step that names its layer; a new overlay picks a step rather than a number. The order has reasons, so do not reshuffle it. A popover tops the stack because a menu can open inside a modal and must sit over it. A toast sits above a modal, because a notification must be seen, but below a popover, so it never covers an open menu. A modal shares its band with the drag ghost.

## Shapes

Every corner is square (`--r-0`), whether chip, control, card, panel, modal or popover. The only
curve is a genuine circle (status dots, at 50%). Lines are one of three named rules: `--rule`
(structure), `--rule-soft` (list-row and band hairline; never a table or calendar grid line, which is typed) and `--rule-accent`. A dashed line is `DashRule`, a dashed box is a typed box (`AsciiCellEdges`, `DropCue` for a drop cue). A ground grid (drawing stage dots, the image checker) is `--grid-ink` at `--grid-pitch`, its faintness in the ink, never a second opacity. A 2px
accent left edge (`--accent-edge`) marks exactly two things: the frontmatter block and a
proposal card.

Icons are Phosphor Regular outlines: inline SVG on a 256 viewBox, filled with `currentColor`, drawn at a single size (`--icon`, 12px — the `appearance.iconSize` setting; no call site passes its own). At 12px that is a scale of about 0.047 and a stroke of about 0.75px, so the set reads softer than the character grid beside it; nothing in the app sets `shape-rendering: crispEdges`. Snapping the set to the character grid so it matches the typed chrome is an open `redesign` recommendation, not shipped behaviour.

### Named Rules
**The Square Corner Rule.** Radius is `0` or `50%`. The older `--r-chip` / `--r-control` /
`--r-card` / `--r-panel` steps (2–5px) are deprecated aliases awaiting removal; new code never
reads them.

**The Typed Grid Rule.** A cell grid (a table, a calendar) is typed with `+ - | =` through
`AsciiCellEdges`, never drawn with `border`. `=` marks a header underline or a summary line;
`-`, `|` and `=` are all `--border-soft`, the same ink as the hairlines they replaced; the doubled
glyph alone carries the weight. (`ink="firm"` maps to `--border`, a step firmer; callers do not
pass it.) Each boundary is typed by exactly one
cell, so neighbouring cells never overprint. Both axes carry ONE spaced-out dash, `+ - - - +`: every
dash is the `-` ink's length (a `|` is the font's stem cropped to it, an `=` held to it), and dashes
repeat at one pitch on both axes — the `--ascii-dash-pitch` token, `2` `ch` tiles, a dash then a
blank — so the gap between dashes, and from a `+` to its first dash, is the same across and down. Content is inset equally and tightly: about
`1ch` (`--ascii-tile-w`) in from a `|`, and a one-line row is one typed row
(`max(--ascii-row-h, --h-control)`) with its line box centred, so text sits the same short
distance from all four lines.

## Components

Terse and technical: borderless at rest, and state is shown by swapping the background or drawing
the accent. An outline appears only when it means something.

### Buttons
- **One family:** a clicked command is a `TextButton`, `IconButton`, `IconTextButton`,
  `SegmentedToggle` or `ChipToggle` — never a raw `<button>` and never `ui/Button` (their shared
  base) reached directly. `app/src/ui/oneButton.test.ts` enforces it, with a per-file allow-list.
- **Shape:** square (`--r-0`), fixed 24px height in every variant, so text and icon buttons line up.
- **Text button:** `[label]` — a lowercase `--fs-ui` label, untracked, with the brackets tight to
  the word and no space inside. No border, no fill, no horizontal padding: **the brackets are the
  edge.** The 24px height is an invisible hit area, so buttons still line up with rows. An icon
  goes inside the brackets: `[✓ label]`. One size only. A label never breaks across lines: in a
  row that runs out of room, a wrapping row moves the whole button to the next line and a toolbar
  shortens or drops it through its narrow-width ladder.
- **Close is `[x]`:** every control that closes or dismisses a header, tab, pane, toast, list row
  or attachment is a `CloseButton`, a text button reading the letter `x`. Never an `IconButton`
  with the `X` icon, which renders bracketless. A modal footer keeps worded `[cancel]` and
  `[done]` (both `normal`); a `[close]` footer button is a `CloseButton` in the modal's header
  instead.
- **Remove and delete are different controls:** taking an item out of a list row, or deleting a
  kanban column from its header, is a `RemoveRowButton` (`[x]`); deleting a real object from its
  own dialog (a flashcard) is a worded `[delete]` `TextButton` with `danger`. No bare trash
  `IconButton` exists.
- **States are colour and weight, nothing drawn:** `normal` `--fg`; `unselected` (a toggle member
  that is off) `--text-muted`; `selected` `--accent` + bold (or `accent`, if set); `primary`
  `--accent` + bold, at most one per view; `danger` `--danger`; disabled `--faint` with no hover. Disabled is `--faint` alone with **no** opacity: 0.45 over `--faint` measures 1.89:1 on `--bg`,
  under the 3:1 floor. `--state-disabled-op` is not applied to a control; its one reader is the sidebar toolbar's switcher dim (see the Don'ts).
- **Hover:** `unselected` lifts to `--fg`; states already at full ink underline the label
  (1px) instead of changing colour. `primary` is underlined (1px) at rest and thickens the
  underline to 2px on hover.
- **Spacing:** sibling bracket buttons sit `--sp-4` apart — about one monospace cell — so a focus
  ring never touches the next `[`. That is the distance **ink to ink**, one number for every kind
  and size: each bracket's outer side bearing (~0.175em) is pulled into the box edge, and no
  button carries a collar or a width floor that would add slack outside its brackets.
- **Toggles are brackets too:** a segmented control is a row of `[option]` buttons `--sp-4`
  apart; the on option is `selected` (accent + bold), the rest `unselected`. Icon-only tool
  groups (the drawing dock, the embedded-graph icon groups) are the same bracket idiom: the on
  option draws `[▣]`, the off ones are bare glyphs. By default an off glyph holds its brackets'
  space, so nothing moves as the selection does — right for a lone on/off toggle and for stacked
  rows that line up by column (the dock's colour/size pair). A **pick-one** row (`pickOne`: exactly
  one member is always on — the mini-graph mode switcher, the dock's tool row) reserves nothing:
  reserved space put two off icons ~10px apart ink to ink against ~6px beside the on bracket, and
  the eye reads `[▣]` as one unit, so the row looked lopsided. With one member always bracketed the
  row keeps its width anyway; every unit — `[▣]` or `▣` — sits one gap apart, and only the icons
  between the old and new selection slide. There is no separate butted look. A **row of
  independent toggles that sit side by side in one `IconBar`** (the mini graph's clusters and
  local lenses) takes `pickOne` too: reserved space reads just as lopsided there, so each toggle
  draws no bracket space while off and its neighbour slides by one bracket when it flips. A lone
  toggle among commands keeps the reservation.
- **`accent` recolours a selected toggle** (a category's own colour).
- **Hierarchy:** `selected` and `primary` paint alike (accent + bold); `primary` is the one
  confirming action in a footer or view, `selected` is a toggle member that is on. A command
  never wears `selected` as emphasis: `[⟳ sync now]` and `[+ add]` use `primary`. A `[cancel]`
  is `normal`.
- **Focus:** no outline or ring on any button or clickable card/chip, on any focus — mouse or
  keyboard. Decided 2026-09-27: keyboard users lose the cue; focus is not drawn anywhere in this
  system. Enforced everywhere as of 2026-10-06 (user ruling): no row, field or control draws a
  focus ring or outline, and none swaps in a replacement cue. Do not add one to a single component.
- **Icon button — brackets mean "on":** a separate register, no box. A **standalone** icon button
  (`normal`, `danger` included) is the bare icon glyph with `--sp-1` of side room, `--accent` on
  hover. Only a **`selected`** toggle member draws `[▣]` — `[`/`]` spans drawn by
  `IconBrackets` (the one owner of the icon-bracket recipe, also used by the tab rail's active
  mark), `aria-hidden` so they stay out of the accessible name, painted accent with the icon. An **`unselected`** member lays its brackets out invisibly, so it occupies the same
  width as when on — unless it is in a **pick-one** group (`pickOne`), where it draws no bracket
  space and every member takes the same side room, so unit gaps come out even (see Toggles). A
  standalone icon that sits in a row of toggles (the preview toolbar's zoom steps, `to markdown`,
  open, reveal) passes `bracketRoom`: it lays out the same invisible brackets an off toggle does
  and drops its side room, so a plain icon and an off toggle share one footprint and the row's
  gaps do not depend on which kind sits where. It never paints them. Text buttons (`[label]`) and icon-text buttons (`[▣ label]`) are a worded
  command and keep their brackets in every state; the bare-vs-bracketed rule is icon-only.
  Where brackets are drawn they are the edge, as on a text button: no collar and no width floor.
  **One bracket size:**
  the brackets draw at the icon size (`--icon`, the `appearance.iconSize` setting), standalone or
  in a toolbar, so `[`, glyph and `]` share one scale. 24px tall outside a
  bar (WCAG 2.5.8 is met by the spacing exception, siblings being `--sp-4` apart); inside a view
  bar the brackets draw at `--fs-ui`.
  - **Centred on the ink, ~1px of air.** The icon's centre and the bracket ink's centre agree
    within 0.5px at every size: each bracket's box is trimmed to baseline..cap height
    (`text-box: trim-both cap alphabetic`) and lifted 0.055em, because centring the line box let
    the renderer's whole-pixel rounding of the font's ascent drop the icon 1.6px low in toolbars.
    Each bracket is pulled 0.1em towards the icon, leaving about 1px between bracket and icon art;
    any width that saves becomes slack outside the brackets, never a smaller hit area.
  - **An `IconBar`'s buttons look the same wherever the bar sits.** The sidebar toolbar, the
    tab-rail actions and the mini-graph mode switcher (an `IconBar` inside a `ViewBar` slot) all
    draw 12px brackets and glyphs, 8px apart ink to ink, in one `ui/Band` (36px, 12px side
    padding). A plain icon button placed directly in a `ViewBar` keeps that bar's `--fs-ui` register.
  - **Brackets are drawn only when on:** they mean "on" app-wide — a selected icon button, the
    active tab, a checked `[x]`. Brackets on hover only flicker in and out under the pointer, and
    a boxed "ghost cell" breaks no-box, so neither is used.
  - **One glyph per toggle.** The brackets carry the state; the glyph never swaps to show it. A
    property row's visibility is one `Eye`, `[👁]` when visible and bare when hidden; the base
    source button is one `Code`, `[</>]` while the source panel is open.
  - **Active means on.** An armed tool (the highlighter, the map pin) and the trigger of an open
    menu or popover are `selected` while active and `unselected` otherwise. The toolbar's
    create-menu `+` draws `[+]` while its menu is open.
  - **A toggle's off state is `unselected`, never `normal`.**
  - **A label that drops becomes an icon button.** When an icon-text button's label collapses at
    a narrow width, it renders as an `IconButton`, bare unless on: `[⚡ cram]` becomes
    `⚡`, and `[⚡]` only while on, never `[⚡]` at rest.
  - **Commands are never a `SegmentedToggle`.** Independent commands (undo and redo) are bare
    `normal` icon buttons in an `IconBar`; a `SegmentedToggle` is a mutually-exclusive set.
  - **Toolbar commands can be toggles.** A configured toolbar command whose catalog entry has an
    `isOn` binding draws `selected` or `unselected` through `CommandButton`'s `on` prop; one
    without it is an action and stays `normal`.
  - **One "on" mark per tab row.** The active tab's rail brackets are the row's mark; a pinned
    tab's pin is a bare `normal` `IconButton`, never `selected`.
  - **`aria-pressed` comes from the variant.** `IconButton` and `SegmentedToggle look="icon"` set
    `aria-pressed` to `true` for `selected` and `false` for `unselected`; a `normal` button sets
    none. Callers do not pass it by hand.
  - **A disclosure is not a toggle.** Every expand/collapse chevron (outline, companion
    frontmatter, `Disclosure`) is the shared `DisclosureChevron`: one bare `ChevronRight` that
    rotates a quarter turn when open, `--text-muted` ink and `--fg` on hover, never bracketed.
    With `onToggle` it is a button carrying `aria-expanded`; without it, a decorative glyph
    inside a larger clickable header.
  - **Picker grids keep their own marks.** A selected cell in a symbol, colour or swatch grid
    keeps the grid's own selection mark and does not draw `[▣]`.
  - **One zoom cluster.** Zoom reads `‹ 100% ›` with the chevrons close around a muted
    percentage so the three read as one control, and an optional `[fit]`, as `preview/PdfZoom.tsx` draws it.

### Tooltip
- **One bubble names an icon-only control:** `TooltipHost`, mounted once per document, reads `data-tooltip="<text>"` from the element under the pointer or holding keyboard focus-visible. The text is the control's name as written: no case change, no tracking.
- **Recipe:** `--fs-ui` text in `--fg` on `--bg`, a `--rule` hairline, square, `--lift`, padding `--sp-1` block and `--sp-3` inline, one line. Centred `--sp-2` under the control, above it when there is no room below, clamped inside the window. A control whose next row is a section heading (the model dialog's `[+ save]` over `connectors`) sets `tooltipSide="right"` (`data-tooltip-side`): the bubble opens `--sp-2` to its right, centred on its row, and falls back to below when the window has no room there.
- **Timing:** `--dur-tooltip` after the pointer settles, then a `--dur` fade in and a `--dur-fast` fade out; moving straight onto another named control swaps the text with no new delay. Keyboard focus-visible shows it at once; mouse focus does not. It hides on leave, blur, Escape, press and scroll.
- **Inert:** fixed-positioned, `pointer-events: none`, `aria-hidden` (the control's `aria-label` already names it), so it never shifts layout, takes focus or intercepts a click. A disabled control shows it too.

### Chips
- **Chip toggle:** no box (no border, no fill) — `[label]` bracket text in the same register as
  the text button and `SegmentedToggle`'s bracket look. Unselected `--faint`, selected tints
  brackets + label to `--accent` or, with a `tone`, to that category's own hue.
- **Segmented toggle:** a row of `[option]` buttons `--sp-4` apart, same bracket idiom; the on
  option is `selected` (accent + bold). Icon-only tool groups (the drawing dock) render each
  option as an icon button — `[▣]` for the on option, bare for the rest — the same idiom rather
  than a separate look. It holds mutually-exclusive options only, never independent commands.
- **On/off toggle row** (`ToggleRow`, settings-form checkboxes): a full `--row-h` row rendering
  `[x]` checked / `[ ]` unchecked (`BracketToggle`) — no box fill, just the bracket glyph flipping.
  A `[x]`/`[ ]` pair in a toggle row is a checkbox (`BracketToggle`), never a close; close is the
  `CloseButton` `[x]` in a header, tab, pane or toast.

### Cards / Containers
- **Card:** `--surface-1` fill, `--rule` hairline, square, `12px 16px` padding, no shadow.
  A `proposal` card adds the 2px accent left edge.
- **Callout:** one typed box (`+ - |`, The Typed Grid Rule) with no fill, no side bar and no icon.
  Its type is a lowercase mono word set into the top edge, starting on the body's left edge, in
  that type's `--callout-<type>` hue; a note sets the copy glyph into the edge's right end. The
  title, in the prose face at 600, appears only when it says more than the type.

### Inputs / Fields
- **Underline fields, shared with the search field:** every text input, select trigger and prompt
  input in the app is the same idiom — transparent, no fill, no box outline. At rest the field is
  underlined `--rule-soft` full-width; on focus the underline firms from `--rule-soft` to the
  neutral `--rule` (never an accent line — an autofocused field, which a modal's first control
  always is, would otherwise read as a permanent coloured divider). Placeholder is always
  `--faint`, height `--h-control`. `Select` composes the identical trigger and reads `value ▾` on
  the same underline.
- **Message box (`MessageBox`):** the one boxed field, for writing a message to the ai: the chat's
  composer and an inbox page's reply. A `--border-soft` hairline outline on the page's own ground,
  `--accent` while you write, the send icon at the trailing edge on the last line. How to send is
  the icon's hover name, never a line of hint text under the box.
- **Search field (`SearchBar`):** the one variant that also carries a leading prompt glyph — a
  typed terminal prompt line, not a boxed input. A `/` glyph (`>` for the command palette) in
  `--accent` leads the input by one monospace cell and turns bold on focus (the glyph is the only
  thing that still moves on focus; the underline itself follows the shared neutral rule above).
  The field is set in the same type size as the results under it; its three densities
  (`compact`/`default`/`large`) change padding, never text size, and in the palette and switcher
  the prompt glyph sits centred on the rows' icon column and the query starts on their label
  column. Palette rows are menu cells: the menu gap at each side, the selected wash
  edge to edge, no inset around the list.
- **Settings-form field (`SettingsField`):** a row pairing a label column (`--text-muted`,
  `--fs-ui`, text only — no icon) with the control on the same row, keyed to one shared
  `--label-col` token so every field in a form starts its control at the same x, whether or not it
  sits inside a `SettingsGrid`. `span` drops the row for a stacked label-above-control column when
  a control is too wide to share it.
- **Section rule (`SettingsSection`):** reads `── name ─────────` — a two-cell leading rule, the
  lowercase name in `--faint`, then a `--rule-soft` hairline trailing to the edge.
- **Hint (`SettingsHint`):** sits under its control, in the same column as the control it
  describes, `--faint`, `--fs-micro`.
- **Required / optional badge:** plain text on the label line, inline after the label (wraps with
  it rather than pinning to the row's right edge), no box — `req` in `--accent`, `opt` in
  `--faint`.

### Overlays
- **Modal (`FormModal`):** the one dialog shell in the app — the old `PromptModal`/`CardsModal`
  variants are gone. A single `--rule` hairline frame on `--pop-bg-strong` (the editor
  ground laid over a solid `--bg` backing, so the panel is opaque), square, no shadow, over the `--overlay-bg` scrim. Composed from `ModalHeader` /
  `ModalBody` / `ModalFooter`, which between them draw one continuous frame rather than three
  stacked boxes.
- **`ModalHeader`** IS the frame's top edge: `┌─ title // subtitle ─────────[x]┐`, one hairline
  broken only by the title/subtitle text and the close control, joining the panel's side borders
  at the corners — no stub rule above it, no second line below it. Title `--fg`, `// subtitle`
  `--faint`, both lowercase `--ui-font-stack` at `--fs-ui`; `tone="danger"` paints the title
  `--danger`. Close is `[x]`, a `TextButton` holding the letter x — never an icon, never a boxed ✕. On open, focus lands on
  the modal's first body control, never on the close button, so mount never draws an accent box
  on `[x]`.
- **`ModalFooter`:** a full-width `--rule` divider meeting the panel's side borders (never a
  `--rail` fill band). Actions only — no keybind hints (`esc`, `↵`) anywhere in a modal; every
  modal is dismissed by its header `[x]` (`CloseButton`); a footer adds a worded `[cancel]` or `[done]`
  only when there is an edit to abandon or confirm, and never carries `[close]`. Leading edge: leading
  actions (delete, reset); trailing edge: the primary/secondary actions.
- **Lists in a modal (`RowList` + `ListRow`):** the daemon crons list is the model. Rows sit
  directly on the modal ground — never in an inset `--surface-2` panel (a box inside the frame) and
  with no rule between them; they are separated by their height, `--row-h` + `--sp-1` either side
  (22px). `--fs-ui` regular `--fg`, `--sp-3` between slots, no inline padding, so a row's first glyph
  sits on the modal's content edge with the section text above it. No fill at rest or on hover: a
  clickable row never paints a background. A colour is a `StatusDot`, never a filled swatch
  square; secondary facts (a type, a date span) are `--faint` text, never a boxed badge. A row's
  remove `[x]` shows only on hover or focus, and is `--faint` until hovered itself, then `--danger`.
  An inline "add" composer is the list's last row, in the same columns, never a separate card.
  `OptionRow` (mark, label, faint sublabel on the trailing edge) and `ToggleRow` are single
  controls that match these metrics without composing `ListRow`. An expanded row hangs its editor off
  a `--rule-soft` tree line from its chevron, not a filled box.
- **Delete on a log or history row (`RowActions`):** a list whose rows run long — the daemon log,
  chat history — never reserves a column for its `[x]`. The `[x]` floats over the row's trailing
  end only while the row is hovered or selected, in full `--fg` ink, on the row's ground (`--bg`,
  plus the selected tint) fading in over `--sp-6`, so the covered text dissolves under it; a row
  whose trailing meta is a time or a badge hides that meta while the `[x]` shows. The delete is
  immediate, with an undo toast.
- **Popover / menu** (context menu, dropdown list, autocomplete, date picker, and the panels a
  toolbar or picker opens): `--menu-bg` (on dark themes darker than the note under it, on light the
  canvas), one `--rule-soft` hairline, square, flat. A menu's rows are cells, one `--row-h` tall like a file-tree row,
  running edge to edge: the letters (trimmed to cap top and baseline) sit centred in the cell, a
  highlight fills the whole cell, and the box adds no inset, so a highlighted first or last row
  meets the hairline. `--popover-gap` is what that centring leaves above the capitals and below the
  baseline, and the letters' sides get the same, so every gap around the letters is one number. A divider between two rows has one `--popover-gap` above and below it, so baseline to dash and dash to capitals each equal the gap between two rows' letters; it is a table's dashes (the `-` ink in
  `--table-edge`, spaced evenly at about `--ascii-pitch`), with the first and last dash in line
  with the row content. A quick-action box beside a menu uses square cells of the same height. Selection is `--state-selected-bg` with accent text.

### Navigation
- **ViewBar:** every pane's toolbar (see Layout). **Tab rail / top strip / sidebar:** `--fs-ui`
  mono on `--rail`, rows at `--row-h`. The rail's **active tab** is marked by accent `[`/`]` around
  its icon plus accent text — the same "on" mark as a selected icon button — with no fill and no
  edge bar; the brackets sit outside the icon's box, so the active icon stays on the column's axis,
  and revealed names sit 0.6em off their icon on every row so they keep one column.
  A name runs to the row's end: a row keeps no room for a close `[x]` that is not showing, and is cut
  shorter only while the pointer is on it, or by a pin.
- **Keybindings** (`Kbd`) are typed, never drawn: one run of mono text per chord at `--fs-micro`, in
  `--text-muted` (`--faint` inside a menu/palette row or under a control, via `muted`), no box, border
  or background. Glyphs glue and word keys take a space (`⌘K`, `⌘ shift 3`); alternatives join with
  a faint `or`. Keys are the glyphs `⌘ ⌥ ↵ ↑ ↓` or lowercase words (`shift`, `ctrl`, `esc`, `tab`).

### ASCII primitives (signature)
`AsciiTree`, `AsciiMeter`, `AsciiChart`, `AsciiCellEdges`, `GlyphArt` and `Kbd` (in `app/src/ui/ascii/`) draw
structure as text on the cell grid (`--cell-h` = the row unit). The knowledge graph
(`app/src/graph/AsciiGraphRenderer.ts`) types its own: node weight *is* degree, `.` leaf, `o`
linked, `@` hub, coloured by cluster from the ramp, over a noise field at 45% opacity that clears
under every edge and label.

`GlyphArt` paints an animated glyph scene on the graph's own cell grid (`--cell-w` x `--cell-h`, the UI mono face, the graph's colour vars) from a pure `GlyphScene` — the scene says which character, colour name and alpha each cell holds at time t.

`AsciiCellEdges` types one cell's edges (`+` at every corner where two drawn edges meet, `-`
or `=` along top and bottom, `|` down left and right) as ONE absolutely positioned,
non-clipping overlay element in the UI mono face — still the face's own glyphs, rasterised once
into mask tiles (`asciiGlyphTiles.ts`) rather than a line of text per edge; the host cell is `position: relative` and each
boundary is owned by exactly one cell: a cell types `top` + `left`, the last column adds `right`,
the last row adds `bottom`, a header types `bottom` as `=` and the first body row omits `top`.

## Do's and Don'ts

### Do:
- **Do** compose `app/src/ui/` primitives (`Text`, `Heading`, `Label`, `Button`, `Field` …) instead
  of writing a bare `<p>`, `<span>`, `<h*>`, `<button>` or `<input>` with a class. If none fits,
  the primitive is missing: add it.
- **Do** read every colour, font, radius, shadow and duration through a token (`var(--…)`).
- **Do** size rows to `--row-h`, controls to `--h-control` and bands to `--h-band`.
- **Do** type structure (`|--`, `[####....]`, `- | / \ +`) rather than drawing it.
- **Do** give every component a colocated `.module.css` imported only by that component, and a sibling story.
- **Do** use the `//` separator in chrome, not `·`.
- **Do** aim for a technical print: one ink on paper or one phosphor colour on black, hairlines,
  mono, the look of a network map, a blueprint or a xeroxed datasheet.
- **Do** build a menu, dropdown, autocomplete or popover list as a grid of equal cells: every row is
  one `--row-h`, the highlight fills the whole cell edge to edge, the box adds no inset, and a
  divider lies on the cell line. The space around the letters is one number on all four sides,
  measured from cap top and baseline: `--popover-gap`. Measure it from rendered pixels.
- **Do** let every row of a list be deleted from the row: an `[x]` shows on hover and on the
  keyboard-selected row (`ui/RowActions`), floating over the row's end in full `--fg` ink without
  reserving a column. Delete is immediate, with an undo toast. A right-click or header menu can add
  actions and is never the only way to delete.
- **Do** search the stylesheets for a declaration before treating it as a one-off to tidy away: two
  call sites make it an idiom.
- **Do** move with `--dur-fast` (80ms) / `--dur` (120ms) on `--ease` — the one exception is `--ease-spring` at `--dur-pop` (260ms), an overshooting entrance reserved for a control that springs out under the pointer (the panel edge chevron, `shell/EdgeHandle`), never an exit; a sent skill's wave (`ChatSkillWave`) crosses the chat page once on `--dur-emanate` (450ms); the only loops are the 1.1s
  caret blink, the 8s wordmark sheen, and the first-run intro's glyph-hero ambient loops (intro only, 12fps, paused when hidden or inactive, off under reduced motion).
- **Do** let a floating surface open and close through its primitive. `Popover`, `Modal` (and the palette on it), `AnchoredPopover` and `TooltipHost` fade in on `--dur` and out on `--dur-fast`, both on `--ease`, and CodeMirror's completion list and hover cards fade in the same way. A fade only, never a scale or slide: menus, anchored panels and dialogs measure their own box in the frame they open. The fade out plays on an inert copy in a shadow root (`ui/leaveGhost.ts`) after the real element has left, so focus, Escape, outside clicks and DOM queries behave as without motion. A wrapper that animates itself in script sets `data-motion-surface="own"` so the Popover inside it does not fade twice (`quickAsk/QuickAsk.tsx`). Reduced motion or `--motion-scale: 0` turns it all off.

### Don't:
- **Don't** write a hex, `rgb()` or named colour in a component stylesheet.
- **Don't** round a corner, blur anything, or add a soft shadow.
- **Don't** add a glow, a gradient or anything glossy to a surface.
- **Don't** show a state with opacity. Hover, selected, done, muted and unavailable are ink (`--fg`, `--text-muted`, `--faint`) plus whatever non-colour cue is already there (strikethrough, weight, an underline). There is exactly one named exception: `--state-disabled-op` dims the sidebar toolbar while the switcher is active (`app/src/shell/AppFrame.module.css`), a whole non-interactive region rather than a control's text, which is not the case the 3:1 floor measured.
- **Don't** use a ramp hue decoratively, or a semantic hue to mean a category.
- **Don't** use `--faint` for content a user must read.
- **Don't** put more than one accent or one `primary` button in a view.
- **Don't** use emoji in chrome, or add photography, illustration or hand-drawn SVG. The daemon's crystal (`DaemonCrystal`) is the one drawn mark: terraces of 1px lines, and no eyes, mouth or other human feature.
- **Don't** retype the Monaspace stack; read `--ui-font-stack` (or `--prose-font`).
- **Don't** set anything smaller than 10.5px, or track body text. The one exception is `--fs-nano`
  for a calendar chip's location; do not reach for it anywhere else (see **Nano**).
- **Don't** import another component's stylesheet. A second importer means a component nobody
  extracted: extract it, and never copy the stylesheet.
