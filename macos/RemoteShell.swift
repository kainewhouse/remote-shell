// Keep a signed app as the responsible parent of Node and its login shells.
// Only the server inside this bundle may run. Never forward CLI arguments,
// development auth overrides, Node preload options or library search paths.
import Foundation
import Security

let bundle = Bundle.main
guard let resources = bundle.resourceURL,
      let node = bundle.object(forInfoDictionaryKey: "RemoteShellNode") as? String,
      let login = bundle.object(forInfoDictionaryKey: "RemoteShellUsers") as? String,
      let shell = bundle.object(forInfoDictionaryKey: "RemoteShellLoginShell") as? String,
      let port = bundle.object(forInfoDictionaryKey: "RemoteShellPort") as? String,
      !login.isEmpty, node.hasPrefix("/"), shell.hasPrefix("/"), UInt16(port) != nil
else { fatalError("Incomplete Remote Shell configuration") }

var signature: SecStaticCode?
guard SecStaticCodeCreateWithPath(bundle.bundleURL as CFURL, [], &signature) == errSecSuccess,
      let signature,
      SecStaticCodeCheckValidity(signature, [], nil) == errSecSuccess
else { fatalError("Remote Shell app signature is invalid. Rebuild the app.") }

let server = Process()
server.executableURL = URL(fileURLWithPath: node)
server.currentDirectoryURL = resources
server.arguments = [resources.appendingPathComponent("server.js").path]
var env = ProcessInfo.processInfo.environment.filter {
    ["HOME", "USER", "LOGNAME", "TMPDIR", "LANG", "SSH_AUTH_SOCK"].contains($0.key)
}
env["PATH"] = "/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin"
env["PORT"] = port
env["SHELL"] = shell
env["ALLOWED_USERS"] = login
server.environment = env
try server.run()
// Foundation starts the child in its own process group. Forward launchd's
// termination explicitly so a restart cannot leave a listener behind.
signal(SIGTERM, SIG_IGN)
let termination = DispatchSource.makeSignalSource(signal: SIGTERM, queue: .global())
termination.setEventHandler {
    if server.isRunning { server.terminate() }
}
termination.resume()
server.waitUntilExit()
termination.cancel()
exit(server.terminationStatus)
