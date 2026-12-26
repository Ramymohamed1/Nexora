import { Router } from "express";
import { sendResponse } from "../lib/response";
import { activitiesRouter } from "./activities";
import { adminRouter } from "./admin";
import { curriculumRouter } from "./curriculum";
import { paymentsRouter } from "./payments";
import { notificationsRouter } from "./notifications";
import { parentPortalRouter } from "./parentPortal";
import { privacyRouter } from "./privacy";
import { certificatesRouter, studentExtrasRouter } from "./studentExtras";
import { subscriptionsRouter } from "./subscriptions";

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
apiRouter.use("/notifications", notificationsRouter);
apiRouter.use("/parent", parentPortalRouter);
apiRouter.use("/student", studentExtrasRouter);
apiRouter.use("/certificates", certificatesRouter);
