import { notifyParents } from "./notify";
import { prisma } from "./prisma";
import { unitTitle } from "./units";

/** Public certificate number shown on the certificate, e.g. NX-C-000042. */
export const certificateSerial = (id: number) => `NX-C-${String(id).padStart(6, "0")}`;

/**
 * Call this after a lesson becomes completed (lesson_progress.is_completed = true).
 * When every published lesson of that lesson's unit is completed, the student gets the unit certificate
 * (once: the unique key student + domain + unit) and the linked parents are notified.
 * Returns the new certificate, or null when the unit is not finished or the certificate already exists.
 *
 * NOTE: the lesson-progress endpoint is not built yet; it must call this function when it marks a lesson completed.
 */
export async function issueUnitCertificateIfComplete(studentId: number, lessonId: number) {
  const lesson = await prisma.lesson.findUnique({ where: { id: lessonId }, select: { domain_id: true, unit: true } });
  if (!lesson) return null;
  const unitLessons = await prisma.lesson.findMany({
    where: { domain_id: lesson.domain_id, unit: lesson.unit, is_published: true },
    select: { id: true },
  });
  if (unitLessons.length === 0) return null;
  const done = await prisma.lesson_progress.count({
    where: { student_id: studentId, is_completed: true, lesson_id: { in: unitLessons.map((l) => l.id) } },
  });
  if (done < unitLessons.length) return null;

  const title = unitTitle(lesson.unit);
  const created = await prisma.certificate.createManyAndReturn({
    data: [{ student_id: studentId, domain_id: lesson.domain_id, unit: lesson.unit, title_en: title.en, title_ar: title.ar }],
    skipDuplicates: true,
  });
  const cert = created[0];
  if (!cert) return null; // already had it

  const student = await prisma.student_profile.findUnique({ where: { id: studentId }, select: { display_name: true } });
  const name = student?.display_name ?? "";
  await notifyParents(studentId, "certificate_earned", {
    title_en: `${name} earned a certificate`,
    title_ar: `${name} حصل على شهادة`,
    body_en: `Unit ${lesson.unit}: ${title.en}`,
    body_ar: `الوحدة ${lesson.unit}: ${title.ar ?? title.en}`,
    data: { certificate_id: cert.id },
  });
  return cert;
}
