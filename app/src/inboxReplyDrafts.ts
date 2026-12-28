// app/src/inboxReplyDrafts.ts
// Unsent replies to inbox pages, by the key their field is kept under (the page's path). Outside the
// field: a page that changes under it mounts it again, and a tab in the background has none mounted.
import { createStore } from 'solid-js/store'

const [drafts, setDrafts] = createStore<Record<string, string>>({})

/** The unsent text kept under `key`, '' for none. Reactive. */
export const replyDraft = (key: string): string => drafts[key] ?? ''

export const setReplyDraft = (key: string, text: string): void => setDrafts(key, text)

/** Whether any page holds an unsent reply. */
export const anyReplyDraft = (): boolean => Object.values(drafts).some(t => t.trim() !== '')
