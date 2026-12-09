import pino from "pino";
import { env } from "../config/env";
import { requestStore } from "./context";

const isDev = env.NODE_ENV === "development";

export const logger = pino({
  level: env.NODE_ENV === "test" ? "silent" : env.LOG_LEVEL,
  base: { service: "nexora-api", env: env.NODE_ENV },
  timestamp: pino.stdTimeFunctions.isoTime,
  ...(isDev ? {} : { formatters: { level: (label: string) => ({ level: label }) } }),
  redact: {
    paths: [
      "req.headers.authorization",
      "req.headers.cookie",
      "password",
      "newPassword",
      "refreshToken",
      "code",
      "*.password",
      "*.newPassword",
      "*.new_password",
      "*.refreshToken",
      "*.accessToken",
      "*.code",
      "*.passwordHash",
      "*.codeHash",
      "*.tokenHash",
      "*.signature",
    ],
    censor: "[REDACTED]",
  },
  mixin: () => {
    const store = requestStore.getStore();
    return store ? { requestId: store.requestId } : {};
  },
  transport: isDev
    ? {
        target: "pino-pretty",
        options: { colorize: true, translateTime: "SYS:HH:MM:ss.l", ignore: "pid,hostname,service,env" },
      }
    : undefined,
});
