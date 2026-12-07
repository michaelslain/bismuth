// Where a plain Tab goes when the browser's default would move focus onto arbitrary chrome.
// Pure: App.tsx computes the inputs from the event and the DOM.

export type TabRoute = 'ignore' | 'stay' | 'home' | 'scope'

export function routeTab(input: {
    plainTab: boolean
    inScope: boolean
    inHome: boolean
    /** A modal dialog is open, so Tab belongs to it even when focus has fallen outside it. */
    dialogOpen?: boolean
}): TabRoute {
    if (!input.plainTab || input.inScope) return 'ignore'
    if (input.dialogOpen) return 'scope'
    if (input.inHome) return 'stay'
    return 'home'
}
