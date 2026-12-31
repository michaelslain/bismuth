#!/usr/bin/env bun
// SessionEnd hook, best-effort: drop this terminal-tab session from the agents graph NOW (on real
// exits), instead of waiting for the whole pane to close. `clear`/`compact` keep Claude running in
// this terminal (a fresh session re-registers via SessionStart), so we must NOT drop the node for
// those.
import { hook, postRelay } from '../lib/report.ts'

hook(async input => {
    const reason = String(input.reason ?? '')
    if (input.session_id && reason !== 'clear' && reason !== 'compact')
        await postRelay('/relay/session/end', { sessionId: input.session_id })
})
