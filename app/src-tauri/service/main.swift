// bismuth-service <register|unregister|status> — registers the daemon's launchd agent as Bismuth's
// own background item.
//
// Shipped as a Tauri externalBin, so it sits in Bismuth.app/Contents/MacOS and resolves Bundle.main
// to Bismuth.app (its embedded Info.plist carries the app's bundle id, as bismuth-notify's does).
// SMAppService.agent then loads Contents/Library/LaunchAgents/com.bismuth.daemon.plist from that
// bundle, and macOS files the agent under Bismuth in Login Items and in its "Background Items
// Added" notice, with the app's name and icon. A plist the daemon writes to ~/Library/LaunchAgents
// is a legacy agent instead, named after its executable ("bismuth-daemon").
//
// Prints the agent's status after the command as one word: enabled, not-registered,
// requires-approval (the user turned it off in System Settings → Login Items) or not-found.
// Exit codes: 0 ok · 1 the command failed (message on stderr) · 64 usage.
import Foundation
import ServiceManagement

let plistName = "com.bismuth.daemon.plist"
let args = CommandLine.arguments
let command = args.count > 1 ? args[1] : ""
guard ["register", "unregister", "status"].contains(command) else {
    FileHandle.standardError.write("usage: bismuth-service register|unregister|status\n".data(using: .utf8)!)
    exit(64)
}

let service = SMAppService.agent(plistName: plistName)
var code: Int32 = 0
do {
    if command == "register" { try service.register() }
    if command == "unregister" { try service.unregister() }
} catch {
    FileHandle.standardError.write("bismuth-service: \(command) failed: \(error)\n".data(using: .utf8)!)
    code = 1
}

switch service.status {
case .enabled: print("enabled")
case .notRegistered: print("not-registered")
case .requiresApproval: print("requires-approval")
case .notFound: print("not-found")
@unknown default: print("unknown")
}
exit(code)
