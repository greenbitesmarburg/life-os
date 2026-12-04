// Encodes timeline.json (screencast frames + narration clips) into an H.264/AAC MP4 using AVFoundation only.
import AVFoundation
import CoreImage
import Foundation
import ImageIO

struct Frame: Decodable { let t: Double; let file: String }
struct Clip: Decodable { let t: Double; let file: String }
struct Timeline: Decodable { let width: Int; let height: Int; let duration: Double; let frames: [Frame]; let audio: [Clip] }

let args = CommandLine.arguments
let dir = URL(fileURLWithPath: args[1])
let out = URL(fileURLWithPath: args[2])
let tl = try JSONDecoder().decode(Timeline.self, from: Data(contentsOf: dir.appendingPathComponent("timeline.json")))
let fps: Int32 = 30
let silent = dir.appendingPathComponent("silent.mp4")
try? FileManager.default.removeItem(at: silent)
try? FileManager.default.removeItem(at: out)

// 1) video track
let writer = try AVAssetWriter(outputURL: silent, fileType: .mp4)
let input = AVAssetWriterInput(mediaType: .video, outputSettings: [
  AVVideoCodecKey: AVVideoCodecType.h264, AVVideoWidthKey: tl.width, AVVideoHeightKey: tl.height,
  AVVideoCompressionPropertiesKey: [AVVideoAverageBitRateKey: 6_000_000, AVVideoProfileLevelKey: AVVideoProfileLevelH264HighAutoLevel, AVVideoMaxKeyFrameIntervalKey: 60],
])
input.expectsMediaDataInRealTime = false
let adaptor = AVAssetWriterInputPixelBufferAdaptor(assetWriterInput: input, sourcePixelBufferAttributes: [
  kCVPixelBufferPixelFormatTypeKey as String: kCVPixelFormatType_32BGRA, kCVPixelBufferWidthKey as String: tl.width, kCVPixelBufferHeightKey as String: tl.height,
])
writer.add(input)
writer.startWriting()
writer.startSession(atSourceTime: .zero)

let ctx = CIContext()
func buffer(for path: String) -> CVPixelBuffer? {
  guard let src = CGImageSourceCreateWithURL(URL(fileURLWithPath: path) as CFURL, nil), let img = CGImageSourceCreateImageAtIndex(src, 0, nil) else { return nil }
  var pb: CVPixelBuffer?
  CVPixelBufferPoolCreatePixelBuffer(nil, adaptor.pixelBufferPool!, &pb)
  guard let b = pb else { return nil }
  var ci = CIImage(cgImage: img)
  if img.width != tl.width || img.height != tl.height {
    ci = ci.transformed(by: CGAffineTransform(scaleX: CGFloat(tl.width) / CGFloat(img.width), y: CGFloat(tl.height) / CGFloat(img.height)))
  }
  ctx.render(ci, to: b)
  return b
}

let frames = tl.frames.sorted { $0.t < $1.t }
let total = Int(ceil(tl.duration * Double(fps)))
var fi = 0
var current: CVPixelBuffer? = frames.first.flatMap { buffer(for: $0.file) }
var currentIndex = 0
for i in 0..<total {
  let t = Double(i) / Double(fps)
  while fi + 1 < frames.count && frames[fi + 1].t <= t { fi += 1 }
  if fi != currentIndex, let b = buffer(for: frames[fi].file) { current = b; currentIndex = fi }
  while !input.isReadyForMoreMediaData { Thread.sleep(forTimeInterval: 0.002) }
  if let b = current { adaptor.append(b, withPresentationTime: CMTime(value: CMTimeValue(i), timescale: fps)) }
}
input.markAsFinished()
let sem = DispatchSemaphore(value: 0)
writer.finishWriting { sem.signal() }
sem.wait()
guard writer.status == .completed else { print("video failed", writer.error as Any); exit(1) }
print("video track done (\(total) frames)")

// 2) mux narration
let comp = AVMutableComposition()
let vAsset = AVURLAsset(url: silent)
let vTrack = try await vAsset.loadTracks(withMediaType: .video).first!
let vDur = try await vAsset.load(.duration)
let cv = comp.addMutableTrack(withMediaType: .video, preferredTrackID: kCMPersistentTrackID_Invalid)!
try cv.insertTimeRange(CMTimeRange(start: .zero, duration: vDur), of: vTrack, at: .zero)
let ca = comp.addMutableTrack(withMediaType: .audio, preferredTrackID: kCMPersistentTrackID_Invalid)!
var lastEnd = CMTime.zero
for clip in tl.audio {
  let a = AVURLAsset(url: URL(fileURLWithPath: clip.file))
  guard let at = try await a.loadTracks(withMediaType: .audio).first else { continue }
  let d = try await a.load(.duration)
  var start = CMTime(seconds: clip.t, preferredTimescale: 600)
  if start < lastEnd { start = lastEnd }               // never overlap two narration clips
  if start + d > vDur { continue }
  try ca.insertTimeRange(CMTimeRange(start: .zero, duration: d), of: at, at: start)
  lastEnd = start + d
}
guard let exp = AVAssetExportSession(asset: comp, presetName: AVAssetExportPresetPassthrough) else { exit(1) }
exp.outputURL = out
exp.outputFileType = .mp4
await exp.export()
if exp.status != .completed {
  // passthrough can't take AIFF audio on some systems — fall back to re-encode
  try? FileManager.default.removeItem(at: out)
  let exp2 = AVAssetExportSession(asset: comp, presetName: AVAssetExportPreset1920x1080)!
  exp2.outputURL = out; exp2.outputFileType = .mp4
  await exp2.export()
  guard exp2.status == .completed else { print("export failed", exp2.error as Any); exit(1) }
}
print("wrote \(out.path)")
