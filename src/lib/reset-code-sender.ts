import { env } from "../config/env";

export interface ResetCodeSender {
  send(email: string, code: string): Promise<void>;
}

// في التطوير بيطبع الكود في الـ console بس. هيتبدل بالإيميل الحقيقي في MAIL.
const consoleSender: ResetCodeSender = {
  async send(email, code) {
    if (env.NODE_ENV !== "production") {
      console.log(`[DEV] password reset code for ${email}: ${code}`);
    }
  },
};

let current: ResetCodeSender = consoleSender;

export function setResetCodeSender(sender: ResetCodeSender) {
  current = sender;
}

export function sendResetCode(email: string, code: string) {
  return current.send(email, code);
}