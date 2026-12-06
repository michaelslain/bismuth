// bench/hiddenOnPurpose.ts — what the story audit's page probe leaves out because it is invisible by
// design, as ONE source shared by the probe (storyAudit.ts interpolates HIDDEN_ON_PURPOSE_SRC into its
// in-page PROBE) and the unit test (hiddenOnPurpose.test.ts evaluates the very same text).
//
// Two shapes, both written by KaTeX into every rendered formula and both flagged by the audit before:
// - the screen-reader-only box (`.katex-mathml`, the common `sr-only` pattern): absolutely placed,
//   at most 1x1px, its overflow or `clip` hiding the text it carries. Its text is meant to be read
//   aloud, not seen, so clip-x and friends say nothing about it, or about anything inside it.
// - text made only of zero-width characters (`.vlist-s`, a U+200B at font-size 1px that works around
//   a Safari layout bug): it paints nothing, so its font size is no defect.

export type HiddenStyle = {
    position: string
    overflowX: string
    overflowY: string
    clip: string
    clipPath: string
}
export type HiddenRect = { width: number; height: number }

/** Plain-JS source (no TS syntax) so it can be pasted into the page unchanged. */
export const HIDDEN_ON_PURPOSE_SRC = `function srOnly(cs, r) {
  if (cs.position !== "absolute" && cs.position !== "fixed") return false;
  if (r.width > 1 || r.height > 1) return false;
  var clipped = cs.overflowX === "hidden" || cs.overflowX === "clip" ||
    cs.overflowY === "hidden" || cs.overflowY === "clip";
  var cut = (cs.clip && cs.clip !== "auto") || (cs.clipPath && cs.clipPath !== "none");
  return clipped || !!cut;
}
function zeroWidthOnly(text) {
  return text.length > 0 && /^[\\u200B\\u200C\\u200D\\u2060\\uFEFF]+$/.test(text);
}`

const fns = new Function(`${HIDDEN_ON_PURPOSE_SRC}; return { srOnly, zeroWidthOnly }`)() as {
    srOnly: (cs: HiddenStyle, r: HiddenRect) => boolean
    zeroWidthOnly: (text: string) => boolean
}
export const srOnly = fns.srOnly
export const zeroWidthOnly = fns.zeroWidthOnly
