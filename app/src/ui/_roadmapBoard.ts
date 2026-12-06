// A Roadmap-shaped kanban base for stories: the config line of a real ticket board, and rows with
// the shapes its cards carry (an id, a long `about` sentence, a mode, markdown `why` and `items`
// with task lines, a branch and a session). Parsed through the real base-file parser, so the
// stories render what the board renders.
import { parseBaseFile } from '../../../core/src/bases/parse'

export const ROADMAP_PATH = 'projects/Demo/Roadmap.base.jsonl'

const CONFIG = {
    type: 'base',
    view: 'kanban',
    groupBy: { property: 'status' },
    columns: ['queued', 'in progress', 'landed'],
    order: [
        'title',
        'about',
        'ticket',
        'mode',
        'hold',
        'why',
        'items',
        'branch',
        'session',
        'after',
        'landed',
    ],
    properties: [
        { name: 'status', type: 'select', options: ['queued', 'in progress', 'landed'] },
        { name: 'ticket', type: 'text' },
        { name: 'about', type: 'text' },
        { name: 'mode', type: 'select', options: ['default', 'deep', 'deep inf'] },
        { name: 'hold', type: 'text' },
        { name: 'why', type: 'markdown' },
        { name: 'items', type: 'markdown' },
        { name: 'branch', type: 'text' },
        { name: 'session', type: 'text' },
        { name: 'after', type: 'text' },
        { name: 'landed', type: 'text' },
    ],
}

export const ROADMAP_ROWS = [
    {
        title: 'kanban cards read like notes',
        ticket: 'T93',
        about: 'kanban cards look like notes, tidy properties, fold up',
        mode: 'default',
        why: 'the roadmap kanban is opened daily and every ticket moves through it; **one** card renderer (the card and its property grid)',
        items: [
            '- [ ] kanban card text renders like the rest of the app\'s markdown prose: card bodies, bullets, checkboxes and property values use a different font and spacing than notes (from: chat)',
            '- [ ] clean up how properties are shown on kanban cards: long values wrap into a narrow monospace column (from: chat)',
            '- [x] kanban cards can collapse, with a fold arrow like the ones in notes (from: chat)',
        ].join('\n'),
        branch: 'kanban-cards',
        session: 'T93-kanban-cards-read-like-notes',
        status: 'in progress',
    },
    {
        title: 'popover motion',
        ticket: 'T92',
        about: 'menus and popovers open with the same short motion everywhere',
        mode: 'deep',
        why: 'filed from a pocket book page: three popovers open three different ways',
        items: [
            '- [x] one open and close motion for every popover (from: pocket book 2026-12-01 p4)',
            '- [ ] the command palette uses it too (from: chat)',
        ].join('\n'),
        branch: 'popover-motion',
        session: 'T92-popover-motion',
        status: 'in progress',
    },
    {
        title: 'cmd+f falls back to ai',
        ticket: 'T1',
        why: 'already running when the roadmap started',
        items: '- [x] cmd+f with no matches asks ai on enter + bismuth find (from: pocket book 2026-11-06 p3)',
        branch: 'find-ai',
        session: 'cmd-f-ai-delegation',
        landed: 'a47b0bba',
        status: 'landed',
    },
    {
        title: 'export a base as csv',
        ticket: 'T94',
        about: 'any base downloads as a csv file',
        mode: 'default',
        why: 'asked for in chat while moving data out',
        items: '- [ ] export menu gains csv for every base (from: chat)',
        status: 'queued',
    },
]

/** The board's file text, in the JSON Lines format a new base is written in. */
export const roadmapBaseText = (rows: Record<string, unknown>[] = ROADMAP_ROWS) =>
    [CONFIG, ...rows].map(o => JSON.stringify(o)).join('\n') + '\n'

/** The board parsed by the real base-file parser: its config and its stored rows. */
export const roadmapBase = (rows?: Record<string, unknown>[]) =>
    parseBaseFile(roadmapBaseText(rows), {
        name: 'Roadmap',
        path: ROADMAP_PATH,
    })
