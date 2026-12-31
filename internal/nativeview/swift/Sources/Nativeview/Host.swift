import AppKit
import NativeTransport
import NativeWire
import Security

@MainActor func makeViewHost() throws -> any ViewHost { Host() }

enum ViewError: Error { case noMetal, noWindow, noListener, invalidSignature }

@MainActor private final class Host: ViewHost {
    func open(win: NSWindow, rect: CGRect, executable: String, directory: String,
              onEvent: @escaping @Sendable (Event) -> Void) throws -> any Session {
        let surface = try RemoteView(onEvent)
        try surface.start(win: win, rect: rect, executable: executable, directory: directory)
        return surface
    }
}

@MainActor private final class RemoteView: Session {
    private let view = InputView(frame: .zero)
    private let presenter: Presenter
    private let child = Process()
    private var writer: ControlWriter?
    private var notify: (@Sendable (Event) -> Void)?
    private var observers = [NSObjectProtocol]()
    private var requested = false
    private var active = false
    private var generation: UInt64 = 0
    private var ended = false
    private var lastPresented: UInt64 = 0
    private var occlusions: [Bounds] = []
    private var appearance: (Bool, UInt32)?
    private var disconnected = false

    init(_ onEvent: @escaping @Sendable (Event) -> Void) throws {
        presenter = try Presenter()
        notify = onEvent
        view.layer = presenter.layer
        view.wantsLayer = true
    }

    func start(win: NSWindow, rect: CGRect, executable: String, directory: String) throws {
        guard let content = win.contentView else { throw ViewError.noWindow }
        let url = URL(fileURLWithPath: executable)
        var code: SecStaticCode?
        guard SecStaticCodeCreateWithPath(url as CFURL, [], &code) == errSecSuccess, let code,
              SecStaticCodeCheckValidity(code, [], nil) == errSecSuccess else { throw ViewError.invalidSignature }
        let name = "com.ttjl.work.native." + UUID().uuidString
        let listener = nv_listen(name)
        guard listener != 0 else { throw ViewError.noListener }
        let input = Pipe(), output = Pipe()
        child.standardInput = input
        child.standardOutput = output
        child.executableURL = url
        child.currentDirectoryURL = URL(fileURLWithPath: directory, isDirectory: true)
        child.arguments = ["--work-native-v0", name]
        let allowed = ["HOME", "USER", "LOGNAME", "SHELL", "LANG", "PATH", "TMPDIR", "XDG_CONFIG_HOME", "SSH_AUTH_SOCK", "TERMINFO_DIRS"]
        child.environment = ProcessInfo.processInfo.environment.filter { allowed.contains($0.key) || $0.key.hasPrefix("LC_") }
        child.terminationHandler = { [weak self] process in
            let status = process.terminationStatus
            let signal = process.terminationReason == .uncaughtSignal
            let reason = signal ? "原生程序被信号 \(status) 终止" : "原生程序退出，状态码 \(status)"
            DispatchQueue.main.async {
                if !signal && status == 0 { self?.finish("ended") }
                else { self?.finish("crashed", reason) }
            }
        }
        do { try child.run() } catch { nv_close_listener(listener); throw error }
        let channel = ControlWriter(input.fileHandleForWriting) { [weak self] in self?.controlLost() }
        writer = channel
        view.appearanceChanged = { [weak self] in self?.updateAppearance() }
        view.onInput = { [weak self] event in
            guard let self, self.active else { return }
            channel.send(event)
        }
        readControls(output.fileHandleForReading, handler: { [weak self] event in
            switch event {
            case .caret(let rect): self?.view.caret = rect
            case .accessibility(let text): self?.view.updateAccessibleText(text)
            case let .notification(title, body):
                let payload = ["title": String(title.prefix(256)), "body": String(body.prefix(4096))]
                if let data = try? JSONEncoder().encode(payload) {
                    self?.emit("notification", String(decoding: data, as: UTF8.self))
                }
            case .ended: self?.finish("ended")
            case .failure(let message): self?.finish("crashed", message)
            default: self?.finish("crashed", "无效的原生视图消息")
            }
        }, ended: { [weak self] in self?.controlLost() })
        content.addSubview(view, positioned: .above, relativeTo: nil)
        presenter.start(listener: listener, pid: child.processIdentifier,
            release: { [weak channel] frame in DispatchQueue.main.async { channel?.send(.release(frame)) } },
            presented: { [weak self] width, height in
                guard let self else { return }
                self.lastPresented = self.generation
                self.emit("presented", "", width, height)
            }, failed: { [weak self] in self?.finish("crashed", "GPU 呈现失败") })
        for name in [NSWindow.didChangeBackingPropertiesNotification, NSWindow.didChangeOcclusionStateNotification,
                     NSWindow.didChangeScreenNotification,
                     NSWindow.didMiniaturizeNotification, NSWindow.didDeminiaturizeNotification,
                     NSWindow.didBecomeKeyNotification, NSWindow.didResignKeyNotification, NSWindow.willCloseNotification] {
            observers.append(NotificationCenter.default.addObserver(forName: name, object: win, queue: .main) { [weak self] _ in
                MainActor.assumeIsolated {
                    if name == NSWindow.willCloseNotification { self?.finish("closed") } else { self?.sync() }
                }
            })
        }
        for name in [NSApplication.didHideNotification, NSApplication.didUnhideNotification] {
            observers.append(NotificationCenter.default.addObserver(forName: name, object: NSApp, queue: .main) { [weak self] _ in
                MainActor.assumeIsolated { self?.sync() }
            })
        }
        layout(win: win, rect: rect, visible: true, focus: true)
    }

    private func controlLost() {
        guard !ended, !disconnected else { return }
        disconnected = true
        // EOF can precede Process.terminationHandler. Prefer the exit status,
        // but still tear down a child that only closed its control channel.
        DispatchQueue.main.asyncAfter(deadline: .now() + .milliseconds(250)) { [weak self] in
            self?.finish("crashed", "原生程序控制通道已断开")
        }
    }

    private func emit(_ kind: String, _ message: String, _ width: Int = 0, _ height: Int = 0) {
        notify?(Event(kind: kind, message: message, pid: child.processIdentifier, width: Int32(width), height: Int32(height)))
    }

    func layout(win: NSWindow, rect: CGRect, visible: Bool, focus: Bool) {
        guard !ended, win === view.window, let content = win.contentView else { return }
        let frame = rect.intersection(content.bounds)
        requested = visible && !frame.isEmpty
        if requested { view.frame = frame; occlude(rects: occlusions) }
        if !requested && win.firstResponder === view { win.makeFirstResponder(nil) }
        sync()
        if active && focus { win.makeFirstResponder(view) }
    }

    func occlude(rects: [Bounds]) {
        guard let content = view.window?.contentView, !ended else { return }
        occlusions = Array(rects.prefix(128))
        let originY = content.isFlipped ? view.frame.minY : content.bounds.height - view.frame.maxY
        view.occlude(occlusions.map { CGRect(x: $0.x - view.frame.minX, y: $0.y - originY,
                                              width: $0.width, height: $0.height) })
    }

    private func updateAppearance() {
        guard let screen = view.window?.screen, !ended else { return }
        let dark = view.effectiveAppearance.bestMatch(from: [.aqua, .darkAqua]) == .darkAqua
        let id = (screen.deviceDescription[NSDeviceDescriptionKey("NSScreenNumber")] as? NSNumber)?.uint32Value ?? 0
        guard appearance?.0 != dark || appearance?.1 != id else { return }
        appearance = (dark, id)
        writer?.send(.appearance(dark, id))
    }

    private func sync() {
        guard let window = view.window, !ended else { return }
        let show = requested && window.isVisible && !window.isMiniaturized && !NSApp.isHidden
        view.isHidden = !show
        if !show {
            if active { presenter.update(generation: 0); writer?.send(.focus(false)); writer?.send(.visible(false)) }
            active = false
            return
        }
        let layer = presenter.layer, scale = window.backingScaleFactor
        let pixels = CGSize(width: (view.bounds.width * scale).rounded(), height: (view.bounds.height * scale).rounded())
        if !active || pixels != layer.drawableSize || scale != layer.contentsScale {
            generation &+= 1
            layer.contentsScale = scale
            layer.drawableSize = pixels
            presenter.update(generation: generation)
            let epoch = generation
            DispatchQueue.main.asyncAfter(deadline: .now() + 15) { [weak self] in
                guard let self, self.generation == epoch, self.lastPresented != epoch, self.active else { return }
                self.finish("crashed", "等待原生画面超时")
            }
            writer?.send(.size(generation, pixels.width / scale, pixels.height / scale, scale))
        }
        updateAppearance()
        if !active { writer?.send(.visible(true)) }
        active = true
        writer?.send(.focus(window.isKeyWindow && window.firstResponder === view))
    }

    func insertText(text: String) {
        guard active, view.window?.firstResponder === view else { return }
        for (i, line) in text.components(separatedBy: "\r").enumerated() {
            if i > 0 {
                view.onInput(.key(36, 0, "", "\r", true, false))
                view.onInput(.key(36, 0, "", "\r", false, false))
            }
            if !line.isEmpty { view.insertText(line, replacementRange: NSRange(location: NSNotFound, length: 0)) }
        }
    }

    nonisolated func close() {
        if Thread.isMainThread { MainActor.assumeIsolated { finish("closed") } }
        else { DispatchQueue.main.async { [self] in finish("closed") } }
    }

    private func finish(_ kind: String, _ message: String = "") {
        guard !ended else { return }
        ended = true
        active = false
        for token in observers { NotificationCenter.default.removeObserver(token) }
        observers.removeAll()
        view.removeFromSuperview()
        presenter.stop()
        writer?.send(.close)
        writer?.finish()
        writer = nil
        DispatchQueue.main.asyncAfter(deadline: .now() + 1) { [child] in
            if child.isRunning { child.terminate() }
        }
        DispatchQueue.main.asyncAfter(deadline: .now() + 3) { [child] in
            if child.isRunning { kill(child.processIdentifier, SIGKILL) }
        }
        emit(kind, message)
        notify = nil
    }
}
