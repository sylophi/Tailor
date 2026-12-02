import AppKit

// Draws Tailor's app icon into assets/icon.icns, and assets/icon.png for the README. Both are
// committed, so a build doesn't need this. Run from the repo root with bun run icon.
@main
struct Icon {
  static func main() throws {
    let iconset = FileManager.default.temporaryDirectory.appendingPathComponent("Tailor.iconset")
    try? FileManager.default.removeItem(at: iconset)
    try FileManager.default.createDirectory(at: iconset, withIntermediateDirectories: true)
    for points in [16, 32, 128, 256, 512] {
      for scale in [1, 2] {
        let name = scale == 1 ? "icon_\(points)x\(points).png" : "icon_\(points)x\(points)@2x.png"
        try render(pixels: points * scale).write(to: iconset.appendingPathComponent(name))
      }
    }
    try render(pixels: 256).write(to: URL(fileURLWithPath: "assets/icon.png"))
    let iconutil = try Process.run(
      URL(fileURLWithPath: "/usr/bin/iconutil"), arguments: ["-c", "icns", iconset.path, "-o", "assets/icon.icns"])
    iconutil.waitUntilExit()
    try FileManager.default.removeItem(at: iconset)
  }

  static func render(pixels: Int) -> Data {
    let bitmap = NSBitmapImageRep(
      bitmapDataPlanes: nil, pixelsWide: pixels, pixelsHigh: pixels, bitsPerSample: 8, samplesPerPixel: 4,
      hasAlpha: true, isPlanar: false, colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 0)!
    let cg = NSGraphicsContext(bitmapImageRep: bitmap)!.cgContext
    // Draw on a 1024 canvas, top-down like the logo's SVG.
    let scale = CGFloat(pixels) / 1024
    cg.translateBy(x: 0, y: CGFloat(pixels))
    cg.scaleBy(x: scale, y: -scale)
    NSGraphicsContext.current = NSGraphicsContext(cgContext: cg, flipped: true)

    // The shape and margins of macOS app icons.
    let body = NSRect(x: 100, y: 100, width: 824, height: 824)
    let shape = NSBezierPath(roundedRect: body, xRadius: 185, yRadius: 185)
    NSGraphicsContext.saveGraphicsState()
    let shadow = NSShadow()
    shadow.shadowBlurRadius = 24 * scale
    shadow.shadowOffset = NSSize(width: 0, height: -10 * scale)
    shadow.shadowColor = NSColor.black.withAlphaComponent(0.3)
    shadow.set()
    NSColor.black.setFill()
    shape.fill()
    NSGraphicsContext.restoreGraphicsState()

    let top = NSColor(srgbRed: 0.24, green: 0.24, blue: 0.255, alpha: 1)
    let bottom = NSColor(srgbRed: 0.1, green: 0.1, blue: 0.11, alpha: 1)
    NSGradient(starting: top, ending: bottom)!.draw(in: shape, angle: 90)
    NSColor.white.withAlphaComponent(0.1).setStroke()
    let rim = NSBezierPath(roundedRect: body.insetBy(dx: 2, dy: 2), xRadius: 183, yRadius: 183)
    rim.lineWidth = 4
    rim.stroke()

    NSColor(srgbRed: 0.96, green: 0.96, blue: 0.97, alpha: 1).setStroke()
    stitches(in: body, width: 2.6 * body.width / 32).stroke()

    NSGraphicsContext.current = nil
    return bitmap.representation(using: .png, properties: [:])!
  }
}
