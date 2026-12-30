// core/src/server/daemonNoise.ts

import { isAiLinesPath } from '../aiLines/place'
import { isDaemonMemoryPath, isDaemonMemoryNoise } from '../watchSkip'
import { DAEMON_PAGE_RE } from '../daemonPages'

/** Matches a daemon cron/process DEFINITION file (.daemon/{crons,processes}/<name>.md) —
 *  hoisted out of isDaemonRuntimeNoise (called per file-watch event) since it's stateless. */
const DAEMON_DEF_RE = /^\.daemon\/(crons|processes)\/[^/.][^/]*\.md$/

// Watcher path predicates (dot-hidden, DAEMON.md heartbeat, .daemon system folders, memory
// noise) are pure and live in ./watchSkip.ts, with their reasons.
// The daemon writes high-frequency runtime state under .daemon while it runs — process logs,
// pid/session files, cron .running.json/.last-fired.json/.triggers. None of it changes the
// sidebar or the graph, so reacting to it (cache invalidate → version bump → SSE → full
// /tree or /graph rebuild) is pure churn — the same reason DAEMON_STATUS_FILE is dropped
// above. A .daemon path is "noise" UNLESS it's the 3rd brain (.daemon/memory/**), a cron/
// process DEFINITION file (.daemon/{crons,processes}/<name>.md), or a daemon INBOX page
// (.daemon/pages/<slug>.md) — all three the sidebar/graph show. A page's dynamic sidecar
// (.daemon/pages/.state/**) and trigger dir (.daemon/pages/.triggers/**) stay dot-prefixed,
// so they're still noise (correct — their churn shouldn't bump the tree).
export const isDaemonRuntimeNoise = (p: string) =>
    isDaemonMemoryNoise(p) ||
    (p.startsWith('.daemon/') &&
        !isDaemonMemoryPath(p) &&
        !isAiLinesPath(p) && // which lines an ai wrote: an open note draws them again
        p !== '.daemon/identity.md' && // the user-editable personality file — show it in the sidebar
        p !== '.daemon/PAGES.md' && // the seeded page-format guide — show it in the sidebar (explicit allowlist, not "any root .md", so future runtime files stay noise)
        !DAEMON_DEF_RE.test(p) &&
        !DAEMON_PAGE_RE.test(p))
