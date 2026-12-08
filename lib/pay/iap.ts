"use client";

// Client side of Protector In-App Purchase (iOS only). Thin wrapper around the
// in-repo pscc-iap StoreKit 2 plugin. Every transaction is sent to the backend
// for signature verification before anything unlocks — the device is never
// authoritative.

import { apiUrl, authHeaders } from "@/lib/api";

export const IAP_IDS = {
  monthly: "com.pscc.crimeai.protector.monthly",
  yearly: "com.pscc.crimeai.protector.yearly",
};

export interface IapProduct { id: string; displayPrice: string; price: number; title: string }

// NOTE: the Capacitor plugin proxy answers EVERY property lookup with a method
// wrapper — including `then`. Returning it bare from an async function makes
// JS treat it as a thenable and the await never settles (the paywall sat on
// "Loading…" forever and Buy / Restore did nothing). So it is handed back
// inside a plain object.
async function plugin() {
  const { registerPlugin } = await import("@capacitor/core");
  const p = registerPlugin<{
    getProducts(o: { ids: string[] }): Promise<{ products: IapProduct[] }>;
    purchase(o: { id: string }): Promise<{ jws: string; productId: string; cancelled?: boolean }>;
    currentEntitlements(): Promise<{ transactions: { jws: string; productId: string }[] }>;
    restore(): Promise<{ transactions: { jws: string; productId: string }[] }>;
    manageSubscriptions(): Promise<void>;
  }>("PsccIap");
  return { p };
}

export async function loadIapProducts(): Promise<IapProduct[]> {
  const { p } = await plugin();
  const { products } = await p.getProducts({ ids: [IAP_IDS.monthly, IAP_IDS.yearly] });
  return products;
}

async function verifyWithServer(jws: string): Promise<{ plan: string; status: string }> {
  const res = await fetch(apiUrl("/api/pay/appstore/verify"), {
    method: "POST",
    headers: { "Content-Type": "application/json", ...(await authHeaders()) },
    body: JSON.stringify({ jws }),
  });
  const d = await res.json();
  if (!res.ok) throw new Error(d.error || "Couldn't verify the purchase.");
  return d;
}

/** Native purchase sheet → server verification. Returns true when Protector is active. */
export async function purchaseProtector(productId: string): Promise<boolean> {
  const { p } = await plugin();
  const r = await p.purchase({ id: productId });
  if (r.cancelled || !r.jws) return false;
  const v = await verifyWithServer(r.jws);
  return v.plan === "pro";
}

/** Restore Purchases: sync with the App Store, verify every entitlement. */
export async function restorePurchases(): Promise<boolean> {
  const { p } = await plugin();
  const { transactions } = await p.restore();
  let pro = false;
  for (const t of transactions) {
    try { if ((await verifyWithServer(t.jws)).plan === "pro") pro = true; } catch { /* try the rest */ }
  }
  return pro;
}

export async function manageAppleSubscription(): Promise<void> {
  const { p } = await plugin();
  await p.manageSubscriptions();
}
