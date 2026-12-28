import Cocoa
import WebKit

final class AppDelegate: NSObject, NSApplicationDelegate, WKUIDelegate, WKNavigationDelegate {
    private var window: NSWindow!
    private var webView: WKWebView!
    private var serverProcess: Process?
    private let port = 4322

    func applicationDidFinishLaunching(_ notification: Notification) {
        startLocalServer()

        let rect = NSRect(x: 0, y: 0, width: 1380, height: 880)
        window = NSWindow(
            contentRect: rect,
            styleMask: [.titled, .closable, .miniaturizable, .resizable],
            backing: .buffered,
            defer: false
        )
        window.title = "Audit Your Prof — Local Lab & Paper Verification"
        window.center()

        let config = WKWebViewConfiguration()
        config.preferences.setValue(true, forKey: "allowFileAccessFromFileURLs")
        webView = WKWebView(frame: rect, configuration: config)
        webView.autoresizingMask = [.width, .height]
        webView.uiDelegate = self
        webView.navigationDelegate = self
        window.contentView = webView
        window.makeKeyAndOrderFront(nil)
        NSApp.activate(ignoringOtherApps: true)

        loadWhenReady(attempts: 40)
    }

    func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool {
        return true
    }

    func applicationWillTerminate(_ notification: Notification) {
        if let proc = serverProcess, proc.isRunning {
            proc.terminate()
        }
    }

    private func findNodeBinary() -> String {
        let candidates = [
            "/opt/homebrew/bin/node",
            "/usr/local/bin/node",
            "/usr/bin/node",
        ]
        for path in candidates where FileManager.default.isExecutableFile(atPath: path) {
            return path
        }
        return "/usr/bin/env"
    }

    private func findCliScript() -> String {
        if let envScript = ProcessInfo.processInfo.environment["AUDIT_YOUR_PROF_BIN"],
           FileManager.default.fileExists(atPath: envScript) {
            return envScript
        }
        let infoPath = Bundle.main.object(forInfoDictionaryKey: "AuditYourProfScript") as? String
        if let infoPath = infoPath, FileManager.default.fileExists(atPath: infoPath) {
            return infoPath
        }
        return (NSHomeDirectory() as NSString)
            .appendingPathComponent("AuditYourProf/audit-your-prof/bin/audit-your-prof.mjs")
    }

    private func startLocalServer() {
        let scriptPath = findCliScript()
        guard FileManager.default.fileExists(atPath: scriptPath) else { return }
        let nodeBin = findNodeBinary()
        let proc = Process()
        proc.executableURL = URL(fileURLWithPath: nodeBin)
        proc.arguments = nodeBin == "/usr/bin/env"
            ? ["node", scriptPath, "app", "--port", "\(port)"]
            : [scriptPath, "app", "--port", "\(port)"]
        var env = ProcessInfo.processInfo.environment
        env["PATH"] = "/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:" + (env["PATH"] ?? "")
        proc.environment = env
        proc.standardOutput = FileHandle.nullDevice
        proc.standardError = FileHandle.nullDevice
        do {
            try proc.run()
            serverProcess = proc
        } catch {
            NSLog("Audit Your Prof failed to start local server: \(error)")
        }
    }

    private func loadWhenReady(attempts: Int) {
        guard let url = URL(string: "http://127.0.0.1:\(port)/api/hub/labs") else { return }
        var req = URLRequest(url: url)
        req.timeoutInterval = 0.5
        URLSession.shared.dataTask(with: req) { [weak self] _, response, _ in
            guard let self = self else { return }
            if let http = response as? HTTPURLResponse, http.statusCode == 200 {
                DispatchQueue.main.async {
                    if let home = URL(string: "http://127.0.0.1:\(self.port)/") {
                        self.webView.load(URLRequest(url: home))
                    }
                }
            } else if attempts > 0 {
                DispatchQueue.main.asyncAfter(deadline: .now() + 0.2) {
                    self.loadWhenReady(attempts: attempts - 1)
                }
            } else {
                DispatchQueue.main.async {
                    self.webView.loadHTMLString(
                        "<html><body style='font-family:-apple-system;padding:40px;'><h2>Could not start local Audit Your Prof server</h2><p>Make sure Node.js 22+ is installed from <a href='https://nodejs.org'>nodejs.org</a>.</p></body></html>",
                        baseURL: nil
                    )
                }
            }
        }.resume()
    }
}

let app = NSApplication.shared
app.setActivationPolicy(.regular)
let delegate = AppDelegate()
app.delegate = delegate
app.run()
