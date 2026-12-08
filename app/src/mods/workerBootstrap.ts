// app/src/mods/workerBootstrap.ts: the text of one mod's worker. It is trusted code the host
// writes; the mod's own source is appended inside a function scope of it. The worker has no DOM
// and, once the bootstrap has run, no network: `bismuth` is its only way out, and the host gates
// every call by the manifest. A worker rather than script in the frame, because the CSP allows
// `worker-src blob:` and blocks eval, and a worker is the one thing that can be terminated out of
// an infinite loop. Plain ES2017 as a string: it must not depend on this module's own scope.
// The string holds no backtick and no dollar-brace.

const BOOTSTRAP = String.raw`
(function () {
    var scope = self
    var __bmPost = scope.postMessage.bind(scope)
    var BLOCKED = ['fetch', 'XMLHttpRequest', 'WebSocket', 'EventSource', 'importScripts', 'Worker', 'indexedDB', 'caches']
    for (var i = 0; i < BLOCKED.length; i++) {
        try {
            Object.defineProperty(scope, BLOCKED[i], { value: undefined, writable: false, configurable: false })
        } catch (e) {
            try { scope[BLOCKED[i]] = undefined } catch (e2) {}
        }
    }

    var commands = {}, pages = {}, widgets = {}, actions = {}, hooks = {}
    var pending = {}, nextReq = 1

    function text(e) {
        return String(e && e.message !== undefined ? e.message : e)
    }
    function fault(message) {
        __bmPost({ t: 'fault', message: message })
    }
    function request(method, args) {
        return new Promise(function (resolve, reject) {
            var req = nextReq++
            pending[req] = { resolve: resolve, reject: reject }
            try {
                __bmPost({ t: 'request', req: req, method: method, args: args })
            } catch (e) {
                delete pending[req]
                reject(e)
            }
        })
    }
    function register(table, kind, id, run) {
        if (typeof id !== 'string' || typeof run !== 'function') {
            throw new TypeError('bismuth.' + kind + ' needs an id string and a function')
        }
        table[id] = run
    }

    var api = {
        command: function (id, run) { register(commands, 'command', id, run) },
        page: function (id, render) { register(pages, 'page', id, render) },
        widget: function (id, render) { register(widgets, 'widget', id, render) },
        action: function (viewId, name, run) { register(actions, 'action', viewId + '\n' + name, run) },
        hook: function (hook, run) {
            if (typeof run !== 'function') throw new TypeError('bismuth.hook needs a function')
            ;(hooks[hook] = hooks[hook] || []).push(run)
        },
        notes: {
            read: function (path) { return request('notes.read', [path]) },
            list: function (folder) { return request('notes.list', [folder]) },
            write: function (path, body) { return request('notes.write', [path, body]) }
        },
        fetch: function (url, init) { return request('net.fetch', [url, init]) },
        app: {
            run: function (id) { return request('app.run', [id]) },
            open: function (path) { return request('app.open', [path]) }
        },
        toast: function (message) { return request('ui.toast', [message]) },
        readFile: function (path) { return request('mod.readFile', [path]) },
        refresh: function (viewId) { return request('views.refresh', [viewId]) }
    }
    Object.defineProperty(scope, 'bismuth', { value: api, writable: false, configurable: false })

    function content(c, what) {
        if (!c || typeof c.html !== 'string') {
            throw new Error(what + ' must return { html: string, css?: string }')
        }
        var out = { html: c.html }
        if (c.css !== undefined) {
            if (typeof c.css !== 'string') throw new Error(what + ' css must be a string')
            out.css = c.css
        }
        return out
    }
    function missing(what, id) {
        throw new Error('no ' + what + ' "' + id + '" registered')
    }
    function exec(m) {
        if (m.t === 'command') {
            var run = commands[m.id] || missing('command', m.id)
            return Promise.resolve(run()).then(function () {})
        }
        if (m.t === 'render') {
            var table = m.kind === 'page' ? pages : widgets
            var render = table[m.viewId] || missing(m.kind, m.viewId)
            return Promise.resolve(render()).then(function (c) {
                return content(c, m.kind + ' "' + m.viewId + '"')
            })
        }
        if (m.t === 'action') {
            var act = actions[m.viewId + '\n' + m.action] || missing('action', m.action)
            return Promise.resolve(act(m.data)).then(function () {})
        }
        var list = hooks[m.hook] || []
        var event = { path: m.path }
        if (m.text !== undefined) event.text = m.text
        return Promise.all(list.map(function (h) { return h(event) })).then(function () {})
    }
    function call(m) {
        var work
        try { work = exec(m) } catch (e) { work = Promise.reject(e) }
        work.then(
            function (value) {
                var done = { t: 'done', call: m.call, ok: true }
                if (value !== undefined) done.value = value
                __bmPost(done)
            },
            function (e) { __bmPost({ t: 'done', call: m.call, ok: false, error: text(e) }) }
        )
    }

    scope.addEventListener('message', function (ev) {
        var m = ev.data
        if (!m) return
        if (m.t === 'ping') {
            __bmPost({ t: 'pong', n: m.n })
        } else if (m.t === 'reply') {
            var p = pending[m.req]
            if (!p) return
            delete pending[m.req]
            if (m.ok) p.resolve(m.value)
            else p.reject(new Error(m.error))
        } else if (m.t === 'command' || m.t === 'render' || m.t === 'action' || m.t === 'hook') {
            call(m)
        }
    })
    scope.addEventListener('error', function (ev) {
        fault(text(ev.error || ev.message))
        if (ev.preventDefault) ev.preventDefault()
    })
    scope.addEventListener('unhandledrejection', function (ev) {
        fault(text(ev.reason))
        if (ev.preventDefault) ev.preventDefault()
    })

    var ok = true
    try {
        (function () {
`

const TAIL = String.raw`
        }).call(scope)
    } catch (e) {
        ok = false
        fault(text(e))
    }
    if (ok) __bmPost({ t: 'ready' })
})()
`

/** The full text of one mod's worker: the bootstrap, then the mod's own source in a function scope
 *  of its own, then `ready` once the mod's top level has run. */
export function workerSource(modSource: string): string {
    return `${BOOTSTRAP}\n${modSource}\n${TAIL}`
}
