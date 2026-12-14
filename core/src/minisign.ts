// core/src/minisign.ts — checks a minisign signature the way Tauri's updater signs releases
// (`tauri signer sign`): the .sig text and the public key text are each base64 of a minisign file.
// A signature file is four lines:
//   untrusted comment: …
//   <base64: 'ED' + 8-byte key id + 64-byte ed25519 signature over BLAKE2b-512(file)>
//   trusted comment: <text>
//   <base64: 64-byte ed25519 signature over (the 64 signature bytes + the trusted comment text)>
// A public key file is `untrusted comment: …` then base64 of 'Ed' + 8-byte key id + 32-byte key.
// The updater installs only bytes this function accepts, so it answers false for anything it cannot
// parse or check, and never throws.
import { createHash, createPublicKey, verify } from 'node:crypto'
import { createReadStream } from 'node:fs'

const SPKI_ED25519_PREFIX = Buffer.from('302a300506032b6570032100', 'hex')
const TRUSTED = 'trusted comment: '

function lines(text: string): string[] {
    return text.split('\n').map(l => l.replace(/\r$/, ''))
}

/** The minisign file a Tauri `.sig` or public key text holds: it is base64 of the file itself. */
function unwrap(text: string): string | null {
    const t = text.trim()
    if (!t || !/^[A-Za-z0-9+/=\s]+$/.test(t)) return null
    const out = Buffer.from(t, 'base64').toString('utf8')
    return out.startsWith('untrusted comment:') ? out : null
}

/** The `file:` name in a signature's trusted comment. Trust it only after verifyMinisign passed. */
export function signedFileName(signatureText: string): string | null {
    const sig = unwrap(signatureText)
    const line = sig ? lines(sig)[2] : undefined
    if (!line?.startsWith(TRUSTED)) return null
    return /(?:^|\t)file:([^\t]+)$/.exec(line.slice(TRUSTED.length))?.[1] ?? null
}

function b64(line: string | undefined, len: number): Buffer | null {
    if (!line || !/^[A-Za-z0-9+/]+={0,2}$/.test(line.trim())) return null
    const b = Buffer.from(line.trim(), 'base64')
    return b.length === len ? b : null
}

function key(raw: Buffer) {
    return createPublicKey({ key: Buffer.concat([SPKI_ED25519_PREFIX, raw]), format: 'der', type: 'spki' })
}

function blake2b(file: string): Promise<Buffer> {
    return new Promise((resolve, reject) => {
        const h = createHash('blake2b512')
        const s = createReadStream(file)
        s.on('data', c => h.update(c))
        s.on('error', reject)
        s.on('end', () => resolve(h.digest()))
    })
}

/** True only when `signatureText` is a valid signature of `file`'s bytes by the key in
 *  `publicKeyText`: same key id, valid signature over the file, valid signature over the trusted
 *  comment. Streams the file. */
export async function verifyMinisign(file: string, signatureText: string, publicKeyText: string): Promise<boolean> {
    try {
        const sig = unwrap(signatureText)
        const pub = unwrap(publicKeyText)
        if (!sig || !pub) return false
        const s = lines(sig)
        const p = lines(pub)
        const sigBody = b64(s[1], 74)
        const globalSig = b64(s[3], 64)
        const pubBody = b64(p[1], 42)
        if (!sigBody || !globalSig || !pubBody) return false
        if (!s[2]?.startsWith(TRUSTED)) return false
        if (sigBody.subarray(0, 2).toString('latin1') !== 'ED') return false
        if (pubBody.subarray(0, 2).toString('latin1') !== 'Ed') return false
        if (!sigBody.subarray(2, 10).equals(pubBody.subarray(2, 10))) return false
        const pk = key(pubBody.subarray(10))
        const fileSig = sigBody.subarray(10)
        const trusted = Buffer.from(s[2].slice(TRUSTED.length), 'utf8')
        if (!verify(null, Buffer.concat([fileSig, trusted]), pk, globalSig)) return false
        return verify(null, await blake2b(file), pk, fileSig)
    } catch {
        return false
    }
}
