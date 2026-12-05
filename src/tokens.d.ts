export type TokenPurpose = 'confirm' | 'unsubscribe';
/** Throw unless the secret is long enough to sign with (32+ characters). */
export declare function checkSecret(secret: unknown): void;
/** A signed token for one purpose that expires after ttlSeconds. now is in ms. */
export declare function signToken(purpose: TokenPurpose, data: Record<string, unknown>,
  opts: { secret: string; ttlSeconds: number; now?: number }): Promise<string>;
/** The token's data, or null if it is malformed, tampered with, for another purpose or expired. */
export declare function verifyToken(token: unknown, purpose: TokenPurpose,
  opts: { secret: string; now?: number }): Promise<Record<string, unknown> | null>;
