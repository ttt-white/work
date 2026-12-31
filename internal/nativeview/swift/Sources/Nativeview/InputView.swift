import AppKit
import NativeWire

typealias InputEvent = Control

/// Owns AppKit input while the remote surface is first responder. All positions
/// are logical points from the top left, including the remote caret rectangle.
class InputView: NSView, NSTextInputClient {
    var onInput: (InputEvent) -> Void = { _ in }
    var appearanceChanged: () -> Void = {}
    private var holes = [CGRect]()
    private var accessibleText = ""
    private var lastRead: TimeInterval = -.infinity

    override func viewDidChangeEffectiveAppearance() {
        super.viewDidChangeEffectiveAppearance()
        appearanceChanged()
    }

    override func isAccessibilityElement() -> Bool { !isHiddenOrHasHiddenAncestor }
    override func accessibilityRole() -> NSAccessibility.Role? { .textArea }
    override func accessibilityValue() -> Any? {
        let now = ProcessInfo.processInfo.systemUptime
        if now - lastRead > 0.15 {
            lastRead = now
            onInput(.requestAccessibility)
        }
        return accessibleText
    }

    func updateAccessibleText(_ text: String) {
        guard accessibleText != text else { return }
        accessibleText = text
        NSAccessibility.post(element: self, notification: .valueChanged)
    }

    // The view is flipped; both the visual mask and event hit-testing use
    // the same local coordinates. Subtract successive rectangles so that
    // overlapping menus do not reveal the surface at their intersection.
    func occlude(_ rects: [CGRect]) {
        holes = rects.map { $0.intersection(bounds) }.filter { !$0.isEmpty }
        guard !holes.isEmpty else { layer?.mask = nil; return }
        let mask = CAShapeLayer()
        mask.frame = bounds
        let path = CGMutablePath()
        let edges = Set([bounds.minY, bounds.maxY] + holes.flatMap { [$0.minY, $0.maxY] }).sorted()
        let sorted = holes.sorted { $0.minX < $1.minX }
        for (y, end) in zip(edges, edges.dropFirst()) {
            var x = bounds.minX
            for hole in sorted where hole.minY < end && hole.maxY > y {
                if hole.minX > x { path.addRect(CGRect(x: x, y: y, width: hole.minX - x, height: end - y)) }
                x = max(x, hole.maxX)
            }
            if x < bounds.maxX { path.addRect(CGRect(x: x, y: y, width: bounds.maxX - x, height: end - y)) }
        }
        mask.path = path
        layer?.mask = mask
    }

    override func hitTest(_ point: NSPoint) -> NSView? {
        let local = convert(point, from: superview)
        return holes.contains(where: { $0.contains(local) }) ? nil : super.hitTest(point)
    }
    var caret: CGRect = .zero {
        didSet { if caret != oldValue { inputContext?.invalidateCharacterCoordinates() } }
    }
    private var mouseTracking: NSTrackingArea?
    private var pressed = Set<UInt16>()
    private var marked = ""
    private var selection = NSRange(location: 0, length: 0)
    private var keyText: String?
    private var keyCommand = false

    override var isFlipped: Bool { true }
    override var acceptsFirstResponder: Bool { true }

    override func viewWillMove(toWindow newWindow: NSWindow?) {
        super.viewWillMove(toWindow: newWindow)
        let center = NotificationCenter.default
        for name in [NSWindow.didBecomeKeyNotification, NSWindow.didResignKeyNotification] {
            if let window { center.removeObserver(self, name: name, object: window) }
            if let newWindow { center.addObserver(self, selector: #selector(windowFocus), name: name, object: newWindow) }
        }
        if newWindow != nil { registerForDraggedTypes([.fileURL]) }
    }

    @objc private func windowFocus(_ note: Notification) {
        guard window?.firstResponder === self else { return }
        focusChanged(note.name == NSWindow.didBecomeKeyNotification)
    }

    private func focusChanged(_ active: Bool) {
        if !active {
            pressed.removeAll()
            if hasMarkedText() {
                unmarkText()
                inputContext?.discardMarkedText()
            }
        }
        onInput(.focus(active))
    }

    override func becomeFirstResponder() -> Bool {
        guard super.becomeFirstResponder() else { return false }
        focusChanged(window?.isKeyWindow == true)
        return true
    }

    override func resignFirstResponder() -> Bool {
        guard super.resignFirstResponder() else { return false }
        focusChanged(false)
        return true
    }

    private func reserved(_ event: NSEvent) -> Bool {
        let flags = event.modifierFlags.intersection([.command, .option, .control, .shift])
        let key = event.charactersIgnoringModifiers?.lowercased() ?? ""
        return (flags == .command && ["q", "h", "m"].contains(key)) ||
            (flags == [.command, .option] && key == "h") ||
            (flags == [.command, .control] && key == "f")
    }

    override func performKeyEquivalent(with event: NSEvent) -> Bool {
        guard window?.firstResponder === self, !isHiddenOrHasHiddenAncestor,
              event.type == .keyDown, event.modifierFlags.contains(.command), !reserved(event) else { return false }
        keyDown(with: event)
        return true
    }

    private func sendKey(_ event: NSEvent, text: String, down: Bool) {
        let base = event.characters(byApplyingModifiers: []) ?? event.charactersIgnoringModifiers ?? ""
        onInput(.key(event.keyCode, event.modifierFlags.rawValue, text, base, down, event.isARepeat))
    }

    override func keyDown(with event: NSEvent) {
        if reserved(event) { super.keyDown(with: event); return }
        var text = ""
        if event.modifierFlags.intersection([.command, .control]).isEmpty {
            // A text service may consume a composition key, produce a normal
            // character, or dispatch an editing command (Return, Tab, etc.).
            // Send exactly one of a committed string or a hardware key.
            let composing = hasMarkedText()
            keyText = ""
            keyCommand = false
            let consumed = inputContext?.handleEvent(event) == true
            let inserted = keyText ?? ""
            keyText = nil
            if composing || hasMarkedText() {
                if !inserted.isEmpty { onInput(.text(inserted)) }
                return
            }
            if consumed && inserted.isEmpty && !keyCommand { return }
            text = inserted.isEmpty && !keyCommand ? (event.characters ?? "") : inserted
        }
        pressed.insert(event.keyCode)
        sendKey(event, text: text, down: true)
    }

    override func keyUp(with event: NSEvent) {
        if pressed.remove(event.keyCode) != nil { sendKey(event, text: "", down: false) }
    }

    override func doCommand(by selector: Selector) {
        if keyText != nil { keyCommand = true } else { super.doCommand(by: selector) }
    }

    private func plain(_ value: Any) -> String {
        (value as? NSAttributedString)?.string ?? (value as? String) ?? ""
    }

    func insertText(_ string: Any, replacementRange: NSRange) {
        unmarkText()
        let text = plain(string)
        if keyText != nil { keyText?.append(text) }
        else if !text.isEmpty { onInput(.text(text)) }
    }

    func setMarkedText(_ string: Any, selectedRange: NSRange, replacementRange: NSRange) {
        marked = plain(string)
        let length = marked.utf16.count
        let start = min(selectedRange.location, length)
        selection = NSRange(location: start, length: min(selectedRange.length, length - start))
        onInput(.preedit(marked))
    }

    func unmarkText() {
        guard hasMarkedText() else { return }
        marked = ""
        selection = NSRange(location: 0, length: 0)
        onInput(.preedit(""))
    }

    func hasMarkedText() -> Bool { !marked.isEmpty }
    func selectedRange() -> NSRange { selection }
    func markedRange() -> NSRange { NSRange(location: hasMarkedText() ? 0 : NSNotFound, length: marked.utf16.count) }
    func validAttributesForMarkedText() -> [NSAttributedString.Key] { [] }
    func characterIndex(for point: NSPoint) -> Int { NSNotFound }
    func attributedSubstring(forProposedRange range: NSRange, actualRange: NSRangePointer?) -> NSAttributedString? {
        guard let part = Range(range, in: marked) else { return nil }
        actualRange?.pointee = range
        return NSAttributedString(string: String(marked[part]))
    }

    func firstRect(forCharacterRange range: NSRange, actualRange: NSRangePointer?) -> NSRect {
        actualRange?.pointee = range
        return window?.convertToScreen(convert(caret, to: nil)) ?? .zero
    }

    override func updateTrackingAreas() {
        super.updateTrackingAreas()
        if let mouseTracking { removeTrackingArea(mouseTracking) }
        let area = NSTrackingArea(rect: .zero, options: [.activeInKeyWindow, .inVisibleRect, .mouseMoved],
                                  owner: self, userInfo: nil)
        addTrackingArea(area)
        mouseTracking = area
    }

    override func mouseMoved(with event: NSEvent) {
        let p = convert(event.locationInWindow, from: nil)
        onInput(.mouse(p.x, p.y, event.modifierFlags.rawValue))
    }

    private func button(_ event: NSEvent, down: Bool) {
        if down { window?.makeFirstResponder(self) }
        mouseMoved(with: event)
        onInput(.button(event.buttonNumber, down, event.modifierFlags.rawValue))
    }

    override func mouseDown(with event: NSEvent) { button(event, down: true) }
    override func mouseUp(with event: NSEvent) { button(event, down: false) }
    override func rightMouseDown(with event: NSEvent) { button(event, down: true) }
    override func rightMouseUp(with event: NSEvent) { button(event, down: false) }
    override func otherMouseDown(with event: NSEvent) { button(event, down: true) }
    override func otherMouseUp(with event: NSEvent) { button(event, down: false) }
    override func mouseDragged(with event: NSEvent) { mouseMoved(with: event) }
    override func rightMouseDragged(with event: NSEvent) { mouseMoved(with: event) }
    override func otherMouseDragged(with event: NSEvent) { mouseMoved(with: event) }
    override func scrollWheel(with event: NSEvent) {
        mouseMoved(with: event)
        onInput(.scroll(event.scrollingDeltaX, event.scrollingDeltaY, event.hasPreciseScrollingDeltas))
    }

    override func draggingEntered(_ sender: NSDraggingInfo) -> NSDragOperation {
        sender.draggingSourceOperationMask.intersection(.copy)
    }

    override func performDragOperation(_ sender: NSDraggingInfo) -> Bool {
        guard let urls = sender.draggingPasteboard.readObjects(forClasses: [NSURL.self],
              options: [.urlReadingFileURLsOnly: true]) as? [URL], !urls.isEmpty else { return false }
        window?.makeFirstResponder(self)
        onInput(.drop(urls.map { $0.path }))
        return true
    }

    #if DEBUG
    @discardableResult func testKey(_ code: UInt16, _ characters: String) -> Bool {
        guard let window, window.firstResponder === self else { return false }
        for type: NSEvent.EventType in [.keyDown, .keyUp] {
            guard let event = NSEvent.keyEvent(with: type, location: .zero, modifierFlags: [],
                timestamp: ProcessInfo.processInfo.systemUptime, windowNumber: window.windowNumber,
                context: nil, characters: characters, charactersIgnoringModifiers: characters,
                isARepeat: false, keyCode: code) else { return false }
            window.sendEvent(event)
        }
        return true
    }
    #endif
}
