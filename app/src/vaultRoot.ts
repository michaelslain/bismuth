// The absolute path of the vault this window's backend serves, without a trailing slash.
import { api } from './api'

/** A reader of the vault root that keeps a successful answer. A failed or empty answer is '' and
 *  the next call asks again. */
export function vaultRootReader(
    read: () => Promise<{ vault: string }>,
): () => Promise<string> {
    let cached: Promise<string> | undefined
    return () =>
        (cached ??= read()
            .then(i => i.vault.replace(/\/+$/, ''))
            .catch(() => '')
            .then(root => {
                if (!root) cached = undefined
                return root
            }))
}

export const vaultRoot = vaultRootReader(() => api.terminalInfo())
