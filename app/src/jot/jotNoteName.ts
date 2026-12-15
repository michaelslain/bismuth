/** The `jot.note` setting as a name to show: `[[notes/Ideas|x]]` and `notes/Ideas.md` are `Ideas`. */
export function jotNoteName(ref: string): string {
    const target = ref.trim().replace(/^\[\[|\]\]$/g, '').split('|')[0]
    return target.split('/').pop()!.replace(/\.md$/i, '').trim() || 'Inbox'
}
