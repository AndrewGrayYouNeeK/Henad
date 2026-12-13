import Capacitor
import UIKit

/// The Capacitor bridge controller, with Henad's app-local plugin registered.
class MainViewController: CAPBridgeViewController {
    override open func capacitorDidLoad() {
        bridge?.registerPluginInstance(HenadStorePlugin())
    }
}
