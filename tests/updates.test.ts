import { beforeAll, describe, expect, it } from 'vitest';
import { api, auth, resetDb, signUp, validCourse } from './helpers';

// A partial update must change only the fields it sends. Schema defaults such as
// language='English' or isFree=false must never overwrite stored values.
let instructor: Awaited<ReturnType<typeof signUp>>;

beforeAll(async () => {
  await resetDb();
  instructor = await signUp('INSTRUCTOR');
});

describe('partial updates keep fields that were not sent', () => {
  it('PUT /api/courses/:id', async () => {
    const created = await api().post('/api/courses').set(auth(instructor.token))
      .send({ ...validCourse, language: 'Hindi', currency: 'USD', allowGuestPreview: false, isPrivate: true });
    const id = created.body.data.id;

    const res = await api().put(`/api/courses/${id}`).set(auth(instructor.token)).send({ title: 'Renamed course' });
    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({
      title: 'Renamed course',
      language: 'Hindi',
      currency: 'USD',
      allowGuestPreview: false,
      isPrivate: true,
    });
  });

  it('PUT /api/sections/:id', async () => {
    const c = await api().post('/api/courses').set(auth(instructor.token)).send(validCourse);
    const s = await api().post(`/api/courses/${c.body.data.id}/sections`).set(auth(instructor.token))
      .send({ title: 'S', order: 3, isFree: true, duration: 12 });

    const res = await api().put(`/api/sections/${s.body.data.id}`).set(auth(instructor.token)).send({ title: 'S2' });
    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({ title: 'S2', order: 3, isFree: true, duration: 12 });
  });

  it('PUT /api/subsections/:id', async () => {
    const c = await api().post('/api/courses').set(auth(instructor.token)).send(validCourse);
    const s = await api().post(`/api/courses/${c.body.data.id}/sections`).set(auth(instructor.token)).send({ title: 'S', order: 1 });
    const l = await api().post(`/api/sections/${s.body.data.id}/subsections`).set(auth(instructor.token))
      .send({ title: 'L', type: 'DOCUMENT', content: 'https://example.com/doc.pdf', duration: 5, order: 2, isFree: true });

    const res = await api().put(`/api/subsections/${l.body.data.id}`).set(auth(instructor.token)).send({ title: 'L2' });
    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({ title: 'L2', type: 'DOCUMENT', isFree: true, order: 2 });
  });
});
