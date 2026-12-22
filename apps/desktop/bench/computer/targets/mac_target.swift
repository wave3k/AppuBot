// A window for the computer-use benchmark to work in (macOS, AppKit). Same arguments, reports and commands as
// linux_target.py:
//
//   mac_target target|user X Y WIDTH HEIGHT        (X and Y from the top-left of the main display)
//
// Build: swiftc -O mac_target.swift -o .build/mac_target (run.mts does it).
import AppKit

let arguments = CommandLine.arguments
let role = arguments.count > 1 ? arguments[1] : "target"
func number(_ index: Int, _ fallback: Double) -> CGFloat {
    CGFloat(arguments.count > index ? Double(arguments[index]) ?? fallback : fallback)
}
let place = NSRect(x: number(2, 60), y: number(3, 90), width: number(4, 620), height: number(5, 460))

let output = FileHandle.standardOutput
let outputLock = NSLock()
func say(_ event: String, _ more: [String: Any] = [:]) {
    var line = more
    line["t"] = Date().timeIntervalSince1970 * 1000
    line["ev"] = event
    guard var data = try? JSONSerialization.data(withJSONObject: line) else { return }
    data.append(0x0A)
    outputLock.lock()
    output.write(data)
    outputLock.unlock()
}

final class TopDown: NSView {
    override var isFlipped: Bool { true }
}

final class Bench: NSObject, NSApplicationDelegate, NSWindowDelegate, NSTextFieldDelegate {
    var window: NSWindow!
    let field = NSTextField(frame: .zero)
    let scroller = NSScrollView(frame: .zero)
    let count = NSTextField(labelWithString: "Pressed 0")
    var clicks = 0
    var lastText = ""
    var fieldFocused = false
    var lastPointer = CGPoint(x: -1, y: -1)
    var screenHeight: CGFloat { NSScreen.screens.first?.frame.height ?? 0 }

    func applicationDidFinishLaunching(_ notification: Notification) {
        let frame = NSRect(x: place.minX, y: screenHeight - place.minY - place.height, width: place.width, height: place.height)
        window = NSWindow(contentRect: frame, styleMask: [.titled, .closable, .resizable], backing: .buffered, defer: false)
        window.setFrame(frame, display: false)
        window.title = role == "target" ? "Bench Target" : "Bench User"
        window.delegate = self
        window.isReleasedWhenClosed = false
        let content = TopDown(frame: NSRect(x: 0, y: 0, width: place.width, height: place.height))
        window.contentView = content
        let width = content.bounds.width

        let band = NSView(frame: NSRect(x: 0, y: 0, width: width, height: 28))
        band.wantsLayer = true
        band.layer?.backgroundColor = (role == "target" ? NSColor(srgbRed: 1, green: 0, blue: 1, alpha: 1) : NSColor(srgbRed: 0, green: 0.75, blue: 0.25, alpha: 1)).cgColor
        band.autoresizingMask = [.width]
        content.addSubview(band)

        field.frame = NSRect(x: 16, y: role == "target" ? 78 : 40, width: 300, height: 24)
        field.setAccessibilityLabel("Field")
        field.delegate = self
        content.addSubview(field)

        if role == "target" {
            let press = NSButton(title: "Press", target: self, action: #selector(pressed))
            press.frame = NSRect(x: 16, y: 38, width: 120, height: 30)
            content.addSubview(press)
            // the count shows: a window that reacts to a click changes, as real ones do
            count.frame = NSRect(x: 150, y: 44, width: 300, height: 18)
            content.addSubview(count)
            let rows = TopDown(frame: NSRect(x: 0, y: 0, width: width - 48, height: 200 * 28))
            for index in 0..<200 {
                let row = NSButton(title: "Row \(index)", target: self, action: #selector(rowPressed(_:)))
                row.tag = index
                row.frame = NSRect(x: 8, y: CGFloat(index) * 28, width: 200, height: 26)
                rows.addSubview(row)
            }
            scroller.frame = NSRect(x: 16, y: 112, width: width - 32, height: content.bounds.height - 128)
            scroller.autoresizingMask = [.width, .height]
            scroller.hasVerticalScroller = true
            scroller.documentView = rows
            content.addSubview(scroller)
            scroller.contentView.postsBoundsChangedNotifications = true
            NotificationCenter.default.addObserver(self, selector: #selector(scrolled), name: NSView.boundsDidChangeNotification, object: scroller.contentView)
            _ = NSEvent.addLocalMonitorForEvents(matching: .keyDown) { event in
                say("key", ["key": event.charactersIgnoringModifiers ?? ""])
                return event
            }
            window.orderFrontRegardless()
        } else {
            // the person's window: nothing the bot sends may land here
            _ = NSEvent.addLocalMonitorForEvents(matching: [.leftMouseDown, .rightMouseDown]) { event in
                say("stray", ["what": "click"])
                return event
            }
            _ = NSEvent.addLocalMonitorForEvents(matching: .keyDown) { event in
                say("stray", ["what": "key"])
                return event
            }
            NSApp.activate(ignoringOtherApps: true)
            window.makeKeyAndOrderFront(nil)
        }

        let timer = Timer(timeInterval: 0.004, repeats: true) { [weak self] _ in self?.tick() }
        RunLoop.main.add(timer, forMode: .common)
        Thread.detachNewThread {
            while let line = readLine() {
                let words = line.split(separator: " ").map(String.init)
                DispatchQueue.main.async { self.command(words) }
            }
            exit(0)
        }
        say("ready")
    }

    /// The field's text however it got there (typing, or an accessibility write, which tells no delegate), and for
    /// the person's window the real pointer.
    func tick() {
        let text = field.currentEditor()?.string ?? field.stringValue
        if text != lastText {
            lastText = text
            if role == "target" { say("text", ["value": text]) } else if !text.isEmpty { say("stray", ["what": "text", "value": text]) }
        }
        guard role == "user" else {
            let focused = field.currentEditor() != nil
            if focused != fieldFocused {
                fieldFocused = focused
                say("field", ["on": focused])
            }
            return
        }
        let at = NSEvent.mouseLocation
        let pointer = CGPoint(x: at.x.rounded(), y: (screenHeight - at.y).rounded())
        if pointer != lastPointer {
            lastPointer = pointer
            say("cursor", ["x": pointer.x, "y": pointer.y])
        }
    }

    func command(_ words: [String]) {
        guard let name = words.first else { return }
        switch name {
        case "reset":
            window.makeFirstResponder(nil)
            field.stringValue = ""
            lastText = ""
            scroller.contentView.scroll(to: .zero)
            scroller.reflectScrolledClipView(scroller.contentView)
            say("reset")
        case "buttons":
            // whether the window server holds the left button down (one a click left pressed stays so for every app)
            say("buttons", ["hid": CGEventSource.buttonState(.hidSystemState, button: .left), "session": CGEventSource.buttonState(.combinedSessionState, button: .left), "pressed": NSEvent.pressedMouseButtons])
        case "hid":
            // a click as a mouse makes it, through the window server's own event stream: "hid X Y"
            if words.count >= 3, let x = Double(words[1]), let y = Double(words[2]) {
                let at = CGPoint(x: x, y: y)
                for type in [CGEventType.mouseMoved, .leftMouseDown, .leftMouseUp] {
                    CGEvent(mouseEventSource: nil, mouseType: type, mouseCursorPosition: at, mouseButton: .left)?.post(tap: .cghidEventTap)
                    usleep(30_000)
                }
                say("hid")
            }
        case "front":
            NSApp.activate(ignoringOtherApps: true)
            window.makeKeyAndOrderFront(nil)
        case "park":
            if words.count >= 3, let x = Double(words[1]), let y = Double(words[2]) {
                CGWarpMouseCursorPosition(CGPoint(x: x, y: y))
                lastPointer = CGPoint(x: x.rounded(), y: y.rounded())
            }
        default:
            break
        }
    }

    @objc func pressed() {
        clicks += 1
        count.stringValue = "Pressed \(clicks)"
        say("click", ["n": clicks])
    }

    @objc func rowPressed(_ sender: NSButton) {
        // the row that was pressed shows: a bot can tell that its press did something
        count.stringValue = "Pressed \(clicks), last row pressed: Row \(sender.tag)"
        say("row", ["n": sender.tag])
    }

    @objc func scrolled() {
        // with how much of the list shows and how long it is: where a row is can be worked out from them
        say("scroll", ["pos": Int(scroller.contentView.bounds.origin.y.rounded()), "view": Int(scroller.contentView.bounds.height.rounded()), "total": 200 * 28])
    }

    func control(_ control: NSControl, textView: NSTextView, doCommandBy selector: Selector) -> Bool {
        if selector == #selector(NSResponder.insertNewline(_:)) { say("enter") }
        return false
    }

    func windowDidBecomeKey(_ notification: Notification) { say("focus", ["on": true]) }
    func windowDidResignKey(_ notification: Notification) { say("focus", ["on": false]) }
    func windowWillClose(_ notification: Notification) { exit(0) }
}

let app = NSApplication.shared
let bench = Bench()
app.delegate = bench
app.setActivationPolicy(.regular)
app.run()
