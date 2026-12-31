# Themes and fonts

Bismuth paints the whole app, the graph and the terminal from one colour theme, and each theme brings its own fonts, lines and paper.
You pick the theme with `appearance.theme` in `.settings`, and may set your own fonts over it with `appearance.uiFont` and `appearance.proseFont`.
To change a single colour or size instead, see [design tokens](tokens.md); to build a whole theme, see the [custom themes guide](../guides/custom-themes.md).

```yaml
appearance:
  theme: paper
  uiFont: Monaspace Neon
  proseFont: Lora
```

The app repaints as soon as you save; no reload.

## Pick a theme

| `theme` value | Name | Light or dark | Character |
|---|---|---|---|
| `ink` | Ink (default) | dark | Warm paper ink on charcoal. |
| `paper` | Paper | light | Dark ink on warm paper. |
| `cathode` | Cathode | dark | A phosphor terminal, and the only theme that glows. |
| `riso` | Riso | light | Cream paper and indigo ink, print-flat. |
| `blueprint` | Blueprint | dark | Cream ink on navy drafting paper with a square grid. |
| `chalkboard` | Chalkboard | dark | Chalk on a green board, handwritten. |

Set it by editing `.settings`, or from the shell:

```bash
bismuth settings set appearance.theme cathode --vault ~/vault
```

A theme name that is not one of these, and not a valid custom theme of this vault, reads as `ink` without an error.
A theme changes every colour in the app: surfaces, borders, text, the accent, the graph's nodes and edges, category colours for statuses and calendar events, the terminal's colours, and the native scrollbar and form-control appearance.
It also sets the fonts, how table and card lines are drawn (dashed, or joined strokes in `blueprint` and `chalkboard`) and the paper under the page: a grid in `blueprint`, a grain in `chalkboard`, none in the others.
`blueprint` and `chalkboard` are drawn on 8px cells, so their rows, bars and note lines differ in height from the other four.
It does not change the graph's 2D/3D mode or any layout setting.

Exports and drawing paper in `dark` or `light` form use fixed themes; a note exported from the app looks like the theme the note shows in ([export](../export/overview.md)).

## Give one file its own theme

A file can show in a theme of its own while the files beside it, and the rest of the app, keep the app's.
Right-click it in the sidebar, or right-click its tab, open **Theme** and pick a built-in theme or one of the vault's custom themes. **Theme for this file…** in the command palette asks the same for the focused pane.
**Same as the app** takes it off again.

- Every kind of file can have one: notes, bases, sheets, drawings, books and previewed files. Folders, and pages with no file behind them (the graph, a terminal, a chat), cannot.
- The file wears it in every pane that shows it, toolbar included, and on the export page, so a note exported in `dark` is drawn in it. Menus and dialogs wear the app's theme.
- Fonts you picked with `appearance.uiFont` or `appearance.proseFont`, and tokens in `appearance.tokens`, apply over a file's theme as they do over the app's.
- A note or base keeps the choice in its `theme` property, beside `icon`, so it goes wherever the file goes. An image, PDF or epub keeps it in its companion note. You can type it yourself: `theme: chalkboard`.
- A sheet, a drawing and a code file have no properties, so theirs is in `.settings`, under [`fileThemes`](reference.md#filethemes). It follows the file when you rename, move, delete or restore it in the app or with `bismuth`. One renamed outside Bismuth shows in the app's theme until you pick again.
- A name that is no theme of this vault, such as a custom theme whose file is broken, shows the app's theme. **Same as the app** leaves such a word in the note as it is.

From the shell:

```bash
bismuth theme use chalkboard --file "Classes/Algebra.md" --vault ~/vault
bismuth theme use --file "Classes/Algebra.md" --clear --vault ~/vault
```

## Pick fonts

Each theme brings these fonts. Interface text and code are one monospace font.

| Theme | Interface and code | Note text | Headings | Equations |
|---|---|---|---|---|
| `ink` | Chivo Mono | Libron | the note font | KaTeX |
| `paper` | Anonymous Pro | Brygada 1918 | the note font | KaTeX |
| `cathode` | IBM Plex Mono | IBM Plex Mono | the note font | KaTeX |
| `riso` | Azeret Mono | Besley | the note font | KaTeX |
| `blueprint` | Monaspace Krypton | Monaspace Krypton | Share Tech Mono | Monaspace Krypton |
| `chalkboard` | Monaspace Radon | Shantell Sans | the note font | Shantell Sans |

Two keys set your own over them. Every family is bundled with the app, so nothing needs installing.

| Key | Used for | Values | Default |
|---|---|---|---|
| `appearance.uiFont` | All chrome (rail, tabs, buttons, menus, calendar chips) and the monospace parts of a note: code, inline code, frontmatter, in-note tags, and config buffers such as `.settings` | `theme`, `Chivo Mono`, `Anonymous Pro`, `IBM Plex Mono`, `Azeret Mono`, `Monaspace Xenon`, `Monaspace Neon`, `Monaspace Argon`, `Monaspace Krypton`, `Monaspace Radon` | `theme` |
| `appearance.proseFont` | Your writing: note body, headings and tables, chat messages and the chat composer | `theme`, `Libron`, `Brygada 1918`, `Besley`, `Shantell Sans`, `IBM Plex Serif`, `Lora`, or any mono family | `theme` |

`theme` means the selected theme's own font, so it changes when the theme does. A family you name stays in every theme.
A `proseFont` of your own also sets the headings and the equations (in KaTeX's letters).
Set `proseFont` to a mono family for an all-monospace editor. A name not in the list reads as the default, with no error.

Related size keys, all in the [settings reference](reference.md#appearance):

- `appearance.textSize` sets every text size together, in percent (default 100). Rows grow with the text in them.
- `appearance.editorFontSize` sets prose size (default 13.5 px). It follows `textSize` while the file has no line for it.
- `appearance.uiFontSize` sets chrome text size (default 11.5 px). It follows `textSize` the same way.
- `appearance.monoScale` scales the monospace text inside prose (default 1).
- `editor.lineHeight` sets prose line height as a multiple of the row unit (default 1.25).

A theme on 8px cells brings its own sizes for the lines you have not set.
A serif and a monospace face at the same pixel size do not look the same size. Bismuth corrects for this with a factor per prose face, so changing `proseFont` does not shrink or grow your notes.

## See the desktop through the window

Transparent mode makes the window see-through: the desktop shows behind every pane, bar and panel, blurred and tinted with the theme's page colour. It works in the desktop app on macOS, Windows and Linux, with every theme, and is off by default.

```yaml
appearance:
  transparentMode: true
  transparency: 15
  transparencyBlur: 20
```

Turn it on there, or run **Toggle transparent mode** from the command palette. `transparency` is the share of the desktop let through, in percent, and `transparencyBlur` how blurred it is, in px.

To change them while you watch the window, open `.settings`, press Cmd+F (Ctrl+F on Windows and Linux), type `transparent` and use the arrows around each number.

- Text, cards, pictures and PDF pages stay solid. Menus and dialogs let only a little through, and are solid on a macOS too old to blur what lies under them.
- Words that would be hard to read over a bright desktop (under a dark theme) or a dark one (under a light theme) are drawn a little lighter or darker. Above 15 percent the brightest desktops start to cost contrast.
- A terminal whose letters would not read on the page keeps its panel: a light theme's, which is dark.
- An export takes the theme's own colours, the same with the mode on or off.
- A full-screen window is solid: there is no desktop behind it.
- In a browser the setting does nothing, and the command says so.

What is blurred depends on the system:

| system | blur |
|---|---|
| macOS | as strong as `transparencyBlur` says |
| Windows | one strength of its own at any `transparencyBlur` above `0`; a solid colour while **Transparency effects** is off in the Windows settings. Windows 11 22H2 or later; before it the desktop shows sharp |
| Linux | your desktop's compositor decides, and `transparencyBlur` does nothing. Without a compositor the window stays solid |

When you turn the mode on and the window cannot go clear or gets no blur from Bismuth, a message says so.

## Pick the logo mark

`appearance.icon` chooses the app's logo mark, independently of the theme. It shows as the browser tab's icon at once, and as the macOS dock icon from the next time the app opens. The installed app's own icon, which Finder and Windows show, is always `crystal-lit`.

The marks are `crystal-lit` (default, the crystal with violet outside and gold in the middle), `crystal` (the same crystal with gold outside), `node-b`, `square-funnel`, `nested-diamonds`, `pinwheel`, `node-crystal`, `lattice`, `diamond-bloom`, `node-diamond`, `octagon-bloom`, `spin-cross`, `tri-bloom`, `radial-graph` or `node-rings`.

## Custom themes

A vault can define its own themes. A custom theme is a partial override of a built-in, so you write only what you change. [The custom themes guide](../guides/custom-themes.md) walks through making one, and [design tokens](tokens.md) lists every token a theme may set.

- File. `<vault>/.themes/<name>.yaml`, one per theme, with optional `label`, optional `extends` (a built-in, default `ink`) and a `tokens:` map. An empty file is valid and is stock `ink`.
- Name. It matches `^[a-z0-9][a-z0-9-]{0,39}$` and cannot be a built-in name.
- Select it. Set `appearance.theme: <name>`, or run `bismuth theme use <name>`. The schema and the editor's lint accept the name only while the theme is valid.
- Inherited. A custom theme takes its `extends` theme's colours, fonts, lines, paper and sizes.
- Precedence. From lowest to highest: the built-in default, the theme's `extends`, the theme's `tokens:`, then `appearance.tokens` in `.settings`. [Precedence](tokens.md#precedence) has the exceptions.
- A broken theme shows `ink`. A file that fails validation, or a name with no file, paints `ink`, like any unknown name. `bismuth theme validate` lists the problems. Low contrast and sizes that cut text are only warnings.
- Refused files. A theme file or `.themes/` directory that is a symlink is refused, as is a file over 64 KB. A refused file reads `cannot read file: symlink refused` or `cannot read file: not a regular file`.

`.themes/` and its top-level `*.yaml` files appear in the sidebar tree, like `.settings`.

## How it works

`core/src/theme/palette.ts` holds the `Palette` type: the colours a theme is written in (page, panel, raised, line, text, muted, faint, accent, red, gold, green, blue, violet, pink). `colorsFromPalette` mixes every other colour of a `ColorTokens` from them, so there is one green (`teal` holds it too). A new colour is a mix first, and a palette entry only when no mix does.
`core/src/theme/tokens.ts` owns the built-in themes: `PALETTES`, `THEMES`, `THEME_NAMES` (the first, `ink`, is `DEFAULT_THEME`) and `THEME_LABELS`. It is in `core` so that Google Calendar colour mapping, drawing paper and the settings schema can import it; `app/src/themes.ts` re-exports it for the app.
`core/src/theme/looks.ts` holds what a theme gives besides colour: `THEME_LOOKS` maps each name to its fonts, `lines` (`dashed` or `joined`), `paper` (`none`, `grid` or `grain`) and, for a theme on another cell, `sizes`. `lookOf(name)` in `app/src/themes.ts` gives a custom theme the look of the theme it extends.

Resolution is pure and DOM-free:

- `resolveTheme(name, custom?)` returns the named theme's `ColorTokens`. A built-in name always beats a custom theme of the same name; an unknown name returns `ink`.
- `resolveAppearance(appearance, custom?)` resolves the theme, then writes the colour tokens from `appearance.tokens` over it. Tokens that are not colours go straight to `:root`.
- `fontsOf(appearance, look)` returns the families on screen: the person's pick, else the theme's.
- `semanticTokens` returns the theme's own danger, success and warning, or a light or dark fallback chosen by `isLight`.
- `shadowTokens` returns one flat shadow colour, `--shadow-hard`. The depth cue itself is `--lift`, a zero-blur hard offset defined once in `global.css`.

`settingsToCssVars` in `app/src/settingsCssVars.ts` turns the resolved theme, its look and the settings into one `{ '--var': value }` map, and `setCssVars` sets it on `document.documentElement` in one pass, together with `color-scheme`.
An inline script in `index.html` applies the same map from the cached settings before the app mounts, so the right theme shows on the first frame.
The paper is drawn by `app/src/ui/Paper.tsx`, and typed lines by `app/src/ui/ascii/`.

Transparent mode is three parts. `app/src/app/useTransparentWindow.ts` follows the settings and asks the shell, and `app/src-tauri/src/see_through.rs` clears the native window and blurs the desktop behind it. It answers what the window became, and `app/src/app/seeThroughLimits.ts` puts what the system left out into words.
Once the shell says the window is clear, `useSettingsCssVars` lays `seeThroughVars` (`core/src/theme/seeThrough.ts`) over the theme's map: `--window-veil` for the page's one tint, `--clear-*` for grounds, menus and headers, and the inks that need lifting.
A page-level surface paints `background: var(--clear-ground, var(--paper-layer) var(--bg))`, so it is solid while the variable is unset; `app/src/seeThrough.test.ts` finds one that forgot, and lists the surfaces that are solid on purpose. An export reads its colours through `readSolid` (`app/src/settingsCssVars.ts`), which puts the theme's own back while it reads.

A file's own theme is a scope: `app/src/themeScope.ts` sets the whole variable map on the pane's root element, marks it `data-file-theme`, and gives it its own paper and typed-line tiles. `global.css` declares its derived tokens on `:root, [data-file-theme]`, so they resolve again inside.
In a see-through window the scope has a veil and inks of its own theme (`app/src/app/clearVars.ts`), and an export reads its probe, which stays solid.
`app/src/fileTheme.ts` reads the file's theme, which `GET /tree` carries on its entry as it does the icon, or `fileThemes`, and `PaneLeaf` wears the result. Code that reads a colour or the theme's name asks at the element it draws in (`themeAt`, `appearanceAt`, `getComputedStyle(el)`), and what is drawn outside the pane copies the scope with `copyTheme`.
`core/src/fileThemes.ts` says which files have the property and what a move does to the map, and `core/src/gcal/moveSynced.ts` applies it to every move, delete and restore.

Custom themes: parsing and validation are pure, in `core/src/theme/customTheme.ts` and `themeChecks.ts`; file reads are in `core/src/theme/themeFiles.ts`.
`GET /themes` returns a `ThemesFeed` of valid themes with their resolved colours, plus the invalid ones with diagnostics ([HTTP reference](../api/http-reference.md#get-themes)).
`app/src/customThemes.ts` holds a signal fed by that route and refetched when an SSE path matches a theme file, so every caller of `resolveTheme` repaints with no reload.

### Fonts

`FONT_STACKS`, `PROSE_SCALES` and `CODE_SCALES` in `app/src/settings.ts` turn a family name into a CSS stack, an optical scale for prose (`--prose-scale`) and a size for mono inside prose (`--code-scale`).
A face with no entry takes `DEFAULT_PROSE_SCALE` and `DEFAULT_CODE_SCALE`. `--prose-font-size` is `calc(var(--editor-font-size) * var(--prose-scale))`.
`--fs-ui-prose` is the prose face at the chrome step, for your own words set inside chrome (a calendar event title, a card title).
`--code-font-size` is the prose size times `--code-scale` times `--mono-scale`, the one size for monospace inside prose.
A stack leads with the family name the font files declare: Lora's is `Lora Variable`.
The faces themes name are vendored in `app/src/assets/fonts/` and declared by `@font-face` in `global.css`; `app/src/fonts.ts` imports the rest from `@fontsource` packages ([third-party notices](../overview/third-party-notices.md#theme-fonts)).
`core/src/theme/fontMetrics.ts` holds each face's letter height, which `themeChecks.ts` sizes rows against.

### Add a built-in theme

1. Add the name to `THEME_NAMES` and a display name to `THEME_LABELS` in `core/src/theme/tokens.ts`. The settings schema imports `THEME_NAMES`, so the enum follows.
2. Add its palette to `PALETTES`, and `isLight`, `rainbow` or `glow` to `THEME_OPTIONS` if it needs them.
3. Add its entry to `THEME_LOOKS` in `core/src/theme/looks.ts`.
4. Check it: `bun bench/themeLayout.ts` draws every theme ([visual checks](../contributing/visual-checks.md)).

### Add a font

Add the family to `MONO_FONTS` (extends both `uiFont` and `proseFont`), `PROSE_FONTS` (prose only) or `HEADING_FONTS` in `core/src/theme/fontFamilies.ts`, add its stack to `FONT_STACKS` in `app/src/settings.ts`, and its letter height to `fontMetrics.ts`.
A prose face also needs `PROSE_SCALES` and `CODE_SCALES` entries, its `@font-face` or `@fontsource` import, and its files in the export embedder so exports can ship it. The schema enum, autocomplete and lint follow.

Source: `core/src/theme/palette.ts`, `core/src/theme/tokens.ts`, `core/src/theme/looks.ts`, `core/src/theme/themeChecks.ts`, `core/src/theme/seeThrough.ts`, `core/src/theme/fontMetrics.ts`, `core/src/theme/fontFamilies.ts`, `core/src/theme/customTheme.ts`, `core/src/theme/themeFiles.ts`, `core/src/schema/settingsSchema.ts`, `app/src/themes.ts`, `app/src/settings.ts`, `app/src/settingsCssVars.ts`, `app/src/customThemes.ts`, `app/src/themeScope.ts`, `app/src/fileTheme.ts`, `app/src/fileThemeChoices.ts`, `core/src/fileThemes.ts`, `app/src/fonts.ts`, `app/src/export/fontFaceCss.ts`
