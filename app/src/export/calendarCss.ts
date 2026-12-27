// app/src/export/calendarCss.ts
// The stylesheet of an exported calendar (calendarHtml.ts): the live calendar's own look in a
// document that carries none of the app's stylesheets. Fonts, sizes and inks come from the palette,
// which reads them off the running app. The grid is the app's AsciiCellEdges, typed into each cell's
// mount (ui/ascii/typeCellEdges.ts), whose CSS also carries the --ascii-* sizes read here; a mount
// left empty (the cli has no DOM to type in) is ruled with dashes instead.
import { mixColors } from './cssColor'
import type { ThemePalette } from './types'

/** An hour is one corner tile and three dashes: shorter than the app's 72px, so that a day still
 *  prints on two pages. */
const HOUR_PX = 58
/** The hour at the palette's text size: larger text needs a taller one to fit the same lines. */
export const hourPx = (p: ThemePalette): number => Math.round(HOUR_PX * Math.max(1, p.chrome.rowPx / 18))
/** Chip metrics calendarHtml.ts counts a title's lines with. */
export const CHIP_FRAME_PX = 6
export const TIME_LINE = 1.2

/** The hour labels' column. */
const GUTTER_PX = 54

const TILE_H = 'var(--ascii-tile-h, 16px)'
const HALF_W = 'calc(var(--ascii-corner-w, 14px) / 2)'
const PITCH = 'var(--ascii-pitch, 14px)'

/** `linkInk` is the ink a link or tag in a task is written in. */
export function calendarCss(p: ThemePalette, linkInk: string): string {
    const danger = p.callouts.danger ?? p.fg
    const rule = `1px dashed ${mixColors(p.muted, p.border, 0.7) ?? p.border}`
    const { uiPx, microPx, nanoPx, uiProsePx, rowPx, lhSnug } = p.chrome
    const hour = hourPx(p)
    const disc = Math.round((rowPx / uiPx) * 100) / 100
    return `
  /* a calendar takes the full width, not the 760px prose column */
  body { max-width: 1100px; }
  .exp-cal { font-family: ${p.monoFont}; font-size: ${microPx}px; line-height: ${rowPx}px; color: ${p.fg};
    padding: 0 ${HALF_W} calc(${TILE_H} / 2); }
  .exp-cal-title { font-size: ${p.type.stepBodyPx}px; font-weight: 700; text-transform: lowercase; margin: 0 0 ${rowPx}px; }

  /* the typed grid: each cell hosts its own edges, whose glyphs straddle it */
  .exp-cell-edges { position: absolute; top: 0; right: 0; bottom: 0; left: 0; pointer-events: none; }
  .exp-cell-edges:empty[data-cell-edges~="top"] { border-top: ${rule}; }
  .exp-cell-edges:empty[data-cell-edges~="right"] { border-right: ${rule}; }
  .exp-cell-edges:empty[data-cell-edges~="bottom"] { border-bottom: ${rule}; }
  .exp-cell-edges:empty[data-cell-edges~="left"] { border-left: ${rule}; }
  .exp-cell-edges:empty[data-cell-heavy="bottom"] { border-bottom-width: 2px; }

  /* month */
  .exp-cal-names, .exp-cal-grid { display: grid; grid-template-columns: repeat(7, minmax(0, 1fr)); }
  .exp-cal-dayname { position: relative; display: flex; align-items: center; min-width: 0;
    min-height: calc(${TILE_H} + ${PITCH}); padding: 0 1ch; font-size: ${uiPx}px; font-weight: 500; color: ${p.textMuted}; }
  .exp-cal-cell { position: relative; min-width: 0; min-height: calc(${TILE_H} + 5 * ${PITCH});
    padding: calc((${TILE_H} + ${PITCH} - ${rowPx}px) / 2) 1ch; break-inside: avoid; }
  .exp-cal-num { font-size: ${uiPx}px; color: ${p.textMuted}; }
  .exp-cal-cell.out .exp-cal-num { color: ${p.faint}; }
  .exp-cal-cell .exp-cal-disc { display: block; }
  .exp-cal-disc { display: inline-block; width: ${rowPx}px; height: ${rowPx}px; line-height: ${rowPx}px; border-radius: 50%;
    text-align: center; font-weight: 700; background: ${p.accent}; color: ${p.onAccent}; }
  .exp-cal-cellevents { display: flex; flex-direction: column; gap: 2px; margin-top: 4px; }

  /* week, 3 days, day */
  .exp-cal-row { display: flex; }
  .exp-cal-gutter { flex: none; width: ${GUTTER_PX}px; }
  .exp-cal-heads { container-type: inline-size; }
  .exp-cal-colhead { position: relative; flex: 1 1 0; min-width: 0; box-sizing: border-box; min-height: ${2 * rowPx}px;
    padding: 8px 4px 8px calc(${HALF_W} + 2px); font-size: min(${uiPx}px, (100cqi - ${GUTTER_PX}px) / var(--days) / 5.9 - 2.4px); font-weight: 500; color: ${p.textMuted}; white-space: nowrap; }
  .exp-cal-colhead.today { color: ${p.fg}; }
  /* the disc keeps to the letters: seven headers across a page are set smaller, to stay in their columns */
  .exp-cal-colhead .exp-cal-disc { width: ${disc}em; height: ${disc}em; line-height: ${disc}em; margin: calc((${rowPx}px - ${disc}em) / 2) 0 calc((${rowPx}px - ${disc}em) / 2) 1px; }
  .exp-cal-allday { position: relative; flex: 1 1 0; min-width: 0; box-sizing: border-box; min-height: ${2 * rowPx}px;
    display: flex; flex-direction: column; gap: 2px; padding: calc(${TILE_H} / 2 + 2px) calc(${HALF_W} + 2px) 4px; }
  .exp-cal-taskstrip .exp-cal-allday { min-height: calc(${TILE_H} + 22 * ${PITCH}); }
  .exp-cal-hourlabel { position: relative; height: ${hour}px; color: ${p.faint}; }
  /* out of flow, so a page break that moves a label down leaves the hours under it on their lines */
  .exp-cal-hourlabel span { position: absolute; top: 2px; right: 8px; white-space: nowrap; }
  .exp-cal-colbody { position: relative; z-index: 0; flex: 1 1 0; min-width: 0; }
  .exp-cal-colbody.today { background: ${mixColors(p.accent, p.bg, 0.05) ?? 'transparent'}; }
  .exp-cal-hour { position: relative; height: ${hour}px; }
  .exp-cal-block { position: absolute; }
  /* a lane over another is ruled off from it by a ring of ground */
  .exp-cal-block.stacked { margin: -2px; padding: 2px; background: ${p.bg}; }

  /* an event: a 1px frame in its category's colour around a wash of it. Several categories split the
     frame into bands, painted as a ground behind the wash, since no rasterizer draws a border-image. */
  .exp-cal-frame { box-sizing: border-box; min-width: 0; padding: 1px; break-inside: avoid; }
  .exp-cal-chip { box-sizing: border-box; height: 100%; padding: 2px 5px; overflow: hidden; }
  .exp-cal-ghost .exp-cal-chip { background: ${p.bg}; color: ${p.textMuted}; }
  .exp-cal-ghost .exp-cal-time { color: ${p.faint}; }
  .exp-cal-chiphead { display: flex; align-items: flex-start; gap: 6px; }
  .exp-cal-time { flex: 1 1 auto; min-width: 0; height: ${TIME_LINE}em; line-height: ${TIME_LINE}; display: flex; flex-wrap: wrap;
    overflow: hidden; color: ${p.textMuted}; white-space: nowrap; }
  .exp-cal-chiptitle { flex: 1 1 0; min-width: 0; font-family: ${p.proseFont}; font-size: ${uiProsePx}px; line-height: ${lhSnug};
    overflow-wrap: anywhere; }
  .exp-cal-loc { font-size: ${nanoPx}px; line-height: 1.3; color: ${p.textMuted}; overflow-wrap: anywhere; }
  .exp-cal-dots { flex: none; display: flex; align-items: center; gap: 4px; margin-left: auto; height: ${microPx * 1.3}px; line-height: 1; color: ${p.textMuted}; }
  .exp-cal-dot { width: 6px; height: 6px; border-radius: 50%; }
  /* in the hour grid the block's height is the event's: the title is clamped to the lines it holds */
  .exp-cal-block .exp-cal-frame { height: 100%; break-inside: auto; }
  .exp-cal-block .exp-cal-chiptitle { overflow: hidden; display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 1; }
  .exp-cal-block .exp-cal-loc { overflow: hidden; white-space: nowrap; text-overflow: ellipsis; }
  .exp-cal-block .compact { display: flex; align-items: center; gap: 4px; padding-top: 0; padding-bottom: 0; }
  .exp-cal-block .compact .exp-cal-time { flex: none; }
  .exp-cal-block .compact .exp-cal-chiptitle { display: block; font-size: ${microPx}px; white-space: nowrap; text-overflow: ellipsis; }

  /* a task: its box in its category's colour, a late one framed. The text wraps in full, since a page
     has no hover to read the rest of a cut title with. */
  .exp-cal-task { display: flex; flex-wrap: wrap; align-items: baseline; gap: 0 4px; box-sizing: border-box; padding: 2px 6px;
    break-inside: avoid; }
  .exp-cal-task.late { padding: 1px 5px; border: 1px solid ${danger}; background: ${mixColors(danger, p.bg, 0.12) ?? 'transparent'}; }
  .exp-cal-box { flex: none; white-space: pre; color: ${p.textMuted}; }
  .exp-cal-tasktext { flex: 1 1 0; min-width: min(22ch, calc(100% - 4ch)); overflow-wrap: break-word; }
  .exp-cal-done { text-decoration: line-through; color: ${p.textMuted}; }
  .exp-cal-link { color: ${linkInk}; }
  .exp-cal-late { color: ${danger}; white-space: nowrap; }
`
}
