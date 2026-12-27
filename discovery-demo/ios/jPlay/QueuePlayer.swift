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
    private var standby: (url: URL, asset: AVURLAsset)?
    private var rateObservation: NSKeyValueObservation?
    private var dashboardKey: String?
    private var selection = ""
    private(set) var repeatMode: MPRepeatType = .off
    var canGoForward: Bool { destination(1) != nil }
    var canGoBack: Bool { destination(-1) != nil }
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
        rateObservation = player.observe(\.rate, options: [.new]) { [weak self] _, _ in
            Task { @MainActor in self?.notify() }
        }
        let remote = MPRemoteCommandCenter.shared()
        remote.stopCommand.addTarget { [weak self] _ in
            Task { @MainActor in self?.stop(); self?.notify() }
            return .success
        }
        for (command, sign) in [(remote.skipBackwardCommand, -1.0), (remote.skipForwardCommand, 1.0)] {
            command.preferredIntervals = [15]
            command.addTarget { [weak self] event in
                let amount = (event as? MPSkipIntervalCommandEvent)?.interval ?? 15
                Task { @MainActor in self?.skip(sign * amount) }
                return .success
            }
        }
        remote.changeRepeatModeCommand.addTarget { [weak self] event in
            guard let mode = (event as? MPChangeRepeatModeCommandEvent)?.repeatType else { return .commandFailed }
            Task { @MainActor in self?.repeatMode = mode; self?.notify() }
            return .success
        }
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
            Task { @MainActor in self?.seek(time) }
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
        let asset: AVURLAsset
        if let warm = standby, warm.url == url {
            asset = warm.asset
        } else {
            standby?.asset.cancelLoading()
            asset = AVURLAsset(url: url, options: [AVURLAssetHTTPCookiesKey: [cookie]])
        }
        standby = nil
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

    private func destination(_ direction: Int) -> Int? {
        guard let index else { return nil }
        if songs.indices.contains(index + direction) { return index + direction }
        guard repeatMode == .all, !songs.isEmpty else { return nil }
        return direction > 0 ? 0 : songs.count - 1
    }

    func step(_ direction: Int) {
        guard let target = destination(direction) else { return }
        play(songs[target].key)
    }

    func cycleRepeat() {
        repeatMode = repeatMode == .off ? .all : (repeatMode == .all ? .one : .off)
        notify()
    }

    func skip(_ seconds: Double) { seek(player.currentTime().seconds + seconds) }

    private func seek(_ seconds: Double) {
        guard seconds.isFinite, let item = player.currentItem else { return }
        let duration = item.duration.seconds
        let value = max(0, duration.isFinite ? min(seconds, duration) : seconds)
        player.seek(to: CMTime(seconds: value, preferredTimescale: 600))
    }

    func handleWidget(_ command: String, selection requested: String) async {
        let previous = Dashboard.read()
        guard !requested.isEmpty, requested == previous.selection else { return }
        if songs.isEmpty {
            if refreshTask == nil || !loading { refresh() }
            await refreshTask?.value
            guard let index, songs[index].title == previous.title,
                  songs[index].artist == previous.artist else { return }
        } else if selection != requested { return }
        switch command {
        case "toggle": toggle()
        case "next": step(1)
        case "previous": step(-1)
        default: return
        }
    }

    private func updateDashboard() {
        guard let index else {
            dashboardKey = nil
            selection = ""
            Dashboard.empty.save()
            return
        }
        if dashboardKey != selectedKey {
            selection = UUID().uuidString
            dashboardKey = selectedKey
        }
        let song = songs[index]
        Dashboard(title: song.title, artist: song.artist,
                  next: destination(1).map { songs[$0].title } ?? "",
                  playing: playing, canGoBack: canGoBack, canGoForward: canGoForward,
                  selection: selection).save()
    }

    // Only ready, signed-in jPlay range URLs are eligible for a single lookahead.
    private func prepareNext() {
        let target = current == nil ? index : destination(1)
        guard let target, let server, let cookie, (cookie.expiresDate ?? .distantFuture) > Date(),
              let url = songs[target].mediaURL(on: server), !loading else {
            standby?.asset.cancelLoading()
            standby = nil
            return
        }
        guard standby?.url != url else { return }
        standby?.asset.cancelLoading()
        let asset = AVURLAsset(url: url, options: [AVURLAssetHTTPCookiesKey: [cookie]])
        standby = (url, asset)
        Task { _ = try? await asset.load(.isPlayable) }
    }

    @objc nonisolated private func ended(_ event: Notification) {
        guard let item = event.object as? AVPlayerItem else { return }
        Task { @MainActor in
            guard item === player.currentItem else { return }
            if repeatMode == .one, let selectedKey { play(selectedKey) }
            else if canGoForward { step(1) }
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
        standby?.asset.cancelLoading()
        standby = nil
        dashboardKey = nil
        repeatMode = .off
        cookie = nil
        songs = []
        loading = false
        selectedKey = nil
    }

    private func notify() {
        let commands = MPRemoteCommandCenter.shared()
        commands.nextTrackCommand.isEnabled = canGoForward
        commands.previousTrackCommand.isEnabled = canGoBack
        commands.skipForwardCommand.isEnabled = current != nil
        commands.skipBackwardCommand.isEnabled = current != nil
        commands.stopCommand.isEnabled = current != nil
        commands.changeRepeatModeCommand.isEnabled = index != nil
        commands.changeRepeatModeCommand.currentRepeatType = repeatMode
        updateDashboard()
        prepareNext()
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
