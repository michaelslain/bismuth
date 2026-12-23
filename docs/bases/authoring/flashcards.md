# flashcards

A spaced-repetition review screen over a base's rows. The base is a collection: each row stored in the file's body is one card.

## Working example

```markdown
---
type: base
view: flashcards
frontField: front
backField: back
bidirectional: false
---
- front: hola
  back: hello
- front: casa
  back: house
```

Write only `front` and `back`. The reviewer writes `due`, `ease` and `interval` onto each row when it is graded, plus `dueStability` and `dueDifficulty`. Do not turn an Anki package into rows by hand: run `bismuth import anki <file>` (`docs/guides/importing-anki.md`).

## Config keys

| Key | Type | Default | Notes |
|---|---|---|---|
| `frontField` | `string` | `"front"` | Prompt column, rendered as markdown. |
| `backField` | `string` | `"back"` | Answer column, rendered as markdown. |
| `dueField` | `string` | `"due"` | `YYYY-MM-DD`. Missing or empty means a new card, due now. |
| `easeField` | `string` | `"ease"` | Ease, written by the reviewer and carried unchanged; 250 when a card has none. |
| `intervalField` | `string` | `"interval"` | Interval in days, written by the reviewer. |
| `bidirectional` | `boolean` | `false` | Review each row both ways; the reverse schedule lives in `<field>Back` columns (`dueBack`, `easeBack`, `intervalBack`). |

The `flashcards` tag is not needed. It only selects notes for markdown cards (see `docs/flashcards/srs.md`).

## Failure modes

- If the cards are notes (`source: notes`, or a base that draws notes), grades are not saved and the editing buttons are hidden. Store the cards as rows of a base; a flashcards view of that base (`source: base` with a `ref:`) saves its grades there.
- The layout ignores `filters`, `sort` and `limit`. Every row is a card.
- Cram never writes a schedule, so a deck reviewed only in cram stays due.
- A renamed scheduling column renames its companion too: `dueField: nextReview` pairs with `nextReviewBack`.

Full reference: [docs/bases/views/flashcards.md](../views/flashcards.md)
