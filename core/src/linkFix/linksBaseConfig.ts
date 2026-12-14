// The config the app writes for a new `links` base. No imports: the app's stories and the iOS
// backend read it too, so what a story shows is what a person gets.

export const LINKS_BASE_CONFIG = {
    type: 'base',
    view: 'table',
    source: 'links where !ignored',
    order: ['file.name', 'note.link', 'note.fix', 'note.reason'],
    groupBy: { property: 'note.problem', direction: 'ASC' },
    columns: ['broken link', 'lonely note'],
} as const
