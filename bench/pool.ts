/** Run `f` over `items` on up to `workers` at once, at least one. */
export async function pool<T>(items: T[], workers: number, f: (x: T, i: number) => Promise<void>) {
    let next = 0
    await Promise.all(
        Array.from({ length: Math.max(1, Math.min(workers, items.length)) }, async () => {
            for (;;) {
                const i = next++
                if (i >= items.length) return
                await f(items[i]!, i)
            }
        }),
    )
}
