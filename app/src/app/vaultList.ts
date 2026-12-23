// A short list of paths this device remembers for one vault, in localStorage.

type Store = Pick<Storage, 'getItem' | 'setItem'>

export type VaultListName = 'inbox.seen' | 'inbox.closed'

export const vaultListKey = (name: VaultListName, vault: string) => `bismuth.${name}::${vault}`

/** The list, or null when none was ever kept (or it cannot be read). */
export function readVaultList(name: VaultListName, vault: string, store: Store = localStorage): string[] | null {
    try {
        const raw = store.getItem(vaultListKey(name, vault))
        const list: unknown = raw === null ? null : JSON.parse(raw)
        return Array.isArray(list) ? list.filter((p): p is string => typeof p === 'string') : null
    } catch {
        return null
    }
}

/** False when the list could not be kept. */
export function writeVaultList(name: VaultListName, vault: string, list: readonly string[], store: Store = localStorage): boolean {
    try {
        store.setItem(vaultListKey(name, vault), JSON.stringify(list))
        return true
    } catch {
        return false
    }
}
