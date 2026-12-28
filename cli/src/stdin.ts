let text: Promise<string> | undefined
let piped: string | undefined

/** What was piped to this command. It can be read once, and a command may run again (outsideWrite.ts). */
export function stdinText(): Promise<string> {
    return (text ??= Bun.stdin.text().then(t => (piped = t)))
}

/** {@link stdinText} once the command has read it, else undefined. */
export const pipedText = (): string | undefined => piped

/** For a command that runs again in another process: what was piped to it the first time. */
export function setPipedText(t: string): void {
    piped = t
    text = Promise.resolve(t)
}
