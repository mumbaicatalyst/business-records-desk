import Foundation
import PDFKit
import Vision
import AppKit

// Uses Apple's on-device PDFKit/Vision. Does not make network calls.
let args = CommandLine.arguments
guard args.count >= 3 else { exit(1) }
let url = URL(fileURLWithPath: args[1])
let mime = args[2]
func recognize(_ image: CGImage) throws -> String {
    let request = VNRecognizeTextRequest()
    request.recognitionLevel = .accurate
    request.usesLanguageCorrection = true
    try VNImageRequestHandler(cgImage: image, options: [:]).perform([request])
    return (request.results ?? []).compactMap { $0.topCandidates(1).first?.string }.joined(separator: "\n")
}
var output = ""
var method = "local-macos-pdfkit"
if mime == "application/pdf", let document = PDFDocument(url: url) {
    if document.pageCount > 40 { fputs("Limit PDFs to 40 pages for local extraction.\n", stderr); exit(1) }
    for i in 0..<document.pageCount {
        guard let page = document.page(at: i) else { continue }
        if let value = page.string, value.trimmingCharacters(in: .whitespacesAndNewlines).count > 30 {
            output += value + "\n"
        } else {
            method = "local-macos-vision-ocr"
            let image = page.thumbnail(of: NSSize(width: 1800, height: 2400), for: .mediaBox)
            var rect = NSRect(origin: .zero, size: image.size)
            if let cg = image.cgImage(forProposedRect: &rect, context: nil, hints: nil) {
                output += (try recognize(cg)) + "\n"
            }
        }
    }
} else if let image = NSImage(contentsOf: url) {
    method = "local-macos-vision-ocr"
    var rect = NSRect(origin: .zero, size: image.size)
    if let cg = image.cgImage(forProposedRect: &rect, context: nil, hints: nil) {
        output = try recognize(cg)
    }
}
let data = try JSONSerialization.data(withJSONObject: ["text": output, "method": method])
print(String(data: data, encoding: .utf8)!)
