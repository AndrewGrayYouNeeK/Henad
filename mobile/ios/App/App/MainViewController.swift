import Capacitor
import UIKit
import WebKit

/// The Capacitor bridge controller, with Henad's app-local plugin registered.
class MainViewController: CAPBridgeViewController {
    override open func capacitorDidLoad() {
        bridge?.registerPluginInstance(HenadStorePlugin())
        configureWebAudio()
    }

    override open func webViewConfiguration(for instanceConfiguration: InstanceConfiguration) -> WKWebViewConfiguration {
        let config = super.webViewConfiguration(for: instanceConfiguration)
        config.allowsInlineMediaPlayback = true
        config.mediaTypesRequiringUserActionForPlayback = []
        if #available(iOS 10.0, *) {
            config.allowsPictureInPictureMediaPlayback = false
        }
        return config
    }

    private func configureWebAudio() {
        guard let webView = bridge?.webView else { return }
        webView.configuration.allowsInlineMediaPlayback = true
        webView.configuration.mediaTypesRequiringUserActionForPlayback = []
    }
}
