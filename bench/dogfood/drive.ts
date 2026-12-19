// bench/dogfood/drive.ts — the client end of the dogfood driver (driver.ts).
//
//   bun bench/dogfood/drive.ts --url http://127.0.0.1:<port> look
//
// The run writes a `./drive` wrapper with the URL filled in, so the agent types `./drive look`.

const argv = process.argv.slice(2)
let url = process.env.DOGFOOD_DRIVER ?? ''
if (argv[0] === '--url') {
    url = argv[1] ?? ''
    argv.splice(0, 2)
}
const [cmd, ...args] = argv
if (!url || !cmd) {
    console.error('usage: drive <look|click|dblclick|rightclick|hover|type|key|scroll|drag|text|errors> [args]')
    process.exit(2)
}
try {
    const res = await fetch(url, { method: 'POST', body: JSON.stringify({ cmd, args }) })
    const text = await res.text()
    ;(res.ok ? console.log : console.error)(text)
    process.exit(res.ok ? 0 : 1)
} catch {
    console.error('the browser is not running any more')
    process.exit(1)
}

export {}
