// app/src/saveSettings.ts
// Sends changed settings to the server, and says so when they could not be saved: the store already shows
// the change, so nothing else tells the person that `.settings` does not have it.
import { pushFailureToast } from './ui/toastStore'

const saveChanges = async (
    changes: readonly { path: string[]; value: unknown }[],
    save: (path: string[], value: unknown) => Promise<void>,
): Promise<void> => {
    const results = await Promise.allSettled(changes.map(({ path, value }) => save(path, value)))
    // one cause fails them all, so one toast speaks for them
    const failed = results.find(r => r.status === 'rejected')
    if (failed) pushFailureToast(`Could not save a setting: ${(failed.reason as Error).message}`, failed.reason)
}

export default saveChanges
