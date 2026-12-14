// Mermaid sources the diagram stories share. Not a story file (underscore prefix).
export const FLOWCHART = [
    'graph TD',
    '    capture[capture a thought] --> inbox{in the inbox?}',
    '    inbox -->|yes| triage[triage it]',
    '    inbox -->|no| note[write a note]',
    '    triage --> base[(tasks base)]',
    '    note --> kg[knowledge graph]',
].join('\n')

export const SEQUENCE = [
    'sequenceDiagram',
    '    participant you',
    '    participant daemon',
    '    participant vault',
    '    you->>daemon: ask a question',
    '    daemon->>vault: search notes',
    '    vault-->>daemon: matching notes',
    '    Note right of daemon: reads the sources',
    '    daemon-->>you: answer with links',
].join('\n')

export const PIE = [
    'pie title where the week went',
    '    "notes" : 42',
    '    "chat" : 28',
    '    "bases" : 18',
    '    "drawing" : 12',
].join('\n')

export const WIDE = [
    'graph LR',
    '    a[read the pocket book] --> b[file a ticket] --> c[claim it] --> d[build on a branch]',
    '    d --> e[run the gate] --> f[hand over a story] --> g[land on main] --> h[push]',
].join('\n')

export const INVALID = ['graph TD', '    a --> '].join('\n')

/** Income shares by tenth of the population, and the curve they add up to. */
export const LORENZ = JSON.stringify(
    {
        title: 'income, poorest to richest',
        width: 320,
        height: 320,
        data: { sequence: { start: 0, stop: 1.001, step: 0.02, as: 'people' } },
        transform: [{ calculate: 'pow(datum.people, 2.5)', as: 'income' }],
        encoding: {
            x: { field: 'people', type: 'quantitative', title: 'share of people', axis: { format: '%' } },
        },
        layer: [
            {
                mark: { type: 'area', opacity: 0.2 },
                encoding: {
                    y: { field: 'people', type: 'quantitative', title: 'share of income', axis: { format: '%' } },
                    y2: { field: 'income' },
                },
            },
            { mark: 'line', encoding: { y: { field: 'income', type: 'quantitative' } } },
            {
                mark: { type: 'line', strokeDash: [4, 4] },
                encoding: { y: { field: 'people', type: 'quantitative' } },
            },
        ],
    },
    null,
    2,
)

/** Two functions of x, written as YAML. */
export const FUNCTIONS = [
    'data:',
    '  sequence: {start: -6.28, stop: 6.28, step: 0.05, as: x}',
    'transform:',
    '  - {calculate: sin(datum.x), as: sin x}',
    '  - {calculate: cos(datum.x), as: cos x}',
    '  - {fold: [sin x, cos x], as: [function, y]}',
    'mark: line',
    'encoding:',
    '  x: {field: x, type: quantitative}',
    '  y: {field: y, type: quantitative}',
    '  color: {field: function, type: nominal}',
].join('\n')

const WEEK = [
    ['monday', 42, 18],
    ['tuesday', 30, 25],
    ['wednesday', 55, 12],
    ['thursday', 21, 40],
    ['friday', 38, 22],
] as const

export const BARS = JSON.stringify({
    title: { text: 'minutes a day', subtitle: 'reading and writing' },
    data: {
        values: WEEK.flatMap(([day, read, write]) => [
            { day, minutes: read, kind: 'reading' },
            { day, minutes: write, kind: 'writing' },
        ]),
    },
    mark: 'bar',
    encoding: {
        x: { field: 'minutes', type: 'quantitative' },
        y: { field: 'day', type: 'nominal', sort: null, title: null },
        color: { field: 'kind', type: 'nominal', title: null },
    },
})

/** Eight groups: more than the six category hues. */
export const SCATTER = JSON.stringify({
    data: {
        values: Array.from({ length: 64 }, (_, i) => ({
            hours: ((i * 37) % 60) / 6,
            score: 40 + ((i * 37) % 60) * 0.8 + ((i * 13) % 17),
            class: `class ${(i % 8) + 1}`,
        })),
    },
    mark: 'point',
    encoding: {
        x: { field: 'hours', type: 'quantitative' },
        y: { field: 'score', type: 'quantitative', scale: { zero: false } },
        color: { field: 'class', type: 'nominal' },
    },
})

export const HEATMAP = JSON.stringify({
    data: {
        values: Array.from({ length: 35 }, (_, i) => ({
            week: `w${Math.floor(i / 7) + 1}`,
            day: ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'][i % 7],
            cards: (i * 29) % 50,
        })),
    },
    mark: 'rect',
    encoding: {
        x: { field: 'week', type: 'ordinal' },
        y: { field: 'day', type: 'ordinal', sort: null },
        color: { field: 'cards', type: 'quantitative' },
    },
})

export const PLOT_PIE = JSON.stringify({
    width: 200,
    height: 200,
    data: {
        values: [
            { where: 'notes', share: 42 },
            { where: 'chat', share: 28 },
            { where: 'bases', share: 18 },
            { where: 'drawing', share: 12 },
        ],
    },
    mark: 'arc',
    encoding: {
        theta: { field: 'share', type: 'quantitative' },
        color: { field: 'where', type: 'nominal', title: null },
    },
})

/** A column chart whose names fit level along the bottom. */
export const COLUMNS = JSON.stringify({
    data: { values: WEEK.map(([day, minutes]) => ({ day, minutes })) },
    mark: 'bar',
    encoding: {
        x: { field: 'day', type: 'nominal', sort: null },
        y: { field: 'minutes', type: 'quantitative' },
    },
})

/** The same with more names than fit level, so they turn upright. */
export const MANY_COLUMNS = JSON.stringify({
    data: {
        values: ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august',
            'september', 'october', 'november', 'december'].map((month, i) => ({
            month,
            notes: 12 + ((i * 17) % 30),
        })),
    },
    mark: 'bar',
    encoding: {
        x: { field: 'month', type: 'nominal', sort: null },
        y: { field: 'notes', type: 'quantitative' },
    },
})

export const PLOT_FROM_URL = JSON.stringify({
    data: { url: 'https://example.com/rows.csv' },
    mark: 'bar',
})
