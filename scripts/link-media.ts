/**
 * Builds the local media folder that /media serves, with the same paths as lesson_media.url:
 *   media/pictures/...         -> <LEARNING_CONTENT_DIR>/Pictures/...
 *   media/videos/d1/<file>     -> <LEARNING_CONTENT_DIR>/Videos/HW-Ln/<file> (.mp4 and .srt)
 * Uses symbolic links, so nothing is copied (the videos are about 2.5 GB).
 *
 * Usage: npm run media:link
 * LEARNING_CONTENT_DIR defaults to ../Learning_Content; MEDIA_DIR defaults to ./media.
 */
import 'dotenv/config';
import fs from 'node:fs';
import path from 'node:path';

const contentDir = path.resolve(process.env.LEARNING_CONTENT_DIR ?? '../Learning_Content');
const mediaDir = path.resolve(process.env.MEDIA_DIR ?? 'media');

function link(target: string, linkPath: string) {
  fs.mkdirSync(path.dirname(linkPath), { recursive: true });
  try {
    fs.rmSync(linkPath, { force: true });
  } catch {
    /* nothing to remove */
  }
  fs.symlinkSync(target, linkPath);
}

const pictures = path.join(contentDir, 'Pictures');
if (!fs.existsSync(pictures)) throw new Error(`Pictures folder not found: ${pictures}`);
link(pictures, path.join(mediaDir, 'pictures'));

const videos = path.join(contentDir, 'Videos');
let count = 0;
for (const lesson of fs.readdirSync(videos)) {
  const dir = path.join(videos, lesson);
  if (!/^HW-L\d+$/.test(lesson) || !fs.statSync(dir).isDirectory()) continue;
  for (const file of fs.readdirSync(dir)) {
    if (!/\.(mp4|srt)$/.test(file)) continue;
    link(path.join(dir, file), path.join(mediaDir, 'videos', 'd1', file));
    count++;
  }
}
console.log(`media folder ready: ${mediaDir} (pictures linked, ${count} video and subtitle files linked)`);
