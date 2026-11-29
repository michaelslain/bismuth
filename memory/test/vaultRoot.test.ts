import { describe, expect, test } from 'bun:test'
import { join } from 'node:path'
import { vaultRootOfMemoryDir } from '../src/vaultRoot'

describe('vaultRootOfMemoryDir', () => {
    test('is two levels above the memory dir', () => {
        expect(vaultRootOfMemoryDir(join('/v', '.daemon', 'memory'))).toBe('/v')
    })
    test('ignores a trailing slash', () => {
        expect(vaultRootOfMemoryDir('/v/.daemon/memory/')).toBe('/v')
    })
})
