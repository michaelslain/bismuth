// The desktop behind a see-through window, for stories: a drawn picture on the root element, already
// blurred, where the real one is blurred by the window server (src-tauri/src/see_through.rs). `page`
// is the hard case, a white window with text on it right behind the app.
export const DESKTOPS = ['hills', 'page', 'white', 'black'] as const
export type Desktop = (typeof DESKTOPS)[number]

const HILLS = `<rect width="1600" height="1000" fill="url(#s)"/><circle cx="1130" cy="330" r="120" fill="#ffe1a8"/>
<path d="M0 640L330 380 610 620 900 420 1240 660 1600 470V1000H0Z" fill="#7b5a8c"/>
<path d="M0 800L280 600 700 790 1050 640 1600 820V1000H0Z" fill="#2f4a63"/>
<path d="M0 900L500 780 980 900 1600 760V1000H0Z" fill="#152733"/>`
const LINES = Array.from({ length: 22 }, (_, i) =>
    `<rect x="560" y="${190 + i * 30}" width="${500 + ((i * 137) % 260)}" height="9" fill="#333"/>`).join('')
const DRAWN: Record<Desktop, string> = {
    hills: HILLS,
    page: `${HILLS}<rect x="480" y="90" width="940" height="800" fill="#fff"/><rect x="480" y="90" width="940" height="50" fill="#dcdce0"/>${LINES}`,
    white: '<rect width="1600" height="1000" fill="#fff"/>',
    black: '<rect width="1600" height="1000" fill="#000"/>',
}

/** The desktop as a `background` value, blurred by `blur` px. Larger than the window, since a blurred
 *  drawing fades out at its own edge and a real desktop goes on. */
export function desktopBackground(desktop: Desktop, blur: number): string {
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1600 1000" preserveAspectRatio="none"><defs>
<linearGradient id="s" x2="0" y2="1"><stop stop-color="#3a6ea8"/><stop offset=".6" stop-color="#e58f7b"/></linearGradient>
<filter id="b" x="0" y="0" width="1" height="1"><feGaussianBlur stdDeviation="${blur}" edgeMode="duplicate"/></filter></defs>
<g ${blur ? 'filter="url(#b)"' : ''}>${DRAWN[desktop]}</g></svg>`
    return `url("data:image/svg+xml,${encodeURIComponent(svg)}") 50% 50% / 116% 116% no-repeat fixed`
}

/** Puts the desktop behind the page, or takes it away with null. */
export function showDesktop(desktop: Desktop | null, blur = 20): void {
    document.documentElement.style.background = desktop ? desktopBackground(desktop, blur) : ''
}
