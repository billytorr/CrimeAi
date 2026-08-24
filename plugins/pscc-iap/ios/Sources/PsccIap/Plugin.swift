import Foundation
import Capacitor
import StoreKit

// StoreKit 2 In-App Purchase for CrimeAI Protector subscriptions
// (App Store Guideline 3.1.1 — purchases on iOS go through Apple IAP).
//
// The client receives the SIGNED transaction (JWS) and sends it to our
// backend, which independently verifies Apple's signature before granting
// the entitlement — the device is never trusted on its own.
@objc(PsccIap)
public class PsccIap: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "PsccIap"
    public let jsName = "PsccIap"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "getProducts", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "purchase", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "currentEntitlements", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "restore", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "manageSubscriptions", returnType: CAPPluginReturnPromise),
    ]

    @objc func getProducts(_ call: CAPPluginCall) {
        let ids = (call.getArray("ids", String.self)) ?? []
        Task {
            do {
                let products = try await Product.products(for: ids)
                let out: [[String: Any]] = products.map { p in
                    var item: [String: Any] = [
                        "id": p.id,
                        "displayPrice": p.displayPrice,
                        "price": NSDecimalNumber(decimal: p.price).doubleValue,
                        "title": p.displayName,
                    ]
                    if let sub = p.subscription {
                        item["period"] = "\(sub.subscriptionPeriod.value) \(sub.subscriptionPeriod.unit)"
                    }
                    return item
                }
                call.resolve(["products": out])
            } catch {
                call.reject("Couldn't load products: \(error.localizedDescription)")
            }
        }
    }

    @objc func purchase(_ call: CAPPluginCall) {
        guard let id = call.getString("id") else { call.reject("id required"); return }
        Task {
            do {
                let products = try await Product.products(for: [id])
                guard let product = products.first else { call.reject("Unknown product"); return }
                let result = try await product.purchase()
                switch result {
                case .success(let verification):
                    switch verification {
                    case .verified(let transaction):
                        await transaction.finish()
                        call.resolve(["jws": verification.jwsRepresentation, "productId": transaction.productID])
                    case .unverified(_, let error):
                        call.reject("Purchase could not be verified: \(error.localizedDescription)")
                    }
                case .userCancelled:
                    call.resolve(["cancelled": true, "jws": "", "productId": id])
                case .pending:
                    call.reject("Purchase is pending approval (Ask to Buy). It will activate once approved.")
                @unknown default:
                    call.reject("Unknown purchase result")
                }
            } catch {
                call.reject("Purchase failed: \(error.localizedDescription)")
            }
        }
    }

    private func collectEntitlements() async -> [[String: String]] {
        var out: [[String: String]] = []
        for await result in Transaction.currentEntitlements {
            if case .verified(let transaction) = result {
                out.append(["jws": result.jwsRepresentation, "productId": transaction.productID])
            }
        }
        return out
    }

    @objc func currentEntitlements(_ call: CAPPluginCall) {
        Task { call.resolve(["transactions": await collectEntitlements()]) }
    }

    @objc func restore(_ call: CAPPluginCall) {
        Task {
            do { try await AppStore.sync() } catch { /* user cancelled sign-in — fall through */ }
            call.resolve(["transactions": await collectEntitlements()])
        }
    }

    @objc func manageSubscriptions(_ call: CAPPluginCall) {
        Task { @MainActor in
            guard let scene = self.bridge?.viewController?.view.window?.windowScene else {
                call.reject("No active window scene"); return
            }
            do {
                try await AppStore.showManageSubscriptions(in: scene)
                call.resolve()
            } catch {
                call.reject("Couldn't open subscription management: \(error.localizedDescription)")
            }
        }
    }
}
