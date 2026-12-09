import SwiftUI

// "Engine HUD" palette & building blocks — see Tasks/widgets-design.md. Original styling.

struct HUDPalette {
    let panel: Color
    let accent: Color
    let ink: Color
    let dim: Color
    let up = Color(red: 0.24, green: 0.86, blue: 0.52)
    let warn = Color(red: 0.96, green: 0.72, blue: 0.24)
    let down = Color(red: 0.94, green: 0.35, blue: 0.29)
    let unknown = Color(red: 0.55, green: 0.58, blue: 0.66)

    static func forScheme(_ scheme: ColorScheme) -> HUDPalette {
        scheme == .dark
            ? HUDPalette(panel: Color(red: 0.043, green: 0.063, blue: 0.125), accent: Color(red: 0.22, green: 0.83, blue: 0.96),
                         ink: Color(red: 0.93, green: 0.96, blue: 0.99), dim: Color(red: 0.62, green: 0.68, blue: 0.78))
            // Light mode: frosted steel panel, deep-ink text, darker accent so contrast stays >= 4.5:1.
            : HUDPalette(panel: Color(red: 0.91, green: 0.95, blue: 0.98), accent: Color(red: 0.0, green: 0.50, blue: 0.70),
                         ink: Color(red: 0.04, green: 0.07, blue: 0.13), dim: Color(red: 0.28, green: 0.34, blue: 0.44))
    }

    func color(_ h: Health) -> Color {
        switch h { case .up: return up; case .warn: return warn; case .down: return down; case .unknown: return unknown }
    }
    func color(_ o: Overall) -> Color {
        switch o { case .ok: return up; case .degraded: return warn; case .down: return down }
    }
}

/// Glass panel background: tinted fill, hex grid, a static scan-line frame and an accent edge.
struct HUDBackground: View {
    let palette: HUDPalette
    var body: some View {
        ZStack {
            palette.panel
            LinearGradient(colors: [palette.accent.opacity(0.14), .clear], startPoint: .topLeading, endPoint: .center)
            HexGrid().stroke(palette.accent.opacity(0.09), lineWidth: 0.6)
            GeometryReader { geo in
                // Static frame of the PWA's animated scan line.
                LinearGradient(colors: [.clear, palette.accent.opacity(0.5), .clear], startPoint: .leading, endPoint: .trailing)
                    .frame(height: 1.5).offset(y: geo.size.height * 0.34)
            }
        }
    }
}

struct HexGrid: Shape {
    func path(in rect: CGRect) -> Path {
        var p = Path()
        let r: CGFloat = 13, h = r * sqrt(3)
        var row = 0
        var y: CGFloat = 0
        while y < rect.height + h {
            var x: CGFloat = row % 2 == 0 ? 0 : r * 1.5
            while x < rect.width + r * 3 {
                for i in 0..<6 {
                    let a = CGFloat(i) * .pi / 3
                    let pt = CGPoint(x: x + r * cos(a), y: y + r * sin(a))
                    i == 0 ? p.move(to: pt) : p.addLine(to: pt)
                }
                p.closeSubpath()
                x += r * 3
            }
            y += h / 2; row += 1
        }
        return p
    }
}

/// L-shaped corner brackets (top-left + bottom-right) framing a row.
struct CornerBrackets: Shape {
    var length: CGFloat = 7
    func path(in rect: CGRect) -> Path {
        var p = Path()
        p.move(to: CGPoint(x: rect.minX, y: rect.minY + length)); p.addLine(to: CGPoint(x: rect.minX, y: rect.minY)); p.addLine(to: CGPoint(x: rect.minX + length, y: rect.minY))
        p.move(to: CGPoint(x: rect.maxX, y: rect.maxY - length)); p.addLine(to: CGPoint(x: rect.maxX, y: rect.maxY)); p.addLine(to: CGPoint(x: rect.maxX - length, y: rect.maxY))
        return p
    }
}

/// Radial "core": tick ring, health arc and a glowing centre.
struct CoreGauge: View {
    let up: Int
    let total: Int
    let overall: Overall
    var showLabel = true
    @Environment(\.colorScheme) private var scheme

    var body: some View {
        let pal = HUDPalette.forScheme(scheme)
        let tone = pal.color(overall)
        let ratio = total > 0 ? min(1, Double(up) / Double(total)) : 0
        GeometryReader { geo in
            let side = min(geo.size.width, geo.size.height)
            ZStack {
                Canvas { ctx, size in
                    let c = CGPoint(x: size.width / 2, y: size.height / 2)
                    let outer = side / 2
                    for i in 0..<60 {
                        let a = Double(i) / 60 * 2 * .pi - .pi / 2
                        let long = i % 5 == 0
                        let r1 = outer * (long ? 0.86 : 0.91)
                        var path = Path()
                        path.move(to: CGPoint(x: c.x + cos(a) * r1, y: c.y + sin(a) * r1))
                        path.addLine(to: CGPoint(x: c.x + cos(a) * outer * 0.99, y: c.y + sin(a) * outer * 0.99))
                        let lit = Double(i) / 60 <= ratio
                        ctx.stroke(path, with: .color(lit ? tone : pal.accent.opacity(long ? 0.5 : 0.25)),
                                   style: StrokeStyle(lineWidth: long ? 1.6 : 1, lineCap: .round))
                    }
                }
                Circle().stroke(pal.accent.opacity(0.18), lineWidth: side * 0.06).frame(width: side * 0.68, height: side * 0.68)
                Circle().trim(from: 0, to: ratio)
                    .stroke(tone, style: StrokeStyle(lineWidth: side * 0.06, lineCap: .round))
                    .rotationEffect(.degrees(-90))
                    .frame(width: side * 0.68, height: side * 0.68)
                    .shadow(color: tone.opacity(0.8), radius: side * 0.04)
                Circle().fill(tone.opacity(0.12)).frame(width: side * 0.46, height: side * 0.46)
                VStack(spacing: 0) {
                    Text("\(up)/\(total)").font(.system(size: side * 0.2, weight: .bold, design: .monospaced)).foregroundStyle(pal.ink)
                        .minimumScaleFactor(0.5).lineLimit(1)
                    if showLabel {
                        Text("HEALTH").font(.system(size: side * 0.065, design: .monospaced)).tracking(1.5).foregroundStyle(pal.dim)
                    }
                }
            }
            .frame(width: side, height: side)
            .position(x: geo.size.width / 2, y: geo.size.height / 2)
        }
    }
}

struct ProjectRow: View {
    let project: WidgetProject
    @Environment(\.colorScheme) private var scheme

    var body: some View {
        let pal = HUDPalette.forScheme(scheme)
        let tone = pal.color(project.health)
        HStack(spacing: 6) {
            Circle().fill(tone).frame(width: 6, height: 6).shadow(color: tone, radius: 3)
            Text(project.name.uppercased()).font(.system(size: 11, weight: .semibold, design: .monospaced)).foregroundStyle(pal.ink).lineLimit(1)
            Spacer(minLength: 4)
            Text(project.telemetry).font(.system(size: 9, design: .monospaced)).foregroundStyle(tone).lineLimit(1)
        }
        .padding(.horizontal, 7).padding(.vertical, 4)
        .overlay(CornerBrackets().stroke(pal.accent.opacity(0.85), lineWidth: 1.2))
    }
}
