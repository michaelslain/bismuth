// core/src/definitionHead.ts
// How the daemon reads the settings at the top of a cron or process file, and those of a process as it goes by them. It is
// no YAML parser, so what the person is shown of a process is what this reads and not what the file looks like.

/** The settings between the `---` lines of `content` as raw strings, and the text after them. */
export function parseFrontmatter(content: string): {
    frontmatter: Record<string, string>
    body: string
} {
    const match = content.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/)
    if (!match) return { frontmatter: {}, body: content.trim() }

    const frontmatter: Record<string, string> = {}
    for (const line of match[1]!.split(/\r?\n/)) {
        const colonIdx = line.indexOf(':')
        if (colonIdx === -1) continue
        const key = line.slice(0, colonIdx).trim()
        const value = line.slice(colonIdx + 1).trim()
        frontmatter[key] = unquote(value)
    }

    return { frontmatter, body: match[2]!.trim() }
}

/** Undo the quoting `frontmatterValue` applies on write, so a caller sees the plain display
 *  value regardless of which quote style (or none) is on disk. A value wrapped in matching
 *  `"…"` is JSON-decoded (falling back to a bare strip of the two quote chars if the JSON is
 *  malformed); a value wrapped in matching `'…'` is stripped, with an escaped `''` collapsing
 *  to a literal `'` (the classic YAML single-quote escape). Anything else — including a value
 *  starting with `[`/`{` (a JSON array/object literal, e.g. `args: ["x"]`) — is returned
 *  exactly as written. */
function unquote(value: string): string {
    if (value.length >= 2 && value[0] === '"' && value.endsWith('"')) {
        try {
            return JSON.parse(value)
        } catch {
            return value.slice(1, -1)
        }
    }
    if (value.length >= 2 && value[0] === "'" && value.endsWith("'")) {
        return value.slice(1, -1).replace(/''/g, "'")
    }
    return value
}

/** What the daemon goes by in the file of a process, what it runs first (daemon/src/daemon/process.ts). */
const PROCESS_KEYS = ['command', 'args', 'cwd', 'env', 'restart', 'restartDelay', 'name'] as const

/** Whether the daemon keeps the process of this file running. */
export const isOnIn = (content: string): boolean => parseFrontmatter(content).frontmatter.enabled !== 'false'

/** The settings of a process, one to a line, each as the daemon takes it. */
export function processSettings(content: string): string {
    const { frontmatter } = parseFrontmatter(content)
    if (!frontmatter.command) return 'command: none, so nothing runs'
    // a value with a line break could look like one more setting
    const shown = (v: string) => (/[\r\n]/.test(v) ? JSON.stringify(v) : v)
    return [...PROCESS_KEYS.filter(k => Object.hasOwn(frontmatter, k)).map(k => `${k}: ${shown(frontmatter[k]!)}`), `enabled: ${isOnIn(content)}`].join('\n')
}
