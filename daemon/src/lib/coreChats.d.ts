/** What one vault hides from a channel; only passed on. */
export type HiddenSet = { readonly vault: string }
export type ChatLog = { id: string; file: string; sideDir: string; agentFiles?: string[] }
export function hiddenSet(vault: string, channel: 'chat' | 'daemon'): Promise<HiddenSet>
export function chatLogs(dir: string, ids: string[]): ChatLog[]
/** The ids of the chats that hold something `set` hides, or were not held in `home`. */
export function chatsHoldingHidden(set: HiddenSet, logs: ChatLog[], opts?: { home?: string }): Promise<Set<string>>
/** The other vaults of this machine; undefined when their list cannot be read. */
export function otherVaults(root: string): string[] | undefined
/** What a press of Stop sends the agent in the person's name. */
export const STOP_NOTICE: string
/** Every vault of this machine; throws when their list cannot be read. */
export function readRegisteredVaultRoots(): string[]
/** Text as names and words are compared: one form of each letter, no case. */
export function foldText(text: string): string
