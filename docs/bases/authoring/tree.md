# tree

Rows drawn each under the row its `parent` property names. Suits an outline, a programme or a hierarchy.

## Working example

```yaml
---
type: base
source: notes where file.hasTag("topic")
view: tree
parent: under
---
```

## Config keys

| Key | Type | Default | Notes |
|---|---|---|---|
| `parent` | property id | `parent` | The parent row, by its label, note name or path, as text or a `[[link]]`. |
| `tree` | `lines` \| `dots` \| `boxes` | `lines` | How the tree is drawn. |
| `dot` | property id | none | A property whose truth fills the row's dot. |
| `order` | `string[]` | derived | The first column, `parent` and `dot` aside, is the label; the others follow it. |

## Failure modes

- A `parent:` in the config that holds a `[[link]]` is where the base note itself is filed, so the tree reads the rows' `parent` property.
- If a `parent` value names no row, that row sits at the top level without an error; check the spelling against the label or note name.
- If rows name each other in a loop, the loop is cut at its first row.
- If `tree` holds any other value, the default applies; `bismuth base validate` names it.
- A row stored in the base file is matched by its label only, and two rows with one label take the first as the parent.
- In every look, clicking a row that is a note opens it. A row stored in a base file has no note, so a click opens nothing.

Full reference: [docs/bases/views/list-bullets.md](../views/list-bullets.md#tree-layout)
