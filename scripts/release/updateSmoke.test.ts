import { describe, expect, it } from 'bun:test'
import { checkSignedName, signedName } from './updateSmoke'

const sig = (file: string) =>
    Buffer.from(`untrusted comment: signature\nAAAA\ntrusted comment: timestamp:1\tfile:${file}\nBBBB\n`).toString('base64')

describe('signed test file name', () => {
    it('reads the file name out of the trusted comment', () => {
        expect(signedName(sig('Bismuth_999.0.0_linux_x64.AppImage'))).toBe('Bismuth_999.0.0_linux_x64.AppImage')
        expect(signedName('not a signature')).toBeNull()
    })
    it('passes exactly Bismuth_<version>_<suffix> and fails any other name', () => {
        const name = 'Bismuth_999.0.0_windows_x64_setup.exe'
        expect(() => checkSignedName(sig(name), '999.0.0', name)).not.toThrow()
        expect(() => checkSignedName(sig('Bismuth_0.2.0_windows_x64_setup.exe'), '999.0.0', name)).toThrow()
        expect(() => checkSignedName(sig('update.exe'), '999.0.0', 'update.exe')).toThrow()
    })
})
