import Capacitor
import StoreKit
import UIKit

/// Rules for the US-only "Subscribe on the web" link.
///
/// The iPhone app has no in-app purchase, so the website is the only place
/// to subscribe. Apple allows an external link to web checkout in the US
/// App Store only, so the link is offered when the App Store storefront is
/// exactly the United States ("USA", StoreKit's ISO 3166-1 alpha-3 code).
/// Any other storefront, or an unknown one, means the link stays hidden.
enum WebCheckoutPolicy {
    /// The only page the app ever opens for checkout. The URL is fixed here
    /// (the web layer cannot choose a destination).
    static let checkoutURL = URL(string: "https://henad.youneek.xyz/app?subscribe=1")!

    static func isEligible(countryCode: String?) -> Bool {
        guard let code = countryCode?.trimmingCharacters(in: .whitespacesAndNewlines) else {
            return false
        }
        return code.uppercased() == "USA"
    }
}

/// Native bridge for the web layer (`HenadStore` in native-bridge.js):
///  - `getStorefront()` reports the App Store storefront country and whether
///    the web checkout link may be shown.
///  - `openExternal()` opens the fixed web checkout page in the system
///    browser, only for a US storefront, and only when the user taps the
///    visible "Subscribe on the web" button. It never starts a purchase.
@objc(HenadStorePlugin)
public class HenadStorePlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "HenadStorePlugin"
    public let jsName = "HenadStore"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "getStorefront", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "openExternal", returnType: CAPPluginReturnPromise),
    ]

    /// Storefront country code (alpha-3, e.g. "USA"), or nil when unknown.
    private static func currentCountryCode() async -> String? {
        if #available(iOS 15.0, *) {
            if let storefront = await Storefront.current {
                return storefront.countryCode
            }
        }
        return SKPaymentQueue.default().storefront?.countryCode
    }

    @objc func getStorefront(_ call: CAPPluginCall) {
        Task {
            let code = await HenadStorePlugin.currentCountryCode()
            var result: [String: Any] = [
                "eligible": WebCheckoutPolicy.isEligible(countryCode: code)
            ]
            if let code = code { result["countryCode"] = code }
            call.resolve(result)
        }
    }

    @objc func openExternal(_ call: CAPPluginCall) {
        Task {
            let code = await HenadStorePlugin.currentCountryCode()
            guard WebCheckoutPolicy.isEligible(countryCode: code) else {
                call.reject("Web checkout is not available in this App Store storefront.")
                return
            }
            DispatchQueue.main.async {
                UIApplication.shared.open(WebCheckoutPolicy.checkoutURL, options: [:]) { opened in
                    call.resolve(["opened": opened])
                }
            }
        }
    }
}
