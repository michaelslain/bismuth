// The gate fakeOpencodeV2.ts asks before it starts and before it answers a request (FAKE_OPENCODE_GATE).
// A test holds a point, waits until the stand-in is there, acts, and releases it, so what it tests never
// depends on a delay.

export type HoldGate = {
    url: string
    /** Every point matching `point` waits from now on. Resolves once the first one is waiting. */
    hold(point: RegExp): { reached: Promise<void>; release(answer?: 'ok' | 'fail'): void }
    /** Let everything through, what a failed test left waiting included. */
    releaseAll(): void
    stop(): void
}

export function startHoldGate(): HoldGate {
    type Hold = { point: RegExp; arrived: () => void; open: PromiseWithResolvers<string> }
    const holds = new Set<Hold>()
    const server = Bun.serve({
        hostname: '127.0.0.1',
        port: 0,
        idleTimeout: 0,
        async fetch(req) {
            const at = await req.text()
            const hold = [...holds].find(h => h.point.test(at))
            if (!hold) return new Response('ok')
            hold.arrived()
            return new Response(await hold.open.promise)
        },
    })
    return {
        url: `http://127.0.0.1:${server.port}/`,
        hold(point) {
            const reached = Promise.withResolvers<void>()
            const open = Promise.withResolvers<string>()
            const hold: Hold = { point, arrived: reached.resolve, open }
            holds.add(hold)
            return {
                reached: reached.promise,
                release(answer = 'ok') {
                    holds.delete(hold)
                    open.resolve(answer)
                },
            }
        },
        releaseAll() {
            for (const h of holds) h.open.resolve('ok')
            holds.clear()
        },
        stop: () => void server.stop(true),
    }
}
