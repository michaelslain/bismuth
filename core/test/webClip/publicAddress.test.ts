import { describe, expect, test } from 'bun:test'
import { isPublicAddress } from '../../src/webClip/publicAddress'

describe('isPublicAddress', () => {
    const refused = [
        '0.0.0.0',
        '127.0.0.1',
        '127.255.255.254',
        '10.1.2.3',
        '172.16.0.1',
        '172.31.255.255',
        '192.168.1.1',
        '169.254.169.254',
        '100.64.0.1',
        '100.127.255.255',
        '224.0.0.1',
        '239.255.255.255',
        '240.0.0.1',
        '255.255.255.255',
        '192.0.0.1',
        '192.0.2.5',
        '198.18.0.1',
        '198.19.255.255',
        '198.51.100.7',
        '203.0.113.9',
        '::',
        '::1',
        'fc00::1',
        'fd12:3456::1',
        'fe80::1',
        'fe80::1%en0',
        'febf::1',
        'ff02::1',
        '2001:db8::1',
        '2001::1',
        '2001:2::1',
        '100::1',
        '::ffff:127.0.0.1',
        '::ffff:7f00:1',
        '::ffff:10.0.0.1',
        '::ffff:a00:1',
        '::10.0.0.1',
        '::7f00:1',
        '64:ff9b::7f00:1',
        '64:ff9b::10.0.0.1',
        '64:ff9b:1::1',
        '2002:7f00:1::1',
        '2002:a00:1::',
        '2002:c0a8:101::1',
        '[::1]',
        'not an address',
        '',
    ]
    const accepted = [
        '8.8.8.8',
        '1.1.1.1',
        '93.184.216.34',
        '172.15.255.255',
        '172.32.0.1',
        '100.63.255.255',
        '100.128.0.1',
        '198.17.255.255',
        '198.20.0.1',
        '223.255.255.255',
        '2606:4700:4700::1111',
        '2a00:1450:4009::200e',
        '::ffff:8.8.8.8',
        '::ffff:808:808',
        '64:ff9b::808:808',
        '2002:808:808::1',
        '[2606:4700:4700::1111]',
    ]
    test.each(refused)('refuses %p', ip => expect(isPublicAddress(ip)).toBe(false))
    test.each(accepted)('accepts %p', ip => expect(isPublicAddress(ip)).toBe(true))

    test('literal hosts in any spelling the URL parser accepts are judged by their parsed form', () => {
        for (const host of [
            'http://2130706433/',
            'http://0x7f.1/',
            'http://0177.0.0.1/',
            'http://[::ffff:127.0.0.1]/',
            'http://127.1/',
        ]) {
            const parsed = new URL(host).hostname
            expect(isPublicAddress(parsed)).toBe(false)
        }
        expect(isPublicAddress(new URL('http://0x08080808/').hostname)).toBe(true)
    })
})
