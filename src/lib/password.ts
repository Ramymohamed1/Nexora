import * as bcrypt from "bcrypt";

const COST = 12;
const MAX_BYTES = 72; // bcrypt بيتجاهل أي حاجة بعد 72 بايت

export function isPasswordTooLong(plain: string): boolean {
  return Buffer.byteLength(plain, "utf8") > MAX_BYTES;
}

export async function hashPassword(plain: string): Promise<string> {
  if (isPasswordTooLong(plain)) {
    throw new Error("Password is longer than 72 bytes");
  }
  return bcrypt.hash(plain, COST);
}

export async function verifyPassword(plain: string, hash: string): Promise<boolean> {
  if (isPasswordTooLong(plain)) return false;
  return bcrypt.compare(plain, hash);
}