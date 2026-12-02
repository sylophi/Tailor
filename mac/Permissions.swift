import AppKit
import UserNotifications

// What macOS lets Tailor do, for the window's Permissions section. Each is "allowed",
// "denied" or "unknown", which is macOS not having asked yet, or not saying.
enum Permissions {
  // Reads them all. Automation is for the terminal Tailor opens agents in.
  static func read(terminal: URL?) async -> [String: String] {
    var result = ["appManagement": appManagement(), "notifications": await notifications()]
    if let terminal { result["automation"] = await automation(of: terminal, ask: false) }
    return result
  }

  // Asks for one, where macOS lets an app ask, and otherwise opens its place in System Settings.
  static func allow(_ permission: String, terminal: URL?) async {
    let state = await read(terminal: terminal)[permission]
    switch permission {
    case "notifications" where state == "unknown":
      _ = try? await UNUserNotificationCenter.current().requestAuthorization(options: [.alert])
    case "automation" where state == "unknown":
      // macOS only asks about an app that's running.
      _ = try? await NSWorkspace.shared.openApplication(at: terminal!, configuration: .init())
      _ = await automation(of: terminal!, ask: true)
    default:
      NSWorkspace.shared.open(settings(permission))
    }
  }

  private static func settings(_ permission: String) -> URL {
    let pane = [
      "appManagement": "com.apple.preference.security?Privacy_AppBundles",
      "notifications": "com.apple.Notifications-Settings.extension?id=\(Bundle.main.bundleIdentifier ?? "")",
      "automation": "com.apple.preference.security?Privacy_Automation",
    ][permission] ?? "com.apple.preference.security"
    return URL(string: "x-apple.systempreferences:\(pane)")!
  }

  // macOS has no public way to read App Management, so this asks TCC's own preflight, which
  // answers for this app and the server it runs.
  private static func appManagement() -> String {
    typealias Preflight = @convention(c) (CFString, CFDictionary?) -> Int32
    guard let tcc = dlopen("/System/Library/PrivateFrameworks/TCC.framework/TCC", RTLD_NOW),
      let symbol = dlsym(tcc, "TCCAccessPreflight")
    else { return "unknown" }
    switch unsafeBitCast(symbol, to: Preflight.self)("kTCCServiceSystemPolicyAppBundles" as CFString, nil) {
    case 0: return "allowed"
    case 1: return "denied"
    default: return "unknown"
    }
  }

  private static func notifications() async -> String {
    switch await UNUserNotificationCenter.current().notificationSettings().authorizationStatus {
    case .authorized, .provisional: return "allowed"
    case .denied: return "denied"
    default: return "unknown"
    }
  }

  // Waits on the person when it asks, so it runs off the main thread.
  private static func automation(of terminal: URL, ask: Bool) async -> String {
    guard let id = Bundle(url: terminal)?.bundleIdentifier else { return "unknown" }
    return await Task.detached {
      let target = NSAppleEventDescriptor(bundleIdentifier: id)
      switch AEDeterminePermissionToAutomateTarget(target.aeDesc, typeWildCard, typeWildCard, ask) {
      case noErr: return "allowed"
      case OSStatus(errAEEventNotPermitted): return "denied"
      default: return "unknown"
      }
    }.value
  }
}
