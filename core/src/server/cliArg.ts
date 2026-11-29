// core/src/server/cliArg.ts

export function cliArg(name: string): string | undefined {
    const i = Bun.argv.indexOf(`--${name}`)
    return i >= 0 ? Bun.argv[i + 1] : undefined
}
