/** `p`, or `late` once `ms` passes first. `p` keeps running, and a rejection that comes after the
 *  deadline is swallowed. */
export function withDeadline<T>(p: Promise<T>, ms: number): Promise<T | undefined>
export function withDeadline<T, const L>(p: Promise<T>, ms: number, late: L): Promise<T | L>
export function withDeadline<T>(p: Promise<T>, ms: number, late?: unknown): Promise<unknown> {
    p.catch(() => {})
    let timer: ReturnType<typeof setTimeout> | undefined
    const deadline = new Promise<unknown>(res => {
        timer = setTimeout(() => res(late), ms)
    })
    return Promise.race([p, deadline]).finally(() => clearTimeout(timer))
}
