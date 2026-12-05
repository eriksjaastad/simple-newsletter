export interface Mail {
  from: string;
  to: string;
  subject: string;
  html: string;
  text?: string;
  headers?: Record<string, string>;
}
export interface Broadcast {
  from: string;
  subject: string;
  html: string;
  text?: string;
  name?: string;
  /** Per-recipient senders call this for each reader's unsubscribe link and headers. */
  personalize?: (email: string) => Promise<{ unsubscribeUrl: string; headers: Record<string, string> }>;
}
export interface Sender {
  name: string;
  addContact(email: string): Promise<void>;
  /** Idempotent. suppressed: the reader unsubscribed from all mail, so nothing changed. */
  confirmContact(email: string): Promise<{ suppressed: boolean }>;
  removeContact(email: string): Promise<void>;
  sendMail(mail: Mail): Promise<{ id: string }>;
  /** Throw if a broadcast could not be sent with this configuration. */
  checkBroadcast(): void;
  sendBroadcast(broadcast: Broadcast): Promise<{ id: string; count?: number }>;
  /** Every contact the key's account holds, with ids so several keys can be de-duplicated. */
  countContacts(): Promise<{ count: number; ids: string[] }>;
}
export declare const RESEND_API: string;
export declare const UNSUBSCRIBE_PLACEHOLDER: string;
export declare function resendSender(opts: {
  apiKey: string; segmentId?: string; topicId?: string; fetch?: typeof fetch; timeoutMs?: number;
}): Sender;
export interface FakeSender extends Sender {
  contacts: Map<string, 'pending' | 'subscribed'>;
  suppressed: Set<string>;
  sent: Mail[];
}
export declare function fakeSender(): FakeSender;
export declare function senderFromEnv(env?: Record<string, string | undefined>, opts?: { fetch?: typeof fetch }): Sender;
