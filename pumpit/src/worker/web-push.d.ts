// The one web-push function the Worker uses (push.ts). web-push ships no types of its own.
declare module "web-push" {
  interface RequestDetails {
    readonly method: string;
    readonly headers: Record<string, string>;
    readonly body: Uint8Array;
    readonly endpoint: string;
  }

  interface RequestOptions {
    readonly vapidDetails: { readonly subject: string; readonly publicKey: string; readonly privateKey: string };
    readonly contentEncoding: "aes128gcm";
    readonly urgency: "high";
    readonly TTL: number;
  }

  interface Subscription {
    readonly endpoint: string;
    readonly keys: { readonly p256dh: string; readonly auth: string };
  }

  const webpush: {
    generateRequestDetails(subscription: Subscription, payload: string, options: RequestOptions): RequestDetails;
  };

  export default webpush;
}
