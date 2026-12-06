// The sheet as one picture: its paper, each page's words (a flow's other columns lie outside its
// own box, so a flow is drawn on its own), the heads and folios, and the binding rule.
import { cssToken } from '../cssToken'
import { drawTextFace } from './textFace'

export function composeFace(sheet: HTMLElement, spread: boolean): HTMLCanvasElement {
    const box = sheet.getBoundingClientRect()
    const scale = window.devicePixelRatio || 1
    const canvas = document.createElement('canvas')
    canvas.width = Math.max(1, Math.round(box.width * scale))
    canvas.height = Math.max(1, Math.round(box.height * scale))
    const cx = canvas.getContext('2d')!
    cx.scale(scale, scale)
    cx.fillStyle = getComputedStyle(sheet).backgroundColor
    cx.fillRect(0, 0, box.width, box.height)
    const put = (el: HTMLElement) => {
        const r = el.getBoundingClientRect()
        if (r.width > 0 && r.height > 0) cx.drawImage(drawTextFace(el), r.left - box.left, r.top - box.top, r.width, r.height)
    }
    for (const el of sheet.querySelectorAll<HTMLElement>('[data-page-flow], [data-running-head], [data-folio], [data-end-page]')) put(el)
    if (spread) {
        cx.fillStyle = cssToken('--border', '#444', sheet)
        cx.fillRect(box.width / 2 - 0.5, 0, 1, box.height)
    }
    return canvas
}
