import { NextRequest, NextResponse } from "next/server";
import { verifyAppleJws, decideAppStoreEvent, type AppleTransaction } from "@/lib/payments/appstore";

// App Store Server Notifications V2 (configure this URL in App Store Connect).
// Apple posts { signedPayload } — a JWS we verify exactly like transactions;
// unsigned/mismatched payloads are rejected with 401 (same policy as the
// Authorize.Net webhook). Idempotent via the shared claim_webhook_event RPC.
export const dynamic = "force-dynamic";
export const maxDuration = 30;

interface NotificationPayload {
  notificationType: string;
  subtype?: string;
  notificationUUID: string;
  data?: { signedTransactionInfo?: string; signedRenewalInfo?: string; bundleId?: string };
}

export async function POST(req: NextRequest) {
  try {
    const { signedPayload } = await req.json().catch(() => ({}));
    if (!signedPayload) return NextResponse.json({ error: "signedPayload required" }, { status: 400 });

    let evt: NotificationPayload;
    try {
      evt = verifyAppleJws<NotificationPayload>(signedPayload);
    } catch {
      return NextResponse.json({ error: "bad signature" }, { status: 401 });
    }

    let txn: AppleTransaction | null = null;
    if (evt.data?.signedTransactionInfo) {
      try { txn = verifyAppleJws<AppleTransaction>(evt.data.signedTransactionInfo); } catch { txn = null; }
    }
    const otid = txn?.originalTransactionId || null;

    const { serverDb } = await import("@/lib/payments/serverdb");
    const db = serverDb(true);

    // idempotent claim — only the first delivery of this notificationUUID proceeds
    const { data: claimed } = await db.rpc("claim_webhook_event", {
      p_notification_id: evt.notificationUUID, p_event_type: evt.notificationType, p_subscription_id: otid, p_payload: evt,
    });
    if (claimed === false) return NextResponse.json({ ok: true, duplicate: true });

    if (!otid) return NextResponse.json({ ok: true, skipped: "no transaction info" });

    const action = decideAppStoreEvent(evt.notificationType, evt.subtype);
    const nowIso = new Date().toISOString();
    const patch: Record<string, unknown> = { updated_at: nowIso };
    if (action.kind === "activate") {
      patch.status = "active";
      patch.cancel_at_period_end = false;
      if (txn?.expiresDate) patch.current_period_end = new Date(txn.expiresDate).toISOString();
      patch.grace_until = null;
    } else if (action.kind === "set_cancel") {
      patch.cancel_at_period_end = action.cancelAtPeriodEnd;
    } else if (action.kind === "grace") {
      patch.status = "grace";
      if (txn?.expiresDate) patch.grace_until = new Date(txn.expiresDate).toISOString();
    } else if (action.kind === "expire") {
      patch.status = "expired";
      patch.current_period_end = nowIso;
      patch.grace_until = null;
    } else {
      return NextResponse.json({ ok: true, ignored: evt.notificationType });
    }

    await db.from("tier_subscriptions").update(patch).eq("appstore_original_transaction_id", otid);
    await db.from("payment_webhook_events").update({ status: "processed", processed_at: nowIso }).eq("notification_id", evt.notificationUUID);
    return NextResponse.json({ ok: true });
  } catch (e) {
    return NextResponse.json({ error: (e as Error).message }, { status: 500 });
  }
}
