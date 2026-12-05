export declare const MESSAGES: Readonly<{
  ok: string; bad_email: string; turnstile: string; busy: string; error: string;
}>;
export interface SignupFormOptions {
  /** Defaults to the form's action. */
  endpoint?: string;
  /** simple-ab-testing's visitorIds, so the server can join sign_up to this visitor. */
  ids?: () => { clientId?: string; distinctId?: string };
  messages?: Partial<typeof MESSAGES>;
  fetch?: typeof fetch;
  turnstile?: { reset(widget?: string | Element): void };
  /** The Turnstile widget id or container to reset; defaults to the form's .cf-turnstile. */
  widget?: string | Element;
}
/** Send the form with fetch and report in its [data-newsletter-status] region. Returns a detach function. */
export declare function signupForm(form: HTMLFormElement, opts?: SignupFormOptions): () => void;
