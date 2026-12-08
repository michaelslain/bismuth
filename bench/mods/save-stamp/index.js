bismuth.hook('note-save', async e => {
    if (!e.text) return
    const day = new Date().toISOString().slice(0, 10)
    const stamp = `updated: ${day}`
    let next
    const fm = e.text.match(/^---\n([\s\S]*?)\n---\n/)
    if (fm) {
        const body = /^updated:.*$/m.test(fm[1]) ? fm[1].replace(/^updated:.*$/m, stamp) : fm[1] + '\n' + stamp
        next = `---\n${body}\n---\n` + e.text.slice(fm[0].length)
    } else {
        next = `---\n${stamp}\n---\n\n` + e.text
    }
    if (next !== e.text) await bismuth.notes.write(e.path, next)
})
