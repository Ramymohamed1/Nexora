import { Router } from "express";
import { z } from "zod";
import { createAppError } from "../lib/errors";
import { prisma } from "../lib/prisma";
import { sendResponse } from "../lib/response";
import { idParam } from "../lib/schema";
import { requireAuth } from "../middlewares/auth";
import { getValid, validate } from "../middlewares/validate";

export const privacyRouter = Router();

const deletionSelect = { id: true, student_id: true, requested_by: true, status: true, requested_at: true, completed_at: true } as const;

async function parentId(userId: number) {
  const parent = await prisma.parent_profile.findUnique({ where: { user_id: userId }, select: { id: true } });
  if (!parent) throw createAppError("FORBIDDEN", "This account has no parent profile");
  return parent.id;
}

// POST /privacy/deletion-requests  (parent) — an admin approves or rejects it.
const createBody = { body: z.object({ student_id: idParam }) };
privacyRouter.post("/deletion-requests", requireAuth("parent"), validate(createBody), async (req, res) => {
  const { student_id } = getValid(req, createBody).body;
  const pid = await parentId(req.user!.id);
  const link = await prisma.parent_student_link.findFirst({ where: { parent_id: pid, student_id, status: "active" }, select: { id: true } });
  if (!link) throw createAppError("NOT_LINKED");
  const open = await prisma.deletion_request.findFirst({ where: { student_id, status: { in: ["pending", "approved"] } }, select: { id: true } });
  if (open) throw createAppError("VALIDATION_ERROR", "A deletion request for this student is already open", { status: 409 });
  const data = await prisma.deletion_request.create({ data: { student_id, requested_by: pid }, select: deletionSelect });
  sendResponse(res, { status: 201, data });
});

// GET /privacy/deletion-requests  (parent) — the parent's own requests.
privacyRouter.get("/deletion-requests", requireAuth("parent"), async (req, res) => {
  const pid = await parentId(req.user!.id);
  const data = await prisma.deletion_request.findMany({ where: { requested_by: pid }, select: deletionSelect, orderBy: { requested_at: "desc" } });
  sendResponse(res, { data });
});
