// core/src/chatInstructions.ts
// The standing instructions every chat backend gives its agent, in one place so no backend can
// drift: how the chat renders a reply (KaTeX math), how to cite a note's lines when the editor
// shows line numbers, and, in a vault, who the agent is (the daemon: its name and personality), that the
// `bismuth` CLI is the way into Bismuth, and how the person wants to be answered. Each backend sends it through its own channel (Claude's
// system-prompt append, opencode's instructions entry, Codex's `developer_instructions`, an ACP
// agent's first prompt); core/test/chatProviders/backendContract.test.ts holds every backend to it.
import { AGENT_CLI_NOTE } from './agentCliNote'
import { CHAT_RENDERING_NOTE } from './chatRenderingNote'
import { chatAnswersNote } from './chatAnswersNote'
import { chatPersonaNote, PERSONALITY_CHARS } from './chatPersonaNote'
import { findVaultRoot } from './findVaultRoot'

/** The instructions' parts, in order, empty ones dropped. `lineRefNote` is CHAT_LINE_REF_NOTE when
 *  the editor shows line numbers, else '' (chatLineRefNote.ts). `personalityChars` is less for a model
 *  with a small window (personalityCharsFor). */
export function chatInstructionParts(cwd: string, lineRefNote = '', personalityChars = PERSONALITY_CHARS): string[] {
    const vault = findVaultRoot(cwd)
    return [
        CHAT_RENDERING_NOTE,
        lineRefNote,
        vault ? chatPersonaNote(vault, personalityChars) : '',
        vault ? AGENT_CLI_NOTE : '',
        vault ? chatAnswersNote(vault) : '',
    ].filter(Boolean)
}

/** The instructions as one text. */
export function chatInstructions(cwd: string, lineRefNote = '', personalityChars = PERSONALITY_CHARS): string {
    return chatInstructionParts(cwd, lineRefNote, personalityChars).join('\n\n')
}
