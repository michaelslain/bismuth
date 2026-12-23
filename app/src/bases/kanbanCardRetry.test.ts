// A kanban card whose write failed: it shows what the note holds, and the same pick writes again.
import { expect, test } from 'bun:test'
import { join } from 'node:path'

test('a failed write takes its value off the card, and picking it again writes it', async () => {
    const run = Bun.spawn(
        [process.execPath, '--conditions=browser', join(import.meta.dir, '_kanbanCardRetry.ts')],
        { cwd: join(import.meta.dir, '..', '..'), stdout: 'pipe', stderr: 'pipe' },
    )
    const [stdout, stderr] = await Promise.all([new Response(run.stdout).text(), new Response(run.stderr).text()])
    const line = stdout.split('\n').find(l => l.startsWith('RESULT '))
    if (!line) throw new Error(stderr)
    expect(JSON.parse(line.slice(7))).toEqual({ afterFailure: '2', writes: [7, 7], afterRetry: '7' })
}, 60_000)
