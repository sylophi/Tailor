import AppKit

// The wave from the logo (a 32 × 32 drawing) fitted to `rect`, dashed like stitches.
func stitches(in rect: NSRect, width: CGFloat) -> NSBezierPath {
  let k = rect.width / 32
  let p = { (x: CGFloat, y: CGFloat) in NSPoint(x: rect.minX + x * k, y: rect.minY + y * k) }
  let wave = NSBezierPath()
  wave.move(to: p(7, 20))
  wave.curve(to: p(16, 17.5), controlPoint1: p(10.5, 13), controlPoint2: p(13.5, 13))
  wave.curve(to: p(25, 15), controlPoint1: p(18.5, 22), controlPoint2: p(21.5, 22))
  wave.lineWidth = width
  // The logo divides the wave into 26 parts: stitches of 5 and gaps of 2.
  let unit = length(of: wave) / 26
  wave.setLineDash([5 * unit, 2 * unit], count: 2, phase: 0)
  return wave
}

func length(of path: NSBezierPath) -> CGFloat {
  let flat = path.flattened
  var total: CGFloat = 0
  var last = NSPoint.zero
  var points = [NSPoint](repeating: .zero, count: 3)
  for i in 0..<flat.elementCount {
    let kind = flat.element(at: i, associatedPoints: &points)
    if kind == .lineTo { total += hypot(points[0].x - last.x, points[0].y - last.y) }
    last = points[0]
  }
  return total
}
