import Foundation
import ImageIO
import UniformTypeIdentifiers

/// High-speed concurrent macOS ImageIO batch exporter for chatwrap.
/// Decodes HEIC/HEIF/JPEG/PNG/WebP/TIFF in one process using native ImageIO,
/// applies EXIF orientation during thumbnail generation, encodes JPEG with
/// zero metadata dictionaries, and deterministically strips APP1..APP15 & COM
/// markers before writing atomically.

struct ExportJob: Codable {
    let idx: Int
    let src: String
    let dst: String
    let maxDim: Int
}

struct ExportResult: Codable {
    let idx: Int
    let ok: Bool
    let bytes: Int
}

func stripJpegMetadata(_ data: Data) -> Data? {
    let bytes = [UInt8](data)
    let n = bytes.count
    guard n >= 4, bytes[0] == 0xFF, bytes[1] == 0xD8 else { return nil }
    var out = Data(capacity: n)
    out.append(contentsOf: [0xFF, 0xD8])
    var i = 2
    while i < n {
        if bytes[i] != 0xFF { return nil }
        while i < n && bytes[i] == 0xFF { i += 1 }
        if i >= n { break }
        let marker = bytes[i]
        i += 1
        if marker == 0xDA { // SOS
            out.append(contentsOf: [0xFF, 0xDA])
            out.append(contentsOf: bytes[i..<n])
            break
        }
        if marker == 0xD9 { // EOI
            out.append(contentsOf: [0xFF, 0xD9])
            break
        }
        if marker == 0x01 || (marker >= 0xD0 && marker <= 0xD7) {
            out.append(contentsOf: [0xFF, marker])
            continue
        }
        guard i + 2 <= n else { return nil }
        let segLen = (Int(bytes[i]) << 8) | Int(bytes[i + 1])
        guard segLen >= 2, i + segLen <= n else { return nil }
        // Strip APP1..APP15 (EXIF/XMP/ICC/Adobe) and COM comments
        let isMetadata = (marker >= 0xE1 && marker <= 0xEF) || marker == 0xFE
        if !isMetadata {
            out.append(contentsOf: [0xFF, marker])
            out.append(contentsOf: bytes[i..<(i + segLen)])
        }
        i += segLen
    }
    return out.count > 400 ? out : nil
}

func exportOne(_ job: ExportJob) -> ExportResult {
    let srcUrl = URL(fileURLWithPath: job.src)
    let dstUrl = URL(fileURLWithPath: job.dst)
    let maxDim = max(256, min(2400, job.maxDim))

    guard let src = CGImageSourceCreateWithURL(srcUrl as CFURL, nil) else {
        return ExportResult(idx: job.idx, ok: false, bytes: 0)
    }
    let thumbOpts: [CFString: Any] = [
        kCGImageSourceCreateThumbnailFromImageAlways: true,
        kCGImageSourceShouldCacheImmediately: true,
        kCGImageSourceCreateThumbnailWithTransform: true,
        kCGImageSourceThumbnailMaxPixelSize: maxDim,
    ]
    guard let cgImg = CGImageSourceCreateThumbnailAtIndex(src, 0, thumbOpts as CFDictionary) else {
        return ExportResult(idx: job.idx, ok: false, bytes: 0)
    }
    guard cgImg.width > 0 && cgImg.height > 0 else {
        return ExportResult(idx: job.idx, ok: false, bytes: 0)
    }

    let rawData = NSMutableData()
    let jpegType = UTType.jpeg.identifier as CFString
    guard let dest = CGImageDestinationCreateWithData(rawData, jpegType, 1, nil) else {
        return ExportResult(idx: job.idx, ok: false, bytes: 0)
    }
    let encodeProps: [CFString: Any] = [
        kCGImageDestinationLossyCompressionQuality: 0.82,
        kCGImageDestinationEmbedThumbnail: false,
    ]
    CGImageDestinationAddImage(dest, cgImg, encodeProps as CFDictionary)
    guard CGImageDestinationFinalize(dest) else {
        return ExportResult(idx: job.idx, ok: false, bytes: 0)
    }
    guard let stripped = stripJpegMetadata(rawData as Data) else {
        return ExportResult(idx: job.idx, ok: false, bytes: 0)
    }

    do {
        try FileManager.default.createDirectory(at: dstUrl.deletingLastPathComponent(), withIntermediateDirectories: true)
        try stripped.write(to: dstUrl, options: .atomic)
        return ExportResult(idx: job.idx, ok: true, bytes: stripped.count)
    } catch {
        return ExportResult(idx: job.idx, ok: false, bytes: 0)
    }
}

let args = Array(CommandLine.arguments.dropFirst())
guard args.count >= 2 else {
    fputs("Usage: export-media-bin <jobs.json> <results.json>\n", stderr)
    exit(1)
}

let jobsData = try Data(contentsOf: URL(fileURLWithPath: args[0]))
let jobs = try JSONDecoder().decode([ExportJob].self, from: jobsData)
var results = Array(repeating: ExportResult(idx: -1, ok: false, bytes: 0), count: jobs.count)
let lock = NSLock()

DispatchQueue.concurrentPerform(iterations: jobs.count) { i in
    let r = exportOne(jobs[i])
    lock.lock()
    results[i] = r
    lock.unlock()
}

let enc = JSONEncoder()
try enc.encode(results).write(to: URL(fileURLWithPath: args[1]), options: .atomic)
