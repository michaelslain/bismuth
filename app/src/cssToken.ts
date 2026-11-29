/** A CSS custom property's value on `el` (default the root), trimmed; `fallback` when it is unset. */
export function cssToken(name: string, fallback: string, el?: Element): string {
    return getComputedStyle(el ?? document.documentElement).getPropertyValue(name).trim() || fallback
}
