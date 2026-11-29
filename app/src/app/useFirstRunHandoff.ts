import { onMount } from 'solid-js'
import { api } from '../api'
import { isTauri } from '../platform'
import { pushToast } from '../ui/ToastHost'
import { setAgentStatus } from '../chat/agentAvailability'
import { CHAT_PREFIX } from '../tabIds'
import { deliverChatDrop, sendChatWhenReady } from '../chat/chatSessions'
import {
    restoreFirstRunHandoff,
    runFirstRunHandoff,
} from '../intro/firstRunHandoff'

export type FirstRunHandoffDeps = {
    openTool: (content: string) => void
}

/** First-run hand-off from the intro (agent choice + power-ups): see intro/firstRunHandoff.ts. */
export function useFirstRunHandoff(deps: FirstRunHandoffDeps): void {
    const { openTool } = deps
    onMount(async () => {
        // The intro's choices reach this launch from disk (Rust's `take_first_run`), since
        // localStorage written just before the relaunch may never have been flushed.
        if (isTauri()) {
            try {
                const { invoke } = await import('@tauri-apps/api/core')
                restoreFirstRunHandoff(
                    await invoke<string | null>('take_first_run'),
                    localStorage,
                )
            } catch {
                /* no hand-off file: a normal launch */
            }
        }
        runFirstRunHandoff({
            api,
            storage: localStorage,
            pushToast,
            setAgentStatus,
            openChatAndSend: text => {
                const chatId = crypto.randomUUID()
                openTool(CHAT_PREFIX + chatId)
                deliverChatDrop(chatId, { kind: 'text', text })
                sendChatWhenReady(chatId)
            },
        })
    })
}
