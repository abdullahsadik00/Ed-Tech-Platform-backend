// Creates "Sharma Classes", a realistic demo coaching centre for pitches and the
// walkthrough video: an owner, two teachers, twelve students, two batch courses and
// varied progress, so the Learners view has something real to show.
//
//   DEMO_CENTRE_PASSWORD=… APP_URL=https://your-frontend npm run demo:centre
//
// - Never runs on deploy; only when you run it.
// - Refuses if the centre already exists (it never overwrites or deletes anything).
// - All accounts use example.com addresses and share the password you set in
//   DEMO_CENTRE_PASSWORD (required; the script never prints it).
import crypto from 'crypto';
import { PrismaClient } from '@prisma/client';
import { hashPassword } from '../src/services/password.service';
import { CURRENT_TERMS_VERSION } from '../src/config/legal';

const prisma = new PrismaClient();

const SLUG = 'sharma-classes';
const DAY = 24 * 60 * 60 * 1000;

type Person = { first: string; last: string; email: string };
const owner: Person = { first: 'Rakesh', last: 'Sharma', email: 'owner.sharma-classes@example.com' };
const teachers = {
  maths: { first: 'Neha', last: 'Iyer', email: 'neha.sharma-classes@example.com' },
  physics: { first: 'Arjun', last: 'Mehta', email: 'arjun.sharma-classes@example.com' },
};
const studentNames = [
  ['Aarav', 'Patel'], ['Diya', 'Nair'], ['Kabir', 'Singh'], ['Ananya', 'Rao'], ['Vihaan', 'Gupta'], ['Isha', 'Kulkarni'],
  ['Reyansh', 'Joshi'], ['Meera', 'Desai'], ['Arjun', 'Reddy'], ['Sara', 'Khan'], ['Dev', 'Malhotra'], ['Tara', 'Pillai'],
];
const students: Person[] = studentNames.map(([first, last], i) => ({
  first, last, email: `student${String(i + 1).padStart(2, '0')}.sharma-classes@example.com`,
}));

// Lessons link to real Khan Academy topic pages (opened in a new tab by the player).
type Lesson = { title: string; url: string; minutes: number };
const courses = [
  {
    key: 'maths' as const,
    title: 'Class 10 Maths: Batch A',
    description: 'Board-exam batch covering algebra, geometry and trigonometry, with weekly practice sets.',
    level: 'INTERMEDIATE' as const,
    thumbnail: '/demo/class10-maths.svg',
    sections: [
      { title: 'Week 1: Algebra', lessons: [
        { title: 'Linear equations', url: 'https://www.khanacademy.org/math/algebra', minutes: 25 },
        { title: 'Quadratic equations', url: 'https://www.khanacademy.org/math/algebra2', minutes: 30 },
        { title: 'Practice set 1', url: 'https://www.khanacademy.org/math/algebra', minutes: 20 },
      ] },
      { title: 'Week 2: Geometry and trigonometry', lessons: [
        { title: 'Triangles and similarity', url: 'https://www.khanacademy.org/math/geometry', minutes: 25 },
        { title: 'Trigonometric ratios', url: 'https://www.khanacademy.org/math/trigonometry', minutes: 30 },
        { title: 'Practice set 2', url: 'https://www.khanacademy.org/math/trigonometry', minutes: 20 },
      ] },
    ] as { title: string; lessons: Lesson[] }[],
    enrolled: 12,
  },
  {
    key: 'physics' as const,
    title: 'JEE Physics: Mechanics',
    description: 'Mechanics for JEE aspirants: motion, forces and energy, with problem-solving sessions.',
    level: 'ADVANCED' as const,
    thumbnail: '/demo/jee-physics.svg',
    sections: [
      { title: 'Week 1: Motion', lessons: [
        { title: 'Motion in one dimension', url: 'https://www.khanacademy.org/science/physics', minutes: 30 },
        { title: 'Projectile motion', url: 'https://www.khanacademy.org/science/physics', minutes: 30 },
      ] },
      { title: 'Week 2: Forces and energy', lessons: [
        { title: "Newton's laws", url: 'https://www.khanacademy.org/science/physics', minutes: 35 },
        { title: 'Work and energy', url: 'https://www.khanacademy.org/science/physics', minutes: 35 },
      ] },
    ] as { title: string; lessons: Lesson[] }[],
    enrolled: 8,
  },
];

// How many lessons each student has finished, by position: a realistic spread from
// "done" to "hasn't started", so the Learners view shows who's falling behind.
const finishedPattern = [6, 6, 5, 5, 4, 4, 3, 3, 2, 1, 0, 0];

async function main() {
  const password = process.env.DEMO_CENTRE_PASSWORD ?? '';
  if (password.length < 10) {
    console.error('Set DEMO_CENTRE_PASSWORD (at least 10 characters) to the password the demo accounts should use.');
    process.exitCode = 1;
    return;
  }
  const appUrl = (process.env.APP_URL ?? '').replace(/\/$/, '');
  if (!/^https?:\/\//.test(appUrl)) {
    console.error('Set APP_URL to the frontend URL (used for the course thumbnails), e.g. APP_URL=https://your-app.vercel.app');
    process.exitCode = 1;
    return;
  }
  if (await prisma.organization.findUnique({ where: { slug: SLUG } })) {
    console.error(`"${SLUG}" already exists. Nothing was changed. Use it as is, or remove it yourself before re-running.`);
    process.exitCode = 1;
    return;
  }
  const everyone = [owner, teachers.maths, teachers.physics, ...students];
  const taken = await prisma.user.findMany({ where: { email: { in: everyone.map((p) => p.email) } }, select: { email: true } });
  if (taken.length) {
    console.error(`These demo emails are already registered: ${taken.map((t) => t.email).join(', ')}. Nothing was changed.`);
    process.exitCode = 1;
    return;
  }

  const passwordHash = await hashPassword(password);
  const now = Date.now();

  await prisma.$transaction(async (tx) => {
    const makeUser = (p: Person, role: 'STUDENT' | 'INSTRUCTOR' = 'STUDENT') =>
      tx.user.create({
        data: {
          firstName: p.first, lastName: p.last, email: p.email, password: passwordHash, role,
          isEmailVerified: true, termsAcceptedAt: new Date(), termsVersion: CURRENT_TERMS_VERSION,
        },
      });

    const org = await tx.organization.create({ data: { name: 'Sharma Classes', slug: SLUG, type: 'TRAINING_PROVIDER' } });
    const ownerUser = await makeUser(owner);
    const teacherUsers = { maths: await makeUser(teachers.maths), physics: await makeUser(teachers.physics) };
    const studentUsers = [];
    for (const s of students) studentUsers.push(await makeUser(s));

    await tx.membership.createMany({
      data: [
        { userId: ownerUser.id, organizationId: org.id, role: 'ORG_OWNER' },
        { userId: teacherUsers.maths.id, organizationId: org.id, role: 'TEACHER' },
        { userId: teacherUsers.physics.id, organizationId: org.id, role: 'TEACHER' },
        ...studentUsers.map((u) => ({ userId: u.id, organizationId: org.id, role: 'LEARNER' as const })),
      ],
    });

    for (const c of courses) {
      const lessonCount = c.sections.reduce((n, s) => n + s.lessons.length, 0);
      const course = await tx.course.create({
        data: {
          title: c.title,
          slug: `${SLUG}-${c.key}-${crypto.randomBytes(3).toString('hex')}`,
          description: c.description,
          shortDescription: c.description.split(':')[0],
          thumbnail: `${appUrl}${c.thumbnail}`,
          price: 0,
          level: c.level,
          duration: c.sections.reduce((n, s) => n + s.lessons.reduce((m, l) => m + l.minutes, 0), 0),
          published: true,
          publishedAt: new Date(now - 14 * DAY),
          instructorId: teacherUsers[c.key].id,
          organizationId: org.id,
        },
      });

      const lessonIds: number[] = [];
      for (const [si, s] of c.sections.entries()) {
        const section = await tx.section.create({
          data: { title: s.title, order: si, courseId: course.id, duration: s.lessons.reduce((m, l) => m + l.minutes, 0) },
        });
        for (const [li, l] of s.lessons.entries()) {
          const lesson = await tx.subSection.create({
            data: { title: l.title, type: 'DOCUMENT', content: l.url, duration: l.minutes, order: li, sectionId: section.id },
          });
          lessonIds.push(lesson.id);
        }
      }

      for (const [i, student] of studentUsers.slice(0, c.enrolled).entries()) {
        const finished = Math.min(lessonIds.length, Math.round((finishedPattern[i] / 6) * lessonCount));
        const enrolledAt = new Date(now - (13 - i) * DAY);
        await tx.enrollment.create({
          data: { userId: student.id, courseId: course.id, organizationId: org.id, status: 'ACTIVE', enrolledAt, price: 0 },
        });
        await tx.courseProgress.create({
          data: {
            userId: student.id,
            courseId: course.id,
            progress: Math.round((finished / lessonCount) * 100),
            lastAccessed: new Date(now - (finished ? i % 4 : 10) * DAY),
            completedSubSections: {
              create: lessonIds.slice(0, finished).map((subSectionId, k) => ({
                subSectionId,
                completedAt: new Date(enrolledAt.getTime() + (k + 1) * DAY),
              })),
            },
          },
        });
      }
    }
  });

  console.log('Created "Sharma Classes" (organisation slug: sharma-classes):');
  console.log(`  Owner:    ${owner.email}`);
  console.log(`  Teachers: ${teachers.maths.email}, ${teachers.physics.email}`);
  console.log(`  Students: ${students[0].email} … ${students[students.length - 1].email}`);
  console.log('  Password: the value of DEMO_CENTRE_PASSWORD');
  console.log('Sign in as the owner, switch to "Sharma Classes", then open a course and choose Learners.');
}

main()
  .catch((err) => {
    console.error('Demo centre failed:', err instanceof Error ? err.message : err);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
