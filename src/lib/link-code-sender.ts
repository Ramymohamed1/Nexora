import { env } from "../config/env";

export interface LinkCodeSender {
  send(parentEmail: string, code: string): Promise<void>;
}

// في التطوير بيطبع الكود في الـ console بس. في production مش بيطبعه.
const consoleSender: LinkCodeSender = {
  async send(parentEmail, code) {
    if (env.NODE_ENV !== "production") {
      console.log(`[DEV] link code for ${parentEmail}: ${code}`);
    }
  },
};

let current: LinkCodeSender = consoleSender;

export function setLinkCodeSender(sender: LinkCodeSender) {
  current = sender;
}

export function sendLinkCode(parentEmail: string, code: string) {
  return current.send(parentEmail, code);
}