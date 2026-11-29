import { describe, expect, test } from 'bun:test'
import { ownerOnly } from '../../src/routes/ownerOnly'
import type { Handler } from '../../src/routes/context'

const req = new Request('http://localhost/x')
const url = new URL(req.url)

describe('ownerOnly', () => {
    test('runs the handler for the owner channel', async () => {
        const handler: Handler = () => new Response('ran')
        const res = await ownerOnly({ requestChannel: () => 'owner' }, handler)(
            req,
            url,
            {} as never,
        )
        expect(await res.text()).toBe('ran')
    })

    test('answers forbidden 403 and skips the handler for any other channel', async () => {
        let ran = false
        const handler: Handler = () => {
            ran = true
            return new Response('ran')
        }
        const res = await ownerOnly({ requestChannel: () => 'agent' as never }, handler)(
            req,
            url,
            {} as never,
        )
        expect(res.status).toBe(403)
        expect(await res.text()).toBe('forbidden')
        expect(ran).toBe(false)
    })
})
