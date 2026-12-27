import CarPlay
import UIKit

final class CarPlayScene: UIResponder, CPTemplateApplicationSceneDelegate, QueueObserver, CPNowPlayingTemplateObserver {
    private let player = QueuePlayer.shared
    private var interface: CPInterfaceController?
    private var queue: CPListTemplate?

    func templateApplicationScene(_ scene: CPTemplateApplicationScene,
                                  didConnect controller: CPInterfaceController) {
        interface = controller
        let list = CPListTemplate(title: "jPlay", sections: [])
        list.trailingNavigationBarButtons = [
            CPBarButton(title: "Refresh") { [weak self] _ in self?.player.refresh() }
        ]
        queue = list
        controller.setRootTemplate(list, animated: false, completion: nil)
        let now = CPNowPlayingTemplate.shared
        now.isUpNextButtonEnabled = true
        now.upNextTitle = "Queue"
        now.add(self)
        player.car = self
        player.refresh()
    }

    func templateApplicationScene(_ scene: CPTemplateApplicationScene,
                                  didDisconnectInterfaceController controller: CPInterfaceController) {
        guard controller === interface else { return }
        if player.car === self { player.car = nil }
        CPNowPlayingTemplate.shared.remove(self)
        queue = nil
        interface = nil
    }

    func nowPlayingTemplateUpNextButtonTapped(_ nowPlayingTemplate: CPNowPlayingTemplate) {
        interface?.popToRootTemplate(animated: true, completion: nil)
    }

    func queueChanged() {
        let back = CPNowPlayingImageButton(image: UIImage(systemName: "gobackward.15")!) { [weak self] _ in
            self?.player.skip(-15)
        }
        let forward = CPNowPlayingImageButton(image: UIImage(systemName: "goforward.15")!) { [weak self] _ in
            self?.player.skip(15)
        }
        let loop = CPNowPlayingRepeatButton { [weak self] _ in self?.player.cycleRepeat() }
        loop.isSelected = player.repeatMode != .off
        CPNowPlayingTemplate.shared.updateNowPlayingButtons([back, loop, forward])
        guard let queue else { return }
        queue.emptyViewTitleVariants = [player.loading ? "Loading queue…" : (player.message ?? "Ready queue")]
        let count = min(player.songs.count, CPListTemplate.maximumItemCount)
        let start = min(player.songs.count - count, max(0, (player.index ?? 0) - count / 2))
        let rows = player.songs.dropFirst(start).prefix(count).map { song -> CPListItem in
            let row = CPListItem(text: song.title, detailText: song.artist)
            row.isPlaying = song.key == player.selectedKey && player.playing
            row.handler = { [weak self] _, complete in
                defer { complete() }
                guard let self, let controller = self.interface, self.player.play(song.key) else { return }
                let nowPlaying = CPNowPlayingTemplate.shared
                if !controller.templates.contains(where: { $0 === nowPlaying }) {
                    controller.pushTemplate(nowPlaying, animated: true, completion: nil)
                }
            }
            return row
        }
        queue.updateSections(rows.isEmpty ? [] : [CPListSection(items: rows)])
        if rows.isEmpty, let controller = interface, controller.templates.count > 1 {
            controller.popToRootTemplate(animated: true, completion: nil)
        }
    }
}
