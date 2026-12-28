// One vault that cannot start is logged and skipped; it takes neither the other vaults nor the
// scheduler with it, and a later reconcile starts it.
import { test, expect } from 'bun:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

test('a vault that cannot start is skipped, retried quietly and started once repaired', async () => {
    const base = mkdtempSync(join(tmpdir(), 'bismuth-broken-vault-'))
    const machine = mkdtempSync(join(tmpdir(), 'bismuth-broken-machine-'))
    try {
        const proc = Bun.spawn(['bun', join(import.meta.dir, 'brokenVaultProbe.ts'), base], {
            env: {
                ...process.env,
                HOME: machine,
                BISMUTH_HOME: machine,
                BISMUTH_RUN_DIR: machine,
                BISMUTH_DAEMON_DIR: machine,
                BISMUTH_DAEMON_IMPORT_ONLY: '1',
            },
            stdout: 'pipe',
            stderr: 'pipe',
        })
        const [out, err, code] = await Promise.all([
            new Response(proc.stdout).text(),
            new Response(proc.stderr).text(),
            proc.exited,
        ])
        expect(err).toBe('')
        expect(code).toBe(0)
        const r = JSON.parse(out)
        const count = (lines: string[], ...parts: string[]) =>
            lines.filter(l => parts.every(p => l.includes(p))).length

        expect(r.loopsStarted).toBe(true)
        expect(count(r.boot, 'Could not start the brain for', r.broken)).toBe(1)
        expect(count(r.boot, 'Vault brain started', r.good)).toBe(1)
        expect(count(r.boot, 'Vault brain started', r.gone)).toBe(1)
        expect(count(r.boot, 'Vault brain started', r.broken)).toBe(0)

        expect(count(r.reconcile, 'no longer registered', r.gone)).toBe(1)
        expect(count(r.reconcile, r.broken)).toBe(0)

        expect(count(r.repaired, 'Vault brain started', r.broken)).toBe(1)
        expect(r.made).toBe(true)
    } finally {
        rmSync(base, { recursive: true, force: true })
        rmSync(machine, { recursive: true, force: true })
    }
}, 30_000)
