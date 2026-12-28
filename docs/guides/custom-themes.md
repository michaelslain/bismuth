# Make a custom colour theme

A custom theme is one YAML file, `<vault>/.themes/<name>.yaml`, that overrides design tokens on top of a built-in theme. Follow this guide to create, edit or debug one; you end with a validated theme file and the vault's `appearance.theme` pointing at it. The running app repaints live, with no reload.

A complete theme, and all you need for a first one:

```yaml
label: 'Dusk'          # shown in pickers; defaults to the file name
extends: paper         # the built-in to start from: any built-in theme; defaults to ink
tokens:                # only the tokens you change
  accent: '#7a3cff'
  r-card: 0
```

## Theme file keys

All three keys are optional, and an empty file is valid: it paints stock `ink`.

| Key | Type | Default | Effect |
|---|---|---|---|
| `label` | non-empty string | the file name | Name shown in theme pickers |
| `extends` | `ink`, `paper`, `cathode`, `riso`, `blueprint` or `chalkboard` | `ink` | Built-in whose colours, fonts, lines, paper and sizes the theme takes; also decides light or dark |
| `tokens` | map of token key to value | none | The overrides; a key is the CSS variable name without `--` (`bg`, `accent`, `r-card`, `sp-3`) |

Rules that apply to the file as a whole:

- The name is the file name without `.yaml`. It matches `^[a-z0-9][a-z0-9-]{0,39}$` and is not a built-in name (`ink`, `paper`, `cathode`, `riso`, `blueprint`, `chalkboard`).
- Write only the lines you change. A theme that restates its parent's values drifts the moment the parent is retuned.
- A token is not only a colour: lengths, durations, fonts and shadows are tokens too. [The tokens reference](../settings/tokens.md) lists every token with its kind, default and what it paints.
- Light or dark follows `extends`. Extend `paper` or `riso` for a light theme and any other built-in for a dark one. Set `color-scheme` under `tokens:` only when you cross to the other side from your parent.
- Quote every colour: an unquoted `#` starts a YAML comment, so `bg: #101010` becomes an empty value and the theme fails validation with `bg: not a color: null`.

## What a theme takes from its parent

A custom theme takes the whole look of the theme it `extends`, so choose the parent for the look as well as the colours.

| From the parent | Can a token change it? |
|---|---|
| Colours | yes, each colour token |
| Fonts: interface, note text, headings | yes: `ui-font-stack`, `prose-font`, `heading-font` |
| Equation letters | the big signs, by `math-*` tokens; a `prose-font` of your own switches equations to KaTeX's letters |
| Line style (dashed or joined strokes) and section marks | no; extend `blueprint` or `chalkboard` for joined lines |
| Paper (grid, grain or none) | its ink only: `paper-line`, `paper-grain` |
| Sizes of `blueprint` and `chalkboard` (8px cells, rows, note lines) | yes, each size token |

A font someone set in `.settings` stays over the theme's.
A size may use `var()` and `calc()`, `min()`, `max()`, `clamp()` or `round()`, as in `h-table-row: 'round(calc(var(--row-h) * 16 / 9), 1px)'`.

## Steps to create a theme

Run these from the shell inside the vault, with `--vault <dir>`, or with `BISMUTH_VAULT` set. Through MCP, call `bismuth_cli` with one CLI token per array element, for example `{"args": ["theme","create","dusk","--from","paper","--label","Dusk"]}`.

1. Scaffold from the built-in closest to the look you want:
   ```bash
   bismuth theme create dusk --from paper --label Dusk
   ```
   `--from paper` writes a full file. Every field token (a colour that JavaScript reads) is live at paper's value. Every other token, other colours included, is commented out at ink's default under a `# ── <group>` heading, so check those colours before you uncomment any in a light theme. Without `--from` the file is minimal (`label`, `extends: ink`, `tokens: {}`); add `--extends paper` to start from another built-in. The command exits 1 if the file exists; `--force` overwrites it.
2. Keep only the lines you change. Read the scaffold with `bismuth read .themes/dusk.yaml`, delete every live line you do not want to override, uncomment and edit the rest, and write the whole file back with `bismuth write .themes/dusk.yaml --content '<full YAML>'`. There is no per-field edit command. With direct filesystem access, edit the file instead.
3. Validate:
   ```bash
   bismuth theme validate dusk
   ```
   Stdout is the JSON result, and warnings appear only there. Exit `0` means the theme is usable; exit `1` means at least one error, and each error also prints to stderr as `<name>: <field>: <problem>`. With no name, the command validates every file in `.themes/`. Fix errors, and fix warnings unless the person asked for a low-contrast look.
4. Apply:
   ```bash
   bismuth theme use dusk
   ```
   The command validates again, then sets `appearance.theme` in `.settings`. An unknown or invalid theme is refused and nothing is written.

Other theme commands:

| Command | Output |
|---|---|
| `bismuth theme tokens [--group <g>] [--kind <k>]` | Every token as `{key, kind, group, default, doc}`, plus `field` and `setting` where set |
| `bismuth theme list` | Built-ins and custom themes with `valid` and `tokens` counts, plus `active` (what paints) and `configured` (the raw `appearance.theme` string) |
| `bismuth theme show <name>` | A theme's `label`, `extends`, `tokens` and `diagnostics`; exit 1 with a hint for a name that does not exist |

`active` and `configured` differ when the configured theme is invalid or missing. The full flag list is in [the CLI reference](../cli/reference.md).

## Working example: dusk

A light theme with a violet accent and square cards. It extends `paper`, so surfaces, ink and the graph palette stay paper's, and only what differs is written. Save it as `.themes/dusk.yaml`:

```yaml
label: 'Dusk'
extends: paper
tokens:
  accent: '#5a28b8'
  accent-soft: 'rgba(90, 40, 184, 0.12)'
  on-accent: '#ffffff'
  r-card: 0
```

Then validate and apply it:

```bash
bismuth theme validate dusk
bismuth theme use dusk
```

The result is the paper palette with a violet accent, square card corners and `color-scheme: light`.

## Find the token to change

Run `bismuth theme tokens --group <group>`, or read [the tokens reference](../settings/tokens.md). The groups are `surface`, `text`, `accent`, `graph`, `category`, `semantic`, `state`, `effect`, `callout`, `font`, `type-scale`, `weight`, `line-height`, `spacing`, `size`, `radius`, `rule`, `motion`, `popover` and `cursor`.

Tokens that most themes touch:

| Token | What it paints |
|---|---|
| `bg`, `rail`, `editor` | The canvas, the sidebar and tab rail, the note pane |
| `surface-1`, `surface-2`, `surface-3` | Raised surfaces, in order of depth |
| `fg`, `text-muted`, `faint` | The three ink steps: read, scan, structure |
| `accent`, `accent-soft`, `on-accent` | The one accent, its translucent wash, and text on it |
| `graph-0` to `graph-4` | Graph clusters and tags: rose, violet, blue, gold, green in that order |
| `teal` `blue` `violet` `green` `gold` `rose` | Category hues (`teal` is the green in every built-in theme) |
| `danger`, `success`, `warning` | Status colours |
| `callout-<type>` | The word a callout of that type is marked with, in notes, cards, chat and exports |
| `color-scheme` | `light` or `dark`: native scrollbars and form controls, and the branch for derived surfaces |

A colour token that JavaScript reads (the graph, the terminal, Google Calendar) takes a plain colour: hex, numeric `rgb()` or `hsl()`, or `transparent`. A CSS-only colour token also takes `var(--registered)` and `color-mix(...)`, whose last colour may be `light-dark(<on light>, <on dark>)`. Compute hex for the first kind.

## Keep a theme coherent

A valid theme can still look wrong. A good one follows these rules:

- Surfaces step monotonically. In a dark theme, lightness rises through `rail`, `bg`, `editor`, `surface-1`, `surface-2`, `surface-3`; in a light theme it falls through the same order. Each step is a small, even change in one hue family, and `border-soft` sits between `surface-2` and `border`. If you override one surface, check its neighbours.
- `graph-0` to `graph-4` are rose, violet, blue, gold, green, in that order. Keep the five distinguishable from each other and from `node-cold` at graph-node size, with similar lightness so no hue shouts.
- `color-scheme` matches `bg`. If you extend `paper` and write a dark `bg`, also write `color-scheme: dark`, or scrollbars and form controls stay light.
- `on-accent` is legible on `accent`: usually the background colour for a light accent and white for a dark one. If you change `accent`, reconsider `accent-soft` (the same colour at about 12% alpha) and `on-accent`.
- `label-halo` equals `bg`, and so does `graph-bg` in the built-in themes.
- Glow only when the look calls for it. `glow-text: none` and a hairline `glow-accent` are the defaults; only a neon or CRT look blooms.
- Category hues are categorical, not semantic. Keep `danger`, `success` and `warning` recognisable as red-ish, green-ish and amber-ish.

## Contrast and size warnings

`bismuth theme validate` checks the resolved theme (your tokens on top of `extends`), with `var()`, `color-mix()` and `calc()` worked out. A finding is a warning and leaves the exit code at `0`.

| Check | Holds |
|---|---|
| Text contrast, 4.5:1 | every ink (`fg`, `text-muted`, `faint`, `accent`, status and category hues) on the page and its surfaces, `fg` and `accent` on tinted and selected rows, `on-accent` on `accent`, callout words you set, `term-fg` on `term-bg` |
| Mark contrast, 3:1 | table edges, graph nodes on `graph-bg`, `faint` on the deeper surfaces |
| Letters fit | rows, controls, table rows, the status line, bars and heading lines are at least as tall as the letters of their font at their size |
| Lines fit | `lh-ui` and `lh-tight` fit their row, prose lines do not overlap, code lines hold the code |
| Order and pixels | a table row is not shorter than a row, a bar not shorter than a control, heights are whole pixels, spacing is not below 0 |

A warning names the token and what to write:

```text
h-band: shorter than the controls a bar holds (h-control, 24px): use 24px
fg: low contrast on selection over bg (1.03:1, needs 4.5:1), surface-3 (1.16:1, needs 4.5:1), surface-2 (1.41:1, needs 4.5:1), hover-bg over surface-1 (1.43:1, needs 4.5:1), 16 more; nearest fg that passes: '#adadad'
```

A colour that cannot be worked out, such as a gradient, is not checked.

## Failure modes

Every diagnostic is one line, `<field>: <problem>`, naming the offending key, for example `accent: not a color: purple-ish (#rrggbb, rgba(0, 0, 0, 0.5), or transparent)`.

These errors make the theme invalid:

- The file is not valid YAML, or is not a map. An empty file is fine.
- The name does not match the pattern, or is a built-in name (field `name`).
- `label` is present and not a non-empty string.
- `extends` is present and not a built-in theme name.
- A value under `tokens:` fails its kind's check (see [what a value may be](../settings/tokens.md#what-a-value-may-be)). A bad value is an error, never silently dropped.
- The file is a symlink (`cannot read file: symlink refused`), is larger than 64 KB (`file too large (>64 KB)`), or is a directory (`cannot read file: not a regular file`). A symlinked `.themes/` directory refuses every file with the symlink message.

These warnings leave the theme usable:

- `<key>: unknown token, ignored`, with a did-you-mean hint, for a key under `tokens:` that is not registered. A misspelt token silently does nothing; read the warning.
- `<key>: unknown field, ignored` for any other top-level key.
- `<key>: moved — write it under tokens: as <new key> (see bismuth theme tokens)` for a top-level key that is a token's field name (`background`, `foreground`, `accent`, `accentPalette`, `isLight`, and the like). The top-level key does nothing; move it under `tokens:` with its token key.
- The contrast and size warnings above.

An invalid theme never breaks the app: it paints `ink`. `appearance.theme: dusk` with a broken `dusk.yaml` shows ink until the file validates, and `bismuth theme list` shows the gap as `configured: dusk`, `active: ink`.

## Override one token without a theme

To change one token in one vault, skip the theme and put it under `appearance.tokens` in `.settings`:

```yaml
appearance:
  tokens:
    accent: '#ff6b6b'
    r-card: 0
```

This applies on top of whatever theme is selected and wins over the theme's own value for the same key. Use a theme for a named, reusable look and `appearance.tokens` for a one-off tweak. Deleting the line puts the theme's (or the default) value back live. [Where to set a token](../settings/tokens.md#where-to-set-a-token) covers the full precedence.

## Verify

1. Run `bismuth theme validate dusk`. Expected output, with exit code `0`:
   ```json
   {"ok":true,"results":[{"name":"dusk","diagnostics":[]}]}
   ```
2. Run `bismuth theme use dusk`. Expected output:
   ```json
   {"ok":true,"theme":"dusk"}
   ```
3. Run `bismuth theme list` and read the top-level fields. `"active":"dusk"` and `"configured":"dusk"` mean the theme paints. `"active":"ink"` with `"configured":"dusk"` means the file is invalid; run `bismuth theme validate dusk` to see why.

## Related

- [Design tokens reference](../settings/tokens.md): every token, its kind, default and what it paints
- [Themes reference](../settings/themes.md): the built-in themes and how a theme is picked
- [CLI reference](../cli/reference.md): the `theme` commands
- [HTTP reference](../api/http-reference.md): `GET /themes`
