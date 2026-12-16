import { env } from "../config/env";

/**
 * lesson_media.url is stored relative (e.g. pictures/d1/HW-L1/hw_l1_intro.png,
 * videos/d1/HW-L1_What_Is_a_Computer.mp4). YouTube rows already hold a full URL.
 * MEDIA_BASE_URL decides where files are served from, so moving to cloud storage needs no code change.
 */
export function mediaUrl(path: string | null | undefined): string | null {
  if (!path) return null;
  if (/^https?:\/\//i.test(path)) return path;
  return `${env.MEDIA_BASE_URL.replace(/\/+$/, "")}/${path.replace(/^\/+/, "")}`;
}
