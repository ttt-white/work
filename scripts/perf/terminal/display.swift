// Test-only, for a single disposable window belonging to the harness. Does
// not capture the desktop or save images. Measure the compositor timestamp of
// each color change, not the time ScreenCaptureKit calls the consumer.
import AppKit
import AVFoundation
import ScreenCaptureKit

// Only the serial capture queue reads and writes sampling state.
final class Meter: NSObject, SCStreamOutput, @unchecked Sendable {
    private let pid: pid_t
    private var expected = false, pending = false, finished = false
    private var start: Double = 0
    private var samples = [Double]()
    private var frames = 0, lastRed = 0, lastGreen = 0
    private var timebase = mach_timebase_info_data_t()
    let queue = DispatchQueue(label: "work.perf.display", qos: .userInteractive)
    let complete: ([Double]) -> Void

    init(_ pid: pid_t, complete: @escaping ([Double]) -> Void) {
        self.pid = pid
        self.complete = complete
        super.init()
        mach_timebase_info(&timebase)
    }
    private func millis(_ ticks: UInt64) -> Double {
        Double(ticks) * Double(timebase.numer) / Double(timebase.denom) / 1e6
    }
    func timedOut() {
        guard !finished else { return }
        fputs("Display timeout pid=\(pid) frames=\(frames) samples=\(samples.count) red=\(lastRed) green=\(lastGreen) expected=\(expected ? "green" : "red")\n", stderr)
        exit(4)
    }
    func key(_ code: CGKeyCode) {
        for down in [true, false] {
            let event = CGEvent(keyboardEventSource: nil, virtualKey: code, keyDown: down)!
            event.flags = []
            event.postToPid(pid)
        }
    }
    func stream(_ stream: SCStream, didOutputSampleBuffer sampleBuffer: CMSampleBuffer, of type: SCStreamOutputType) {
        guard !pending, !finished, let data = sampleBuffer.imageBuffer,
              let items = CMSampleBufferGetSampleAttachmentsArray(sampleBuffer, createIfNecessary: false) as? [[SCStreamFrameInfo: Any]],
              let item = items.first, let raw = item[.status] as? Int, raw == SCFrameStatus.complete.rawValue,
              let clock = item[.displayTime] as? UInt64 else { return }
        let time = millis(clock)
        guard time >= start, CVPixelBufferLockBaseAddress(data, .readOnly) == kCVReturnSuccess else { return }
        defer { CVPixelBufferUnlockBaseAddress(data, .readOnly) }
        let w = CVPixelBufferGetWidth(data), h = CVPixelBufferGetHeight(data)
        let base = CVPixelBufferGetBaseAddress(data)!.assumingMemoryBound(to: UInt8.self)
        var red = 0, green = 0
        for y in (h/4)..<(3*h/4) {
            let line = base + y * CVPixelBufferGetBytesPerRow(data)
            for x in (w/5)..<(4*w/5) {
                let px = line + x*4
                if Int(px[2]) > 155 && Int(px[2]) - Int(px[1]) > 75 && px[0] < 150 { red += 1 }
                if Int(px[1]) > 155 && Int(px[1]) - Int(px[2]) > 75 && px[0] < 150 { green += 1 }
            }
        }
        frames += 1
        lastRed = red; lastGreen = green
        guard expected ? green > max(35, red * 2) : red > max(35, green * 2) else { return }
        if start > 0 { samples.append(time - start) }
        if samples.count == 110 {
            finished = true
            complete(Array(samples.dropFirst(10)))
            return
        }
        pending = true
        // Avoid phase locking to the screen's refresh interval.
        queue.asyncAfter(deadline: .now() + .milliseconds(30 + (samples.count * 17 % 23))) { [self] in
            expected.toggle()
            pending = false
            start = millis(mach_absolute_time())
            key(36) // Return: independent of the active input layout
        }
    }
}

@main struct Probe {
    static func main() async throws {
        NSApplication.shared.setActivationPolicy(.prohibited)
        guard CGPreflightScreenCaptureAccess(), CGPreflightPostEventAccess() else {
            fputs("Display sampling requires existing capture and input permissions\n", stderr); exit(77)
        }
        let pid = pid_t(CommandLine.arguments[1])!
        var info = proc_bsdinfo()
        let size = Int32(MemoryLayout.size(ofValue: info))
        guard proc_pidinfo(pid, PROC_PIDTBSDINFO, 0, &info, size) == size,
              pid == getppid() || info.pbi_ppid == getppid(), info.pbi_uid == getuid() else { exit(2) }
        let choices = try await SCShareableContent.excludingDesktopWindows(true, onScreenWindowsOnly: true)
        guard let window = choices.windows.filter({ $0.owningApplication?.processID == pid && $0.windowLayer == 0 })
            .max(by: { $0.frame.width < $1.frame.width }) else { fputs("Missing test window\n", stderr); exit(3) }
        let config = SCStreamConfiguration()
        config.width = 320
        config.height = Int(320 * window.frame.height / window.frame.width)
        config.minimumFrameInterval = CMTime(value: 1, timescale: 240)
        config.pixelFormat = kCVPixelFormatType_32BGRA
        config.showsCursor = false
        config.queueDepth = 3
        let stream = SCStream(filter: SCContentFilter(desktopIndependentWindow: window), configuration: config, delegate: nil)
        let (results, handler) = AsyncStream<[Double]>.makeStream()
        let meter = Meter(pid) { handler.yield($0); handler.finish() }
        try stream.addStreamOutput(meter, type: .screen, sampleHandlerQueue: meter.queue)
        try await stream.startCapture()
        meter.queue.asyncAfter(deadline: .now() + 20) { meter.timedOut() }
        for await data in results {
            try await stream.stopCapture()
            let encoded = try JSONEncoder().encode(data)
            print(String(decoding: encoded, as: UTF8.self))
            meter.key(53) // Escape
        }
    }
}
