import { Router } from "express";
import { sendResponse } from "../lib/response";

export const apiRouter = Router();

apiRouter.get("/health", (_req, res) => {
  sendResponse(res, { data: { status: "ok" } });
});

