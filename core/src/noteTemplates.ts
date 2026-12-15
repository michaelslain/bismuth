// core/src/noteTemplates.ts
// Ready-made note templates: what the insert-template picker and `bismuth templates --ready-made` offer beside
// the vault's own template files. Pure data plus two name lookups; no node imports, because the app
// bundles it. Frontmatter holds only keys every vault knows: the editor underlines a property the
// vault has not declared. Bodies use the same {{...}} tokens as a vault template (templates.ts).

/** The headings, in the order they are drawn. */
export const NOTE_TEMPLATE_GROUPS = ['work', 'study', 'life'] as const
export type NoteTemplateGroup = (typeof NOTE_TEMPLATE_GROUPS)[number]

export type NoteTemplate = {
    /** Kebab-case. */
    id: string
    /** The display name; also the file name when it is added to a vault. */
    name: string
    /** What is in it, in a few words. */
    summary: string
    /** The heading it is listed under. */
    group: NoteTemplateGroup
    /** What it does, in one sentence. */
    does: string
    /** What a person would use it for, each starting with a verb. */
    uses: readonly string[]
    /** The note text, tokens unexpanded. */
    body: string
    /** The same note after somebody filled it in, as markdown. */
    example: string
}

export const NOTE_TEMPLATES: readonly NoteTemplate[] = [
    {
        id: 'meeting',
        name: 'Meeting',
        summary: 'agenda, decisions, next steps',
        group: 'work',
        does: 'Keeps the agenda, the decisions and who does what next in one place.',
        uses: [
            'leave a call with a list of who does what',
            'run a weekly check-in with your team',
            'write your questions down before office hours',
        ],
        body: `**When:** {{date:dddd, MMMM D}} at {{time}}
**Who:** {{cursor}}

## Agenda
-${' '}

## Notes
-${' '}

## Decisions
-${' '}

## Next steps
- [ ]${' '}
`,
        example: `**When:** Monday, December 14 at 10:00
**Who:** Sam, Ines

## Agenda
- launch date
- who writes the post

## Decisions
- we launch on the 20th

## Next steps
- [ ] Ines drafts the post
- [ ] book the room
`,
    },
    {
        id: 'lecture',
        name: 'Lecture',
        summary: 'key ideas, questions, summary',
        group: 'study',
        does: 'Splits a class into key ideas, notes, open questions and a short summary.',
        uses: [
            'take notes in a class you will be tested on',
            'keep what matters from a talk or a long video',
            'turn a chapter into questions to study from',
        ],
        body: `**Course:** {{cursor}}
**Date:** {{date}}

## Key ideas
-${' '}

## Notes
-${' '}

## Questions
-${' '}

## Summary

`,
        example: `**Course:** Psychology 101

## Key ideas
- working memory holds about four things
- attention decides what gets in

## Questions
- is chunking a skill or a trick?

## Summary
We remember what we attend to.
`,
    },
    {
        id: 'book',
        name: 'Book',
        summary: 'quotes, thoughts, a rating',
        group: 'study',
        does: 'Keeps why you picked it up, the ideas and quotes worth keeping, and what you think.',
        uses: [
            'remember a book a year from now',
            'pick what to bring to a book club',
            'collect quotes for an essay',
        ],
        body: `---
tags:
  - books
---

**Author:** {{cursor}}
**Started:** {{date}}
**Rating:**

## Why I'm reading it


## Ideas worth keeping
-${' '}

## Quotes
>${' '}

## What I think

`,
        example: `## Why I'm reading it
Sam would not stop talking about it.

## Ideas worth keeping
- fear makes you stop looking

## Quotes
> a line you want to find again

## What I think
Slow start, then I could not put it down.
`,
    },
    {
        id: 'paper',
        name: 'Paper',
        summary: 'claim, method, what to question',
        group: 'study',
        does: 'Pins down the claim, how they show it, and what you would question.',
        uses: [
            'compare many papers for a literature review',
            'prepare a reading you have to present',
            'check a claim before you cite it',
        ],
        body: `---
tags:
  - papers
---

**Authors:** {{cursor}}
**Year:**
**Link:**

## In one sentence


## The claim
-${' '}

## How they show it
-${' '}

## What I'd question
-${' '}

## Follow up
- [ ]${' '}
`,
        example: `## In one sentence
Group size follows brain size.

## The claim
- people keep about 150 relationships

## What I'd question
- the sample is small

## Follow up
- [ ] read the reply from 2021
`,
    },
    {
        id: 'project',
        name: 'Project',
        summary: 'goal, tasks, linked notes',
        group: 'work',
        does: 'Holds the goal, the tasks and a log, and lists every note that links to it.',
        uses: [
            'plan a trip with bookings to keep track of',
            'take a term paper from outline to hand-in',
            'keep months of work on something in one note',
        ],
        body: `---
tags:
  - projects
---

## Goal
{{cursor}}

## Done when
-${' '}

## Tasks
- [ ]${' '}

## Log
- {{date}}: started

## Notes that link here
\`\`\`query
source: notes
filters: file.hasLink(this.file)
view: list
\`\`\`
`,
        example: `## Goal
A garden that feeds us from May to September.

## Done when
- four beds are planted
- the watering runs by itself

## Tasks
- [x] measure the yard
- [ ] order soil

## Log
- 2026-12-14: started
`,
    },
    {
        id: 'weekly-review',
        name: 'Weekly review',
        summary: 'wins, loose ends, next week',
        group: 'life',
        does: 'Looks back at the week, lists what is due in the next seven days, and picks three things for the next one.',
        uses: [
            'plan the week ahead on a sunday evening',
            'find the tasks you let slip',
            'see where a blurry month went',
        ],
        body: `**Week ending:** {{date:dddd, MMMM D}}

## What went well
- {{cursor}}

## What got stuck
-${' '}

## Due in the next 7 days
\`\`\`query
tasks:
where: (!note.resolved) && (note.due < "{{date+8d}}")
\`\`\`

## Next week's top three
- [ ]${' '}
- [ ]${' '}
- [ ]${' '}
`,
        example: `## What went well
- finished the post a day early

## What got stuck
- still no answer from the bank

## Next week's top three
- [ ] call the bank
- [ ] long run on saturday
- [ ] dinner with Ines
`,
    },
    {
        id: 'decision',
        name: 'Decision',
        summary: 'options, the choice, why',
        group: 'work',
        does: 'Lays the options side by side, records the choice, and sets a date to look back on it.',
        uses: [
            'choose between two flats or two offers',
            'settle a purchase you keep going back and forth on',
            'check in three months if you chose right',
        ],
        body: `**Date:** {{date}}

## The question
{{cursor}}

## Options

| option | for | against |
|---|---|---|
|  |  |  |
|  |  |  |

## What I chose, and why

## Look back on {{date+3m}}
- [ ] Was this the right call? [due {{date+3m}}]
`,
        example: `## The question
Rent the studio, or work from home?

| option | for | against |
|---|---|---|
| studio | quiet, close to friends | 300 a month |
| home | free | the neighbours |

## What I chose, and why
The studio, for three months.
`,
    },
    {
        id: 'recipe',
        name: 'Recipe',
        summary: 'ingredients, steps, tweaks',
        group: 'life',
        does: 'Holds the ingredients, the steps, and what to change next time.',
        uses: [
            'improve a dish a little every time you cook it',
            'write down a family recipe nobody has on paper',
            'plan what to cook for guests',
        ],
        body: `---
tags:
  - recipes
---

**Serves:** {{cursor}}
**Time:**

## Ingredients
-${' '}

## Steps
1.${' '}

## Next time
-${' '}
`,
        example: `## Ingredients
- 400 g tomatoes
- 2 cloves of garlic
- pasta

## Steps
1. Roast the tomatoes for 40 minutes.
2. Crush them with the garlic.
3. Toss with the pasta.

## Next time
- more garlic
`,
    },
]

/** `Book Template`, `book` and `Book` are one name: what decides that a vault already has its own. */
export const templateNameKey = (name: string): string =>
    name.trim().toLowerCase().replace(/-/g, ' ').replace(/\s+template$/, '')

/** The ready-made template called `name` (its name or id, any case). */
export function findNoteTemplate(name: string): NoteTemplate | undefined {
    const key = templateNameKey(name)
    return NOTE_TEMPLATES.find(t => templateNameKey(t.name) === key)
}

/** The ready-made templates a vault has no template of its own for. */
export function missingNoteTemplates(
    own: readonly { name: string }[],
): NoteTemplate[] {
    const have = new Set(own.map(t => templateNameKey(t.name)))
    return NOTE_TEMPLATES.filter(t => !have.has(templateNameKey(t.name)))
}
