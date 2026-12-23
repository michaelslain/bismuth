// core/src/homePages.ts
/** The words `homePage` takes beside a file path, one per page a new tab can open. Chat and terminal
 *  are left out on purpose: each starts a process, and an agent may both set the key and run
 *  `new-tab`, so a home chat would let one start another. */
export const HOME_PAGES = ['graph', 'inbox', 'crons', 'services', 'daemon-log', 'templates', 'mods', 'feedback'] as const

export type HomePage = (typeof HOME_PAGES)[number]
