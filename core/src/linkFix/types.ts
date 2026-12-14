// core/src/linkFix/types.ts
// The shapes of the `links` base source: a problem (a broken link, or a note with no links either
// way), the fix suggested for it, and the handle a row carries so the app can accept or refuse it.

export type LinkProblemKind = 'broken link' | 'lonely note'

export type LinkFix =
    /** Point the link at this file: a vault-relative path with its extension. */
    | { kind: 'retarget'; to: string }
    /** Make the missing note at this path. */
    | { kind: 'create'; path: string }
    /** Keep the words, drop the brackets. */
    | { kind: 'unlink' }
    /** A lonely note: name this file in its `related` property. */
    | { kind: 'relate'; to: string }
    /** Nothing needs fixing. */
    | { kind: 'leave' }

export type LinkProblem = {
    /** `linkProblemId(path, target)`. */
    id: string
    kind: LinkProblemKind
    /** The note holding the problem. */
    path: string
    /** The link as written, without its alias or `#heading`; '' for a lonely note. */
    target: string
    /** 1-based line of the first occurrence. */
    line?: number
    /** Every occurrence is an embed (`![[target]]`). */
    embed?: boolean
}

export type LinkSuggestion = {
    id: string
    fix: LinkFix
    reason: string
    by: 'bismuth' | 'ai'
}

/** What undoing an accepted fix needs: the file's text on either side of it. `before: null` means
 *  the fix created the file. An undo applies only while the file still reads `after`. */
export type LinkUndo = { path: string; before: string | null; after: string }

/** `Row.linkFix`: marks a row as a problem rather than a note, so nothing writes to it as a note. */
export type LinkFixHandle = {
    id: string
    problem: LinkProblemKind
    target: string
    fix?: LinkFix
    by?: LinkSuggestion['by']
    ignored: boolean
    /** The ai may not read this note, so no fix is ever asked for it. */
    noAi?: true
    /** An ai turn already tried this problem and suggested nothing. */
    tried?: true
}
