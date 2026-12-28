// core/src/cronTemplates.ts
// Ready-made daemon crons a person can pick from. Pure data plus the text of the file each one
// becomes; no node imports, because the app bundles it to show the list.

/** The headings the templates are listed under, in order. */
export const CRON_TEMPLATE_GROUPS = ['plan ahead', 'look back', 'study', 'tidy up'] as const
export type CronTemplateGroup = (typeof CRON_TEMPLATE_GROUPS)[number]

export type CronTemplate = {
    /** Kebab-case; also the cron's file name. */
    id: string
    /** The display name, in words. */
    name: string
    /** When it runs, in words: `sundays at 18:00`. */
    when: string
    /** The heading it is listed under. */
    group: CronTemplateGroup
    /** What a run does, in one or two sentences. */
    does: string
    /** What a person would use it for: three short lines that each start with a verb. */
    uses: readonly string[]
    /** What one run could leave behind, as markdown. */
    example: string
    /** A run writes a note of its own, so its example is drawn as a page; one that adds to your notes
     *  or suggests changes has none. */
    makesNote: boolean
    /** The cron file's frontmatter besides `name` and `enabled`, as written. */
    frontmatter: Record<string, string>
    /** The instructions the daemon gets. */
    body: string
}

export const CRON_TEMPLATES: readonly CronTemplate[] = [
    {
        id: 'plan-my-tasks',
        name: 'plan my tasks',
        when: 'every morning at 07:00, and when a task or event changes',
        group: 'plan ahead',
        does: 'Puts tasks with a due date into the free time of your calendar, and moves them when your plans change. Your own events stay where they are.',
        uses: [
            'see when each deadline will get done',
            'have your day replanned when a meeting moves',
            'find out early that a week is too full',
        ],
        makesNote: true,
        example: 'Three tasks have a time now.\n\n- thu 10:00 to 11:30: *essay outline*, due friday\n- thu 14:00 to 14:30: *call the bank*, due today\n- fri 09:00 to 10:00: *essay outline*, the rest\n\nNo room before its due date: *tax form*, due today.',
        frontmatter: {
            schedule: '0 7 * * *',
            timeout: '900',
            catchup: 'true',
            reactTo: 'tasks, events',
            settle: '180',
            tier: 'balanced',
        },
        body: `
Plan the user's open tasks into the free time of their calendar. Their own events are theirs: never move, change or delete one.

How to plan. The user may edit these lines:
- Hours: 09:00-18:00
- Days: mon-fri
- Calendar: the one the command picks
- At most 4 hours of planned tasks a day
- Blocks of 30 minutes to 2 hours, with 15 minutes free before and after an event

1. Read the calendar: bismuth calendar plan --hours <the hours> --weekdays <the days>. When a calendar is named above, put its path right after plan. When the command says there is no calendar to plan into, file one page: bismuth page create no-calendar-yet --title "No calendar to plan into" --source "cron:plan-my-tasks" --actions '[{"id":"ok","label":"got it","kind":"primary"}]' --body "Make a calendar and your tasks with a due date are planned into it." Then stop. When it says that page already exists, just stop.
   It prints free (the free time of each day), tasks (what to plan, each with a key in "task"), blocks (what is planned already), overdue (how many tasks are past their due date), takenOff (tasks whose block the user deleted: leave them off) and allDay.
2. Decide the plan:
   - A block with "movable": false stays as it is. Its time counts for its task.
   - Keep every movable block where it is, unless its task is not in tasks any more, it no longer fits in the free time, or it is after the due date.
   - For a task without enough time, estimate from its text, and from its note when the text does not say, how long it takes. When you cannot tell, take 30 minutes. Split long work over several days.
   - The soonest due date goes first, then the higher priority. Put a task on its scheduled day when it has one. Finish a day before the due date when there is room.
   - An allDay event such as a trip or a day off: plan nothing on that day.
   - When a task does not fit before its due date, leave it out and say so on the page. Never squeeze it in.
3. When the blocks already stand as you decided, print one line saying the plan still fits, file no page, and stop.
4. Write the plan with the same options as in step 1: bismuth calendar plan --hours <the hours> --weekdays <the days> --set '[{"task":"<key>","date":"YYYY-MM-DD","start":"HH:MM","end":"HH:MM"}]'. The list is every movable block, the kept ones too: one that is left out is removed. The command checks the list and writes nothing when a block breaks a rule; fix what it names and try again, at most 3 times. If it still fails, end with one line that says why.
5. Say what you planned, on one page a day. Run bismuth page list. When day-plan-<today's date> is there and still pending, open .daemon/pages/day-plan-<today's date>.md and replace the text under its frontmatter with the new text. Otherwise file it: bismuth page create day-plan-<today's date> --title "Your plan for the next days" --source "cron:plan-my-tasks" --actions '[{"id":"ok","label":"got it","kind":"primary"}]' --body "<the text>". When a page of today was already answered, add -2 or the next free number to its name.

The page is under 200 words, in short plain bullets:
- What is planned today and tomorrow: day, time, task, due date, each with a [[link]] to the task's note.
- What moved and why, in a few words each.
- What did not fit before its due date.
- How many tasks are overdue, when there are any. Do not plan those.
- One last line: Move or delete a block in your calendar and it stays that way.

Pass the text so the shell changes nothing in it: single quotes, or a quoted heredoc.
Write to the calendar with bismuth calendar plan --set only, never with another command or by editing the file. Do not change a task or a note.
`,
    },
    {
        id: 'overdue-tasks',
        name: 'overdue tasks',
        when: 'weekdays at 17:00',
        group: 'plan ahead',
        does: 'Suggests new dates for late tasks. Nothing moves until you approve.',
        uses: [
            'clear a pile of late tasks in one go',
            'spread late work over the next days',
            'catch a task you forgot',
        ],
        makesNote: false,
        example: '- call the bank: was monday, now thursday\n- return the book: was 2 december, now friday\n- renew the passport: was 28 november, now tomorrow',
        frontmatter: {
            schedule: '0 17 * * 1-5',
            timeout: '600',
            catchup: 'false',
            tier: 'balanced',
        },
        body: `
Find tasks that are past their due date and propose new dates for the user to approve. Use the date command for every date.

1. List them: bismuth task list --query 'not done and due before <today's date>'. Skip a task that has an [every ...] field, because a recurring task moves on by itself. Skip a task in a note that comes back denied.
2. Run bismuth page list. Drop every task that the body of an earlier page with the source "cron:overdue-tasks" (any status) already names, so nothing is asked twice.
3. If no task is left, print one line saying nothing is overdue, file no page, and stop.
4. Take at most 20 tasks, highest priority first, then the oldest due date. Propose a new due date for each: never before tomorrow, a weekday, sooner for higher priority, and no more than 4 tasks on one day.
5. File ONE page: bismuth page create overdue-<today's date> --title "Overdue tasks" --source "cron:overdue-tasks" --body "<the lines>" --actions '[{"id":"move","label":"move the dates","kind":"primary","model":"sonnet","timeout":600,"prompt":"The user approved the new dates listed below; any change they asked for is already in the list. For each line, open the note named on it and find the task whose text matches. Change only its [due YYYY-MM-DD] field to the new date. Match by text, not by line number. Skip a line whose task is gone, already done, or has no [due] field. Change nothing else."},{"id":"leave","label":"leave them","kind":"default"}]'

The body is one line per task: - <task text> // <note path> // was due <old date>, now <new date>. When tasks were left out for the 20 limit, end with the line: and <n> more next time.

Pass the text so the shell changes nothing in it: single quotes, or a quoted heredoc.
Change no note and no task yourself. Only the approved action changes due dates, and nothing else.
`,
    },
    {
        id: 'weekly-review',
        name: 'weekly review',
        when: 'sundays at 18:00',
        group: 'look back',
        does: 'Reads the notes and tasks from your week, then puts a one-page review in your inbox.',
        uses: [
            'see which projects took your week',
            'plan monday from what is still open',
            'pick up something you started and dropped',
        ],
        makesNote: true,
        example: 'Most of the week went to the launch: the post is written and the venue is booked.\n\n- 6 tasks finished\n- 2 still open, the invites first\n- one loose thread: the talk idea',
        frontmatter: {
            schedule: '0 18 * * 0',
            timeout: '900',
            catchup: 'true',
            tier: 'balanced',
        },
        body: `
Write the user a short review of the last 7 days, as one inbox page. Use the date command for every date.

1. Find what changed. List the notes edited in the last 7 days: find . -name '*.md' -mtime -7 -not -path './.*'. Read the ones that matter; skip any note that comes back denied. List the tasks finished in that time: bismuth task list --query 'done after <the date 7 days ago>'. List the open tasks due in the next 7 days or already overdue: bismuth task list --query 'not done and due before <the date 8 days ahead>'.
2. If fewer than 3 notes changed and no task was finished, the week was quiet: print one line saying so, file no page, and stop.
3. Otherwise file ONE page: bismuth page create week-review-<today's date> --title "Your week" --source "cron:weekly-review" --actions '[{"id":"ok","label":"got it","kind":"primary"}]' --body "<the review>"

The review is under 250 words, in short plain sentences and bullets:
- What the week added up to: the two or three projects or themes the changed notes were about, each with [[links]] to the notes.
- What got finished: the finished tasks grouped by theme, with a count.
- What is still open: tasks due next week or overdue, soonest first, at most 8.
- One loose thread: something started this week and then dropped, only if the notes show one.

Pass the text so the shell changes nothing in it: single quotes, or a quoted heredoc.
Say only what the notes and tasks show. Do not guess at feelings, reasons or causes.
Change nothing in the vault. The page is the only thing you write.
`,
    },
    {
        id: 'month-review',
        name: 'month review',
        when: 'the 1st at 18:00',
        group: 'look back',
        does: 'Reads the notes, tasks and events from the month, then puts a one-page review in your inbox.',
        uses: [
            'write a monthly update without digging',
            'look back on trips, exams and deadlines',
            'find the tasks that have waited longest',
        ],
        makesNote: true,
        example: 'November was about the thesis and the move.\n\n- 24 tasks finished, the first draft among them\n- moved house on the 14th\n- 3 tasks overdue, the oldest from october',
        frontmatter: {
            schedule: '0 18 1 * *',
            timeout: '900',
            catchup: 'true',
            tier: 'balanced',
        },
        body: `
Write the user a one page look back at the month that just ended, as one inbox page. Use the date command to work out that month, its first day and the first day of this month.

1. Gather what happened. Notes edited in the month: find . -name '*.md' -newermt <first day of the month> ! -newermt <first day of this month> -not -path './.*'. Read the ones that matter; skip any note that comes back denied. Tasks finished in it: bismuth task list --query 'done after <the day before the first day> and done before <first day of this month>'. Events: bismuth calendar bases, then bismuth calendar range "<calendar path>" <first day> <last day> for each calendar; keep the ones worth remembering (trips, deadlines, exams, appointments).
2. If fewer than 5 notes changed and no task was finished and there were no events, the month was quiet: print one line saying so, file no page, and stop.
3. Otherwise file ONE page: bismuth page create month-<YYYY-MM> --title "Your month: <month name and year>" --source "cron:month-review" --actions '[{"id":"ok","label":"got it","kind":"primary"}]' --body "<the look back>"

The look back is under 300 words, in short plain sentences and bullets:
- What the month was about: two to four projects or themes, each with [[links]] to the notes.
- What got done: how many tasks were finished, and the notable ones.
- What happened: the events, with dates.
- What is still open: how many tasks are overdue now, and the three oldest.
- One line of numbers: notes changed, tasks finished.

Pass the text so the shell changes nothing in it: single quotes, or a quoted heredoc.
Say only what the notes, tasks and calendar show. Do not guess at feelings, reasons or causes.
Change nothing in the vault. The page is the only thing you write.
`,
    },
    {
        id: 'flashcards',
        name: 'flashcards',
        when: 'every evening at 20:00',
        group: 'study',
        does: 'Adds cards at the end of notes tagged flashcards. Your own text stays as it is.',
        uses: [
            'turn lecture notes into a deck',
            'learn the words you write down',
            'remember names and dates from a book',
        ],
        makesNote: false,
        example: 'Three cards added to *attention*.\n\n- What does the spotlight model compare attention to?\n- Who ran the 1956 study on working memory?\n- What is a change blindness test?',
        frontmatter: {
            schedule: '0 20 * * *',
            timeout: '900',
            catchup: 'true',
            incremental: 'true',
            tier: 'balanced',
        },
        body: `
Add flashcards to notes that already hold flashcards. Only add; never edit, reorder or delete anything in a note.

{{changedSinceLastRun}}

Look only at the notes listed above that carry the tag flashcards (or flashcards/<deck>), in their frontmatter tags or as #flashcards in the text. A first-run line means every note with that tag, at most 10 of them. Skip every other note and any note that comes back denied.

For each tagged note:
1. Read it, then run bismuth card note "<path>" to see the cards it already has.
2. Find facts the note states plainly (definitions, dates, names, steps, formulas) that no card covers yet. Skip opinions, vague claims and anything you would have to guess.
   When the only thing new in the note since its last cards is a ## related section, a comment (%%...%%) or the cards themselves, add nothing. Never bring a note above 30 cards.
3. Write at most 8 new cards, one line each, as question::answer. A pair that should be asked both ways is term:::meaning. A card is short, makes sense on its own, has one answer, and uses the note's own words and language. Never use bold, ==marks== or {{braces}} in a card; they turn it into a cloze card.
4. Append the new cards at the end of the note, each after a blank line, so every card is its own block. Never put them between existing lines.
5. When the note has nothing new to ask, add nothing.

End with one line saying how many cards you added to how many notes. When there were none, say so and leave every file as it is.
`,
    },
    {
        id: 'exam-prep',
        name: 'exam prep',
        when: 'every day at 16:00',
        group: 'study',
        does: 'Finds exams in your calendar a week ahead, then puts a plan for each day in your inbox.',
        uses: [
            'know which notes to read before a midterm',
            'start on a quiz before the night before',
            'get a plan for every exam in finals week',
        ],
        makesNote: true,
        example: 'Biology, friday at 10:00. Four days left.\n\n- mon: *cells*, 40 minutes\n- tue: *genetics*, then its flashcards\n- wed: a past paper\n- thu: a light review',
        frontmatter: {
            schedule: '0 16 * * *',
            timeout: '600',
            catchup: 'false',
            tier: 'balanced',
        },
        body: `
Check the calendar for an exam or quiz in the next 7 days. If there is one, write a study plan for it as an inbox page. If there is none, do nothing and file nothing. Use the date command for every date.

1. Run bismuth calendar bases. With no calendar, print one line saying so and stop.
2. For each calendar, run bismuth calendar range "<calendar path>" <tomorrow's date> <the date 7 days ahead>. Keep the events whose title, category or description says exam, test, quiz, midterm, final or assessment, in whatever language the vault uses.
3. If none is left, print one line saying no exam is coming up, file no page, and stop.
4. Run bismuth page list. Skip an exam when a page with the title given below already exists, in any status. Take at most 3 of the rest.
5. For each exam, see what the vault holds on its subject: bismuth search "<the subject words from the title>", bismuth card decks for a deck on it, and bismuth task list --query 'not done' for tasks about it. Read the best 5 notes; skip any that come back denied.
6. File one page per exam: bismuth page create exam-prep-<exam date>-<short subject> --title "Study plan: <event title>, <exam date>" --source "cron:exam-prep" --actions '[{"id":"ok","label":"got it","kind":"primary"}]' --body "<the plan>"

The plan is under 200 words. It gives the date, time and place from the event and the days left. Then a day by day list of short sessions of 30 to 60 minutes, ending the day before with a light review, each naming the [[notes]] to go through or the flashcard deck to review. Then one line listing the open tasks about the subject, if any. Use only notes you actually found. When you found none, say "no notes found on this" and give a short general plan.

Pass the text so the shell changes nothing in it: single quotes, or a quoted heredoc.
Do not add or change calendar events, notes or tasks.
`,
    },
    {
        id: 'pdf-summary',
        name: 'pdf summary',
        when: 'on a new or changed pdf',
        group: 'study',
        does: 'Writes a few sentences about each new PDF into its note. The PDF stays as it is.',
        uses: [
            'tell a folder of papers apart',
            'decide what to read first',
            'find a PDF later by what it is about',
        ],
        makesNote: false,
        example: 'A 1992 paper by Robin Dunbar. It argues that the size of a primate group follows the size of its brain, and predicts groups of about 150 for people.',
        frontmatter: {
            on: 'file-change',
            watch: '"**/*.pdf"',
            timeout: '1200',
            tier: 'balanced',
        },
        body: `
Give each PDF that was just added or changed a short summary in its own note.

The changed files are listed after these instructions, on the line starting Triggered by change to. Take the first 10 that end in .pdf. Skip any path with a folder or file name that starts with a dot, and any PDF that comes back denied.

For each PDF:
1. Read its own note, the PDF's path plus .md, if it exists: bismuth read "<pdf path>.md". When the note already has a summary property that still describes this PDF, skip the PDF.
2. Read the first 20 pages of the PDF with your file reading tool.
3. Write 2 to 4 plain sentences, under 80 words: what the document is, who it is by or for when it says, and its main points. Say only what the pages show. When the pages cannot be read (a poor scan), write nothing for this PDF.
4. Save it: bismuth prop set "<pdf path>" summary "<the summary>". That adds the summary to the PDF's note and creates the note when it is missing.

Never change the PDF itself, and never touch the text of its note. When there was nothing to summarize, print one line saying so.
`,
    },
    {
        id: 'link-notes',
        name: 'link notes',
        when: 'every night at 21:00',
        group: 'tidy up',
        does: 'Adds up to three links at the end of notes you changed that day.',
        uses: [
            'tie a meeting note to its project',
            'find old notes on the same question',
            'grow your graph without linking by hand',
        ],
        makesNote: false,
        example: 'At the end of *talk idea*:\n\n- note taking\n- conference 2025',
        frontmatter: {
            schedule: '0 21 * * *',
            timeout: '1200',
            catchup: 'true',
            incremental: 'true',
            tier: 'balanced',
        },
        body: `
Link the notes changed since the last run to the notes they belong with, by adding links. Never change, move or remove any existing text.

{{changedSinceLastRun}}

Work only on the notes listed above; a first-run line means the 20 most recently edited notes in the vault. Skip any note that comes back denied and any path with a folder or file name that starts with a dot. At most 20 notes per run.

For each note:
1. Read it. Find existing notes it clearly relates to: bismuth search "<its main subject>" and bismuth map --around "<note>". Related means the same project, person, course, place or question. Sharing a common word is not enough.
2. Pick at most 3 related notes that it does not already link to. Link only to notes that exist, as [[note name]], with the folder when two notes share a name.
   A note whose ## related section already has 3 or more links gets nothing. Skip a note that already has a ## related section unless its other text clearly covers something new.
3. Add the links at the end of the note, after a blank line, under a heading "## related", one "- [[note name]]" line each. When the note already has a "## related" section, add the new lines under it. Append with the edit tool; never rewrite the file.
4. When nothing clearly relates, add nothing.

End with one line saying how many links you added to how many notes. When there were none, say there was nothing to link and leave every file as it is.
`,
    },
    {
        id: 'sort-notes',
        name: 'sort notes',
        when: 'saturdays at 10:00',
        group: 'tidy up',
        does: 'Suggests a folder for notes outside any folder. Nothing moves until you approve.',
        uses: [
            'write quick notes all week, file them on saturday',
            'keep the top of your vault short',
            'find where an old note belongs',
        ],
        makesNote: false,
        example: '- *pasta* to recipes\n- *talk idea* to ideas\n- *lease* to house',
        frontmatter: {
            schedule: '0 10 * * 6',
            timeout: '900',
            catchup: 'true',
            incremental: 'true',
            tier: 'balanced',
        },
        body: `
Propose a folder for notes left at the top of the vault. Move them only after the user approves.

{{changedSinceLastRun}}

1. From the list above (a first-run line means every note at the top of the vault), keep only the notes that sit directly at the top of the vault, not inside a folder. Skip a note named home, index, readme or inbox, because those are front pages, and skip any note that comes back denied.
2. Run bismuth map to see the folders. Propose only folders that already exist. Never create a folder.
3. For each remaining note, read it and pick the folder it clearly belongs in, judging by the notes already there (bismuth map --around "<note>" helps). When no folder clearly fits, leave the note out.
4. If you proposed nothing, print one line saying no loose note needs a home, file no page, and stop.
5. File ONE page: bismuth page create loose-notes-<today's date> --title "Loose notes" --source "cron:sort-notes" --body "<the lines>" --actions '[{"id":"move","label":"move them","kind":"primary","model":"sonnet","timeout":600,"prompt":"The user approved the moves listed below; any change they asked for is already in the list. For each line, move the note with bismuth move \\"<note path>\\" \\"<folder>/<note file name>\\". Never use mv. Skip a line when the note is gone or a file with that name is already in the folder. Change nothing else."},{"id":"leave","label":"leave them","kind":"default"}]'

The body is one line per note, at most 20: - [[note name]] // <note path> -> <folder>/

Pass the text so the shell changes nothing in it: single quotes, or a quoted heredoc.
Move nothing yourself. Only the approved action moves notes, and nothing else changes.
`,
    },
    {
        id: 'grammar-check',
        name: 'grammar check',
        when: 'every night at 22:00',
        group: 'tidy up',
        does: 'Leaves a comment on each grammar mistake in notes tagged grammar-check. Your words stay as they are.',
        uses: [
            'proofread an essay before you hand it in',
            'catch typos in a post before it goes out',
            'see what you get wrong in a new language',
        ],
        makesNote: false,
        example: 'Three comments in *cover letter*.\n\n- *have went*: "have gone"\n- *their is*: "there is"\n- *I look forward to hear*: "to hearing"',
        frontmatter: {
            schedule: '0 22 * * *',
            timeout: '1800',
            catchup: 'true',
            incremental: 'true',
            tier: 'balanced',
        },
        body: `
Check the grammar of the notes the user marked for it, and point out each mistake as a comment in the note. Never fix, reword or delete the user's text yourself. The comments are the only thing you write.

{{changedSinceLastRun}}

Look only at the notes listed above that carry the tag grammar-check, in their frontmatter tags or as #grammar-check in the text. A first-run line means every note with that tag: find them with bismuth search 'grammar-check' --word. A note that only mentions the words is not tagged. Skip every other note and any note that comes back denied.

In every command below, put the path, the words and the comment in single quotes, and write an apostrophe inside them as '\\''.

For each tagged note:
1. Read it, then run bismuth comment list '<path>' to see the comments it has. A mistake one of them already names gets no second comment. Never reply to or resolve a comment.
2. Run bismuth comment seen '<path>' --job grammar-check. It prints the numbers of the lines you commented on before that have not changed since. Leave those lines alone: a mistake on one of them has a comment already, or the user settled it.
3. In the other lines, find clear mistakes in grammar, spelling and punctuation, by the rules of the language the note is written in. Leave style, tone, word choice, names, slang and shorthand alone, and either spelling of a word that has two. When you are not sure it is a mistake, leave it out. Skip frontmatter, code, math, links, tags, text quoted from someone else, and the comments themselves.
4. Add one comment per mistake, from the top of the note down, at most 20 in one run; the next run goes on with the rest. Finish a line before you start another: bismuth comment add '<path>' '<the comment>' --on '<the exact words>' --line <the line number> --as ai --job grammar-check. The words are the few that are wrong, copied exactly, with no markdown marks in them, and with a neighbouring word when they occur twice on the line. The comment is one short line: grammar: "<the correction>", then the reason in a few words when it is not obvious.
   Never put a comment inside a heading, a task, a table or a flashcard, because it would become part of it. For a mistake there, name the wrong words in the comment and add it to the nearest line of plain text, with --line <that line> --about <the line of the mistake> and without --on; the rest of the command is the same. In a note that also has the tag flashcards or flashcards/<deck>, do that for every mistake, because marked words there turn into a card, and use no line that already has ==marked words==. With no line of plain text in the note, or when a command refuses the comment, leave the mistake out.
5. When the note has no clear mistake, add nothing.

End with one line saying how many mistakes you pointed out in how many notes. When there were none, say so and leave every file as it is.
`,
    },
]

/** The cron file `t` becomes, switched on. `added` stamps a schedule cron with the time it was
 *  added, so it first runs at its next scheduled time. */
export function cronFileText(t: CronTemplate, added?: Date): string {
    const lines = Object.entries(t.frontmatter).map(([k, v]) => `${k}: ${v}`)
    if (added && t.frontmatter.on !== 'file-change')
        lines.push(`added: ${added.toISOString()}`)
    return `---\nname: ${JSON.stringify(t.name)}\n${lines.join('\n')}\nenabled: true\n---\n\n${t.body.trim()}\n`
}
