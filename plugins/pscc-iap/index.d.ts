export interface IapProduct { id: string; displayPrice: string; price: number; title: string; period?: string }
export interface PsccIapPlugin {
  getProducts(options: { ids: string[] }): Promise<{ products: IapProduct[] }>;
  /** Runs the native StoreKit purchase sheet; resolves with the signed transaction (JWS). */
  purchase(options: { id: string }): Promise<{ jws: string; productId: string; cancelled?: boolean }>;
  /** Current active entitlements as signed transactions. */
  currentEntitlements(): Promise<{ transactions: { jws: string; productId: string }[] }>;
  /** AppStore.sync() then current entitlements — the Restore Purchases path. */
  restore(): Promise<{ transactions: { jws: string; productId: string }[] }>;
  /** Native manage-subscriptions sheet (upgrade/downgrade/cancel via Apple). */
  manageSubscriptions(): Promise<void>;
}
export declare const PsccIap: PsccIapPlugin;
