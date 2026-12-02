// Minimal local declarations for the web-push package (it ships no
// TypeScript types). Only the surface src/lib/services/push.ts uses.
declare module "web-push" {
  export interface WebPushSubscription {
    endpoint: string;
    keys: {
      p256dh: string;
      auth: string;
    };
  }

  export interface SendNotificationOptions {
    TTL?: number;
    urgency?: "very-low" | "low" | "normal" | "high";
    topic?: string;
  }

  export interface WebPushError extends Error {
    statusCode: number;
    body: string;
    headers: Record<string, string>;
  }

  export function setVapidDetails(subject: string, publicKey: string, privateKey: string): void;
  export function generateVAPIDKeys(): { publicKey: string; privateKey: string };
  export function sendNotification(
    subscription: WebPushSubscription,
    payload?: string | Buffer | null,
    options?: SendNotificationOptions,
  ): Promise<{ statusCode: number; body: string; headers: Record<string, string> }>;
}
