# Flashcards and spaced repetition

Bismuth turns markdown into flashcards and schedules reviews with spaced repetition: a card comes back after a longer gap each time you answer well, with the FSRS algorithm. A note yields cards only if it carries the `flashcards` tag; an untagged note with perfect card syntax yields nothing.

Cards also live as rows of a base drawn with the flashcards layout, which is how the app reviews them. See [the flashcards layout](../bases/views/flashcards.md) for that layout's configuration and review screen, and [Importing an Anki deck](../guides/importing-anki.md) to bring cards over from Anki.

```markdown
---
tags: [flashcards/spanish]
---

Capital of France::Paris

dog:::perro

What is the mitochondria?
?
The powerhouse of the cell

The ==sun== is a {{star}}
```

This note has four cards in the deck `spanish`: a basic card, a two-way card, a multi-line card and a cloze card with two deletions.

## How do I write a card?

A card is a block of consecutive lines; a blank line ends the block, except inside a code fence in the answer of a `?` or `??` card. Text that matches no card syntax is ignored, so a note can mix cards and prose.
A `::`, `?` or cloze marker in a code fence opened in an earlier block is not a card, and a `::` line inside any fence is not a one-line card. A `?` or `??` line inside a closed fence is code: it never parts a card's front from its back.

One-line cards can sit straight under the code fence that ends an answer when nothing else follows them in the block and each `::` has a space beside it (`front :: back`). Without a space the line reads as part of the answer, as `std::vector` does. A blank line above a card always works.

| Type | Write | Cards made |
|---|---|---|
| Basic, one line | `front::back` | one |
| Two-way, one line | `front:::back` | two: front to back, back to front |
| Basic, multi-line | front lines, a line holding only `?`, back lines | one |
| Two-way, multi-line | front lines, a line holding only `??`, back lines | two |
| Cloze | text with `==hidden==`, `{{hidden}}` or `**hidden**` | one per marker |

Each cloze card hides one marker as `[...]` and reveals every marker, stripped of its delimiters, on the answer. `The ==sun== is a {{star}}` makes one card asking `The [...] is a star` and one asking `The sun is a [...]`. The three marker styles can be mixed in one block, and a cloze block may span several lines.

A `front::back` line followed straight by other lines, such as a bullet with a note on the card, is still a card: in a block that opens on a `::` line and holds no `?` or `??` line, each line holding `::` or `:::` is a one-line card and the block's other lines are ignored.

Each card of a two-way pair is scheduled on its own, so you can know one direction and still be drilled on the other.

## Which notes count, and what is a deck?

A note is a flashcard note when its tags include `flashcards` or a tag that starts with `flashcards/`. Write the tag in frontmatter (`tags: [flashcards/math]`) or inline in the body (`#flashcards/math`).

The deck is the tag's suffix.

| Tag | Deck |
|---|---|
| `flashcards` | the root deck, named with an empty string |
| `flashcards/math` | `math` |
| `flashcards/math/algebra` | `math/algebra` |

If a note carries several flashcard tags, all its cards go in the deck of the first one. A card in an untagged note is invisible to deck, due and all-cards listings. It is still reachable by naming the note directly, which is how per-note review works (see below).

## How do I review markdown cards?

Markdown cards are listed and reviewed with the `bismuth card` commands or the `/cards/*` HTTP routes; the app's flashcards layout reviews base rows.

```bash
bismuth card decks --vault ~/vault --pretty
bismuth card due --deck math --vault ~/vault
bismuth card note "Notes/Biology.md" --vault ~/vault
bismuth card review "math.md::0::0" good --vault ~/vault
```

`card decks` lists each deck with its total and due counts, `card due` lists cards due today or never reviewed, `card all` lists every card, and `card note <path>` lists one note's cards even without the tag. The review response is `again`, `hard`, `good` or `easy`. The card id in `card review` comes from the `id` field of a listed card. Every command is documented in the [CLI reference](../cli/reference.md).

Cards from notes hidden from agents are left out of agent-run commands; see [visibility](../vault/visibility.md).

## What does cram mode do?

Cram mode reviews every card in a deck regardless of due date and writes nothing. Toggle it with the cram icon in the flashcards layout's toolbar. A card graded again comes back after two other cards, hard after five, good at the end of the round, and the session ends when every card has been graded easy. The end screen lists the cards that took the most tries and offers a cram of only those. Cram applies to base-row decks; markdown cards have no cram mode. Details are on the [flashcards layout page](../bases/views/flashcards.md).

## How do base-row cards schedule?

A row in a flashcards base keeps its schedule in its own columns: `due` (a date, empty for a new card), `ease` and `interval`. Grading rewrites those columns on the row and leaves every other column alone. A grade also writes `dueStability` and `dueDifficulty`, and a card that carries a review history in `dueReviews` gets the new review added to it. The column names are configurable in the layout's config (`dueField`, `easeField`, `intervalField`), as set out on the [flashcards layout page](../bases/views/flashcards.md).

With `bidirectional: true` each row is reviewed in both directions. The reverse direction schedules in a second set of columns named by adding `Back` to each: `dueBack`, `easeBack`, `intervalBack`. The FSRS columns follow the due column's name: `dueBackStability`, `dueBackDifficulty`. A row `{front: red, back: אדום, due: 2026-05-01, interval: 5, ease: 250}` with an empty `dueBack` shows the reverse as a new card, and grading it moves only the `*Back` columns.

An empty or missing `due` makes the card new. Non-numeric `ease` or `interval` values fall back to the defaults instead of breaking the review. A `due` that is not a real date makes the card new, unless the card has a real `interval`: then it counts as due today and keeps its history.

## How are reviews scheduled?

Every review is scheduled with FSRS, which tracks how long a memory lasts (stability) and how hard the card is (difficulty). The next gap is the number of days until your chance of remembering falls to `desiredRetention`, and a late review counts as stronger evidence, so the gap grows more.

**Again** means you forgot the card and **hard** means you remembered it with effort. Grading a forgotten card hard makes FSRS overrate your memory of it.

A card that has only an interval and an ease, such as one written by another spaced-repetition program, keeps its due date until you review it. The review starts from a memory estimated from that interval and ease, or from the card's review history when it has one (cards imported from Anki do), and never treats the card as new. The `ease` column is written on every review and is never changed by one.

FSRS schedules whole days: a forgotten card comes back the next day at the earliest, not later in the same session. To repeat cards within a session, use cram mode.

## How do I tune the scheduler?

Set `srs.desiredRetention` in `.settings`; the change applies to the next review with no restart.

```yaml
srs:
  desiredRetention: 0.9
```

| Key | Default | Range | Effect |
|---|---|---|---|
| `srs.desiredRetention` | 0.9 | 0.7 to 0.97 | the chance of remembering a card on the day it comes due; higher means more reviews |

Every `.settings` key is listed in the [settings reference](../settings/reference.md).

## What goes wrong with cards?

- **Bold text in a flashcards note makes a cloze card.** `**text**` is a deletion marker, so any block that contains bold text and no `::`, `?` or `??` separator becomes a cloze card, and its bold text is hidden when you review. Avoid bold in tagged notes, and note that `==text==` and `{{text}}` are deletion markers too.
- **Editing a note shifts card ids.** A markdown card id is `notePath::cardIndex::subIndex`, where `cardIndex` is the card's position in the note. Inserting or removing a card changes the index of every card after it. `POST /cards/review` accepts an optional `question`; if it differs from the card now at that position, the review fails with `409` `CARD_CONTENT_CHANGED` instead of scheduling the wrong card.
- **Reviewing one direction schedules the other.** Reviewing one sub-card of a two-way or cloze card gives its unreviewed siblings a first schedule using the same response, as if each were new.
- **A block with only a schedule comment is not a card.** A card needs non-empty front and back text.

## How it works

The parser, the scheduler and the persistence format are separate pure modules in `core/src/srs/`; `cards.ts` joins them to the vault.

### Parsing

`parseCards(body)` in `parser.ts` leaves [comments](../editor/comments.md#where-comments-are-hidden) out (`stripCommentsByLine`), then splits a note body into blocks of consecutive non-blank lines and tests each block independently. A closed code fence below a `?` or `??` line stays whole, blank lines included (`splitBlocks`), so the schedule goes after it; cards written directly below that fence stay cards of their own (`holdsCards`), and below a fence with no blank line they do when only one-line cards follow, and stay apart once reviewed (`onlyCards`); a schedule that sits inside that fence, right before its first blank line, is read and moved below the card by the next review. A one-line block is tested for `:::` first, then `::`, then cloze markers; testing `:::` first keeps `dog:::perro` from reading as `dog:` and `:perro`. A multi-line block that opens on a `::` line, with no `?` or `??` line and no standalone schedule line (or whose only `?` or `??` lines are code), is read line by line, each `::` line a one-line card. A multi-line block is tested for a `??` line, then a `?` line, then cloze markers; `separatorAt` skips separators in a closed fence, and takes one from a fence left open only when the block has no other. The front is everything before the separator line and the back everything after it. Cloze markers are matched by `CLOZE_RE`. A `::`, `?` or cloze marker in a code fence opened in an earlier block is not a card, and a `::` line inside any fence is not a one-line card.

`collectCards` reads every markdown note, takes its tags from frontmatter and body, and skips notes with no flashcard tag. `deckPathsFromTags` strips the `flashcards/` prefix to get deck names. `noteCards` skips the tag check and uses the deck `""` when the note has none.

Each parsed card records its start line, end line and where its schedule comment sits, which `rewriteCardSchedule` uses to write a review back in place.

### The scheduler

`schedule(prev, response, today, cfg)` in `scheduler.ts` takes the previous `{due, interval, ease}` plus an optional memory pair (null for a new card) and returns the next, always through FSRS. The server passes `appConfig.srs` as `cfg`. `ease` is an integer where 250 means 2.5 times; it is carried through as written, and 250 (`BASE_EASE`) fills in when a card has none. `applyReviewToRow` in `reviewRow.ts` reads a `due` that is not a real date as today when the row has a positive `interval`, and as a new card otherwise.

`fsrs.ts` is the FSRS-6 memory model with its published default weights, in whole days: `nextMemory` gives the stability and difficulty after a review, and `intervalFor` the days until recall falls to the desired retention, between 1 and 36500. With the default retention of 0.9 the interval is the stability, rounded: a first **good** gives stability 2.3065 and a review in 2 days, a first **easy** 8.2956 and 8 days.

A card's memory state comes from the first of these that applies:

1. the stored pair, when the review history ends on the day the interval counts from, or when the pair could have produced the card's interval at a retention the setting allows (`memoryFits`);
2. a replay of the review history (`replayReviews`), when that history is up to date;
3. an estimate from the card's interval and ease (`memoryFromSm2`).

The check in step 1 catches a card that another program or an older Bismuth rescheduled without updating the pair.

### Where the schedule is stored

A markdown card's schedule is an HTML comment of one `!date,interval,ease` entry per sub-card. A one-line card carries it at the end of its line; a multi-line card carries it on its own line after the block.

```markdown
2+2::4 <!--SR:!2026-05-28,1,250-->
dog:::perro <!--SR:!2026-05-28,1,250!2026-06-01,4,270-->

What is the mitochondria?
?
The powerhouse of the cell
<!--SR:!2026-05-31,4,270-->
```

A second comment follows on the same line, holding one `stability,difficulty` per entry, `;` between entries and `x` for an entry with none. Programs that read only the first comment keep the right due date.

```markdown
2+2::4 <!--SR:!2026-05-30,2,250--><!--FSRS:2.3065,2.1181-->
```

`SR_COMMENT_RE` matches the whole comment, `parseScheduling` reads the entries and `formatScheduling` writes them. A review replaces the comment in place and never adds a second one.

### HTTP routes

The `/cards/*` routes live in `core/src/routes/bases.ts`. Reads are `GET`s that never invalidate caches; every read drops cards from notes the caller may not see, and `GET /cards/note` returns `403` for a denied note.

| Route | Effect |
|---|---|
| `GET /cards/decks` | decks with `name`, `total` and `due`, sorted by name, computed from the visible cards |
| `GET /cards/all` | every card from every tagged note |
| `GET /cards/due?deck=<name>` | cards never reviewed or due today or earlier; `deck` is optional |
| `GET /cards/note?path=<path>` | all cards in one note, tagged or not |
| `POST /cards/review` | schedules one card; see below |

A `Card` has `id`, `notePath`, `deck`, `type` (`single-basic`, `single-reversed`, `multi-basic`, `multi-reversed` or `cloze`), `question`, `answer`, `due` (null if never reviewed), `interval` (0 if new) and `ease` (250 if new).

`POST /cards/review` takes a `response` of `again`, `hard`, `good` or `easy` (anything else is a `400`) and picks its path from the rest of the body. With `file` and `index`, it reviews a base row: `applyReviewToRow` advances the row's schedule columns, and `dueField`, `easeField` and `intervalField` override which columns to use (the reverse direction passes the `*Back` triple). With `id`, it reviews a markdown card: the sub-card gets a new schedule, its siblings keep theirs or get a first one, and the note is rewritten in place. With neither, it returns `400`. Row reviews invalidate the base file's caches; markdown reviews pass no path.

Source: `core/src/srs/parser.ts`, `core/src/srs/cards.ts`, `core/src/srs/scheduler.ts`, `core/src/srs/fsrs.ts`, `core/src/srs/reviewLog.ts`, `core/src/srs/memoryColumns.ts`, `core/src/srs/reviewRow.ts`, `core/src/srs/types.ts`, `core/src/routes/bases.ts`, `core/src/schema/settingsSchema.ts`, `cli/src/commands/card.ts`, `app/src/bases/flashcardsQueue.ts`, `app/src/bases/FlashcardsView.tsx`
