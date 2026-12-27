// Reads the lists an agent session is given (buildAgentDeny, claudeSandboxDenyRead, sandboxDenyWrite) as Claude
// Code does, so a test names the path that must be closed and not the pattern that closes it.

/** A pattern the way the older macOS sandbox reads it, the narrower of the two: it matches the path itself, and
 *  what is in it only when the pattern ends in two stars and a third. */
export function patternSource(pattern: string): string {
    let out = ''
    for (let i = 0; i < pattern.length; i++) {
        const c = pattern[i]!
        if (pattern.startsWith('**/', i)) {
            out += '(.*/)?'
            i += 2
        } else if (c === '*') out += '[^/]*'
        else if (c === '?') out += '[^/]'
        else if (c === '[') {
            // a `]` right after the bracket is a member of the set
            const end = pattern.indexOf(']', i + (pattern[i + 1] === ']' ? 2 : 1))
            if (end < 0) out += '\\['
            else {
                out += `[${pattern.slice(i + 1, end).replace(/[\]\\^]/g, '\\$&')}]`
                i = end
            }
        } else out += c.replace(/[.+^${}()|\\\]]/g, '\\$&')
    }
    return `^${out}$`
}

const matcher = (pattern: string): RegExp => new RegExp(patternSource(pattern))
export const isPattern = (path: string): boolean => /[[\]*?]/.test(path)

/** Whether one of the sandbox paths in `list` closes `path`. */
export const holds = (list: string[], path: string): boolean =>
    list.some(p => (isPattern(p) ? matcher(p).test(path) : path === p || path.startsWith(`${p}/`)))

/** Whether a `<tool>(...)` rule closes `path`, an absolute one. A rule on a folder covers what is in it. */
export const ruled = (rules: string[], tool: 'Read' | 'Edit', path: string): boolean => {
    const patterns = rules.filter(r => r.startsWith(`${tool}(//`)).map(r => matcher(r.slice(tool.length + 2, -1)))
    for (let at = path; at.length > 1; at = at.slice(0, at.lastIndexOf('/'))) if (patterns.some(p => p.test(at))) return true
    return false
}
