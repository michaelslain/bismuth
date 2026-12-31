// core/src/schema/types.ts
export type Severity = 'error' | 'warning' | 'info'

export type PropertyType =
    | 'string'
    | 'number'
    | 'boolean'
    | 'date'
    | 'datetime'
    | 'file'
    | 'icon'
    | 'keybind'
    // A daemon cron's five-field schedule, checked the way the daemon parses it (cronSchema.ts).
    | 'cron'
    // A daemon cron's timeout: whole seconds, or `none`.
    | 'timeout'
    // A path. `only` narrows completion to directories or files; omit for both.
    // `scope` selects the completion root: omitted = the vault tree; "templates" = the
    // configured templates folder (files only); "fs" = the real filesystem (absolute or
    // "~"-relative), for paths OUTSIDE the vault.
    // `pages`: words the key takes instead of a path (homePage's `inbox`), offered first.
    // Validated leniently (any string) — the value may name a path that doesn't exist yet.
    | { kind: 'path'; only?: 'dir' | 'file'; scope?: 'templates' | 'fs'; pages?: readonly string[] }
    | {
          kind: 'enum'
          values: string[]
          caseInsensitive?: boolean
          allowPrefixes?: string[]
      }
    // A design token's value, checked by the token registry (core/src/theme/designTokens.ts).
    // `token` is the registry key (the CSS custom property name without `--`).
    | { kind: 'token'; token: string }
    | { kind: 'list'; item?: PropertyType }
    // `values`: an open map (empty `fields`) whose every value is checked against this type.
    | { kind: 'object'; fields: Schema; values?: PropertyType }

export interface SchemaEntry {
    type: PropertyType
    required?: boolean
    default?: unknown
    doc?: string
    min?: number
    max?: number
    /** A key or password: an AI session is told that it is set, never what it is (settingsSecrets.ts). */
    secret?: boolean
}

export type Schema = Record<string, SchemaEntry>

export interface Diagnostic {
    path: string[]
    severity: Severity
    message: string
    suggestions?: string[]
}

export interface ValidateContext {
    resolveLink?: (target: string) => boolean
}

export type ValidateMode = 'frontmatter' | 'settings'
