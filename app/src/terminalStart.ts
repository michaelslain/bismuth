// app/src/terminalStart.ts
// Which ai provider a terminal tab was opened to run. Kept outside the tab's content id, so a tab
// restored after a restart is a plain shell and never starts a program by itself.
const starts = new Map<string, string>()

/** Have the terminal tab `id`, not open yet, run `provider` once its shell is up. */
export function startInTerminal(id: string, provider: string): void {
    starts.set(id, provider)
}

export function terminalStart(id: string): string | undefined {
    return starts.get(id)
}

/** The shell is up and has been given the command. */
export function clearTerminalStart(id: string): void {
    starts.delete(id)
}

/** Ask the app for a new terminal tab running `provider`, from a place that cannot reach the tabs. */
export function openProviderTerminal(provider: string): void {
    window.dispatchEvent(new CustomEvent('bismuth-open-terminal', { detail: { start: provider } }))
}
