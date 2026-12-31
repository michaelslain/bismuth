/** Pull file paths referenced in a message's `<editor-context>` preamble (Active file / Open
 *  tabs / selection source — see app/src/chatEditorContext.ts, the exact format this mirrors), so
 *  a reader of a chat can tell whether it named a file that reader may not see. Best-effort text
 *  scan of that one fixed format, not a general parser. */
export function extractEditorContextPaths(text: string): string[] {
    const block = text.match(
        /<editor-context>([\s\S]*?)<\/editor-context>/,
    )?.[1]
    if (!block) return []
    const out: string[] = []
    const active = block.match(/^Active file: (.+)$/m)
    if (active) out.push(active[1]!.trim())
    const tabs = block.match(/^Open tabs: (.+)$/m)
    if (tabs)
        out.push(
            ...tabs[1]!
                .split(',')
                .map(s => s.trim())
                .filter(Boolean),
        )
    const refs = block.match(/^Referenced files: (.+)$/m)
    if (refs)
        out.push(
            ...refs[1]!
                .split(',')
                .map(s => s.trim())
                .filter(Boolean),
        )
    // `Active pane:` names a path only in the export-screen form; every other label is ignored.
    // Must match the producer: EXPORT_PANE_LABEL in app/src/chat/paneContextLabel.ts
    const pane = block.match(/^Active pane: export options for (.+)$/m)
    if (pane) out.push(pane[1]!.trim())
    const sel = block.match(/^Current selection \(from (.+)\):$/m)
    if (sel) out.push(sel[1]!.trim())
    return out
}
