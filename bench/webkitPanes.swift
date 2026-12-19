// bench/webkitPanes.swift — the native half of bench/webkitPanes.ts: one WKWebView, the engine the Mac
// app draws with, in a borderless window far off-screen that is never ordered front or activated.
//   webkitPanes <url> <script run before the page boots> <async function body run once it has loaded>
// Prints what the function body returns and exits.
import AppKit
import WebKit

let args = CommandLine.arguments
let url = URL(string: args[1])!
let pre = try! String(contentsOfFile: args[2], encoding: .utf8)
let run = try! String(contentsOfFile: args[3], encoding: .utf8)

let app = NSApplication.shared
app.setActivationPolicy(.prohibited)
let cfg = WKWebViewConfiguration()
cfg.websiteDataStore = .nonPersistent()
cfg.userContentController.addUserScript(
    WKUserScript(source: pre, injectionTime: .atDocumentStart, forMainFrameOnly: true))
let rect = NSRect(x: -30000, y: -30000, width: 1800, height: 1050)
let win = NSWindow(contentRect: rect, styleMask: [.borderless], backing: .buffered, defer: false)
let view = WKWebView(frame: NSRect(x: 0, y: 0, width: 1800, height: 1050), configuration: cfg)
win.contentView = view
// Off-screen counts as occluded, and an occluded page stops drawing frames. The setter takes a BOOL,
// so it is called through its implementation: `perform(_:with:)` would pass an object pointer.
let occlusion = NSSelectorFromString("_setWindowOcclusionDetectionEnabled:")
if view.responds(to: occlusion) {
    typealias SetBool = @convention(c) (AnyObject, Selector, Bool) -> Void
    unsafeBitCast(view.method(for: occlusion), to: SetBool.self)(view, occlusion, false)
}
win.orderBack(nil)
view.load(URLRequest(url: url))

DispatchQueue.main.asyncAfter(deadline: .now() + 2) {
    view.callAsyncJavaScript(run, arguments: [:], in: nil, in: .page) { result in
        switch result {
        case .success(let value): print(value as? String ?? "\(value)")
        case .failure(let error): print("error: \(error)")
        }
        exit(0)
    }
}
DispatchQueue.main.asyncAfter(deadline: .now() + 280) {
    print("error: timed out")
    exit(1)
}
app.run()
