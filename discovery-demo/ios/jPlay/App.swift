import UIKit
import WebKit

@main final class AppDelegate: UIResponder, UIApplicationDelegate {}

final class PhoneScene: UIResponder, UIWindowSceneDelegate {
    var window: UIWindow?

    func scene(_ scene: UIScene, willConnectTo session: UISceneSession,
               options connectionOptions: UIScene.ConnectionOptions) {
        guard let scene = scene as? UIWindowScene else { return }
        let window = UIWindow(windowScene: scene)
        window.rootViewController = UINavigationController(rootViewController: LibraryView(style: .insetGrouped))
        self.window = window
        window.makeKeyAndVisible()
    }
}

final class LibraryView: UITableViewController, QueueObserver {
    private let player = QueuePlayer.shared
    private let notice = UILabel()

    override func viewDidLoad() {
        super.viewDidLoad()
        title = "jPlay"
        navigationItem.leftBarButtonItem = UIBarButtonItem(title: "Server", style: .plain, target: self, action: #selector(configure))
        navigationItem.rightBarButtonItem = UIBarButtonItem(title: "Sign in", style: .plain, target: self, action: #selector(signIn))
        navigationController?.setToolbarHidden(false, animated: false)
        refreshControl = UIRefreshControl()
        refreshControl?.addTarget(self, action: #selector(refresh), for: .valueChanged)
        notice.numberOfLines = 0
        notice.textAlignment = .center
        notice.textColor = .secondaryLabel
        notice.font = .preferredFont(forTextStyle: .body)
        tableView.backgroundView = notice
        player.phone = self
        player.refresh()
    }

    @objc private func refresh() { player.refresh() }
    @objc private func previous() { player.step(-1) }
    @objc private func next() { player.step(1) }
    @objc private func rewind() { player.skip(-15) }
    @objc private func forward() { player.skip(15) }
    @objc private func cycleRepeat() { player.cycleRepeat() }
    @objc private func toggle() { player.toggle() }

    func queueChanged() {
        if !player.loading { refreshControl?.endRefreshing() }
        let empty = player.songs.isEmpty
        notice.text = empty ? (player.loading ? "Loading queue…" : player.message) : nil
        navigationItem.prompt = empty ? nil : player.message
        let previous = UIBarButtonItem(barButtonSystemItem: .rewind, target: self, action: #selector(previous))
        let toggle = UIBarButtonItem(barButtonSystemItem: player.playing ? .pause : .play, target: self, action: #selector(toggle))
        let next = UIBarButtonItem(barButtonSystemItem: .fastForward, target: self, action: #selector(next))
        let back = UIBarButtonItem(image: UIImage(systemName: "gobackward.15"), style: .plain, target: self, action: #selector(rewind))
        let ahead = UIBarButtonItem(image: UIImage(systemName: "goforward.15"), style: .plain, target: self, action: #selector(forward))
        let icon = player.repeatMode == .one ? "repeat.1" : "repeat"
        let loop = UIBarButtonItem(image: UIImage(systemName: icon), style: .plain, target: self, action: #selector(cycleRepeat))
        loop.tintColor = player.repeatMode == .off ? .secondaryLabel : .systemBlue
        loop.accessibilityLabel = "Repeat"
        loop.accessibilityValue = player.repeatMode == .off ? "Off" : (player.repeatMode == .one ? "One" : "All")
        back.isEnabled = !empty
        ahead.isEnabled = !empty
        loop.isEnabled = !empty
        previous.isEnabled = player.canGoBack
        next.isEnabled = player.canGoForward
        toggle.isEnabled = !empty
        toolbarItems = [previous, .flexibleSpace(), back, .flexibleSpace(), toggle, .flexibleSpace(),
                        ahead, .flexibleSpace(), next, .flexibleSpace(), loop]
        tableView.reloadData()
    }

    override func tableView(_ tableView: UITableView, numberOfRowsInSection section: Int) -> Int {
        player.songs.count
    }

    override func tableView(_ tableView: UITableView, cellForRowAt path: IndexPath) -> UITableViewCell {
        let cell = tableView.dequeueReusableCell(withIdentifier: "song") ?? UITableViewCell(style: .subtitle, reuseIdentifier: "song")
        let song = player.songs[path.row]
        cell.textLabel?.text = song.title
        cell.detailTextLabel?.text = song.artist
        cell.accessoryType = song.key == player.selectedKey ? .checkmark : .none
        return cell
    }

    override func tableView(_ tableView: UITableView, didSelectRowAt path: IndexPath) {
        tableView.deselectRow(at: path, animated: true)
        guard player.songs.indices.contains(path.row) else { return }
        player.play(player.songs[path.row].key)
    }

    @objc private func configure() {
        let prompt = UIAlertController(title: "jPlay server", message: "Enter the trusted HTTPS address of your jPlay server.", preferredStyle: .alert)
        prompt.addTextField { field in
            field.keyboardType = .URL
            field.autocapitalizationType = .none
            field.autocorrectionType = .no
            field.placeholder = "https://music.example.org"
            field.text = self.player.server?.absoluteString
        }
        prompt.addAction(UIAlertAction(title: "Connect", style: .default) { [weak self, weak prompt] _ in
            guard let self else { return }
            guard let origin = Hub.origin(prompt?.textFields?.first?.text ?? "") else {
                let alert = UIAlertController(title: "Enter an HTTPS address", message: "Use the server address without a path, password or query.", preferredStyle: .alert)
                alert.addAction(UIAlertAction(title: "OK", style: .default))
                self.present(alert, animated: true)
                return
            }
            self.player.configure(origin)
            self.signIn()
        })
        if player.server != nil {
            prompt.addAction(UIAlertAction(title: "Disconnect", style: .destructive) { [weak self] _ in self?.player.disconnect() })
        }
        prompt.addAction(UIAlertAction(title: "Cancel", style: .cancel))
        present(prompt, animated: true)
    }

    @objc private func signIn() {
        guard let server = player.server else { configure(); return }
        player.pause()
        let page = SignInPage(server: server)
        let navigation = UINavigationController(rootViewController: page)
        navigation.isModalInPresentation = true
        present(navigation, animated: true)
    }
}

private final class SignInPage: UIViewController, WKNavigationDelegate {
    private let server: URL
    private let browser = WKWebView()

    init(server: URL) {
        self.server = server
        super.init(nibName: nil, bundle: nil)
    }

    required init?(coder: NSCoder) { fatalError("No storyboard") }

    override func loadView() {
        title = server.host
        navigationItem.prompt = "Sign in or link your library in Settings, then tap Done."
        navigationItem.rightBarButtonItem = UIBarButtonItem(barButtonSystemItem: .done, target: self, action: #selector(done))
        browser.navigationDelegate = self
        view = browser
        browser.load(URLRequest(url: server))
    }

    func webView(_ webView: WKWebView, decidePolicyFor navigationAction: WKNavigationAction,
                 decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        guard let url = navigationAction.request.url, Hub.sameOrigin(url, server) else { decisionHandler(.cancel); return }
        decisionHandler(.allow)
    }

    @objc private func done() {
        browser.stopLoading()
        browser.pauseAllMediaPlayback(completionHandler: nil)
        dismiss(animated: true) { QueuePlayer.shared.refresh() }
    }
}
