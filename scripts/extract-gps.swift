import Foundation
import ImageIO
import AVFoundation

/// Coarse-privacy local GPS extractor for macOS image/video attachments.
/// Quantizes every output coordinate to 0.1 degrees (~11 km) before writing JSON
/// so precise street-level locations are never persisted into wrapped artifacts.

let args = Array(CommandLine.arguments.dropFirst())
guard let listFile = args.first, let outFile = args.dropFirst().first else {
    fputs("Usage: swift scripts/extract-gps.swift <input_attachments.json> <output_coarse_gps.json>\n", stderr)
    exit(1)
}

struct AttItem: Codable {
    let msg_id: Int
    let att_id: Int
    let path: String
    let mime: String
    let sender: String
    let dt: String
}

struct CoarseGpsResult: Codable {
    let msg_id: Int
    let att_id: Int
    let sender: String
    let dt: String
    let mime: String
    let lat: Double
    let lon: Double
}

func roundCoarse(_ v: Double) -> Double {
    return (v * 10.0).rounded() / 10.0
}

func parseISO6709(_ s: String) -> (Double, Double)? {
    let clean = s.trimmingCharacters(in: CharacterSet(charactersIn: "/ \n\r\t"))
    let pattern = #"([+-]\d+(?:\.\d+)?)([+-]\d+(?:\.\d+)?)"#
    guard let regex = try? NSRegularExpression(pattern: pattern),
          let match = regex.firstMatch(in: clean, range: NSRange(clean.startIndex..., in: clean)),
          let r1 = Range(match.range(at: 1), in: clean),
          let r2 = Range(match.range(at: 2), in: clean),
          let lat = Double(clean[r1]),
          let lon = Double(clean[r2]) else { return nil }
    return (lat, lon)
}

let data = try Data(contentsOf: URL(fileURLWithPath: listFile))
let items = try JSONDecoder().decode([AttItem].self, from: data)
var results: [CoarseGpsResult] = []

for item in items {
    let url = URL(fileURLWithPath: item.path)
    var latOpt: Double? = nil
    var lonOpt: Double? = nil

    if item.mime.hasPrefix("video/") {
        let asset = AVURLAsset(url: url)
        for m in asset.commonMetadata {
            if m.commonKey == .commonKeyLocation, let v = m.stringValue, let (la, lo) = parseISO6709(v) {
                latOpt = la; lonOpt = lo; break
            }
        }
    } else if let src = CGImageSourceCreateWithURL(url as CFURL, nil),
              let props = CGImageSourceCopyPropertiesAtIndex(src, 0, nil) as? [CFString: Any],
              let gps = props[kCGImagePropertyGPSDictionary] as? [CFString: Any],
              var lat = gps[kCGImagePropertyGPSLatitude] as? Double,
              var lon = gps[kCGImagePropertyGPSLongitude] as? Double {
        if let latRef = gps[kCGImagePropertyGPSLatitudeRef] as? String, latRef.uppercased() == "S" { lat = -abs(lat) }
        if let lonRef = gps[kCGImagePropertyGPSLongitudeRef] as? String, lonRef.uppercased() == "W" { lon = -abs(lon) }
        latOpt = lat; lonOpt = lon
    }

    if let lat = latOpt, let lon = lonOpt, (abs(lat) > 0.001 || abs(lon) > 0.001) {
        results.append(CoarseGpsResult(
            msg_id: item.msg_id,
            att_id: item.att_id,
            sender: item.sender,
            dt: item.dt,
            mime: item.mime,
            lat: roundCoarse(lat),
            lon: roundCoarse(lon)
        ))
    }
}

let enc = JSONEncoder()
enc.outputFormatting = [.prettyPrinted]
try enc.encode(results).write(to: URL(fileURLWithPath: outFile))
print("Extracted \(results.count) coarse (0.1-deg) GPS records from \(items.count) media items.")
