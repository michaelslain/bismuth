import { chatInstructions } from '../chatInstructions'
import { PERSONALITY_CHARS, SMALL_WINDOW_PERSONALITY_CHARS } from '../chatPersonaNote'

/** A Claude chat's system prompt: Claude Code's own preset with the instructions every backend
 *  shares (chatInstructions.ts) appended. */
export function claudeChatSystemPrompt(
    cwd: string,
    lineRefNote = '',
    personalityChars = PERSONALITY_CHARS,
): { type: 'preset'; preset: 'claude_code'; append: string } {
    return {
        type: 'preset',
        preset: 'claude_code',
        append: chatInstructions(cwd, lineRefNote, personalityChars),
    }
}

/** The `lean` tier's system prompt: the instructions every backend shares plus the working
 *  directory, in place of Claude Code's preset (8.4k characters, over a 8192 window's room once the
 *  Bismuth MCP server's own instructions are counted: claudeBudget.ts). */
export function claudeSmallWindowSystemPrompt(
    cwd: string,
    lineRefNote = '',
): string {
    return `${chatInstructions(cwd, lineRefNote, SMALL_WINDOW_PERSONALITY_CHARS)}\n\nWorking directory: ${cwd}`
}
