import AppKit
import CoreVideo
import IOSurface
import Metal
import NativeTransport
import QuartzCore

// One queue owns the Mach receive right. A slow display can stall this queue,
// never the AppKit event loop. A slot is reusable only after the GPU is done.
final class Presenter {
    let layer = CAMetalLayer()
    private let device: MTLDevice
    private let queue: MTLCommandQueue
    private let lock = NSLock()
    private var stopped = false
    private var current: UInt64 = 0
    private var lastPresented: UInt64 = 0

    init() throws {
        guard let gpu = MTLCreateSystemDefaultDevice(), let commands = gpu.makeCommandQueue() else {
            throw ViewError.noMetal
        }
        device = gpu
        queue = commands
        layer.device = gpu
        layer.pixelFormat = .bgra8Unorm
        layer.colorspace = CGColorSpace(name: CGColorSpace.displayP3)
        layer.framebufferOnly = false
        layer.maximumDrawableCount = 3
        layer.allowsNextDrawableTimeout = true
        layer.isOpaque = true
        layer.contentsGravity = .resize
    }

    func update(generation: UInt64) {
        lock.lock(); current = generation; lock.unlock()
    }

    func stop() {
        lock.lock(); stopped = true; lock.unlock()
    }

    private func state() -> (Bool, UInt64) {
        lock.lock(); defer { lock.unlock() }
        return (stopped, current)
    }

    func start(listener: UInt32, pid: Int32, release: @escaping (UInt64) -> Void,
               presented: @escaping (Int, Int) -> Void, failed: @escaping () -> Void) {
        DispatchQueue.global(qos: .userInteractive).async { [self] in
            defer { nv_close_listener(listener) }
            while !state().0 {
                autoreleasepool {
                    var frame: UInt64 = 0, generation: UInt64 = 0
                    guard let surface = nv_receive(listener, pid, &frame, &generation, 100) else { return }
                    let width = IOSurfaceGetWidth(surface), height = IOSurfaceGetHeight(surface)
                    guard generation != 0, generation == state().1,
                          width == Int(layer.drawableSize.width), height == Int(layer.drawableSize.height),
                          IOSurfaceGetPixelFormat(surface) == kCVPixelFormatType_32BGRA,
                          IOSurfaceGetBytesPerElement(surface) == 4 else { release(frame); return }
                    let desc = MTLTextureDescriptor.texture2DDescriptor(pixelFormat: .bgra8Unorm,
                        width: width, height: height, mipmapped: false)
                    desc.storageMode = .shared
                    desc.usage = .shaderRead
                    guard let input = device.makeTexture(descriptor: desc, iosurface: surface, plane: 0),
                          let drawable = layer.nextDrawable(), let cmd = queue.makeCommandBuffer(),
                          let blit = cmd.makeBlitCommandEncoder() else { release(frame); return }
                    guard drawable.texture.width == width, drawable.texture.height == height,
                          state() == (false, generation) else { blit.endEncoding(); release(frame); return }
                    blit.copy(from: input, to: drawable.texture)
                    blit.endEncoding()
                    cmd.present(drawable)
                    cmd.addCompletedHandler { [self] buffer in
                        release(frame)
                        guard state() == (false, generation) else { return }
                        DispatchQueue.main.async { [self] in
                            guard buffer.status == .completed else { failed(); return }
                            guard lastPresented != generation, state() == (false, generation) else { return }
                            lastPresented = generation
                            presented(width, height)
                        }
                    }
                    cmd.commit()
                }
            }
        }
    }
}
