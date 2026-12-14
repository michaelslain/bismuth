import { describe, expect, it } from 'bun:test'
import { mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { writeStub } from './stubHelper'

describe('writeStub', () => {
    it('writes an executable shell script that exits 1', () => {
        const dir = mkdtempSync(join(tmpdir(), 'stub-'))
        try {
            const out = writeStub(join(dir, 'helper'), { executable: false })
            expect(readFileSync(out, 'utf8')).toBe('#!/bin/sh\nexit 1\n')
            expect(statSync(out).mode & 0o111).not.toBe(0)
            expect(spawnSync(out).status).toBe(1)
        } finally {
            rmSync(dir, { recursive: true, force: true })
        }
    })

    it('compiles a real executable that exits 1, as Windows needs', () => {
        const dir = mkdtempSync(join(tmpdir(), 'stub-'))
        try {
            const out = writeStub(join(dir, 'helper-bin'), {
                executable: true,
                scratchDir: dir,
            })
            // a compiled file, not a script: no shebang, and a real binary's size
            expect(readFileSync(out).subarray(0, 2).toString()).not.toBe('#!')
            expect(statSync(out).size).toBeGreaterThan(10_000)
            expect(spawnSync(out).status).toBe(1)
        } finally {
            rmSync(dir, { recursive: true, force: true })
        }
    })
})
