import { describe, expect, test } from 'bun:test'
import {
    commandRecordText,
    translateSdkMessage,
} from '../src/chat/translate'

describe('commandRecordText', () => {
    test('a bare command record replays as the command typed', () => {
        expect(
            commandRecordText(
                '<command-message>slido</command-message>\n<command-name>/slido</command-name>',
            ),
        ).toBe('/slido')
    })

    test('arguments follow the command', () => {
        expect(
            commandRecordText(
                '<command-message>reading</command-message>\n<command-name>/reading</command-name>\n<command-args>/Users/me/a b.pdf</command-args>',
            ),
        ).toBe('/reading /Users/me/a b.pdf')
    })

    test('the indented name-first shape the model switch writes', () => {
        expect(
            commandRecordText(
                '<command-name>/model</command-name>\n            <command-message>model</command-message>\n            <command-args>claude-sonnet-5</command-args>',
            ),
        ).toBe('/model claude-sonnet-5')
    })

    test('namespaced commands keep their namespace', () => {
        expect(
            commandRecordText(
                '<command-message>superpowers:brainstorming</command-message>\n<command-name>/superpowers:brainstorming</command-name>\n<command-args></command-args>',
            ),
        ).toBe('/superpowers:brainstorming')
    })

    test('prose that mentions the tags is left alone', () => {
        const prose = 'why does <command-name>/x</command-name> show up raw?'
        expect(commandRecordText(prose)).toBe(prose)
        const trailing =
            '<command-name>/x</command-name>\nand some prose after it'
        expect(commandRecordText(trailing)).toBe(trailing)
    })
})

test('history replays a command turn as the command, not its markup', () => {
    const frames = translateSdkMessage(
        {
            type: 'user',
            message: {
                role: 'user',
                content:
                    '<command-message>slido</command-message>\n<command-name>/slido</command-name>',
            },
        } as never,
        { live: false },
    )
    expect(frames).toEqual([{ type: 'user-message', text: '/slido' }])
})

test('history names a user message by the id it was sent under', () => {
    const msg = { type: 'user', uuid: 'm1', message: { role: 'user', content: 'go on' } } as never
    expect(translateSdkMessage(msg, { live: false })).toEqual([
        { type: 'user-message', text: 'go on', id: 'm1' },
    ])
})
