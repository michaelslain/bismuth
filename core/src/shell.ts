// core/src/shell.ts — which shell runs a command, which shell a terminal opens, and how a process
// tree is stopped, per platform. Every function takes the platform (and env) as an argument so the
// Windows branch is proven by a test on any machine. POSIX answers are exactly what the call sites
// hard-coded before: `/bin/sh -c`, `$SHELL` then `/bin/sh` with `-l`, a negative-pid group kill.
import { spawnSync } from 'node:child_process'

type Env = Record<string, string | undefined>

/** argv that runs `command` through the platform's shell: `/bin/sh -c` on POSIX, `cmd.exe /d /s /c`
 *  on Windows (`ComSpec` when set). */
export function shellCommandArgv(
    command: string,
    platform: NodeJS.Platform = process.platform,
    env: Env = process.env,
): string[] {
    // `/s` strips exactly the outer quote pair, so inner quotes reach the program as written; the
    // caller passes `windowsVerbatimArguments` to Bun.spawn so they are not re-escaped for a C program.
    if (platform === 'win32') return [env.ComSpec || 'cmd.exe', '/d', '/s', '/c', `"${command}"`]
    return ['/bin/sh', '-c', command]
}

/** The shell a terminal tab opens: an explicit choice, then `$SHELL`, then the platform default
 *  (PowerShell on Windows, `/bin/sh` elsewhere). */
export function defaultTerminalShell(
    env: Env = process.env,
    platform: NodeJS.Platform = process.platform,
): string {
    return env.SHELL || (platform === 'win32' ? 'powershell.exe' : '/bin/sh')
}

/** Arguments that start `shell` the way a normal terminal does. `-l` (a login shell, so the user's
 *  profile PATH is there) on POSIX; Windows shells have no such flag, and PowerShell gets
 *  `-NoLogo` to skip its banner. */
export function terminalShellArgs(
    shell: string,
    platform: NodeJS.Platform = process.platform,
): string[] {
    if (platform !== 'win32') return ['-l']
    return /(^|[\\/])(powershell|pwsh)(\.exe)?$/i.test(shell) ? ['-NoLogo'] : []
}

/** Stop a process and everything it started. POSIX signals the process group (the child must have
 *  been spawned `detached`); Windows has no groups, so `taskkill /T` walks the tree. Never throws. */
export function killProcessTree(
    pid: number,
    platform: NodeJS.Platform = process.platform,
    run: (cmd: string, args: string[]) => unknown = (cmd, args) =>
        spawnSync(cmd, args, { stdio: 'ignore', windowsHide: true }),
    kill: (pid: number, signal: NodeJS.Signals) => void = process.kill.bind(process),
): void {
    try {
        if (platform === 'win32') run('taskkill', ['/pid', String(pid), '/T', '/F'])
        else kill(-pid, 'SIGKILL')
    } catch {
        // already gone
    }
}
