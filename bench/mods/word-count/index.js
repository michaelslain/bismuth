const words = text => (text.match(/\S+/g) || []).length
const esc = s => s.replace(/&/g, '&amp;').replace(/</g, '&lt;')

async function counts() {
    const out = []
    for (const path of await bismuth.notes.list()) {
        out.push({ path, text: await bismuth.notes.read(path) })
    }
    return out.map(n => ({ path: n.path, n: words(n.text), text: n.text }))
}

let clicks = 0
bismuth.action('today', 'bump', async data => {
    clicks += Number(data.by)
    await bismuth.refresh('today')
})

bismuth.page('today', async () => {
    const day = new Date().toISOString().slice(0, 10)
    const all = await counts()
    const edited = all.filter(n => n.text.includes(`updated: ${day}`))
    const rows = edited.map(n => `<li><a data-mod-open="${esc(n.path)}">${esc(n.path)}</a> ${n.n} words</li>`).join('')
    return {
        html: `<h1>edited today</h1><ul>${rows}</ul><p>clicks: ${clicks} <span data-mod-action="bump" data-by="1">[+]</span></p>`,
        css: 'a, span { color: var(--accent); cursor: pointer }',
    }
})

bismuth.widget('total', async () => {
    const all = await counts()
    const total = all.reduce((sum, n) => sum + n.n, 0)
    return {
        html: `<p>${total} words in ${all.length} notes</p><p data-mod-open="Inbox.md" class="go">open inbox</p>`,
        css: 'p { margin: 0; color: var(--fg) } .go { color: var(--accent); cursor: pointer }',
    }
})
