// Outbound email behind a small interface, so the provider is replaceable
// (CLAUDE.md §2). Selection:
// - NODE_ENV=test           -> MemoryMailer (tests read sent messages)
// - RESEND_API_KEY set      -> ResendMailer
// - not production          -> DevLogMailer (prints links to the local console)
// - production, no provider -> null: features that need email report unavailable

export type EmailMessage = { to: string; subject: string; text: string; html?: string };

export interface Mailer {
  send(message: EmailMessage): Promise<void>;
}

/** Resend (https://resend.com) over its HTTP API, so no SDK dependency is needed. */
export class ResendMailer implements Mailer {
  constructor(private apiKey: string, private from: string) {}

  async send(message: EmailMessage) {
    const res = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: { Authorization: `Bearer ${this.apiKey}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ from: this.from, to: [message.to], subject: message.subject, text: message.text, html: message.html }),
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) {
      // Status only: the body may echo the recipient or the content.
      throw new Error(`Email provider rejected the message (HTTP ${res.status})`);
    }
  }
}

/** Local development only: prints the email so links can be followed without a provider. */
export class DevLogMailer implements Mailer {
  async send(message: EmailMessage) {
    console.log(`\n[dev email] to=${message.to} subject="${message.subject}"\n${message.text}\n`);
  }
}

/** Tests only: keeps messages in memory. */
export class MemoryMailer implements Mailer {
  sent: EmailMessage[] = [];
  async send(message: EmailMessage) {
    this.sent.push(message);
  }
}

let override: Mailer | null | undefined;
const memory = new MemoryMailer();

/** The configured mailer, or null when production has no provider configured. */
export function getMailer(): Mailer | null {
  if (override !== undefined) return override;
  if (process.env.NODE_ENV === 'test') return memory;
  if (process.env.RESEND_API_KEY) {
    return new ResendMailer(process.env.RESEND_API_KEY, process.env.EMAIL_FROM || 'EdTech <no-reply@example.com>');
  }
  if (process.env.NODE_ENV !== 'production') return new DevLogMailer();
  return null;
}

/** Test hooks. */
export const testMailer = memory;
export function setMailerForTests(mailer: Mailer | null | undefined) {
  override = mailer;
}

/** Origin of the frontend, used to build links in emails. */
export function appUrl(): string {
  const configured = process.env.APP_URL || (process.env.CLIENT_URL || 'http://localhost:5173').split(',')[0];
  return configured.trim().replace(/\/+$/, '');
}
