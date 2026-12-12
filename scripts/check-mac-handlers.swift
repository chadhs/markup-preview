// Run on a disposable macOS runner before mounting the second (DMG) copy.
import AppKit
import CoreServices

guard ProcessInfo.processInfo.environment["GITHUB_ACTIONS"] == "true",
      CommandLine.arguments.count == 2 else {
    fatalError("Run the association check on a disposable macOS CI runner with the extracted app.")
}
let app = URL(fileURLWithPath: CommandLine.arguments[1], isDirectory: true).resolvingSymlinksInPath()
let status = LSRegisterURL(app as CFURL, true)
guard status == noErr else { fatalError("Could not register the extracted application (\(status)).") }

let directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
defer { try? FileManager.default.removeItem(at: directory) }
for ext in ["org", "md", "markdown", "adoc", "asciidoc"] {
    let file = directory.appendingPathComponent("Café 日本語.\(ext)")
    try "Hello".write(to: file, atomically: true, encoding: .utf8)
    let handlers = NSWorkspace.shared.urlsForApplications(toOpen: file)
    guard handlers.contains(where: { $0.resolvingSymlinksInPath().path == app.path }) else {
        fatalError("Launch Services did not offer the extracted app for .\(ext). Found \(handlers)")
    }
    print("Launch Services offers Markup Preview for .\(ext)")
}
