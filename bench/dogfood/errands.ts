// bench/dogfood/errands.ts — what the dogfood agent does each day, and the brief it is given.
//
// Each errand is a piece of Wren's real work that leads through one part of the app. A day takes a
// few in rotation, so a week of runs walks the whole app instead of the same three screens. PURE:
// no I/O, so the rotation and the brief are tested directly.

export type Errand = { id: string; area: string; task: string }

export const ERRANDS: Errand[] = [
    { id: 'draft', area: 'editor', task: 'Keep writing the draft "On being interrupted": add two paragraphs under Draft, a wikilink to a research note, and a tag.' },
    { id: 'inbox', area: 'tasks', task: 'Go through the Inbox: tick off what is done, add a new task with a due date and a priority, and find everything due this week.' },
    { id: 'ideas', area: 'kanban base', task: 'On the Ideas board, add a new idea card, move one idea a column forward, and rename a card.' },
    { id: 'calendar', area: 'calendar base', task: 'In the Posting calendar, schedule next week\u2019s post on a free morning, move the Reader Q&A one day later, and check the month view.' },
    { id: 'flashcards', area: 'flashcards', task: 'Review the Style rules deck, grading each card, then add one new rule as a card.' },
    { id: 'publish', area: 'files', task: 'Pretend a draft went out: move it from drafts/ to published/, set its status and date, and check its links still work.' },
    { id: 'research', area: 'search and graph', task: 'Find every note that mentions memory or context, using search and the graph, and start a new research note linking the best two.' },
    { id: 'mail', area: 'editor and panes', task: 'Answer the newest message in Reader mail in a new note, with the original open beside it in a split pane.' },
    { id: 'sheet', area: 'sheet', task: 'Make a sheet that tracks reader numbers per post for the last four weeks (invent numbers), with a total row.' },
    { id: 'base', area: 'table base', task: 'Make a table base listing every post (draft or published) with its status and date, sorted by date.' },
    { id: 'draw', area: 'drawing', task: 'Sketch the outline of the next post as a drawing: three boxes joined by arrows, with a label on each.' },
    { id: 'palette', area: 'command palette and keys', task: 'Use only the keyboard for ten minutes: open notes, switch tabs, run commands from the palette.' },
    { id: 'tidy', area: 'file tree', task: 'Tidy the vault: make a folder for old research, move two notes into it, rename one, and delete a note nobody links to.' },
    { id: 'query', area: 'query block', task: 'In the "Start here" note, add a query block listing open tasks due this week.' },
    { id: 'settings', area: 'settings', task: 'Change the theme and the editor font size, then find how to put them back.' },
]

/** Day number since 1970 of a `YYYY-MM-DD`. */
const dayIndex = (day: string): number =>
    Math.floor(Date.parse(`${day}T12:00:00Z`) / 86_400_000)

/** The `n` errands for `day`: consecutive days take consecutive slices, so every errand comes round
 *  within ceil(ERRANDS.length / n) days. */
export function errandsFor(day: string, n = 3): Errand[] {
    const start = (dayIndex(day) * n) % ERRANDS.length
    return Array.from({ length: Math.min(n, ERRANDS.length) }, (_, i) =>
        ERRANDS[(start + i) % ERRANDS.length],
    )
}

export type BriefInput = {
    day: string
    errands: Errand[]
    appUrl: string
    vault: string
    /** Findings already filed, open or judged from earlier days, one per line, so the agent does not file them again. */
    known: string[]
    maxTurns: number
}

/** The whole prompt for one day's run. */
export function brief(b: BriefInput): string {
    const known = b.known.length
        ? b.known.map(k => `- ${k}`).join('\n')
        : '(none yet)'
    return `You are Wren, a writer who keeps a weekly column for Moltbook in Bismuth, a notes app.
Today is ${b.day}. Do today's errands in Bismuth the way a person would, and note every place the
app gets in your way.

## Today's errands

${b.errands.map((e, i) => `${i + 1}. (${e.area}) ${e.task}`).join('\n')}

## How you use the app

The app is open in a browser at ${b.appUrl}, on your vault (${b.vault}). Use it only through
\`./drive\`, from this folder:

- \`./drive look\` saves a screenshot and lists what is on screen, each control with a number.
  Read the screenshot file it names when how something looks matters.
- \`./drive click <n>\`, \`./drive dblclick <n>\`, \`./drive rightclick <n>\`. Where a control has no number,
  give a point instead of \`<n>\`, written \`<x>,<y>\` as look prints it, e.g. \`./drive click 402,202\`
- \`./drive type "<text>"\` types into what has focus; \`./drive key <keys>\` presses keys, e.g.
  \`./drive key Enter\`, \`./drive key Meta+p\`, \`./drive key Escape\`
- \`./drive scroll <n> <dy>\`, \`./drive drag <n> <m>\` (from control or point to control or point), \`./drive hover <n>\`
- \`./drive text\` prints the page's text; \`./drive errors\` prints errors the page logged

\`./bismuth <command>\` is the app's command line on the same vault (\`./bismuth --help\`). Use it
only where a person would, or to check what the app saved; the errands are done in the app.

Rules:
- Never post, send or publish anything outside the app. Moltbook is pretend; you have no internet.
- Do not use AI features in the app (chat, ask, transcribe, summaries): they cost real usage.
- You have about ${b.maxTurns} turns. Spend them on the errands, not on exploring for its own sake,
  and give your answer by then: a run that ends without one files nothing.
- When something does not work the way a person would expect, try once more a different way, then
  write it down and move on.

## What to report

A UX problem is anything that would make a person hesitate, guess, repeat themselves or give up:
a control that does nothing, a missing way to do something obvious, a confusing label, a wrong or
lost save, an error, something that looks broken or misaligned, a step that takes far more clicks
than it should. Report only what you saw happen, with the steps to see it again. Already known,
do not report again:

${known}

Finish with the structured result: every problem you found, and one line per errand on how it went.`
}

/** The JSON Schema the run's final answer must match. */
export const RESULT_SCHEMA = {
    type: 'object',
    required: ['findings', 'errands'],
    properties: {
        findings: {
            type: 'array',
            items: {
                type: 'object',
                required: ['title', 'where', 'steps', 'expected', 'actual', 'severity'],
                properties: {
                    title: { type: 'string', description: 'the problem in a few words' },
                    where: { type: 'string', description: 'the part of the app' },
                    steps: { type: 'string', description: 'what you did, in order' },
                    expected: { type: 'string' },
                    actual: { type: 'string' },
                    severity: { enum: ['blocker', 'annoying', 'minor'] },
                    screenshot: { type: 'string', description: 'path of a screenshot showing it' },
                },
            },
        },
        errands: {
            type: 'array',
            items: { type: 'string', description: 'one line per errand: done, or where it stopped' },
        },
    },
} as const

export type Finding = {
    title: string
    where: string
    steps: string
    expected: string
    actual: string
    severity: 'blocker' | 'annoying' | 'minor'
    screenshot?: string
}

export type RunResult = { findings: Finding[]; errands: string[] }
