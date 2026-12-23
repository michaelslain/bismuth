/** True when the OS asks for reduced motion. False where there is no window to ask. */
export function reducedMotion(): boolean {
    return (
        typeof window !== 'undefined' &&
        !!window.matchMedia?.('(prefers-reduced-motion: reduce)').matches
    )
}
