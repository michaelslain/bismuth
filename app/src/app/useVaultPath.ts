import { createSignal, onMount, type Accessor } from 'solid-js'
import { api, injectedVaultPath } from '../api'

// Vault path for the status bar's single location readout (issue #10 superseded issue #7's
// basename-only display: the whole point of this readout is the ABSOLUTE path, since the
// user may not remember which vault they opened, and the vault tree already shows the
// relative path). Fetched once from the existing GET /config (already used by the settings
// page to show how core was launched) — pure presentation of an existing backend signal, no
// new server state.
// SEEDED SYNCHRONOUSLY from what the Tauri shell already injected, then refreshed from
// GET /config. The fetch alone was not enough: it is best-effort and its failure path is
// silent, so any window where it did not land showed a bare relative path with no vault
// prefix — which reads as "the vault is the cwd" rather than "we don't know yet", and is
// exactly how this went unnoticed. Outside the bundled app there is no injected value and the
// fetch is still the only source, which is correct: dev and the browser build have no shell
// to inject one.
export function createVaultPath(): Accessor<string> {
    const [vaultPath, setVaultPath] = createSignal<string>(
        injectedVaultPath() ?? '',
    )
    onMount(() => {
        api.config()
            .then(cfg => {
                const v = cfg?.vault
                if (typeof v === 'string') setVaultPath(v)
            })
            .catch(() => {}) // best-effort — the status bar just shows a relative path on failure
    })
    return vaultPath
}
