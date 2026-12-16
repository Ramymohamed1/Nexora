import { Router } from "express";
import { sendResponse } from "../lib/response";
import { adminCurriculumRouter } from "./admin/curriculum";

export const apiRouter = Router();

apiRouter.get("/health", (_req, res) => {
  sendResponse(res, { data: { status: "ok" } });
});

apiRouter.use("/admin", adminCurriculumRouter);
