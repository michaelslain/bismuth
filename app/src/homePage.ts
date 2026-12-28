// app/src/homePage.ts
// What `homePage` in `.settings` means: the content a new tab opens, and back. Pure (no Solid, no DOM).
import { HOME_PAGES, type HomePage } from '../../core/src/homePages'
import { isTreeListedName } from '../../core/src/fileKinds'
import {
    CRONS_TAB,
    DAEMON_LOG_TAB,
    FEEDBACK_TAB,
    GRAPH_TAB,
    INBOX_TAB,
    MODS_TAB,
    MOD_PAGE_PREFIX,
    SERVICES_TAB,
    TEMPLATES_TAB,
    isSentinel,
} from './tabIds'
import { isUnder } from './fileTreeOps'

const PAGE_IDS: Record<HomePage, string> = {
    graph: GRAPH_TAB,
    inbox: INBOX_TAB,
    crons: CRONS_TAB,
    services: SERVICES_TAB,
    'daemon-log': DAEMON_LOG_TAB,
    templates: TEMPLATES_TAB,
    mods: MODS_TAB,
    feedback: FEEDBACK_TAB,
}

/** The content a new / first / replacement home tab opens: the file or page `homePage` names. The
 *  graph when it is empty, names a page that cannot be a home (a chat, a terminal), or names a file
 *  `isMissing` says is gone. */
export function homeContent(
    homePage: string | undefined,
    isMissing: (path: string) => boolean = () => false,
): string {
    const p = (homePage ?? '').trim()
    if (p === '') return GRAPH_TAB
    if (p === 'daemon') return INBOX_TAB // the daemon's first page; the bare word names no page or file
    const page = HOME_PAGES.find(w => w === p)
    if (page) return PAGE_IDS[page]
    if (isSentinel(p)) return homeSetting(p) === null ? GRAPH_TAB : p
    return isMissing(p) ? GRAPH_TAB : p
}

/** What `homePage` holds to make `content` the new tab page ('' for the graph, the default), or null
 *  when it cannot be one: an empty pane, an export screen, a chat or a terminal. */
export function homeSetting(content: string): string | null {
    if (content === GRAPH_TAB) return ''
    if (!isSentinel(content)) return content
    const page = HOME_PAGES.find(w => PAGE_IDS[w] === content)
    if (page) return page
    return content.startsWith(MOD_PAGE_PREFIX) ? content : null
}

/** The content a seeded home tab should be retargeted to once real settings hydrate, or undefined to leave it. */
export function retargetSeed(
    content: string,
    seedContent: string,
    want: string,
): string | undefined {
    return content === seedContent && want !== seedContent ? want : undefined
}

/** Whether `path` is known to be gone: just deleted, or a file the tree would list and does not.
 *  `listed` is null until the first tree lands, when nothing is known. */
export function fileIsGone(
    path: string,
    listed: readonly string[] | null,
    deleted: readonly string[],
): boolean {
    if (deleted.some(d => isUnder(path, d))) return true
    // The tree leaves out dot-folders and some files a pane can still show.
    if (listed === null || /(^|\/)\./.test(path) || !isTreeListedName(path)) return false
    return !listed.includes(path)
}
