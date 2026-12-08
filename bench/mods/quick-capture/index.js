bismuth.command('add', async () => {
    const old = await bismuth.notes.read('Inbox.md').catch(() => '')
    const line = `- ${new Date().toISOString().slice(0, 16)} captured`
    await bismuth.notes.write('Inbox.md', old + (old.endsWith('\n') || !old ? '' : '\n') + line + '\n')
    await bismuth.app.open('Inbox.md')
})
