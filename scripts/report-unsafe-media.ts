// READ-ONLY report of media URLs saved before https-only validation existed (SEC-01).
// Lists lessons and courses whose URLs are not https://. It changes nothing; any
// clean-up is a separate, explicitly approved step.
//
//   npm run report:unsafe-media
import { PrismaClient } from '@prisma/client';

const prisma = new PrismaClient();

const isHttps = (value: string | null) => {
  if (value === null) return true;
  try {
    return new URL(value).protocol === 'https:';
  } catch {
    return false;
  }
};

async function main() {
  const lessons = await prisma.subSection.findMany({
    select: { id: true, content: true, section: { select: { courseId: true } } },
  });
  const courses = await prisma.course.findMany({
    select: { id: true, thumbnail: true, previewVideo: true },
  });

  const badLessons = lessons.filter((l) => !isHttps(l.content));
  const badCourses = courses.filter((c) => !isHttps(c.thumbnail) || !isHttps(c.previewVideo));

  // Only ids and the URL scheme are printed, never the full value, which may be a payload.
  const scheme = (v: string | null) => (v ? v.split(':')[0].slice(0, 20) : 'null');
  for (const l of badLessons) {
    console.log(`lesson ${l.id} (course ${l.section.courseId}): scheme=${scheme(l.content)}`);
  }
  for (const c of badCourses) {
    console.log(`course ${c.id}: thumbnail=${scheme(c.thumbnail)} previewVideo=${scheme(c.previewVideo)}`);
  }
  console.log(
    `Checked ${lessons.length} lessons and ${courses.length} courses: ` +
      `${badLessons.length} lessons and ${badCourses.length} courses have non-https media URLs.`
  );
}

main()
  .catch((e) => {
    console.error(e);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
