import { describe, expect, test } from 'bun:test'
import { appWindowArgs } from './appWindowArgs'

describe('appWindowArgs', () => {
    test("takes the backend from the URL's ?api=", () => {
        expect(
            appWindowArgs(
                '/?api=http%3A%2F%2Flocalhost%3A5123%2F&w=abc',
                'id1',
                'http://localhost:4321',
            ),
        ).toEqual({
            label: 'bismuth-id1',
            url: '/?api=http%3A%2F%2Flocalhost%3A5123%2F&w=abc',
            api: 'http://localhost:5123',
        })
    })

    test("falls back to the opener's backend when the URL pins none", () => {
        expect(
            appWindowArgs('/?w=abc', 'id2', 'http://localhost:4321'),
        ).toEqual({
            label: 'bismuth-id2',
            url: '/?w=abc',
            api: 'http://localhost:4321',
        })
        expect(appWindowArgs('/', 'id3', 'http://localhost:4321').api).toBe(
            'http://localhost:4321',
        )
    })

    test('labels every window under the bismuth-* capability pattern', () => {
        expect(appWindowArgs('/', 'x', 'b').label.startsWith('bismuth-')).toBe(
            true,
        )
    })
})
