// app/src/mods/frameBoot.ts: the ONE script that runs inside a mod view's sandboxed frame. It is
// the app's own code, compiled by Vite (`?worker&url`) and named in the frame's CSP. The mod's HTML
// is set as markup and never runs: a `<script>` or an `onclick` in it does nothing. It talks to the
// host with postMessage only. No imports besides erased types, so it loads standalone.
import type { FrameToHost, HostToFrame } from '../../../core/src/mods/types'

// The frame's key (frameDoc.ts), stamped on every message so the host knows it came from this script.
const key = (document.currentScript as HTMLScriptElement | null)?.dataset.key ?? ''
const send = (m: FrameToHost): void => window.parent.postMessage({ ...m, k: key }, '*')

const base = document.createElement('style')
// The only style this script writes: the page and its base elements, in the app's tokens.
base.textContent = [
    // Transparent: the frame sits on the app's own ground (rail in the sidebar, pane in a page).
    'body{margin:0;font:var(--fs-ui)/var(--row-h) var(--ui-font-stack);color:var(--fg);background:transparent}',
    'h1{font-size:var(--fs-title);font-weight:600;line-height:var(--lh-tight);margin:0}',
    'h2,h3{font-size:var(--fs-lead);font-weight:600;line-height:var(--lh-tight);margin:0}',
    'p,ul,ol{margin:0}',
    'ul,ol{padding-left:var(--sp-6)}',
    'a{color:var(--accent)}',
    'input{background:transparent;color:var(--fg);font:inherit;border:0;border-bottom:var(--rule-soft);height:var(--h-control)}',
].join('')
const modCss = document.createElement('style')
const root = document.createElement('div')
document.head.append(base, modCss)
document.body.append(root)

/** `data-*` attributes of `el` as `name → value`, `data-` stripped, `data-mod-action` left out. */
function dataOf(el: Element): Record<string, string> {
    const out: Record<string, string> = {}
    for (const a of Array.from(el.attributes)) {
        if (!a.name.startsWith('data-') || a.name === 'data-mod-action') continue
        out[a.name.slice(5)] = a.value
    }
    return out
}

/** A form's named fields as `name → value`. Checkboxes and radios report only when checked. */
function formValues(form: HTMLFormElement): Record<string, string> {
    const out: Record<string, string> = {}
    for (const el of Array.from(form.elements)) {
        const f = el as HTMLInputElement
        if (!f.name || f.disabled) continue
        if ((f.type === 'checkbox' || f.type === 'radio') && !f.checked) continue
        if (f.type === 'button' || f.type === 'submit') continue
        out[f.name] = f.value
    }
    return out
}

const isField = (el: Element): boolean => /^(input|select|textarea)$/i.test(el.tagName)

function sendForm(form: HTMLFormElement): void {
    send({ t: 'action', action: form.getAttribute('data-mod-action') ?? '', data: formValues(form) })
}

document.addEventListener('click', e => {
    const target = e.target
    if (!(target instanceof Element)) return
    // A link never navigates, whatever it carries: HTML and SVG anchors, image-map areas, and any
    // element with an href in any namespace (xlink:href, MathML).
    if (target.closest('a, area, [href], [*|href]')) e.preventDefault()

    const open = target.closest('[data-mod-open]')
    if (open) {
        e.preventDefault()
        send({ t: 'open', path: open.getAttribute('data-mod-open') ?? '' })
        return
    }
    const form = target.closest('form[data-mod-action]')
    if (form && target.closest('button, input[type=submit]')) {
        e.preventDefault()
        sendForm(form as HTMLFormElement)
        return
    }
    const el = target.closest('[data-mod-action]')
    // A field with `data-mod-action` reports on change, not on click.
    if (el && !isField(el) && el.tagName.toLowerCase() !== 'form') {
        e.preventDefault()
        send({ t: 'action', action: el.getAttribute('data-mod-action') ?? '', data: dataOf(el) })
    }
})

// Submit is blocked without `allow-forms`, so Enter is the form's own gesture here.
document.addEventListener('keydown', e => {
    if (e.key !== 'Enter' || !(e.target instanceof Element)) return
    const form = e.target.closest('form[data-mod-action]')
    if (!form || e.target.tagName.toLowerCase() === 'textarea') return
    e.preventDefault()
    sendForm(form as HTMLFormElement)
})

document.addEventListener('change', e => {
    const el = e.target
    if (!(el instanceof Element) || !isField(el) || !el.hasAttribute('data-mod-action')) return
    send({
        t: 'action',
        action: el.getAttribute('data-mod-action') ?? '',
        data: { value: (el as HTMLInputElement).value },
    })
})

window.addEventListener('message', e => {
    if (e.source !== window.parent) return
    const m = e.data as HostToFrame
    if (m.t === 'content') {
        // Parsed inert in a template, then stripped of everything that can navigate or load a
        // document (`<meta http-equiv=refresh>`, `<base>`, frames), before it joins the page.
        const t = document.createElement('template')
        t.innerHTML = m.html
        t.content.querySelectorAll('meta, base, link, iframe, frame, object, embed').forEach(el => el.remove())
        root.replaceChildren(t.content)
        modCss.textContent = m.css
        send({ t: 'drawn' })
    } else if (m.t === 'theme') {
        for (const [k, v] of Object.entries(m.vars)) document.documentElement.style.setProperty(k, v)
        // Same scheme as the app, or the browser paints an opaque canvas behind a transparent body.
        const scheme = m.vars['--color-scheme']
        if (scheme) document.documentElement.style.colorScheme = scheme
    } else if (m.t === 'fonts') {
        for (const f of m.faces) {
            const face = new FontFace(f.family, f.data, { weight: f.weight, style: f.style })
            document.fonts.add(face)
            void face.load()
        }
    }
})

send({ t: 'booted' })
