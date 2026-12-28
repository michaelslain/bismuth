// Images for the stories that open one large (ImageViewer.stories.tsx), drawn as SVG so that they stay
// sharp at any size and need no file.

const uri = (svg: string) => `data:image/svg+xml,${encodeURIComponent(svg)}`

/** A tide chart: wide, with small lettering that only a large view makes easy to read. */
export function tideChart(): string {
    const at = (h: number) => `${100 + h * 58},${450 - Math.sin(h / 1.95 - 0.6) * 210 - Math.sin(h / 4.1) * 70}`
    const line = Array.from({ length: 97 }, (_, i) => at(i / 4)).join(' ')
    const hours = Array.from({ length: 9 }, (_, i) => i * 3)
    return uri(`<svg xmlns="http://www.w3.org/2000/svg" width="1600" height="900" viewBox="0 0 1600 900" font-family="monospace" font-size="20">
<rect width="1600" height="900" fill="#f1ead8"/>
<g stroke="#b9ae93">${hours.map(h => `<path d="M${100 + h * 58} 110V790"/>`).join('')}${[110, 280, 450, 620, 790].map(y => `<path d="M100 ${y}H1492"/>`).join('')}</g>
<polyline points="${line}" fill="none" stroke="#26415e" stroke-width="5"/>
<g fill="#26415e"><text x="100" y="70" font-size="30">tide at the harbour wall, 24 hours</text>
${hours.map(h => `<text x="${100 + h * 58}" y="830" text-anchor="middle">${String(h).padStart(2, '0')}:00</text>`).join('')}
${['4 m', '3 m', '2 m', '1 m', '0 m'].map((m, i) => `<text x="84" y="${117 + i * 170}" text-anchor="end">${m}</text>`).join('')}</g></svg>`)
}

/** A long receipt: far taller than any window. */
export function longReceipt(): string {
    const rows = Array.from({ length: 60 }, (_, i) => `<text x="40" y="${150 + i * 50}">item ${i + 1}</text><text x="560" y="${150 + i * 50}" text-anchor="end">${(3 + ((i * 7) % 23)).toFixed(2)}</text>`)
    return uri(`<svg xmlns="http://www.w3.org/2000/svg" width="600" height="3200" viewBox="0 0 600 3200" font-family="monospace" font-size="24"><rect width="600" height="3200" fill="#f1ead8"/><g fill="#33302a"><text x="40" y="80" font-size="32">receipt</text>${rows.join('')}</g></svg>`)
}
