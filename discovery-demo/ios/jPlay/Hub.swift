import Foundation
import WebKit

struct Song: Decodable {
    let key: String
    let title: String
    let artist: String
    let url: String

    func mediaURL(on server: URL) -> URL? {
        // Only the authenticated jPlay range endpoint can receive the session.
        guard url.hasPrefix("/local-audio?"),
              let parts = URLComponents(string: url),
              parts.host == nil, parts.scheme == nil, parts.fragment == nil,
              parts.percentEncodedPath == "/local-audio",
              parts.queryItems?.contains(URLQueryItem(name: "apple", value: "1")) == true,
              let target = URL(string: url, relativeTo: server)?.absoluteURL,
              Hub.sameOrigin(target, server) else { return nil }
        return target
    }
}

struct ReadyQueue: Decodable {
    let items: [Song]
    let currentKey: String?
}

private final class NoRedirects: NSObject, URLSessionTaskDelegate {
    func urlSession(_ session: URLSession, task: URLSessionTask,
                    willPerformHTTPRedirection response: HTTPURLResponse,
                    newRequest request: URLRequest,
                    completionHandler: @escaping (URLRequest?) -> Void) {
        completionHandler(nil)
    }
}

enum Hub {
    enum Failure: Error { case signIn, unavailable }

    static func origin(_ input: String) -> URL? {
        guard var parts = URLComponents(string: input.trimmingCharacters(in: .whitespacesAndNewlines)),
              parts.scheme?.lowercased() == "https", let host = parts.host, !host.isEmpty,
              parts.user == nil, parts.password == nil, parts.query == nil, parts.fragment == nil,
              parts.path.isEmpty || parts.path == "/" else { return nil }
        parts.path = "/"
        return parts.url
    }

    static func sameOrigin(_ target: URL, _ server: URL) -> Bool {
        target.scheme?.lowercased() == "https" && target.user == nil && target.password == nil &&
        target.host?.lowercased() == server.host?.lowercased() && (target.port ?? 443) == (server.port ?? 443)
    }

    private static let session: URLSession = {
        let config = URLSessionConfiguration.ephemeral
        config.httpShouldSetCookies = false
        config.httpCookieStorage = nil
        config.urlCredentialStorage = nil
        config.urlCache = nil
        config.timeoutIntervalForRequest = 12
        config.timeoutIntervalForResource = 20
        return URLSession(configuration: config, delegate: NoRedirects(), delegateQueue: nil)
    }()

    @MainActor static func cookie(for server: URL) async -> HTTPCookie? {
        let store = WKWebsiteDataStore.default().httpCookieStore
        let cookies: [HTTPCookie] = await withCheckedContinuation { continuation in
            store.getAllCookies { continuation.resume(returning: $0) }
        }
        return cookies.first {
            $0.name == "jp" && $0.isHTTPOnly && $0.path == "/" &&
            $0.domain.lowercased() == server.host?.lowercased() && ($0.expiresDate ?? .distantFuture) > Date()
        }
    }

    @MainActor static func ready(on server: URL) async throws -> (ReadyQueue, HTTPCookie) {
        guard let cookie = await cookie(for: server) else { throw Failure.signIn }
        var request = URLRequest(url: server.appendingPathComponent("hub/carplay"))
        request.allHTTPHeaderFields = HTTPCookie.requestHeaderFields(with: [cookie])
        request.setValue("application/json", forHTTPHeaderField: "Accept")
        let (data, response) = try await session.data(for: request)
        guard let http = response as? HTTPURLResponse else { throw Failure.unavailable }
        if http.statusCode == 401 || http.statusCode == 403 { throw Failure.signIn }
        guard http.statusCode == 200 else { throw Failure.unavailable }
        let queue = try JSONDecoder().decode(ReadyQueue.self, from: data)
        guard queue.items.count <= 1000, queue.items.allSatisfy({ $0.mediaURL(on: server) != nil }) else {
            throw Failure.unavailable
        }
        return (queue, cookie)
    }
}
