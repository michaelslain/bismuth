// Which vault files a tool call names. Shared by the brain's most-used files (core/src/usedFilesEvidence.ts) and
// the recall replay benches, so what they count and what the benches measured stay one rule.

import { extOfPath, isCompanionable } from './fileKinds'

/** A note, or a file that can carry a companion note: an image, PDF or epub. */
export const isVaultFile = (rel: string): boolean => extOfPath(rel) === 'md' || isCompanionable(rel)
export const WRITE_TOOLS: ReadonlySet<string> = new Set(['Write', 'Edit', 'MultiEdit', 'NotebookEdit'])

/** Every vault file a tool input names, vault-relative, kept only when `has` accepts it. Paths are matched as
 *  quoted strings, shell-escaped tokens and bare tokens, absolute or vault-relative; a path through a dot
 *  folder is skipped. */
export function vaultPathsIn(input: unknown, vault: string, has: (rel: string) => boolean): string[] {
    const strings: string[] = []
    const walk = (v: unknown) => {
        if (typeof v === 'string') strings.push(v)
        else if (Array.isArray(v)) v.forEach(walk)
        else if (v && typeof v === 'object') Object.values(v).forEach(walk)
    }
    walk(input)
    // A Windows path (`C:\Users\…`) is read with forward slashes, the vault's root too, so its folders never
    // split into bare words; drive paths compare without case, as Windows does.
    const drive = /[A-Za-z]:\\[^\s"']*/g
    const slashed = (p: string) => (/^[A-Za-z]:[\\/]/.test(p) ? p.replace(/\\/g, '/') : p)
    const raw = new Set<string>()
    for (const original of strings) {
        const text = original.replace(drive, m => m.replace(/\\/g, '/'))
        raw.add(text)
        for (const m of text.matchAll(/"([^"]+)"/g)) raw.add(m[1]!)
        for (const m of text.matchAll(/'([^']+)'/g)) raw.add(m[1]!)
        for (const m of text.matchAll(/((?:[^\s"'\\]|\\ )+)/g)) raw.add(m[1]!.replace(/\\ /g, ' '))
    }
    const out = new Set<string>()
    const root = slashed(vault)
    const prefix = root.endsWith('/') ? root : `${root}/`
    const onDrive = /^[A-Za-z]:\//.test(prefix)
    const under = (p: string) => (onDrive ? p.toLowerCase().startsWith(prefix.toLowerCase()) : p.startsWith(prefix))
    for (let p of raw) {
        p = slashed(p.replace(/\\ /g, ' ').trim())
        if (!isVaultFile(p)) continue
        if (under(p)) p = p.slice(prefix.length)
        if (p.startsWith('./')) p = p.slice(2)
        if (p.split('/').some(s => s.startsWith('.'))) continue
        if (has(p)) out.add(p)
    }
    return [...out]
}
