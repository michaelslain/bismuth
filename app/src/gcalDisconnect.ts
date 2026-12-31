// The "Disconnect Google Calendar" command: a disconnect waits for a running sync, so a toast says it is under way until
// it ends. The call is injected so a test needs no network.
import { dismissToast, pushFailureToast, pushToast } from './ui/toastStore'

export async function disconnectGcal(disconnect: () => Promise<void>): Promise<void> {
    const progress = pushToast('Disconnecting from Google Calendar…', { ttl: 0 })
    try {
        await disconnect()
        pushToast('Disconnected from Google Calendar')
    } catch (e) {
        pushFailureToast(`Disconnect failed: ${(e as Error).message}`, e)
    } finally {
        dismissToast(progress) // the result is a toast of its own: it shows also when this one was closed meanwhile
    }
}
