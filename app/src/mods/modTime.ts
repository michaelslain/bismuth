// app/src/mods/modTime.ts: the time a mod was switched off, as the mods page prints it. No framework imports.

const two = (n: number) => String(n).padStart(2, '0')

/** `HH:MM` when `iso` falls on the same local day as `now`, otherwise `YYYY-MM-DD HH:MM`. */
export function faultTime(iso: string, now: Date): string {
    const d = new Date(iso)
    const hm = `${two(d.getHours())}:${two(d.getMinutes())}`
    const sameDay =
        d.getFullYear() === now.getFullYear() &&
        d.getMonth() === now.getMonth() &&
        d.getDate() === now.getDate()
    if (sameDay) return hm
    return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())} ${hm}`
}
