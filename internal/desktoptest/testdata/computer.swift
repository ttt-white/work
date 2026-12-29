// An opt-in, disposable window for testing the desktop Accessibility driver.
import AppKit

class Fixture: NSObject {
    let field = NSTextField(frame: NSRect(x: 24, y: 312, width: 300, height: 28))
    let password = NSSecureTextField(frame: NSRect(x: 24, y: 274, width: 300, height: 28))
    let result = NSTextField(labelWithString: "等待提交")
    let scroll = NSScrollView(frame: NSRect(x: 24, y: 24, width: 300, height: 170))
    let window = NSWindow(contentRect: NSRect(x: 28, y: 60, width: 380, height: 390), styleMask: [.titled], backing: .buffered, defer: false)
    let other = NSWindow(contentRect: NSRect(x: 40, y: 70, width: 340, height: 230), styleMask: [.titled], backing: .buffered, defer: false)
    override init() {
        super.init()
        field.placeholderString = "测试名称"
        field.stringValue = "PRIVATE_CONTENT"
        password.placeholderString = "NEVER_EXPOSE"
        password.stringValue = "DO_NOT_READ"
        let button = NSButton(title: "提交测试", target: self, action: #selector(submit))
        button.frame = NSRect(x: 20, y: 226, width: 118, height: 32)
        let change = NSButton(title: "切换窗口", target: self, action: #selector(switchWindow))
        change.frame = NSRect(x: 142, y: 226, width: 118, height: 32)
        result.frame = NSRect(x: 24, y: 198, width: 330, height: 24)
        scroll.scrollerStyle = .legacy
        scroll.hasVerticalScroller = true
        scroll.hasHorizontalScroller = true
        scroll.documentView = NSView(frame: NSRect(x: 0, y: 0, width: 1200, height: 1200))
        window.title = "工作台专用测试窗口"
        for control in [field, password, button, change, result, scroll] as [NSView] {
            window.contentView!.addSubview(control)
        }
        window.setAccessibilityElement(true)
        window.setAccessibilityRole(.window)
        window.setAccessibilityTitle(window.title)
        window.makeKeyAndOrderFront(nil)
        scroll.contentView.scroll(to: NSPoint(x: 0, y: 900))
        scroll.reflectScrolledClipView(scroll.contentView)
    }
    @objc func submit() {
        result.stringValue = field.stringValue == "样例" && scroll.contentView.bounds.origin.y < 895 && scroll.contentView.bounds.origin.x > 0 ? "操作通过" : "操作缺失"
    }
    @objc func switchWindow() {
        other.title = "新窗口"
        other.setAccessibilityElement(true)
        other.setAccessibilityRole(.window)
        other.makeKeyAndOrderFront(nil)
        window.orderOut(nil)
    }
}
let app = NSApplication.shared
app.setActivationPolicy(.regular)
var fixture: Fixture?
DispatchQueue.main.asyncAfter(deadline: .now()+0.1) {
    fixture = Fixture()
    DispatchQueue.main.async { FileHandle.standardOutput.write(Data("ready\n".utf8)) }
}
DispatchQueue.main.asyncAfter(deadline: .now() + 45) { app.terminate(nil) }
app.run()
