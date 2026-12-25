import AVFoundation
import MediaPlayer
import WebKit

@MainActor protocol QueueObserver: AnyObject {
    func queueChanged()
}

/// Phone and CarPlay scenes share one native deck, even if the car connects first.
@MainActor final class QueuePlayer: NSObject {
    static let shared = QueuePlayer()
    weak var phone: QueueObserver?
    weak var car: QueueObserver?
    private(set) var server = UserDefaults.standard.string(forKey: "jPlayOrigin").flatMap(Hub.origin)
    private(set) var songs = [Song]()
    private(set) var selectedKey: String?
    private(set) var message: String? = "Connect jPlay on your iPhone."
    private(set) var loading = false
    private var cookie: HTTPCookie?
    private var refreshTask: Task<Void, Never>?
    private let player = AVPlayer()
    private var status: NSKeyValueObservation?
    private var clock: Any?
    private var current: Song?
    var playing: Bool { player.rate != 0 }
    var index: Int? { songs.firstIndex { $0.key == selectedKey } }

    private override init() {
        super.init()
        let center = NotificationCenter.default
        center.addObserver(self, selector: #selector(ended(_:)), name: .AVPlayerItemDidPlayToEndTime, object: nil)
        center.addObserver(self, selector: #selector(failed(_:)), name: .AVPlayerItemFailedToPlayToEndTime, object: nil)
        center.addObserver(self, selector: #selector(interrupted(_:)), name: AVAudioSession.interruptionNotification, object: nil)
        clock = player.addPeriodicTimeObserver(forInterval: CMTime(seconds: 1, preferredTimescale: 1),
                                               queue: .main) { [weak self] _ in
            Task { @MainActor in self?.publish() }
        }
        let remote = MPRemoteCommandCenter.shared()
        remote.playCommand.addTarget { [weak self] _ in
            Task { @MainActor in self?.resume() }
            return .success
        }
        remote.pauseCommand.addTarget { [weak self] _ in
            Task { @MainActor in self?.pause() }
            return .success
        }
        remote.togglePlayPauseCommand.addTarget { [weak self] _ in
            Task { @MainActor in self?.toggle() }
            return .success
        }
        remote.nextTrackCommand.addTarget { [weak self] _ in
            Task { @MainActor in self?.step(1) }
            return .success
        }
        remote.previousTrackCommand.addTarget { [weak self] _ in
            Task { @MainActor in self?.step(-1) }
            return .success
        }
        remote.changePlaybackPositionCommand.addTarget { [weak self] event in
            guard let time = (event as? MPChangePlaybackPositionCommandEvent)?.positionTime,
                  time.isFinite, time >= 0 else { return .commandFailed }
            Task { @MainActor in self?.player.seek(to: CMTime(seconds: time, preferredTimescale: 600)) }
            return .success
        }
    }

    func configure(_ origin: URL) {
        refreshTask?.cancel()
        clear()
        server = origin
        UserDefaults.standard.set(origin.absoluteString, forKey: "jPlayOrigin")
        message = "Sign in to jPlay on your iPhone."
        notify()
    }

    func disconnect() {
        refreshTask?.cancel()
        let old = server
        clear()
        server = nil
        UserDefaults.standard.removeObject(forKey: "jPlayOrigin")
        message = "Connect jPlay on your iPhone."
        notify()
        if let old {
            Task {
                if let session = await Hub.cookie(for: old) {
                    WKWebsiteDataStore.default().httpCookieStore.delete(session, completionHandler: nil)
                }
            }
        }
    }

    func refresh(afterFailure: Bool = false) {
        guard let server else { notify(); return }
        refreshTask?.cancel()
        loading = true
        notify()
        refreshTask = Task {
            do {
                let (queue, session) = try await Hub.ready(on: server)
                guard !Task.isCancelled else { return }
                if cookie?.value != session.value { clear() }
                songs = queue.items
                cookie = session
                if let current, !songs.contains(where: { $0.key == current.key && $0.url == current.url }) { stop() }
                if current == nil { selectedKey = queue.currentKey ?? songs.first?.key }
                message = songs.isEmpty ? "No ready songs. Open jPlay to preload your queue." :
                    (afterFailure ? "Playback stopped. Choose a ready song." : nil)
            } catch Hub.Failure.signIn {
                guard !Task.isCancelled else { return }
                clear()
                message = "Sign in or link your library on your iPhone."
            } catch {
                guard !Task.isCancelled else { return }
                message = "Couldn’t load the queue. Check the server and refresh."
            }
            loading = false
            notify()
        }
    }

    @discardableResult func play(_ key: String) -> Bool {
        guard let server, let song = songs.first(where: { $0.key == key }),
              let url = song.mediaURL(on: server), let cookie,
              (cookie.expiresDate ?? .distantFuture) > Date() else { refresh(); return false }
        guard activate() else { return false }
        let asset = AVURLAsset(url: url, options: [AVURLAssetHTTPCookiesKey: [cookie]])
        let item = AVPlayerItem(asset: asset)
        status = nil
        current = song
        selectedKey = key
        message = nil
        player.replaceCurrentItem(with: item)
        status = item.observe(\.status, options: [.initial, .new]) { [weak self] item, _ in
            Task { @MainActor in
                guard let self, self.player.currentItem === item else { return }
                if item.status == .failed { self.handleFailure() }
                else { self.notify() }
            }
        }
        player.play()
        notify()
        return true
    }

    private func activate() -> Bool {
        do {
            let session = AVAudioSession.sharedInstance()
            try session.setCategory(.playback, mode: .default)
            try session.setActive(true)
            return true
        } catch {
            message = "Audio is unavailable."
            notify()
            return false
        }
    }

    func toggle() { playing ? pause() : resume() }
    func pause() { player.pause(); notify() }
    func resume() {
        if current == nil {
            if let key = selectedKey { play(key) } else { refresh() }
        } else if activate() {
            player.play()
            notify()
        }
    }

    func step(_ direction: Int) {
        guard let index, songs.indices.contains(index + direction) else { return }
        play(songs[index + direction].key)
    }

    @objc nonisolated private func ended(_ event: Notification) {
        guard let item = event.object as? AVPlayerItem else { return }
        Task { @MainActor in
            guard item === player.currentItem else { return }
            if let index, index + 1 < songs.count { step(1) }
            else { stop(); notify() }
        }
    }

    @objc nonisolated private func failed(_ event: Notification) {
        guard let item = event.object as? AVPlayerItem else { return }
        Task { @MainActor in
            if item === player.currentItem { handleFailure() }
        }
    }

    @objc nonisolated private func interrupted(_ event: Notification) {
        if let type = event.userInfo?[AVAudioSessionInterruptionTypeKey] as? UInt,
           type == AVAudioSession.InterruptionType.began.rawValue {
            Task { @MainActor in pause() }
        }
    }

    private func handleFailure() {
        stop()
        refresh(afterFailure: true)
    }

    private func stop() {
        player.pause()
        status = nil
        player.replaceCurrentItem(with: nil)
        current = nil
        MPNowPlayingInfoCenter.default().nowPlayingInfo = nil
        try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation)
    }

    private func clear() {
        stop()
        cookie = nil
        songs = []
        loading = false
        selectedKey = nil
    }

    private func notify() {
        let commands = MPRemoteCommandCenter.shared()
        commands.nextTrackCommand.isEnabled = index.map { $0 + 1 < songs.count } ?? false
        commands.previousTrackCommand.isEnabled = (index ?? 0) > 0
        commands.changePlaybackPositionCommand.isEnabled = current != nil
        publish()
        phone?.queueChanged()
        car?.queueChanged()
    }

    private func publish() {
        guard let current, let item = player.currentItem else { return }
        var info: [String: Any] = [
            MPMediaItemPropertyTitle: current.title, MPMediaItemPropertyArtist: current.artist,
            MPNowPlayingInfoPropertyPlaybackRate: player.rate,
            MPNowPlayingInfoPropertyPlaybackQueueCount: songs.count,
            MPNowPlayingInfoPropertyPlaybackQueueIndex: index ?? 0
        ]
        let elapsed = player.currentTime().seconds
        if elapsed.isFinite { info[MPNowPlayingInfoPropertyElapsedPlaybackTime] = elapsed }
        if item.duration.seconds.isFinite { info[MPMediaItemPropertyPlaybackDuration] = item.duration.seconds }
        MPNowPlayingInfoCenter.default().nowPlayingInfo = info
    }
}
