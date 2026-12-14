import { expect, test } from 'bun:test'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { verifyMinisign } from './minisign'
import { makeTestKey, signFile } from '../test/minisignHelper'
import { tempDir } from '../test/helpers'

const dir = tempDir('minisign-')
const file = join(dir, 'payload.bin')
writeFileSync(file, Buffer.from('bismuth release bytes '.repeat(5000)))
const key = makeTestKey()
const sig = signFile(key, file)
const decode = (t: string) => Buffer.from(t, 'base64').toString('utf8')
const encode = (t: string) => Buffer.from(t).toString('base64')

test('a file signed by the key verifies', async () => {
    expect(await verifyMinisign(file, sig, key.publicKeyText)).toBe(true)
})

test('one changed byte fails', async () => {
    const other = join(dir, 'changed.bin')
    const bytes = Buffer.from('bismuth release bytes '.repeat(5000))
    bytes[777] ^= 1
    writeFileSync(other, bytes)
    expect(await verifyMinisign(other, sig, key.publicKeyText)).toBe(false)
})

test('a changed trusted comment fails', async () => {
    const edited = encode(decode(sig).replace('timestamp:1', 'timestamp:2'))
    expect(await verifyMinisign(file, edited, key.publicKeyText)).toBe(false)
})

test('another key fails, even with a matching key id', async () => {
    const other = makeTestKey()
    expect(await verifyMinisign(file, sig, other.publicKeyText)).toBe(false)
    // same key id, different key bytes
    const forged = decode(other.publicKeyText).split('\n')
    const body = Buffer.from(forged[1], 'base64')
    key.keyId.copy(body, 2)
    forged[1] = body.toString('base64')
    expect(await verifyMinisign(file, sig, encode(forged.join('\n')))).toBe(false)
})

test('malformed input is false, never a throw', async () => {
    for (const bad of ['', 'not base64 !!', encode('hello'), encode('untrusted comment: x\n')])
        expect(await verifyMinisign(file, bad, key.publicKeyText)).toBe(false)
    expect(await verifyMinisign(file, sig, '')).toBe(false)
    expect(await verifyMinisign(join(dir, 'missing'), sig, key.publicKeyText)).toBe(false)
    const lines = decode(sig).split('\n')
    lines[1] = lines[1].slice(0, -8)
    expect(await verifyMinisign(file, encode(lines.join('\n')), key.publicKeyText)).toBe(false)
})

test('the legacy non-prehashed form is refused', async () => {
    const lines = decode(sig).split('\n')
    const body = Buffer.from(lines[1], 'base64')
    body.write('Ed', 0, 'latin1')
    lines[1] = body.toString('base64')
    expect(await verifyMinisign(file, encode(lines.join('\n')), key.publicKeyText)).toBe(false)
})
