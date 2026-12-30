// core/src/toolEdit.ts
// What a file tool of Claude Code leaves in a file, worked out from its input. The checks of a write of settings ask it
// (settingsGuard.ts, agentWriteGuard.ts).

const unixLines = (text: string) => text.replaceAll('\r\n', '\n')

/** The text that a call of a file tool leaves in a file that has `text`, as Claude Code writes it. Undefined when that cannot
 *  be told: the tool fails, or matches in a way not worked out here (it also finds an old text that differs in its quotes). */
export function textAfter(tool: string, input: Record<string, unknown>, text: string): string | undefined {
    if (tool === 'Write') return typeof input.content === 'string' ? input.content : undefined
    const edits = tool === 'Edit' ? [input] : tool === 'MultiEdit' && Array.isArray(input.edits) ? (input.edits as unknown[]) : undefined
    if (!edits?.length) return undefined
    return edits.reduce<string | undefined>((at, edit) => {
        const { old_string, new_string, replace_all } = (edit ?? {}) as Record<string, unknown>
        if (at === undefined || typeof old_string !== 'string' || typeof new_string !== 'string') return undefined
        if (old_string === '') return at.trim() === '' ? new_string : undefined
        const old = unixLines(old_string)
        const [, ...rest] = at.split(old)
        if (rest.length === 0 || (rest.length > 1 && replace_all !== true)) return undefined
        // a line that is taken out goes with its end
        const from = new_string === '' && !old.endsWith('\n') && at.includes(`${old}\n`) ? `${old}\n` : old
        return replace_all === true ? at.split(from).join(unixLines(new_string)) : at.replace(from, () => unixLines(new_string))
    }, unixLines(text))
}
