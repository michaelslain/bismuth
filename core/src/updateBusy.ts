// core/src/updateBusy.ts
// Whether quitting the app now would cut work short: an agent session open in an app terminal
// (relay.ts; the relaunch closes every terminal) or a chat reply streaming in this backend
// (chat/registry.ts). An automatic update waits while it is true.
import { snapshot } from './relay'
import { sessions as chatSessions } from './chat/registry'

export function updateBusy(): boolean {
    if (snapshot().sessions.length > 0) return true
    for (const s of chatSessions.values()) if (s.turnActive) return true
    return false
}
