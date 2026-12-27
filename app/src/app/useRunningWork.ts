// Gathers what this window knows is running into the one list the status bar shows, and ends the merges
// whose PDF is no longer open anywhere.
import { createEffect, createMemo, type Accessor } from 'solid-js'
import { api } from '../api'
import { busyChatIds } from '../chat/chatActivity'
import { runningWork, type RunningJob } from '../running/runningWork'
import { endClosedMerges, mergesUnderWay } from '../running/mergeMatches'
import { slowSaves } from '../running/savesUnderWay'
import { createTranscriptionFeed } from '../running/transcriptionsUnderWay'
import { ANNOTATE_PREFIX } from '../tabIds'

export function useRunningWork(deps: {
    /** Every content id open as a tab or pane. */
    openContents: Accessor<readonly string[]>
    /** Moves on every change of the vault. */
    changed: Accessor<unknown>
    /** The name a chat goes by and the page that shows it. */
    chat: (chatId: string) => { name: string; content: string }
}): Accessor<RunningJob[]> {
    const transcriptions = createTranscriptionFeed({ fetch: () => api.transcribeJobs(), changed: deps.changed })
    createEffect(() => {
        const open = new Set(deps.openContents())
        endClosedMerges(file => open.has(file) || open.has(ANNOTATE_PREFIX + file))
    })
    return createMemo(() =>
        runningWork({
            chats: busyChatIds().map(deps.chat),
            transcriptions: transcriptions(),
            merges: mergesUnderWay().map(m => ({ file: m.file, done: m.progress?.done ?? 0, total: m.progress?.total ?? 0 })),
            saves: slowSaves(),
        }),
    )
}
