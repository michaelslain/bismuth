// core/src/aiLines/place.ts: where the marks of a note are kept, by itself so the app and the watcher can ask.

/** One ledger (spans.ts) per note that holds a line of the AI's. Not in the backup: every save rewrites it. */
export const AI_LINES_DIR = '.daemon/state/ai-lines'

/** Whether the vault-relative `path` is a ledger. */
export const isAiLinesPath = (path: string): boolean => path.startsWith(`${AI_LINES_DIR}/`) && path.endsWith('.json')
