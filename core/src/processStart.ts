// Tells one process from a later one that got the same id.
import { readFile } from 'node:fs/promises'

/** When the OS says `pid` started, as an opaque string; null when it cannot say. A reused pid has
 *  another start time, so the two together name one process. */
export async function processStart(pid: number): Promise<string | null> {
    try {
        if (process.platform === 'linux') {
            const stat = await readFile(`/proc/${pid}/stat`, 'utf-8')
            const boot = await readFile(
                '/proc/sys/kernel/random/boot_id',
                'utf-8',
            )
            // Field 22. The command name (field 2) may hold spaces, so count from its paren.
            const ticks = stat.slice(stat.lastIndexOf(')') + 2).split(' ')[19]
            return `${boot.trim()}:${ticks}`
        }
        // Fixed locale and zone, so the same process always reads the same.
        const proc = Bun.spawn(['ps', '-o', 'lstart=', '-p', String(pid)], {
            stdout: 'pipe',
            stderr: 'ignore',
            env: { ...process.env, LC_ALL: 'C', TZ: 'UTC' },
        })
        const text = (await new Response(proc.stdout).text()).trim()
        await proc.exited
        return text || null
    } catch {
        return null
    }
}
