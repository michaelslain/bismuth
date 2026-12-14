import { test, expect, spyOn } from 'bun:test'
import { call, tryCall } from '../src/http'

// A core answers every request that lacks its owner token with a 401. The CLI turns that into one
// sentence saying it could not find the token, instead of the bare status.
const SENTENCE =
    'the running Bismuth refused the request because the CLI could not find its token — restart Bismuth, or run this command as the same user that started it'

function stub401() {
    return Bun.serve({
        port: 0,
        hostname: '127.0.0.1',
        fetch: () => new Response('owner token required', { status: 401 }),
    })
}

test('call() exits with the token sentence on a 401', async () => {
    const server = stub401()
    const errors: string[] = []
    const err = spyOn(console, 'error').mockImplementation((...a) => void errors.push(a.join(' ')))
    const exit = spyOn(process, 'exit').mockImplementation((() => {
        throw new Error('exit')
    }) as never)
    try {
        await expect(call(`http://127.0.0.1:${server.port}`, 'GET', '/version')).rejects.toThrow('exit')
        expect(exit).toHaveBeenCalledWith(1)
        expect(errors).toEqual([`error: ${SENTENCE}`])
    } finally {
        err.mockRestore()
        exit.mockRestore()
        server.stop(true)
    }
})

test('tryCall() resolves { error: 401, message } with the token sentence on a 401', async () => {
    const server = stub401()
    try {
        expect(await tryCall(`http://127.0.0.1:${server.port}`, 'GET', '/version')).toEqual({
            error: 401,
            message: SENTENCE,
        })
    } finally {
        server.stop(true)
    }
})
