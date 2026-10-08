import webpush from "web-push";
import { EcpChannelType } from "@prisma/client";
import { ChannelProvider } from "./ChannelProvider";
import { MessagePayload, ProviderResult } from "../types";

const VAPID_PUBLIC_KEY = process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY;
const VAPID_PRIVATE_KEY = process.env.VAPID_PRIVATE_KEY;
const VAPID_SUBJECT = process.env.VAPID_SUBJECT || "mailto:admin@virtue-erp.com";

if (VAPID_PUBLIC_KEY && VAPID_PRIVATE_KEY) {
  webpush.setVapidDetails(VAPID_SUBJECT, VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY);
}

export class PushProvider extends ChannelProvider {
  getChannelType(): EcpChannelType {
    return EcpChannelType.PUSH;
  }

  getProviderName(): string {
    return "WEBPUSH";
  }

  async send(payload: MessagePayload): Promise<ProviderResult> {
    if (!VAPID_PUBLIC_KEY || !VAPID_PRIVATE_KEY) {
      console.warn("[PushProvider] VAPID keys not configured — skipping push");
      return { success: false, providerResponse: { error: "VAPID_NOT_CONFIGURED" } };
    }

    // payload.destination is the JSON-serialised PushSubscription from the browser
    let subscription: webpush.PushSubscription;
    try {
      subscription = JSON.parse(payload.destination);
    } catch {
      return { success: false, providerResponse: { error: "INVALID_SUBSCRIPTION_JSON" } };
    }

    const notification = JSON.stringify({
      title: payload.subject || "School Notification",
      body: payload.body,
      icon: "/icons/icon-192x192.png",
      badge: "/icons/icon-192x192.png",
      url: (payload.metadata as any)?.url || "/parent/dashboard",
      deliveryId: (payload.metadata as any)?.deliveryId,
      unreadCount: (payload.metadata as any)?.unreadCount ?? 0,
      tag: (payload.metadata as any)?.tag || "school-notification",
    });

    try {
      const result = await webpush.sendNotification(subscription, notification);
      return {
        success: true,
        providerResponse: {
          statusCode: result.statusCode,
          body: result.body,
        },
      };
    } catch (err: any) {
      // 410 Gone = subscription expired/unsubscribed — caller should deactivate it
      if (err.statusCode === 410 || err.statusCode === 404) {
        return {
          success: false,
          providerResponse: { error: "SUBSCRIPTION_EXPIRED", statusCode: err.statusCode },
        };
      }
      console.error("[PushProvider] sendNotification failed:", err.message);
      return {
        success: false,
        providerResponse: { error: err.message, statusCode: err.statusCode },
      };
    }
  }
}
