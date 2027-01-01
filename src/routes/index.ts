import { Router } from "express";
import { sendResponse } from "../lib/response";
import { activitiesRouter } from "./activities";
import { adminRouter } from "./admin";
import { curriculumRouter } from "./curriculum";
import { paymentsRouter } from "./payments";
import { privacyRouter } from "./privacy";
import { subscriptionsRouter } from "./subscriptions";
import { authRouter } from "./auth";
import { parentLinkingRouter } from "./parentLinking";
import { passwordResetRouter } from "./passwordReset";
import { profileRouter } from "./profile";

export const apiRouter = Router();

apiRouter.get("/health", (_req, res) => {
  sendResponse(res, { data: { status: "ok" } });
});

apiRouter.use("/curriculum", curriculumRouter);
apiRouter.use("/activities", activitiesRouter);
apiRouter.use("/admin", adminRouter);
apiRouter.use("/subscriptions", subscriptionsRouter);
apiRouter.use("/payments", paymentsRouter);
apiRouter.use("/privacy", privacyRouter);
apiRouter.use("/auth", authRouter);
apiRouter.use(parentLinkingRouter);
apiRouter.use("/auth", passwordResetRouter);
apiRouter.use(profileRouter);