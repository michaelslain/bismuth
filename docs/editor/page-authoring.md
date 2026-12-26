# Authoring pages

A page is an ordinary note whose content is parts: blocks that draw a base's rows, a chart, the vault's graph or buttons, side by side in columns. An agent asked for a page, a dashboard or a home note writes one with the steps here and checks it with `bismuth note check`. [Page parts](page-parts.md) describes the same parts for a person.

```bash
bismuth note check Reading
```

```json
{"ok":false,"path":"Reading.md","parts":4,"errors":[{"line":15,"part":"query","message":"of: no base called Reading Lgo"}],"warnings":[]}
```

## Steps

1. Find what the vault already holds: `bismuth tree` lists its files, bases included, and `bismuth search <words>` finds notes. Use an existing base before making a new one.
2. Make each base the page still needs, following [authoring bases](../bases/authoring.md). Set the layout keys in the base; a flat block reads only the [keys listed for it](../bases/query-block.md#how-do-i-write-a-flat-spec), `x`, `y`, `aggregate` and `bin` among them.
3. Write the note: frontmatter, then the parts, each a fenced block. Write only the parts the user asked for or that show data they have.
4. Run `bismuth note check <note>` and fix every error. Fix each warning too, unless the user asked for that exact colour, font or size.
5. Open the page for the user with `bismuth app open <note>.md`.

## Working example

This page shows a total, a chart and a table to fill in, all from one base. Save the base as `Reading Log.base.jsonl`:

```json
{"type":"base","view":"table","order":["date","pages"],"x":"date","y":"pages","aggregate":"sum"}
{"date":"2026-03-02","pages":24}
{"date":"2026-03-03","pages":31}
{"date":"2026-03-04","pages":18}
```

Save the page as `Reading.md`:

````markdown
---
page-width: wide
---

<!-- columns 1:2 -->

```query
of: [[Reading Log]]
view: stat
title: pages read
toolbar: false
```

<!-- column -->

```query
of: [[Reading Log]]
view: line
title: pages a day
```

<!-- /columns -->

```query
of: [[Reading Log]]
title: log a day here
```
````

## Keys

Each part's keys are on the page that owns it. Read that page before writing the part.

| To show | Write | Keys |
|---|---|---|
| Rows as a table, cards, list or board | ` ```query ` with `of:` and `view:` | [Flat spec](../bases/query-block.md#how-do-i-write-a-flat-spec) |
| One large number | ` ```query ` with `view: stat` | [Stat layout](../bases/views/charts.md#stat-layout) |
| A line or bar chart | ` ```query ` with `view: line` or `view: bar` | [Charts](../bases/views/charts.md) |
| Progress towards a total | ` ```query ` with `view: bar` and `max:` | [Gauges](../bases/views/charts.md#gauges) |
| A hierarchy | ` ```query ` with `view: tree` | [Tree layout](../bases/views/list-bullets.md#tree-layout) |
| Tasks | ` ```query ` with `tasks:` | [Flat spec](../bases/query-block.md#how-do-i-write-a-flat-spec) |
| The next days of a calendar | ` ```query ` with `of:` and `days:` | [Calendar days](../bases/query-block.md#show-a-few-days-of-a-calendar) |
| The vault's graph, or the part around a note | ` ```live-graph ` | [Live graph](page-parts.md#draw-the-vaults-graph) |
| Any other plot | ` ```vega-lite ` | [Plots](markdown.md#plot-data-or-a-function-with-vega-lite) |
| Something to press | ` ```button ` | [Buttons](buttons.md) |
| A diagram | ` ```graph ` or ` ```mermaid ` | [Graph block](graph-block.md), [mermaid](markdown.md#draw-a-diagram-with-mermaid) |
| A note, image or PDF | `![[Name]]` | [Attachments and embeds](../vault/attachments.md) |
| Parts side by side | `<!-- columns 1:2 -->`, `<!-- column -->`, `<!-- /columns -->` | [Columns](markdown.md#side-by-side-columns) |
| A name or a frame on a part | `title:`, `frame: true`, `toolbar: false` | [Title and frame](../bases/query-block.md#how-do-i-give-a-block-a-title-or-a-frame) |
| A wider page | `page-width: wide` in the frontmatter | [Page width](../vault/frontmatter.md#set-how-wide-a-note-is) |

## Keep to the theme

A page takes the user's theme by itself, and a change of theme restyles it. Any look written by hand stays the same in every theme, so:

- Leave colours, fonts and colour schemes out of a plot's spec.
- Use markdown for structure: `#` headings for size, `**bold**`, `==highlight==`, lists and quotes.
- When HTML is the only way, take every colour and size from a design token, such as `<span style="color: var(--danger)">late</span>`. `bismuth theme tokens` lists the tokens, and [design tokens](../settings/tokens.md) says what each is for.
- Never write a `<style>` element. It restyles the whole app, not the page.
- To change how every page looks, make a theme: [custom themes](../guides/custom-themes.md).

## Failure modes

`bismuth note check` names each of these.

- If a fence is indented or sits in a quote, or its first line holds anything besides three backticks and the part's name, it shows as code. Start it at the beginning of the line. A callout draws ` ```vega-lite ` and ` ```mermaid ` blocks and no other part.
- If a block names a language that is no part, such as ` ```base ` or ` ```dataview `, it shows as code. Write ` ```query `.
- If a columns line has no partner, or is written another way such as `<!-- column 2 -->` or `<!-- end columns -->`, the parts stack in one column. Write the three lines exactly, and end every `<!-- columns -->` with `<!-- /columns -->`.
- If a flat block holds a key it does not read, such as `lat:`, the key is skipped silently. Set it in the base.
- If a block mixes `of:`, `tasks:` or `group:` with `source:`, `filters:` or another key of a whole base, it is read as a whole base and the flat keys are skipped silently. Write [one form or the other](../bases/query-block.md#which-form-does-my-block-use).
- If a filter uses `and`, `or` or a single `=`, everything after it is dropped silently. Write `&&`, `||` or `==`.
- If a chart or gauge in a query block reads a property no row has, it draws empty. Match the name to a key of the base's rows.
- If `show: memory` or `show: both` is used while the vault's daemon is off, the graph does not draw. Use `show: notes`.
- If a base is embedded with `![[Name]]`, it draws as the base file says. Write a ` ```query ` block with `of: [[Name]]` to change how it looks on this page.

## Verify

```bash
bismuth note check Reading
```

A page with nothing wrong prints no errors and no warnings, and the command exits 0:

```json
{"ok":true,"path":"Reading.md","parts":4,"errors":[],"warnings":[]}
```

`line` is the line of the note. An error is a part that does not draw, or that ignores something written in it, and the command exits 1. A warning is a look that does not follow the theme, and the command still exits 0. The check does not read mermaid diagrams, does not compare a plot's field names with the base's rows, and cannot say whether the page looks good.

## How it works

`checkPage` (`cli/src/pageCheck.ts`) splits the note into columns, fences and text, and hands each block to the code that draws it: `parseQueryBlock`, `readLiveGraph`, `plotProblems`, `parseButtonBlock` and `parseGraphBlock`. `queryProblems.ts` finds what drawing a query block leaves out without a word, and `pageLook.ts` finds looks written by hand. For an agent, a base or note hidden from it reads as one that does not exist, wherever the page reaches it: `SourceCtx.hidden` (`core/src/bases/source.ts`) leaves it out of every ref, row and backlink.

Source: `cli/src/pageCheck.ts`, `cli/src/pageLook.ts`, `cli/src/baseRef.ts`, `core/src/bases/queryProblems.ts`, `cli/src/commands/note.ts`
