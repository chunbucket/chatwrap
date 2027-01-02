import Foundation
import CoreGraphics
import CoreText
import ImageIO
import UniformTypeIdentifiers

/// Native macOS CoreGraphics contact-sheet renderer for chatwrap.
/// Stitches labeled photo candidates (e.g. 4 months x 4 candidates = 16 shots)
/// into a single crisp JPEG so multimodal agents can pick hero photos in 2-4
/// image reads instead of inspecting 40-60 individual files.

struct SheetTile: Codable {
    let label: String
    let src: String
    let sub: String
}

struct SheetRow: Codable {
    let title: String
    let tiles: [SheetTile]
}

struct SheetSpec: Codable {
    let outPath: String
    let rows: [SheetRow]
}

func drawText(_ ctx: CGContext, text: String, x: CGFloat, y: CGFloat, size: CGFloat, bold: Bool, r: CGFloat, g: CGFloat, b: CGFloat) {
    let fontName = (bold ? "Helvetica-Bold" : "Helvetica") as CFString
    let font = CTFontCreateWithName(fontName, size, nil)
    let color = CGColor(colorSpace: CGColorSpaceCreateDeviceRGB(), components: [r, g, b, 1.0])!
    let attrs: [CFString: Any] = [
        kCTFontAttributeName: font,
        kCTForegroundColorAttributeName: color,
    ]
    let attrStr = CFAttributedStringCreate(nil, text as CFString, attrs as CFDictionary)!
    let line = CTLineCreateWithAttributedString(attrStr)
    ctx.saveGState()
    ctx.textMatrix = .identity
    ctx.textPosition = CGPoint(x: x, y: y)
    CTLineDraw(line, ctx)
    ctx.restoreGState()
}

func loadCGImage(_ path: String, maxDim: Int = 480) -> CGImage? {
    let url = URL(fileURLWithPath: path)
    guard let src = CGImageSourceCreateWithURL(url as CFURL, nil) else { return nil }
    let opts: [CFString: Any] = [
        kCGImageSourceCreateThumbnailFromImageAlways: true,
        kCGImageSourceCreateThumbnailWithTransform: true,
        kCGImageSourceThumbnailMaxPixelSize: maxDim,
    ]
    return CGImageSourceCreateThumbnailAtIndex(src, 0, opts as CFDictionary)
}

func renderSheet(_ spec: SheetSpec) -> Bool {
    guard !spec.rows.isEmpty else { return false }
    let cols = max(1, spec.rows.map { $0.tiles.count }.max() ?? 4)
    let pad: CGFloat = 16
    let gap: CGFloat = 12
    let rowHdrH: CGFloat = 26
    let tileW: CGFloat = 310
    let imgH: CGFloat = 210
    let capH: CGFloat = 22
    let tileH: CGFloat = imgH + capH
    let rowBlockH: CGFloat = rowHdrH + tileH + 14

    let width = Int(pad * 2 + CGFloat(cols) * tileW + CGFloat(max(0, cols - 1)) * gap)
    let height = Int(pad * 2 + CGFloat(spec.rows.count) * rowBlockH)

    let cs = CGColorSpaceCreateDeviceRGB()
    guard let ctx = CGContext(
        data: nil,
        width: width,
        height: height,
        bitsPerComponent: 8,
        bytesPerRow: 0,
        space: cs,
        bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue
    ) else { return false }

    // Dark slate background for crisp visual separation
    ctx.setFillColor(red: 0.09, green: 0.11, blue: 0.15, alpha: 1.0)
    ctx.fill(CGRect(x: 0, y: 0, width: width, height: height))

    let totalH = CGFloat(height)
    for (rIdx, row) in spec.rows.enumerated() {
        let topY = pad + CGFloat(rIdx) * rowBlockH
        let hdrBaseY = totalH - topY - 18
        drawText(ctx, text: String(row.title.prefix(88)), x: pad, y: hdrBaseY, size: 15, bold: true, r: 0.94, g: 0.96, b: 1.0)

        for (cIdx, tile) in row.tiles.enumerated() {
            let x = pad + CGFloat(cIdx) * (tileW + gap)
            let cardTopY = topY + rowHdrH
            let imgY = totalH - cardTopY - imgH
            let capY = imgY - capH

            // Card frame
            ctx.setFillColor(red: 0.14, green: 0.17, blue: 0.22, alpha: 1.0)
            ctx.fill(CGRect(x: x, y: capY, width: tileW, height: tileH))

            // Draw photo center-cropped (aspect-fill) inside tile
            let imgRect = CGRect(x: x, y: imgY, width: tileW, height: imgH)
            if let img = loadCGImage(tile.src, maxDim: 520) {
                ctx.saveGState()
                ctx.clip(to: imgRect)
                let iw = CGFloat(img.width)
                let ih = CGFloat(img.height)
                let scale = max(tileW / max(1, iw), imgH / max(1, ih))
                let dw = iw * scale
                let dh = ih * scale
                let dx = x + (tileW - dw) * 0.5
                let dy = imgY + (imgH - dh) * 0.5
                ctx.interpolationQuality = .high
                ctx.draw(img, in: CGRect(x: dx, y: dy, width: dw, height: dh))
                ctx.restoreGState()
            } else {
                ctx.setFillColor(red: 0.22, green: 0.24, blue: 0.28, alpha: 1.0)
                ctx.fill(imgRect)
            }

            // High-contrast label pill top-left of tile
            let badgeW: CGFloat = max(62, CGFloat(tile.label.count) * 8.5 + 16)
            let badgeRect = CGRect(x: x + 6, y: imgY + imgH - 26, width: badgeW, height: 20)
            ctx.setFillColor(red: 0.04, green: 0.30, blue: 0.82, alpha: 0.94)
            ctx.fill(badgeRect)
            drawText(ctx, text: tile.label, x: x + 12, y: imgY + imgH - 21, size: 12, bold: true, r: 1.0, g: 1.0, b: 1.0)

            // Subtitle footer
            drawText(ctx, text: String(tile.sub.prefix(44)), x: x + 6, y: capY + 6, size: 10.5, bold: false, r: 0.80, g: 0.86, b: 0.95)
        }
    }

    guard let outImg = ctx.makeImage() else { return false }
    let outUrl = URL(fileURLWithPath: spec.outPath)
    do {
        try FileManager.default.createDirectory(at: outUrl.deletingLastPathComponent(), withIntermediateDirectories: true)
    } catch { return false }
    let jpegType = UTType.jpeg.identifier as CFString
    guard let dest = CGImageDestinationCreateWithURL(outUrl as CFURL, jpegType, 1, nil) else { return false }
    let props: [CFString: Any] = [kCGImageDestinationLossyCompressionQuality: 0.84]
    CGImageDestinationAddImage(dest, outImg, props as CFDictionary)
    return CGImageDestinationFinalize(dest)
}

let args = Array(CommandLine.arguments.dropFirst())
guard let specFile = args.first else {
    fputs("Usage: contact-sheet-bin <sheets-spec.json>\n", stderr)
    exit(1)
}
let data = try Data(contentsOf: URL(fileURLWithPath: specFile))
let specs = try JSONDecoder().decode([SheetSpec].self, from: data)
var rendered = 0
for sp in specs {
    if renderSheet(sp) { rendered += 1 }
}
print("{\"ok\":true,\"rendered\":\(rendered)}")
