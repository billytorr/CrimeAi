import { NextRequest, NextResponse } from "next/server";
import { resolveUserId } from "@/lib/entitlements/request";
import { verifyAppleJws, IAP_PRODUCTS, APP_BUNDLE_ID, type AppleTransaction } from "@/lib/payments/appstore";

// POST { jws } — grant/refresh the Protector entitlement from a SIGNED App
// Store transaction. Called after a purchase and for each entitlement on
// Restore Purchases. Apple's signature is verified server-side; the client is
// never authoritative (Rule: same as every other entitlement path).
export const dynamic = "force-dynamic";
export const maxDuration = 30;

export async function POST(req: NextRequest) {
  const userId = await resolveUserId(req);
  if (!userId) return NextResponse.json({ error: "Sign in." }, { status: 401 });

  try {
    const { jws } = await req.json().catch(() => ({}));
    if (!jws || typeof jws !== "string") return NextResponse.json({ error: "jws required" }, { status: 400 });

    let t: AppleTransaction;
    try {
      t = verifyAppleJws(jws);
    } catch (e) {
      return NextResponse.json({ error: `Invalid transaction: ${(e as Error).message}` }, { status: 401 });
    }

    if (t.bundleId !== APP_BUNDLE_ID) return NextResponse.json({ error: "Wrong app" }, { status: 400 });
    const product = IAP_PRODUCTS[t.productId];
    if (!product) return NextResponse.json({ error: "Unknown product" }, { status: 400 });
    if (t.revocationDate) return NextResponse.json({ error: "Transaction was revoked" }, { status: 400 });

    const { serverDb } = await import("@/lib/payments/serverdb");
    const db = serverDb(true);

    // One Apple subscription = one CrimeAI account. Block a receipt already
    // bound to a different user (receipt-sharing).
    const { data: existing } = await db.from("tier_subscriptions")
      .select("user_id").eq("appstore_original_transaction_id", t.originalTransactionId).maybeSingle();
    if (existing && existing.user_id !== userId) {
      return NextResponse.json({ error: "This App Store subscription is already linked to another CrimeAI account." }, { status: 409 });
    }

    const now = Date.now();
    const expires = t.expiresDate ?? 0;
    const status = expires > now ? "active" : "expired";
    const row = {
      user_id: userId,
      plan_id: product.plan,
      status,
      current_period_start: new Date(t.purchaseDate).toISOString(),
      current_period_end: expires ? new Date(expires).toISOString() : null,
      grace_until: null,
      cancel_at_period_end: false,
      provider: "app_store",
      appstore_original_transaction_id: t.originalTransactionId,
      updated_at: new Date().toISOString(),
    };
    const { error } = await db.from("tier_subscriptions").upsert(row, { onConflict: "user_id" });
    if (error) return NextResponse.json({ error: error.message }, { status: 500 });

    return NextResponse.json({ plan: status === "active" ? product.plan : "free", status, renews_at: row.current_period_end, source: "app_store" });
  } catch (e) {
    return NextResponse.json({ error: (e as Error).message }, { status: 500 });
  }
}
