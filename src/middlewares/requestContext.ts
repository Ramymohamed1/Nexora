import { randomUUID } from "node:crypto";
import type { RequestHandler } from "express";
import { requestStore } from "../lib/context";

const SAFE_ID = /^[\w.-]{8,64}$/;

export const requestContext: RequestHandler = (req, res, next) => {
  const incoming = req.header("x-request-id");
  const requestId = incoming && SAFE_ID.test(incoming) ? incoming : randomUUID();
  req.id = requestId;
  res.setHeader("x-request-id", requestId);
  requestStore.run({ requestId }, next);
};