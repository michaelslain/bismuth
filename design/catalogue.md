# Component catalogue

Every component in `app/src/ui`, with the first line of its own comment. Written by the design-system
gate's `--catalogue`, never by hand: to change a line, change that component's comment. A design is
composed from these; a part it needs and cannot find here is added to the folder, with a story, first.

## app/src/ui

- `AnchoredPopover`: The anchor + dismiss layer Select and DateFieldEditor each hand-rolled: a portaled,
- `Badge`: 'sm' = --fs-micro, 'md' = --fs-ui. Omit on an 'inline' badge to inherit the ambient size.
- `Band`: Which edge carries the --rule-soft hairline, or `none` for no hairline. Default 'bottom'.
- `BarLabel`: The bar's collapse ladder lives ONCE, in global.css's `ui/ui.css` section, and a view opts into it by TAGGING rather
- `BarOverflow`: The view bar's ≡ trigger and its panel. ViewBar mounts it as the trail's last control only when
- `BarSettings`: A view bar's settings button and its panel: the home for the settings a person sets once and
- `BarTwin`: The worded `IconTextButton` (`⚡ cram`) shows while there is room; below its tier the bare
- `BlockCopyButton`: The copy glyph a block of a note wears: a fenced code block (inside CodeHeader) and a quote
- `BlockFrame`: Named above the content, inside the frame when there is one.
- `BracketToggle`: The marks a box shows beyond `[ ]` / `[x]`: `[/]` under way, `[-]` cancelled (a task's), `[!]`
- `Button`: Also rendered as `data-state` on the root element (defaulting to `'normal'`) — the runtime
- `Callout`: The app's own set-apart block: a hint a page shows in its own words (Kanban without a group). The
- `Card`: The flat bordered surface primitive — formerly the bare `.asc-card`/`.asc-card--proposal`
- `Caret`: The brand's blinking cursor mark — a decorative `_`, deliberately NOT the text-entry cursor's
- `ChipToggle`: Tints the SELECTED state's block + label to a category color instead of the default
- `CloseButton`: Accessible name and tooltip, e.g. `close tab`. The visible text is always the letter `x`.
- `CodeBlock`: Token colours for a `language` block: the editor's code palette (editor/codeHighlight.ts), keys
- `CodeHeader`: The one header a fenced code block wears, wherever it is read: the dim ```lang fence text on the
- `Collapsible`: A height-animating disclosure wrapper — the ANIMATION, with no summary line, no chevron and no
- `ColorChip`: A colour swatch chip with an attached palette popover. Any caller that shows a stored colour
- `ContextMenu`: A cursor-positioned action menu. It owns only what's specific to a context menu:
- `CustomThemePanel`: A representative panel for judging a custom theme: a title row, text tiers, surfaces, accent +
- `DashRule`: The app's one lone dashed line: the typed grid's dash (the `-` glyph's ink length), repeated at
- `DiffView`: One file's diff as a mono console: hunks parted by a `...` line, each line a number, a `-`/`+`
- `Disclosure`: A summary line that opens and closes a body: a button, a chevron, `aria-expanded`, and the
- `DisclosureChevron`: The one disclosure chevron: a bare `ChevronRight` that turns a quarter turn when open. A
- `DropCue`: The "this surface will take the drop" affordance: an inset typed `+ - - +` accent box plus a faint wash,
- `EditableLabel`: Inline-editable name. Renders an auto-selected input (ui/InlineTextInput); Enter commits via
- `EmptyState`: Optional icon rendered above the title. Ignored when `compact`.
- `EmptyValue`: The placeholder shown where a field has no value — an em dash, faint.
- `ErrorText`: Merged onto the root, so a caller can place one instance (margin, alignment) without
- `Field`: Extra class merged onto the label, for a site that needs the caption itself restyled (e.g.
- `FilePicker`: MIME type / extension filter passed straight to the native dialog, e.g. `"image/*"`.
- `FoldArrow`: The fold triangle: a small filled triangle that points down while its block is open and right
- `FoldButton`: A fold control outside a note: the app's fold triangle (ui/FoldArrow) in a button that hangs in
- `FormControl`: The shared form-control chrome — transparent, an underline rule that firms from `--rule-soft`
- `FormModal`: Panel width in px. 548 by default; the recurrence dialog uses 420, the query builder 600.
- `GroupHeader`: Shown exactly as written — no case transform anywhere.
- `Heading`: h1..h6 — picks both the rendered tag and the size/weight step off the app's one
- `IconBar`: The unified icon-toolbar primitive (toolbar-iconbar plan). The icon toolbars that share one
- `IconButton`: Selection state — see buttonClass.ts. "normal" = standalone, full opacity.
- `IconTextButton`: Selection state — see buttonClass.ts. "normal" = standalone button.
- `ImageViewer`: What the frame calls the image: its file name, or its description.
- `InlineCode`: A short run of inline code inside prose — a property path, a setting key, a snippet quoted in
- `InlineTextInput`: The inline-rename input: swapped in where a label sits, auto-focused with its text selected,
- `Label`: 'ui' (default) leaves the ambient --ui-font-stack; 'prose' switches ONLY the family to
- `ListRow`: One row of a RowList: an optional leading control (a swatch, a mark), the main content, and an
- `LoadingDots`: Three muted dots that light one after another: the quiet "still loading" mark for a block whose
- `MarkdownField`: Theme: transparent, gutterless, prose-flow — so the field reads as rendered-yet-editable
- `MessageBox`: The outlined box you write a message in: the field, and its send control at the trailing edge on
- `MilkdownField`: A standalone TRUE-WYSIWYG rich-text field bound to a plain markdown string (bold renders
- `Modal`: Class for the inner panel (e.g. "event-modal", "recurrence-dialog").
- `ModalBody`: A tighter cap than the panel's own, e.g. the query builder's `min(72vh, 720px)`.
- `ModalFooter`: The action strip every modal repeats: optional leading (left-aligned) actions, a spacer, and the trailing (right-aligned) actions. Extracted
- `ModalHeader`: The header row every modal in the app repeats: a title, an optional `// subtitle`, and a close
- `MonthCalendar`: A month of days to pick one from: `‹ august 2026 ›`, the weekday heads, and the whole-week grid.
- `NoteLink`: Vault path of the note to open, e.g. `journal/2026-08-04.md`.
- `NoteProse`: Markdown shown exactly as a note shows it, read-only: a CodeMirror view running the note editor's
- `OptionRow`: A single-choice row: an icon mark, a label, and a faint sublabel on the row's trailing edge — the
- `PaletteRow`: THE selectable result row: icon, label (with optional fuzzy-match highlighting), optional detail
- `Paper`: The paper under the page, mounted once by a shell: blueprint's 16px grid, a board's grain, or nothing.
- `PathField`: A path input with a "browse" button beside it: type a path, or pick one from the native file
- `PickRow`: The `▸`-marker pick row: ONE choice out of a list, the current one marked. Built three times
- `PlainButton`: An unstyled `<button>` — always `type="button"`, with a reset that removes every native
- `Popover`: What the box is FOR. Both tones are the same box (opaque `--menu-bg`, one soft hairline);
- `PromptInput`: The prompt line: a `>` in the accent, then a one-line field in the prose face, on one baseline,
- `Readout`: THE `a // b // c` line: a handful of facts joined by the house separator, one line, ellipsis on
- `RemoveRowButton`: Accessible name and tooltip, e.g. `remove tag`.
- `RowActions`: Controls that float over a row's trailing end while the row is hovered, selected or holds focus
- `RowList`: THE list container for rows inside a modal or panel: the category list, the recurrence scopes,
- `SearchBar`: Density: `compact` (panels, popovers, find bars), `default`, `large` (palette + switcher).
- `SectionLabel`: 'div' (default) heads a block of rows; 'span' sits inline in front of a control on one row.
- `SegmentedToggle`: Text (or any node) drawn in the option. Give `label` or `icon`, not both.
- `Select`: `detail` renders as the muted right-side text on the option's row (MenuRow detail) — e.g. the
- `SettingsField`: Right-aligned badge on the label line, rendered as plain text (no box). It has its own
- `SettingsGrid`: A vertical stack of SettingsField rows, each its own label-column grid keyed to `--label-col`
- `SettingsHint`: Micro faint helper text under a settings field. Usable standalone (was `.set-hint`).
- `SettingsSection`: The `── name ─────` section rule separating groups of fields (was `.set-sect`).
- `Sheen`: CSS letter-spacing for this run (it lands after each glyph). Omit to inherit the host's.
- `Stars`: Five-star rating, typed: a run of `*` glyphs, filled --gold up to `value`,
- `StatusDot`: Colored-dot + word status (no pill): the canonical status renderer. Its palette is
- `StepSlider`: null = no stop matches; the trailing `custom` slot lights up.
- `SuggestInput`: The listbox's own spatial key (the same one createMenuNav moves on), named so the first-press
- `Swatch`: A colour square button — the picker option and the current-colour chip CategoryPanel used to
- `TabScope`: A form's Tab boundary: Tab / Shift+Tab move through the fields and buttons inside it in DOM
- `Tag`: The tag name, with or without its leading `#` — it is always shown with exactly one.
- `TagsField`: The field a list property (tags, or a declared `multiselect`) is edited in — typed like a
- `TaskMark`: The task's box char: ` ` to do, `/` (or `\`) in progress, `x` (or `X`) done, `-` cancelled.
- `Tex`: The math source, WITHOUT delimiters (no `$…$`/`$$…$$` — this is not markdown).
- `Text`: Which typeface family a Text renders in — see DESIGN.md's register rule: prose is what a
- `TextButton`: Selection state — see buttonClass.ts. "normal" = standalone button.
- `TextInput`: Drop the `.ui-input` chrome entirely — not just the border. This strips the underline and
- `TimeField`: A time of day as typed text, in place of the engine's clock control: "2:30 pm" (or "14:30"
- `ToastHost`: The JSX host: renders the live toast stack. Pure state + actions (pushToast/updateToast/
- `ToggleRow`: Faint label: the thing this row names is currently off.
- `TooltipHost`: THE hover-name bubble. Mounted ONCE per document (App.tsx; the Storybook decorator). It reads
- `ValueChip`: CSS colour for the block and label. Default `--accent`.
- `ViewBar`: The canonical view header used across content views (graph, bases, calendar,
- `Wordmark`: 'body' = --fs-body (top strip), 'hero' = --fs-hero. Default 'body'.
- `ZoomSteps`: The one zoom-step shape `‹ 100% ›`: two chevrons close around a muted percentage, read as one

## app/src/ui/ascii

- `AsciiCellEdges`: Typed `+ - | =` cell edges. Glyphs overhang the host half a tile per side: pad a scroll box by that.
- `AsciiChart`: A row of typed bars — the system's only chart: `label  ######      118`.
- `AsciiMeter`: [########..] — the system's only progress indicator, and its only bar chart.
- `AsciiTree`: The vault file tree, drawn with typed connectors. Ported from
- `GlyphArt`: Animated glyph art on the graph's own cell grid. The scene (pure: time -> characters) lives in
- `Kbd`: Keybinding display: the command palette, the switcher, menu rows and the flashcard grades all
- `TreeBranch`: The typed connector (`|--`, `` `-- ``, a bare `|`) that leads a row of a list drawn as a tree, for a

## app/src/ui/gallery

- `DesignSystem`: Story kit: the whole design system in one theme. Tokens come from the registry and components from
- `FontSpecimen`: The prose face this app actually ships, loaded via @fontsource-variable/lora (index.tsx) and
- `GalleryHost`: Renders whichever gallery `openGallery()` has queued. Mount ONCE near the app root, like ToastHost.
- `SymbolGallery`: A searchable grid of symbols (icons, emoji, …) in a modal overlay. The grid,
- `ThemeMark`: Story kit: the iridescent bismuth on one theme's own background, at each size the app shows it.
- `ThemeMarks`: Story kit: every theme's iridescent bismuth side by side, each in a frame wearing that theme.

## app/src/ui/popover

- `MenuRow`: One popover row: [icon] label [hint] [detail]. Pure presentation — no positioning,
- `PopoverList`: The popover SURFACE: ui/Popover (tone "menu" — opaque --bg, hairline, hard lift, 4px inset)
- `QuickActionRail`: A small icon strip hung off a context menu's LEFT edge, for actions that must stay visible

## app/src/ui/table

- `MarkdownTable`: One markdown table inside rendered markdown HTML: a chat message, a base card face, a markdown
