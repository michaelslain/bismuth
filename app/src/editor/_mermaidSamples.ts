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
