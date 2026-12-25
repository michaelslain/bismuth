import { syntheticBaseFile, type BaseConfig, type Row, type ViewConfig, type ViewResult } from '../../../core/src/bases/types'

/** What a chart or tree view takes for rows stored in a base: every key a column, in order. */
export function storedView(
    notes: Record<string, unknown>[],
    view: ViewConfig,
    config: Partial<BaseConfig> = {},
): { result: ViewResult; config: BaseConfig } {
    const rows: Row[] = notes.map((note, index) => ({
        file: syntheticBaseFile('Sample.base.jsonl'),
        note,
        formula: {},
        index,
    }))
    const columns = [...new Set(notes.flatMap(n => Object.keys(n)))].map(k => `note.${k}`)
    return {
        result: { view, columns, groups: [{ key: null, rows }], summaries: {} } as unknown as ViewResult,
        config: { view, ...config },
    }
}
