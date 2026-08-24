// App Store (StoreKit 2) server-side verification for Protector IAP.
//
// The client sends Apple's SIGNED transaction (a JWS). We verify it here —
// the certificate chain in the header must terminate at Apple's root CA and
// the ES256 signature must check out against the leaf — before any
// entitlement is granted. The device is never trusted on its own; an
// unverified or tampered payload grants nothing (the same fail-closed rule as
// the Authorize.Net webhook).

import { createVerify, X509Certificate } from "node:crypto";

export const APP_BUNDLE_ID = "com.pscc.crimeai";

// Product catalog — MUST match the products created in App Store Connect.
export const IAP_PRODUCTS: Record<string, { plan: "pro"; interval: "month" | "year" }> = {
  "com.pscc.crimeai.protector.monthly": { plan: "pro", interval: "month" },
  "com.pscc.crimeai.protector.yearly": { plan: "pro", interval: "year" },
};

export interface AppleTransaction {
  bundleId: string;
  productId: string;
  originalTransactionId: string;
  transactionId: string;
  purchaseDate: number;   // ms epoch
  expiresDate?: number;   // ms epoch (subscriptions)
  type: string;           // "Auto-Renewable Subscription"
  environment?: string;   // "Production" | "Sandbox"
  revocationDate?: number;
}

function b64urlJson<T>(part: string): T {
  return JSON.parse(Buffer.from(part, "base64url").toString("utf8")) as T;
}

function derToPem(der: string): string {
  const lines = der.match(/.{1,64}/g)?.join("\n") ?? der;
  return `-----BEGIN CERTIFICATE-----\n${lines}\n-----END CERTIFICATE-----\n`;
}

// Decode WITHOUT verification — for tests and for reading fields after
// verifyAppleJws has already thrown/passed. Never grant from this alone.
export function decodeJwsPayload<T = AppleTransaction>(jws: string): T {
  const parts = jws.split(".");
  if (parts.length !== 3) throw new Error("Malformed JWS");
  return b64urlJson<T>(parts[1]);
}

// Full verification: x5c chain → Apple root, then ES256 over header.payload.
export function verifyAppleJws<T = AppleTransaction>(jws: string): T {
  const [h, p, sig] = jws.split(".");
  if (!h || !p || !sig) throw new Error("Malformed JWS");
  const header = b64urlJson<{ alg: string; x5c?: string[] }>(h);
  if (header.alg !== "ES256" || !header.x5c?.length) throw new Error("Unexpected JWS header");

  const certs = header.x5c.map((c) => new X509Certificate(derToPem(c)));
  // each cert must be signed by the next; the last must be Apple's self-signed root
  for (let i = 0; i < certs.length - 1; i++) {
    if (!certs[i].verify(certs[i + 1].publicKey)) throw new Error("Certificate chain broken");
  }
  const root = certs[certs.length - 1];
  if (!root.verify(root.publicKey)) throw new Error("Root is not self-signed");
  if (!/Apple Root CA - G3/.test(root.subject)) throw new Error("Root is not Apple's");
  // optional hard pin (recommended in prod): sha256 fingerprint of Apple Root CA - G3
  const pin = process.env.APPSTORE_ROOT_FINGERPRINT;
  if (pin && root.fingerprint256.replace(/:/g, "").toUpperCase() !== pin.replace(/:/g, "").toUpperCase()) {
    throw new Error("Root fingerprint mismatch");
  }

  const verifier = createVerify("SHA256").update(`${h}.${p}`);
  const ok = verifier.verify(
    { key: certs[0].publicKey, dsaEncoding: "ieee-p1363" },
    Buffer.from(sig, "base64url"),
  );
  if (!ok) throw new Error("JWS signature invalid");
  return b64urlJson<T>(p);
}

// Pure decision table for App Store Server Notifications V2 — unit-tested.
export type AppStoreAction =
  | { kind: "activate"; cancelAtPeriodEnd: false }
  | { kind: "set_cancel"; cancelAtPeriodEnd: boolean }
  | { kind: "grace" }
  | { kind: "expire" }
  | { kind: "ignore" };

export function decideAppStoreEvent(notificationType: string, subtype?: string): AppStoreAction {
  switch (notificationType) {
    case "SUBSCRIBED":
    case "DID_RENEW":
      return { kind: "activate", cancelAtPeriodEnd: false };
    case "DID_CHANGE_RENEWAL_STATUS":
      return { kind: "set_cancel", cancelAtPeriodEnd: subtype !== "AUTO_RENEW_ENABLED" };
    case "DID_FAIL_TO_RENEW":
      return subtype === "GRACE_PERIOD" ? { kind: "grace" } : { kind: "expire" };
    case "EXPIRED":
    case "GRACE_PERIOD_EXPIRED":
    case "REFUND":
    case "REVOKE":
      return { kind: "expire" };
    default:
      return { kind: "ignore" };
  }
}
