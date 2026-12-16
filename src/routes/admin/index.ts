import { Router } from "express";
import { requireAuth } from "../../middlewares/auth";
import { adminActivitiesRouter } from "./activities";
import { adminCurriculumRouter } from "./curriculum";
import { adminOtherRouter } from "./other";
import { adminUsersRouter } from "./users";

/** /admin/* — admins only. Every change is written to audit_log in the same transaction. */
export const adminRouter = Router();
adminRouter.use(requireAuth("admin"));
adminRouter.use(adminUsersRouter);
adminRouter.use(adminCurriculumRouter);
adminRouter.use(adminActivitiesRouter);
adminRouter.use(adminOtherRouter);
