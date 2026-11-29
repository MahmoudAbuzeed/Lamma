/** One message ready for a provider; `from` is already `"Name" <address>`. */
export interface OutgoingMail {
  from: string;
  to: string;
  subject: string;
  html: string;
  text?: string;
  replyTo?: string;
}

export interface MailTransport {
  /** Named in the logs: `resend`, `smtp`. */
  readonly name: string;
  /** Resolves once the provider accepted the message; rejects otherwise. */
  deliver(mail: OutgoingMail): Promise<void>;
}
