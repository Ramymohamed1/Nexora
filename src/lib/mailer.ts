import { logger } from "./logger";

export interface Email {
  to: string;
  subject: string;
  text: string;
}

/**
 * Sends an email. No mail provider is configured yet, so for now the message is only written to the log
 * (same as the auth branch does for link codes). Replace the body with the provider call (SMTP / API) later;
 * callers do not need to change.
 */
export async function sendEmail(email: Email): Promise<void> {
  logger.info({ to: email.to, subject: email.subject }, "email (not sent: no mail provider configured)");
  logger.debug({ text: email.text }, "email body");
}
