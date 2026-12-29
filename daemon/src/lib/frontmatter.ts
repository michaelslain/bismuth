/**
 * The frontmatter of cron and process files, read by core's simple line parser and written so that it reads the same again.
 * Memory graph has its own typed parser.
 */
export { parseFrontmatter } from '../../../core/src/definitionHead.ts'

/** Leading characters that are unsafe for a bare (unquoted) frontmatter scalar — each one is
 *  either YAML-meaningful (`"'&*!|>%@` and the brackets `[{`) or would itself trigger the
 *  quote-stripping `unquote` above on the next read (`` ` `` included defensively alongside
 *  the two real quote characters). */
const UNSAFE_LEADING = /^["'[{&*!|>%@`]/

/**
 * `v` bare when it is safe as a plain YAML scalar AND survives `parseFrontmatter` unchanged:
 * no `:`/`#` anywhere (either would be ambiguous with this format's syntax), no unsafe leading
 * character, no leading/trailing whitespace (this parser's own `.trim()` would silently eat it
 * on the next read), not a bare YAML indicator character (`- `/`? `/`: ` or a lone leading
 * `,`/`]`/`}`, each of which makes a block a YAML alias/flow scalar to a real reader), not a
 * bare YAML scalar that would decode as boolean/null/numeric (`true`/`false`/`null`/`~`, an
 * int/float/hex/octal, `.inf`/`.nan`), and non-empty. Otherwise `JSON.stringify(v)`, which both
 * quotes and escapes it, and which `unquote` above reverses exactly via `JSON.parse`.
 */
export function frontmatterValue(v: string): string {
    if (
        v === '' ||
        v !== v.trim() ||
        v.includes(':') ||
        v.includes('#') ||
        UNSAFE_LEADING.test(v) ||
        /^[-?:,\]}](\s|$)|^[,\]}]/.test(v) ||
        /^(true|false|null|~|[-+]?(\d[\d_]*)?\.?\d+([eE][-+]?\d+)?|0x[0-9a-fA-F]+|0o[0-7]+|[-+]?\.(inf|nan))$/i.test(v)
    ) {
        return JSON.stringify(v)
    }
    return v
}
