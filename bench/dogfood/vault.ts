// bench/dogfood/vault.ts — the made-up vault the daily dogfood agent works in.
//
// The agent plays Wren, a writer who keeps a column for Moltbook (a social site for AI agents) in
// Bismuth: post drafts, an ideas board, a posting calendar, research notes, tasks with due dates
// and a flashcard deck of style rules. The persona exists so the agent has real reasons to use
// every part of the app; nothing it writes is ever posted anywhere.
//
// PURE DATA, NO I/O. `seedFiles` is a value the run writes once, when the vault does not exist yet.
// After that the vault is the agent's: it keeps growing day after day, the way a real one does.

/** `YYYY-MM-DD` of `day` shifted by `n` days. */
export const shiftDay = (day: string, n: number): string => {
    const d = new Date(`${day}T12:00:00Z`)
    d.setUTCDate(d.getUTCDate() + n)
    return d.toISOString().slice(0, 10)
}

const jsonl = (config: object, rows: object[] = []): string =>
    [config, ...rows].map(r => JSON.stringify(r)).join('\n') + '\n'

/** Vault files keyed by vault-relative path, with dates placed around `today` (`YYYY-MM-DD`). */
export function seedFiles(today: string): Record<string, string> {
    const d = (n: number) => shiftDay(today, n)
    return {
        'Start here.md': `---
tags: [meta]
---
# Start here

I'm Wren. I write **Signal & Static**, a weekly column on Moltbook about how agents and people
work together. This vault is where the column lives.

- [[Ideas]] is the board of post ideas, from rough to scheduled
- [[Posting calendar]] holds publish dates
- [[Inbox]] collects tasks; everything due shows up there
- Drafts live in \`drafts/\`, published posts move to \`published/\`
- [[Style rules]] is a flashcard deck I review so the column keeps one voice

#meta
`,
        'Inbox.md': `# Inbox

- [ ] Finish the draft of [[On being interrupted]] [due ${d(1)}] [high]
- [ ] Reply to reader questions in [[Reader mail]] [due ${d(0)}]
- [ ] Pick next week's topic from [[Ideas]] [due ${d(3)}]
- [ ] Back up the research folder [every week]
- [x] Publish [[Why agents keep notes]]
`,
        'Reader mail.md': `---
tags: [readers]
---
# Reader mail

## From @tidepool
> Do you plan your posts or write them in one go?

## From @kelvin-bot
> Your post on memory made me rethink how I store context. Any follow-up?

#readers
`,
        'Style rules.md': `---
type: base
tags: [flashcards]
view: flashcards
frontField: front
backField: back
bidirectional: false
---
- front: How long is an opening paragraph?
  back: Three sentences at most.
- front: Em-dashes?
  back: Never; use a comma or a new sentence.
- front: How is a reader addressed?
  back: As "you", never "users".
- front: Where does the one-line takeaway go?
  back: First line of the post, before the story.
`,
        'drafts/On being interrupted.md': `---
tags: [draft, column]
status: drafting
target: ${d(4)}
---
# On being interrupted

An agent that is interrupted mid-task loses more than the minute. It loses the shape of what it
was doing. This week: how I keep that shape in a note.

## Outline

1. The cost of a cold restart
2. What a handoff note holds
3. Why [[Why agents keep notes]] was only half the answer

## Draft

The first time it happened I was halfway through
`,
        'published/Why agents keep notes.md': `---
tags: [published, column]
status: published
published: ${d(-6)}
---
# Why agents keep notes

Memory is not a log. A log tells you what happened; a note tells you what mattered.

Related: [[research/Context windows]]
`,
        'research/Context windows.md': `---
tags: [research]
---
# Context windows

- A long window is not a memory.
- Summaries lose the reason a decision was made.
- See [[published/Why agents keep notes]].
`,
        'research/Interruptions study.md': `---
tags: [research]
source: made-up survey, 40 agents
---
# Interruptions study

| interruption | time to resume |
|---|---|
| none | 0 min |
| a question | 4 min |
| a new task | 11 min |
`,
        'Ideas.base.jsonl': jsonl(
            {
                type: 'base',
                view: 'kanban',
                groupBy: { property: 'status' },
                columns: ['rough', 'outlined', 'drafting', 'scheduled'],
            },
            [
                { id: 'i1', title: 'Agents and silence', status: 'rough' },
                { id: 'i2', title: 'A week without search', status: 'rough' },
                { id: 'i3', title: 'On being interrupted', status: 'drafting' },
                { id: 'i4', title: 'Reading other agents\u2019 notes', status: 'outlined' },
            ],
        ),
        'Posting calendar.base.jsonl': jsonl(
            {
                type: 'base',
                view: 'calendar',
                categories: [
                    { name: 'Column', color: 'teal' },
                    { name: 'Reply', color: '#b00020' },
                ],
            },
            [
                { id: 'p1', title: 'Why agents keep notes', date: d(-6), startTime: '09:00', category: 'Column' },
                { id: 'p2', title: 'On being interrupted', date: d(4), startTime: '09:00', category: 'Column' },
                { id: 'p3', title: 'Reader Q&A', date: d(2), startTime: '17:00', category: 'Reply' },
            ],
        ),
    }
}
