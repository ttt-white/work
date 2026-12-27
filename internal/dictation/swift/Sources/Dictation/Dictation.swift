import AVFoundation
import Foundation
import Speech

func makeDictation() throws -> any Dictation { LocalDictation() }

private func makeSpeechRecognizer(language: String) -> SFSpeechRecognizer? {
    guard #available(macOS 13.0, *) else { return nil }
    guard !language.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { return nil }
    let locale = Locale(identifier: language)
    let requestedIdentifier = Locale.canonicalIdentifier(from: locale.identifier)
    let isSupported = SFSpeechRecognizer.supportedLocales().contains { supported in
        Locale.canonicalIdentifier(from: supported.identifier).caseInsensitiveCompare(requestedIdentifier) == .orderedSame
    }
    guard isSupported else { return nil }
    return SFSpeechRecognizer(locale: locale)
}

final class LocalDictation: Dictation, @unchecked Sendable {
    private let lock = NSLock()
    private var active = false

    func supportsOnDeviceRecognition(language: String) -> Bool {
        guard let recognizer = makeSpeechRecognizer(language: language) else { return false }
        return recognizer.supportsOnDeviceRecognition
    }

    func start(language: String, onEvent: @escaping @Sendable (Event) -> Void) async throws -> any Session {
        lock.lock()
        guard !active else {
            lock.unlock()
            throw DictationError.alreadyActive
        }
        active = true
        lock.unlock()

        var transferred = false
        defer {
            if !transferred {
                lock.lock()
                active = false
                lock.unlock()
            }
        }

        guard let recognizer = makeSpeechRecognizer(language: language) else {
            throw DictationError.unsupportedLanguage
        }
        guard recognizer.supportsOnDeviceRecognition else {
            throw DictationError.onDeviceUnavailable
        }
        guard recognizer.isAvailable else {
            throw DictationError.onDeviceUnavailable
        }

        let speechStatus = await speechAuthorization()
        try Task.checkCancellation()
        guard speechStatus == .authorized else { throw DictationError.permissionDenied }

        let microphoneStatus = await microphoneAuthorization()
        try Task.checkCancellation()
        guard microphoneStatus else { throw DictationError.permissionDenied }

        let session = LocalDictationSession(recognizer: recognizer, onEvent: onEvent) { [weak self] in
            guard let self else { return }
            self.lock.lock()
            self.active = false
            self.lock.unlock()
        }
        try session.start()
        transferred = true
        return session
    }

    private func speechAuthorization() async -> SFSpeechRecognizerAuthorizationStatus {
        let status = SFSpeechRecognizer.authorizationStatus()
        guard status == .notDetermined else { return status }
        return await withCheckedContinuation { continuation in
            SFSpeechRecognizer.requestAuthorization { continuation.resume(returning: $0) }
        }
    }

    private func microphoneAuthorization() async -> Bool {
        let status = AVCaptureDevice.authorizationStatus(for: .audio)
        guard status == .notDetermined else { return status == .authorized }
        return await withCheckedContinuation { continuation in
            AVCaptureDevice.requestAccess(for: .audio) { continuation.resume(returning: $0) }
        }
    }
}

private final class LocalDictationSession: Session, @unchecked Sendable {
    private enum Phase: Equatable {
        case starting
        case running
        case finishing
        case finished
        case cancelled
    }

    private let lock = NSLock()
    private let recognizer: SFSpeechRecognizer
    private let onEvent: @Sendable (Event) -> Void
    private let onEnded: @Sendable () -> Void
    private let engine = AVAudioEngine()
    private let request = SFSpeechAudioBufferRecognitionRequest()
    private var task: SFSpeechRecognitionTask?
    private var phase: Phase = .starting
    private var tapInstalled = false
    private var captureStopped = false

    init(
        recognizer: SFSpeechRecognizer,
        onEvent: @escaping @Sendable (Event) -> Void,
        onEnded: @escaping @Sendable () -> Void
    ) {
        self.recognizer = recognizer
        self.onEvent = onEvent
        self.onEnded = onEnded
    }

    func start() throws {
        request.shouldReportPartialResults = true
        if #available(macOS 13.0, *) {
            request.requiresOnDeviceRecognition = true
        } else {
            throw NativeError.unsupported
        }

        let input = engine.inputNode
        let format = input.outputFormat(forBus: 0)
        guard format.sampleRate > 0, format.channelCount > 0 else {
            throw DictationError.onDeviceUnavailable
        }
        input.installTap(onBus: 0, bufferSize: 1024, format: format) { [request] buffer, _ in
            request.append(buffer)
        }
        lock.lock()
        tapInstalled = true
        lock.unlock()

        do {
            try engine.start()
        } catch {
            stopCapture()
            throw error
        }

        lock.lock()
        phase = .running
        lock.unlock()
        task = recognizer.recognitionTask(with: request) { [weak self] result, error in
            self?.receive(result: result, error: error)
        }
        onEvent(Event(kind: .ready, text: "", message: ""))
    }

    func finish() throws {
        lock.lock()
        switch phase {
        case .running:
            phase = .finishing
            lock.unlock()
            stopCapture()
            Task { [weak self] in
                do {
                    try await Task.sleep(nanoseconds: 60_000_000_000)
                } catch {
                    return
                }
                self?.finishTimedOut()
            }
        case .finishing, .finished, .cancelled:
            lock.unlock()
        case .starting:
            lock.unlock()
            throw DictationError.alreadyActive
        }
    }

    func close() throws {
        lock.lock()
        switch phase {
        case .finished, .cancelled:
            lock.unlock()
            return
        case .starting, .running, .finishing:
            phase = .cancelled
            let recognitionTask = task
            lock.unlock()
            stopCapture()
            recognitionTask?.cancel()
            onEvent(Event(kind: .stopped, text: "", message: ""))
            onEnded()
        }
    }

    private func finishTimedOut() {
        lock.lock()
        guard phase == .finishing else {
            lock.unlock()
            return
        }
        phase = .finished
        let recognitionTask = task
        lock.unlock()

        stopCapture()
        recognitionTask?.cancel()
        onEvent(Event(kind: .error, text: "", message: "本机语音识别等待超时，请重试。"))
        onEvent(Event(kind: .stopped, text: "", message: ""))
        onEnded()
    }

    private func receive(result: SFSpeechRecognitionResult?, error: Error?) {
        lock.lock()
        guard phase == .running || phase == .finishing else {
            lock.unlock()
            return
        }
        let isFinal = result?.isFinal == true
        let shouldEnd = isFinal || error != nil
        if shouldEnd { phase = .finished }
        lock.unlock()

        if let result {
            onEvent(Event(kind: isFinal ? .final : .partial, text: result.bestTranscription.formattedString, message: ""))
        }
        if let error {
            onEvent(Event(kind: .error, text: "", message: error.localizedDescription))
        }
        if shouldEnd {
            stopCapture()
            onEvent(Event(kind: .stopped, text: "", message: ""))
            onEnded()
        }
    }

    private func stopCapture() {
        lock.lock()
        guard !captureStopped else {
            lock.unlock()
            return
        }
        captureStopped = true
        let shouldRemoveTap = tapInstalled
        tapInstalled = false
        lock.unlock()

        if engine.isRunning { engine.stop() }
        if shouldRemoveTap { engine.inputNode.removeTap(onBus: 0) }
        request.endAudio()
    }
}
