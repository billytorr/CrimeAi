import { describe, it, expect } from "vitest";
import { decodeJwsPayload, decideAppStoreEvent, IAP_PRODUCTS, APP_BUNDLE_ID, verifyAppleJws } from "./appstore";

const fakeJws = (payload: object) =>
  `${Buffer.from(JSON.stringify({ alg: "ES256", x5c: [] })).toString("base64url")}.${Buffer.from(JSON.stringify(payload)).toString("base64url")}.c2ln`;

describe("App Store IAP", () => {
  it("product catalog carries both Protector SKUs under the app bundle", () => {
    expect(APP_BUNDLE_ID).toBe("com.pscc.crimeai");
    expect(IAP_PRODUCTS["com.pscc.crimeai.protector.monthly"]).toEqual({ plan: "pro", interval: "month" });
    expect(IAP_PRODUCTS["com.pscc.crimeai.protector.yearly"]).toEqual({ plan: "pro", interval: "year" });
  });

  it("decodes a JWS payload without trusting it", () => {
    const p = decodeJwsPayload<{ productId: string }>(fakeJws({ productId: "x" }));
    expect(p.productId).toBe("x");
    expect(() => decodeJwsPayload("not-a-jws")).toThrow();
  });

  it("verifyAppleJws REJECTS an unsigned/chainless payload (fail closed)", () => {
    expect(() => verifyAppleJws(fakeJws({ productId: "x" }))).toThrow();
  });

  it("notification decision table covers the subscription lifecycle", () => {
    expect(decideAppStoreEvent("SUBSCRIBED")).toEqual({ kind: "activate", cancelAtPeriodEnd: false });
    expect(decideAppStoreEvent("DID_RENEW")).toEqual({ kind: "activate", cancelAtPeriodEnd: false });
    expect(decideAppStoreEvent("DID_CHANGE_RENEWAL_STATUS", "AUTO_RENEW_DISABLED")).toEqual({ kind: "set_cancel", cancelAtPeriodEnd: true });
    expect(decideAppStoreEvent("DID_CHANGE_RENEWAL_STATUS", "AUTO_RENEW_ENABLED")).toEqual({ kind: "set_cancel", cancelAtPeriodEnd: false });
    expect(decideAppStoreEvent("DID_FAIL_TO_RENEW", "GRACE_PERIOD")).toEqual({ kind: "grace" });
    expect(decideAppStoreEvent("EXPIRED")).toEqual({ kind: "expire" });
    expect(decideAppStoreEvent("REFUND")).toEqual({ kind: "expire" });
    expect(decideAppStoreEvent("REVOKE")).toEqual({ kind: "expire" });
    expect(decideAppStoreEvent("TEST")).toEqual({ kind: "ignore" });
  });
});
