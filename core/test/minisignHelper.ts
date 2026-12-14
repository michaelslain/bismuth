// A throwaway minisign signer for tests, in the format `tauri signer sign` writes: nothing here
// touches a real release key. Shared by minisign.test.ts and releaseUpdate.test.ts.
import { createHash, generateKeyPairSync, randomBytes, sign, type KeyObject } from 'node:crypto'
import { readFileSync } from 'node:fs'

export type TestKey = { publicKeyText: string; keyId: Buffer; privateKey: KeyObject }

const b64 = (s: string | Buffer) => Buffer.from(s).toString('base64')

export function makeTestKey(): TestKey {
    const { publicKey, privateKey } = generateKeyPairSync('ed25519')
    const raw = (publicKey.export({ format: 'der', type: 'spki' }) as Buffer).subarray(-32)
    const keyId = randomBytes(8)
    const body = Buffer.concat([Buffer.from('Ed'), keyId, raw])
    const text = `untrusted comment: minisign public key: ${keyId.toString('hex').toUpperCase()}\n${body.toString('base64')}\n`
    return { publicKeyText: b64(text), keyId, privateKey }
}

/** The text a `.sig` file holds (base64 of a four-line minisign signature) for `bytes`. */
export function signBytes(key: TestKey, bytes: Buffer, trusted = 'timestamp:1 file:test'): string {
    const digest = createHash('blake2b512').update(bytes).digest()
    const fileSig = sign(null, digest, key.privateKey)
    const global = sign(null, Buffer.concat([fileSig, Buffer.from(trusted)]), key.privateKey)
    const body = Buffer.concat([Buffer.from('ED'), key.keyId, fileSig])
    return b64(
        `untrusted comment: signature from tauri secret key\n${body.toString('base64')}\ntrusted comment: ${trusted}\n${global.toString('base64')}\n`,
    )
}

export function signFile(key: TestKey, file: string, trusted?: string): string {
    return signBytes(key, readFileSync(file), trusted)
}
