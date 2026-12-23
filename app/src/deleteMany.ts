// app/src/deleteMany.ts
// Delete several paths and report each outcome on its own, so one failure never costs the others
// their Undo. Settles only once every delete has.

export type Trashed = { trashPath: string; to: string; name: string }

export async function deleteMany(
    paths: readonly string[],
    del: (path: string) => Promise<{ trashPath: string }>,
): Promise<{ entries: Trashed[]; failures: { path: string; error: unknown }[] }> {
    const results = await Promise.allSettled(paths.map(async p => del(p)))
    const entries: Trashed[] = []
    const failures: { path: string; error: unknown }[] = []
    results.forEach((r, i) => {
        const path = paths[i]
        if (r.status === 'fulfilled')
            entries.push({
                trashPath: r.value.trashPath,
                to: path,
                name: path.split('/').pop()!,
            })
        else failures.push({ path, error: r.reason })
    })
    return { entries, failures }
}
