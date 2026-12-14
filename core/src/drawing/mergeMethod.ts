// core/src/drawing/mergeMethod.ts
// Pure helpers for a sidecar's `mergeMethod` (core/src/drawing/model.ts): what matches the pages when
// a newer version is merged into ONE PDF. `pdfMerge.method` is only the default for a file that has
// none, so a pick on one PDF is remembered without touching any other.
import { MERGE_METHODS, type MergeMethod } from '../pdfMergePlan'
import type { DrawingDoc } from './model'

/** The method this PDF was given, else `fallback` (the `pdfMerge.method` setting). An unknown value
 *  counts as absent. */
export function mergeMethodOf(doc: DrawingDoc | null, fallback: MergeMethod): MergeMethod {
    const m = doc?.mergeMethod
    return m && MERGE_METHODS.includes(m) ? m : fallback
}

/** `doc` with its merge method set. Hands `doc` back when it already holds `method`, so the annotation
 *  store records no undo step and writes nothing. Never mutates `doc`. */
export function setMergeMethod(doc: DrawingDoc, method: MergeMethod): DrawingDoc {
    if (doc.mergeMethod === method) return doc
    return { ...doc, mergeMethod: method }
}
