// app/src/export/windowFonts.ts
// html2canvas lays an export out in its own frame but draws it on a canvas of the app window, so the
// letters come from the window's fonts, not the ones the document embeds. A face the window has not
// shown yet is not loaded there, and the canvas falls back to a stand-in at the real face's positions.

type Face = Pick<FontFace, 'family' | 'style' | 'weight' | 'status'>

/** The CSS font strings of the faces a document used, one for each family, style and weight. */
export function usedFonts(faces: Iterable<Face>): string[] {
    const fonts = new Set<string>()
    for (const f of faces) {
        if (f.status !== 'loaded') continue
        // a variable face names a range ('400 700'), and a font string takes one weight
        const weight = f.weight.split(' ')[0]
        fonts.add(`${f.style} ${weight} 16px "${f.family.replace(/["']/g, '')}"`)
    }
    return [...fonts]
}

/** Load the faces `doc` used into this window. `doc`'s own must be loaded first. */
export async function loadIntoWindow(doc: Document): Promise<void> {
    if (!doc.fonts || !document.fonts) return
    // No text is named, so of a family split by script only the latin file loads: the one the document
    // embeds. The frame lays other scripts out in a fallback, so a file for them must not be loaded here.
    // One the window has already shown is loaded all the same, and those words then sit wrong.
    await Promise.all(usedFonts(doc.fonts).map(font => document.fonts.load(font).catch(() => [])))
}
