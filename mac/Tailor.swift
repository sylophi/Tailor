import AppKit
import ServiceManagement
import Sparkle
import UniformTypeIdentifiers
import UserNotifications
import WebKit

// Tailor.app: a menu bar item and a window around `tailor serve --app`, which does the work
// and serves the window's page. The app adds what the page can't do: notifications, open at
// login, file and confirmation dialogs, permissions (Permissions.swift) and its own updates
// (Sparkle).

@main
final class Tailor: NSObject, NSApplicationDelegate, NSWindowDelegate, NSMenuDelegate, WKNavigationDelegate,
  WKScriptMessageHandlerWithReply, UNUserNotificationCenterDelegate, SPUUpdaterDelegate, SPUStandardUserDriverDelegate
{
  static func main() {
    if leaveTranslocation() { exit(0) }
    let app = NSApplication.shared
    let tailor = Tailor()
    app.delegate = tailor
    app.run()
  }

  private let server = Process()
  // The server reads this until it closes, which it does when the app ends, however it ends.
  private let lifeline = Pipe()
  private var url: URL?
  // Patches opened from Finder, waiting for the page to ask for them.
  private var opened: [String] = []
  private let patchType = UTType(filenameExtension: "tailorpatch", conformingTo: .json) ?? .json
  private var window: NSWindow?
  private var webView: WKWebView?
  private var statusItem: NSStatusItem!
  private let summary = NSMenuItem(title: "Starting…", action: nil, keyEquivalent: "")
  private var restarts: [NSMenuItem] = []
  private let topSeparator = NSMenuItem.separator()
  private lazy var openAtLogin = item("Open at Login", #selector(toggleOpenAtLogin))
  // A release build updates itself from the appcast its Info.plist names, which each GitHub
  // release publishes. Sparkle downloads an update in the background and installs it when Tailor
  // quits, or right away with Restart to Update. With Automatically Install Updates off, it asks first.
  private let updatesItself = Bundle.main.object(forInfoDictionaryKey: "SUFeedURL") != nil
  private lazy var updater = SPUStandardUpdaterController(startingUpdater: updatesItself, updaterDelegate: self, userDriverDelegate: self)
  private lazy var checkForUpdates = NSMenuItem(
    title: "Check for Updates…", action: #selector(SPUStandardUpdaterController.checkForUpdates(_:)), keyEquivalent: "")
  private lazy var restartToUpdate = item("Restart to Update", #selector(restartForUpdate))
  private lazy var autoUpdate = item("Automatically Install Updates", #selector(toggleAutoUpdate))
  // Installs the downloaded update and reopens Tailor, while one waits for Tailor to quit.
  private var installUpdate: (() -> Void)?

  func applicationDidFinishLaunching(_ notification: Notification) {
    let launch = NSAppleEventManager.shared().currentAppleEvent
    let atLogin = launch?.paramDescriptor(forKeyword: keyAEPropData)?.enumCodeValue == keyAELaunchedAsLogInItem
    NSApp.mainMenu = mainMenu()
    setUpStatusItem()
    UNUserNotificationCenter.current().delegate = self
    UNUserNotificationCenter.current().requestAuthorization(options: [.alert]) { _, _ in }
    startServer()
    if !atLogin { showWindow() }
  }

  func application(_ application: NSApplication, open urls: [URL]) {
    opened += urls.map(\.path)
    showWindow()
    // A page still loading asks for them once it's up.
    webView?.evaluateJavaScript("dispatchEvent(new Event('tailor-open'))")
  }

  func applicationShouldHandleReopen(_ sender: NSApplication, hasVisibleWindows: Bool) -> Bool {
    showWindow()
    return false
  }

  // MARK: Server

  private func startServer() {
    server.executableURL = Bundle.main.bundleURL.appending(path: "Contents/Helpers/tailor")
    server.arguments = ["serve", "--app"]
    server.standardInput = lifeline
    let output = Pipe()
    server.standardOutput = output
    var buffer = Data()
    output.fileHandleForReading.readabilityHandler = { handle in
      let data = handle.availableData
      if data.isEmpty { return handle.readabilityHandler = nil }
      buffer.append(data)
      while let end = buffer.firstIndex(of: 0x0A) {
        let line = buffer.subdata(in: buffer.startIndex..<end)
        buffer.removeSubrange(buffer.startIndex...end)
        guard let event = try? JSONSerialization.jsonObject(with: line) as? [String: Any] else { continue }
        DispatchQueue.main.async { self.handle(event) }
      }
    }
    server.terminationHandler = { _ in
      DispatchQueue.main.async {
        self.show(summary: "Tailor stopped. Quit and open it again.")
        self.statusItem.button?.image = statusImage(attention: true)
      }
    }
    do {
      try server.run()
    } catch {
      show(summary: "Tailor couldn’t start: \(error.localizedDescription)")
    }
  }

  private func handle(_ event: [String: Any]) {
    switch event["type"] as? String {
    case "ready":
      url = URL(string: event["url"] as? String ?? "")
      if let url, let webView { webView.load(URLRequest(url: url)) }
    case "status":
      show(restarts: event["restart"] as? [[String: String]] ?? [])
      show(summary: event["summary"] as? String)
      statusItem.button?.image = statusImage(attention: event["summary"] is String || !restarts.isEmpty)
    case "notify":
      let content = UNMutableNotificationContent()
      content.title = event["name"] as? String ?? "Tailor"
      content.body = event["message"] as? String ?? ""
      let request = UNNotificationRequest(identifier: UUID().uuidString, content: content, trigger: nil)
      UNUserNotificationCenter.current().add(request)
    default:
      break
    }
  }

  // MARK: Window

  @objc func showWindow() {
    if window == nil {
      let config = WKWebViewConfiguration()
      config.userContentController.addScriptMessageHandler(self, contentWorld: .page, name: "tailor")
      let webView = WKWebView(frame: .zero, configuration: config)
      webView.navigationDelegate = self
      // The window's color shows until the page draws, rather than a white flash.
      webView.setValue(false, forKey: "drawsBackground")
      let window = NSWindow(
        contentRect: NSRect(x: 0, y: 0, width: 780, height: 860),
        styleMask: [.titled, .closable, .miniaturizable, .resizable],
        backing: .buffered, defer: false)
      window.title = "Tailor"
      window.titleVisibility = .hidden
      window.titlebarAppearsTransparent = true
      window.backgroundColor = NSColor(name: nil) {
        $0.bestMatch(from: [.aqua, .darkAqua]) == .darkAqua
          ? NSColor(srgbRed: 0x16 / 255, green: 0x16 / 255, blue: 0x17 / 255, alpha: 1)
          : NSColor(srgbRed: 0xf5 / 255, green: 0xf5 / 255, blue: 0xf7 / 255, alpha: 1)
      }
      window.contentView = webView
      window.contentMinSize = NSSize(width: 520, height: 420)
      window.isReleasedWhenClosed = false
      window.delegate = self
      window.center()
      window.setFrameAutosaveName("Tailor")
      if let url { webView.load(URLRequest(url: url)) }
      self.window = window
      self.webView = webView
    }
    NSApp.setActivationPolicy(.regular)
    // Opened from Finder, a menu bar app isn't brought forward, and activate() alone leaves it behind.
    NSApp.activate(ignoringOtherApps: true)
    window?.makeKeyAndOrderFront(nil)
  }

  // Without a window, Tailor lives in the menu bar only, and lets the page and its web
  // process go until the window opens again.
  func windowWillClose(_ notification: Notification) {
    window = nil
    webView = nil
    NSApp.setActivationPolicy(.accessory)
  }

  // Links out of the page, like System Settings, open where they belong.
  func webView(
    _ webView: WKWebView, decidePolicyFor action: WKNavigationAction,
    decisionHandler: @escaping @MainActor (WKNavigationActionPolicy) -> Void
  ) {
    guard let target = action.request.url, target.host != url?.host || target.port != url?.port else {
      return decisionHandler(.allow)
    }
    NSWorkspace.shared.open(target)
    decisionHandler(.cancel)
  }

  func userContentController(
    _ controller: WKUserContentController, didReceive message: WKScriptMessage,
    replyHandler: @escaping @MainActor (Any?, String?) -> Void
  ) {
    guard let body = message.body as? [String: Any], let window else { return replyHandler(nil, "No window") }
    // Shows a file panel on the window and answers with the path picked, if any.
    func present(_ panel: NSSavePanel) {
      panel.beginSheetModal(for: window) { replyHandler($0 == .OK ? panel.url?.path : nil, nil) }
    }
    switch body["type"] as? String {
    case "chooseApp":
      let panel = NSOpenPanel()
      panel.allowedContentTypes = [.applicationBundle]
      panel.directoryURL = URL(fileURLWithPath: "/Applications")
      panel.prompt = "Add"
      present(panel)
    case "choosePatch":
      let panel = NSOpenPanel()
      panel.allowedContentTypes = [patchType]
      panel.prompt = "Import"
      present(panel)
    case "savePatch":
      let panel = NSSavePanel()
      panel.allowedContentTypes = [patchType]
      panel.nameFieldStringValue = body["name"] as? String ?? ""
      panel.prompt = "Export"
      present(panel)
    case "opened":
      replyHandler(opened, nil)
      opened = []
    case "confirm":
      let alert = NSAlert()
      alert.messageText = body["title"] as? String ?? ""
      alert.informativeText = body["message"] as? String ?? ""
      alert.addButton(withTitle: body["action"] as? String ?? "OK").hasDestructiveAction = body["destructive"] as? Bool ?? true
      alert.addButton(withTitle: "Cancel")
      alert.beginSheetModal(for: window) { replyHandler($0 == .alertFirstButtonReturn, nil) }
    case "permissions", "allow":
      let terminal = (body["terminal"] as? String).map { URL(fileURLWithPath: $0) }
      let permission = body["permission"] as? String
      Task { @MainActor in
        if let permission { await Permissions.allow(permission, terminal: terminal) }
        replyHandler(await Permissions.read(terminal: terminal), nil)
      }
    case "reopen":
      do {
        try reopenAfterExit([Bundle.main.bundlePath])
        NSApp.terminate(nil)
      } catch {
        replyHandler(nil, error.localizedDescription)
      }
    default:
      replyHandler(nil, "Unknown message")
    }
  }

  // MARK: Notifications

  func userNotificationCenter(
    _ center: UNUserNotificationCenter, willPresent notification: UNNotification,
    withCompletionHandler completionHandler: @escaping (UNNotificationPresentationOptions) -> Void
  ) {
    completionHandler(window?.isKeyWindow == true ? [] : [.banner, .list])
  }

  func userNotificationCenter(
    _ center: UNUserNotificationCenter, didReceive response: UNNotificationResponse,
    withCompletionHandler completionHandler: @escaping () -> Void
  ) {
    DispatchQueue.main.async { self.showWindow() }
    completionHandler()
  }

  // MARK: Menus

  private func setUpStatusItem() {
    statusItem = NSStatusBar.system.statusItem(withLength: NSStatusItem.squareLength)
    statusItem.button?.image = statusImage(attention: false)
    let menu = NSMenu()
    menu.delegate = self
    summary.isEnabled = false
    menu.addItem(summary)
    menu.addItem(topSeparator)
    menu.addItem(item("Open Tailor", #selector(showWindow)))
    menu.addItem(openAtLogin)
    menu.addItem(.separator())
    checkForUpdates.target = updater
    menu.addItem(restartToUpdate)
    menu.addItem(checkForUpdates)
    menu.addItem(autoUpdate)
    menu.addItem(.separator())
    menu.addItem(withTitle: "Quit Tailor", action: #selector(NSApplication.terminate(_:)), keyEquivalent: "q")
    statusItem.menu = menu
  }

  func menuNeedsUpdate(_ menu: NSMenu) {
    openAtLogin.state = SMAppService.mainApp.status == .enabled ? .on : .off
    restartToUpdate.isHidden = installUpdate == nil
    checkForUpdates.isHidden = !updatesItself || installUpdate != nil
    autoUpdate.isHidden = !updatesItself
    autoUpdate.state = updater.updater.automaticallyDownloadsUpdates ? .on : .off
  }

  private func show(summary text: String?) {
    summary.title = text ?? ""
    summary.isHidden = text == nil
    topSeparator.isHidden = summary.isHidden && restarts.isEmpty
  }

  // An app with patches it loads once it restarts, which the server does.
  private func show(restarts apps: [[String: String]]) {
    let menu = statusItem.menu!
    restarts.forEach(menu.removeItem)
    restarts = apps.map {
      let item = item("Restart \($0["name"] ?? "") to Load Changes", #selector(restartApp))
      item.representedObject = $0["id"]
      return item
    }
    for (i, item) in restarts.enumerated() { menu.insertItem(item, at: menu.index(of: summary) + 1 + i) }
  }

  @objc private func restartApp(_ sender: NSMenuItem) {
    guard let url, let id = sender.representedObject as? String,
      let token = URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems?.first(where: { $0.name == "token" })?.value
    else { return }
    var request = URLRequest(url: URL(string: "/api/apps/\(id)/restart", relativeTo: url)!)
    request.httpMethod = "POST"
    request.setValue(token, forHTTPHeaderField: "x-tailor-token")
    URLSession.shared.dataTask(with: request).resume()
  }

  @objc private func restartForUpdate() {
    installUpdate?()
  }

  func updater(_ updater: SPUUpdater, willInstallUpdateOnQuit item: SUAppcastItem, immediateInstallationBlock: @escaping () -> Void) -> Bool {
    installUpdate = immediateInstallationBlock
    return true
  }

  // A menu bar app: an alert from a scheduled check doesn't take focus from what's in front.
  var supportsGentleScheduledUpdateReminders: Bool { true }

  @objc private func toggleAutoUpdate() {
    updater.updater.automaticallyDownloadsUpdates.toggle()
  }

  @objc private func toggleOpenAtLogin() {
    do {
      if SMAppService.mainApp.status == .enabled {
        try SMAppService.mainApp.unregister()
      } else {
        try SMAppService.mainApp.register()
      }
    } catch {
      NSAlert(error: error).runModal()
    }
  }

  private func item(_ title: String, _ action: Selector) -> NSMenuItem {
    let item = NSMenuItem(title: title, action: action, keyEquivalent: "")
    item.target = self
    return item
  }

  private func mainMenu() -> NSMenu {
    let main = NSMenu()
    func submenu(_ title: String, _ items: [NSMenuItem]) {
      let menu = NSMenu(title: title)
      items.forEach(menu.addItem)
      main.addItem(withTitle: title, action: nil, keyEquivalent: "").submenu = menu
    }
    submenu("Tailor", [
      NSMenuItem(title: "About Tailor", action: #selector(NSApplication.orderFrontStandardAboutPanel(_:)), keyEquivalent: ""),
      .separator(),
      NSMenuItem(title: "Hide Tailor", action: #selector(NSApplication.hide(_:)), keyEquivalent: "h"),
      NSMenuItem(title: "Quit Tailor", action: #selector(NSApplication.terminate(_:)), keyEquivalent: "q"),
    ])
    submenu("Edit", [
      NSMenuItem(title: "Undo", action: Selector(("undo:")), keyEquivalent: "z"),
      NSMenuItem(title: "Redo", action: Selector(("redo:")), keyEquivalent: "Z"),
      .separator(),
      NSMenuItem(title: "Cut", action: #selector(NSText.cut(_:)), keyEquivalent: "x"),
      NSMenuItem(title: "Copy", action: #selector(NSText.copy(_:)), keyEquivalent: "c"),
      NSMenuItem(title: "Paste", action: #selector(NSText.paste(_:)), keyEquivalent: "v"),
      NSMenuItem(title: "Select All", action: #selector(NSText.selectAll(_:)), keyEquivalent: "a"),
    ])
    submenu("Window", [
      NSMenuItem(title: "Close", action: #selector(NSWindow.performClose(_:)), keyEquivalent: "w"),
      NSMenuItem(title: "Minimize", action: #selector(NSWindow.performMiniaturize(_:)), keyEquivalent: "m"),
    ])
    return main
  }
}

// The menu bar mark: Tailor's stitched wave cut out of a rounded square, with a notch and a
// dot when something needs the person.
func statusImage(attention: Bool) -> NSImage {
  let image = NSImage(size: NSSize(width: 18, height: 18), flipped: true) { _ in
    let context = NSGraphicsContext.current!
    NSColor.black.set()
    NSBezierPath(roundedRect: NSRect(x: 1.5, y: 1.5, width: 15, height: 15), xRadius: 4, yRadius: 4).fill()
    context.compositingOperation = .clear
    let wave = stitches(in: NSRect(x: 1.5, y: 1.5, width: 15, height: 15), width: 1.7)
    wave.stroke()
    if attention {
      NSBezierPath(ovalIn: NSRect(x: 10.5, y: -1, width: 9, height: 9)).fill()
      context.compositingOperation = .sourceOver
      NSBezierPath(ovalIn: NSRect(x: 12.5, y: 1, width: 5, height: 5)).fill()
    }
    return true
  }
  image.isTemplate = true
  return image
}

// macOS runs a quarantined app that wasn't moved with Finder (but by `mv`, say) from a read-only
// copy at a random path (App Translocation), where Sparkle won't update it. This clears the
// quarantine where Tailor really is and opens it from there instead.
func leaveTranslocation() -> Bool {
  typealias OriginalPath = @convention(c) (CFURL, UnsafeMutablePointer<Unmanaged<CFError>?>?) -> Unmanaged<CFURL>?
  guard Bundle.main.bundlePath.contains("/AppTranslocation/"),
    let symbol = dlsym(dlopen("/System/Library/Frameworks/Security.framework/Security", RTLD_LAZY),
      "SecTranslocateCreateOriginalPathForURL"),
    let original = unsafeBitCast(symbol, to: OriginalPath.self)(Bundle.main.bundleURL as CFURL, nil)?
      .takeRetainedValue() as URL?
  else { return false }
  // The bundle's own quarantine is what translocates it, so it goes last: if that fails, Tailor
  // stays where it is rather than reopening into the same place.
  for file in FileManager.default.subpaths(atPath: original.path) ?? [] {
    removexattr(original.appending(path: file).path, "com.apple.quarantine", XATTR_NOFOLLOW)
  }
  guard removexattr(original.path, "com.apple.quarantine", 0) == 0 else { return false }
  return (try? reopenAfterExit([original.path])) != nil
}

// Opens Tailor again once this process has exited, with these arguments to `open`.
func reopenAfterExit(_ arguments: [String]) throws {
  let waiter = Process()
  waiter.executableURL = URL(fileURLWithPath: "/bin/sh")
  waiter.arguments =
    ["-c", #"pid=$1; shift; while /bin/kill -0 "$pid" 2>/dev/null; do /bin/sleep 0.2; done; /usr/bin/open "$@""#, "sh", String(getpid())]
    + arguments
  try waiter.run()
}
