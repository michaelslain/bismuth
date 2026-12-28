// app/src/chat/providerNotice.ts — whether the ai tool a chat runs on is outdated, shared by every chat.
// One module-level store: a chat's controls row asks when it opens (ProviderUpdateNotice.tsx), and the
// model dialog's ProviderBar passes on what it learns, so an update there ends the notice everywhere.
import { createSignal, untrack } from 'solid-js'
import type { ProviderStatus } from '../../../core/src/agentBackends/providerUpdates'
import { api } from '../api'

/** How long an answer that the tool is up to date holds before a chat asks again. */
export const CHECK_EVERY_MS = 6 * 60 * 60_000
/** The same for an outdated one: short, because the tool may have been updated outside the app, and
 *  cheap, because core holds the newest version for ten minutes. */
export const OUTDATED_EVERY_MS = 30_000
/** How often an update under way is asked about, once the dialog that started it is closed. */
export const UPDATING_EVERY_MS = 5_000

const [known, setKnown] = createSignal<Record<string, ProviderStatus>>({})
const checkedAt = new Map<string, number>()
const asking = new Set<string>()
const polls = new Map<string, ReturnType<typeof setTimeout>>()

/** Take in a status read elsewhere. One that did not learn the newest version changes nothing. */
export function noteProviderStatus(s: ProviderStatus, now = Date.now()): void {
    if (s.installed && !s.updating && s.latest === null) return
    if (s.updating) checkedAt.delete(s.id)
    else checkedAt.set(s.id, now)
    setKnown(k => ({ ...k, [s.id]: s }))
    followUpdate(s.id)
}

/** While `id` is updating, ask again soon. */
function followUpdate(id: string): void {
    clearTimeout(polls.get(id))
    if (untrack(known)[id]?.updating) polls.set(id, setTimeout(() => void checkProviderUpdate(id), UPDATING_EVERY_MS))
}

/** Ask whether `id` is outdated, unless the last answer still holds. A check that fails says nothing. */
export async function checkProviderUpdate(id: string, now = Date.now()): Promise<void> {
    const at = checkedAt.get(id)
    const holds = outdatedProvider(id) ? OUTDATED_EVERY_MS : CHECK_EVERY_MS
    if (asking.has(id) || (at !== undefined && now - at < holds)) return
    asking.add(id)
    try {
        noteProviderStatus(await api.provider(id, true), now)
    } catch {
        // no such route (the in-process backend), or a backend that restarts in the middle of an update
        followUpdate(id)
    } finally {
        asking.delete(id)
    }
}

/** The status of `id` when it is known to be outdated, else null. A copy that comes with another app
 *  is left out: that app updates it, and the person can do nothing about it. */
export function outdatedProvider(id: string): ProviderStatus | null {
    const s = known()[id]
    return s?.installed && s.newer && !s.updating && !s.byApp ? s : null
}

/** Tests and stories only: forget every answer. */
export function resetProviderNotice(): void {
    for (const t of polls.values()) clearTimeout(t)
    polls.clear()
    checkedAt.clear()
    asking.clear()
    setKnown({})
}
