const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const crypto = require('node:crypto');
const { PDFDocument } = require('pdf-lib');
const { start, setNow } = require('./helper');

/* What changed by moving to many small servers and a shared database: things
   that used to be safe because one process did them one at a time. */
test('many servers, one database', async (t) => {
  const { db, client, join, live, sweep } = await start('2026-11-17T20:00:00Z');
  const boss = await join('Ana Boss');
  const bo = await join('Bo Worker');
  const cy = await join('Cy Other');
  const statuses = async (calls) => (await Promise.all(calls)).map((r) => r.status).sort();

  await t.test('a flood of PIN guesses gets no further than a few', async () => {
    const thief = client('203.0.113.77');
    const got = await statuses(Array.from({ length: 60 }, () => thief('POST', '/api/auth/login', { pin: '00000' })));
    assert.equal(got.filter((s) => s === 401).length, 15);
    setNow('2026-11-17T20:06:00Z');
    assert.equal((await thief('POST', '/api/auth/login', { pin: bo.pin })).status, 200);
    await sweep();
    setNow('2026-11-17T20:20:00Z');
    await sweep();
    assert.equal((await db.all('SELECT * FROM pin_failures')).length, 0);
  });

  await t.test('a whole crew signing in at once from one wifi all get in', async () => {
    const wifi = client('203.0.113.5');
    const signIn = (pin) => wifi('POST', '/api/auth/login', { pin });
    assert.deepEqual(new Set(await statuses(Array.from({ length: 30 }, () => signIn(bo.pin)))), new Set([200]));
    // Being turned away is not a wrong guess: 15 wrong ones, then a crowd.
    await statuses(Array.from({ length: 15 }, () => signIn('00000')));
    assert.deepEqual(new Set(await statuses(Array.from({ length: 20 }, () => signIn(bo.pin)))), new Set([429]));
    assert.equal((await db.get('SELECT n FROM pin_failures WHERE ip = ?', '203.0.113.5')).n, 15);
    await db.run('DELETE FROM pin_failures WHERE ip = ?', '203.0.113.5');
  });

  await t.test('two people doing the same thing at once: it happens once', async () => {
    await bo('POST', '/api/hour-requests', { starts_at: '2026-11-03T17:00:00.000Z', ends_at: '2026-11-03T21:00:00.000Z' });
    const { id } = await db.get('SELECT MAX(id) AS id FROM hour_requests');
    const decide = () => boss('POST', `/api/hour-requests/${id}/decide`, { status: 'approved' });
    assert.deepEqual(await statuses([decide(), decide(), decide()]), [200, 400, 400]);
    assert.equal((await db.all('SELECT * FROM time_entries')).length, 1);

    await boss('PUT', `/api/payroll/people/${bo.id}/rate`, { rate_cents: 2500 });
    const run = () => boss('POST', '/api/payroll/runs', { period_start: '2026-11-02', pay_date: '2026-11-20' });
    assert.deepEqual(await statuses([run(), run(), run()]), [200, 409, 409]);
    assert.equal((await db.all('SELECT * FROM pay_runs')).length, 1);

    const punch = () => boss('POST', '/api/time/clock-in', { pin: boss.pin });
    assert.equal((await statuses([punch(), punch()]))[0], 200);
    assert.equal((await db.all('SELECT * FROM time_entries WHERE clock_out IS NULL')).length, 1);
    const dm = () => bo('POST', '/api/channels/dm', { user_id: cy.id });
    assert.deepEqual(await statuses([dm(), dm()]), [200, 200]);
    assert.equal((await db.all(`SELECT * FROM channels WHERE kind = 'dm'`)).length, 1);
  });

  await t.test('reminders go out once, an hour ahead', async () => {
    await boss('POST', '/api/shifts', { title: 'Gala', starts_at: '2026-11-18T18:00:00.000Z', ends_at: '2026-11-18T22:00:00.000Z', assignee_ids: [bo.id] });
    await sweep();
    const count = async () => (await db.all(`SELECT * FROM notifications WHERE title LIKE 'Starts in 1 hour%'`)).length;
    assert.equal(await count(), 0);
    setNow('2026-11-18T17:01:00Z');
    live.length = 0;
    await Promise.all([sweep(), sweep()]);
    await sweep();
    assert.equal(await count(), 1);
    assert.deepEqual(live.map((m) => [m.to, m.event]), [[[bo.id], 'notification']]);
  });

  await t.test('text blasts: sent once each, and one that was cut short is finished', async () => {
    const texted = [];
    const carrier = http.createServer((req, res) => {
      let raw = '';
      req.on('data', (d) => { raw += d; }).on('end', () => { texted.push(new URLSearchParams(raw).get('To')); res.end('{"sid":"SM1","price":"-0.01"}'); });
    });
    await new Promise((r) => { carrier.listen(0, '127.0.0.1', r); });
    // With no carrier set up, the app itself is the channel.
    const first = await boss('POST', '/api/texts', { body: 'Hello all' });
    let { message, recipients } = (await boss('GET', `/api/texts/${first.body.id}`)).body;
    assert.equal(message.status, 'sent');
    assert.equal(message.delivered, 3);
    assert.ok(recipients.every((r) => r.status === 'app'));

    const later = await boss('POST', '/api/texts', { body: 'Later', scheduled_at: '2026-11-18T18:00:00.000Z' });
    await db.run(`UPDATE text_recipients SET status = 'sending' WHERE message_id = ? AND user_id = ?`, later.body.id, cy.id);
    await sweep();
    assert.equal((await boss('GET', `/api/texts/${later.body.id}`)).body.message.status, 'scheduled');
    setNow('2026-11-18T18:00:30Z');
    await Promise.all([sweep(), sweep()]);
    ({ message, recipients } = (await boss('GET', `/api/texts/${later.body.id}`)).body);
    assert.equal(message.status, 'sent');
    assert.match(recipients.find((r) => r.user_id === cy.id).error, /Interrupted/);
    carrier.close();
  });

  await t.test('a document: uploaded, signed, stored, and only its signer or an admin gets it', async () => {
    const doc = await PDFDocument.create();
    doc.addPage([300, 300]);
    const data = `data:application/pdf;base64,${Buffer.from(await doc.save()).toString('base64')}`;
    const { body: { form } } = await boss('POST', '/api/forms', { title: 'W-4', file: { name: 'w4.pdf', data } });
    await boss('PUT', `/api/forms/${form.id}/fields`, { fields: [{ page: 0, kind: 'signature', x: 10, y: 10, w: 100, h: 30 }] });
    assert.equal((await bo('GET', `/api/forms/${form.id}/document`)).body.subarray(0, 5).toString(), '%PDF-');
    const signature = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
    assert.equal((await bo('POST', `/api/forms/${form.id}/submit`, { signature, signed_name: 'Bo Worker' })).status, 200);
    const { id } = await db.get('SELECT MAX(id) AS id FROM form_submissions');
    const signed = await bo('GET', `/api/forms/${form.id}/submissions/${id}/pdf`);
    assert.equal((await PDFDocument.load(signed.body)).getPageCount(), 2);
    assert.equal((await cy('GET', `/api/forms/${form.id}/submissions/${id}/pdf`)).status, 403);
    await db.run('UPDATE forms SET doc_path = ? WHERE id = ?', 'missing.pdf', form.id);
    assert.equal((await bo('GET', `/api/forms/${form.id}/document`)).status, 404);
  });

  await t.test('alerts reach a browser encrypted, and a dead one is forgotten', async () => {
    const seen = [];
    const service = http.createServer((req, res) => {
      seen.push([req.url, req.headers['content-encoding'], /^vapid t=/.test(req.headers.authorization)]);
      req.resume().on('end', () => { res.writeHead(req.url === '/gone' ? 410 : 201).end(); });
    });
    await new Promise((r) => { service.listen(0, '127.0.0.1', r); });
    const phone = crypto.createECDH('prime256v1');
    const keys = { p256dh: phone.generateKeys('base64url'), auth: crypto.randomBytes(16).toString('base64url') };
    const host = `http://127.0.0.1:${service.address().port}`;
    for (const path of ['/ok', '/gone']) await cy('POST', '/api/push/subscribe', { endpoint: host + path, keys });
    await cy('PUT', '/api/me/notification-prefs', { prefs: { announcements: false } });
    await boss('POST', '/api/posts', { body: 'Muted' });
    assert.equal(seen.length, 0);
    await cy('POST', '/api/push/test');
    assert.deepEqual(seen.sort(), [['/gone', 'aes128gcm', true], ['/ok', 'aes128gcm', true]]);
    assert.deepEqual((await db.all('SELECT endpoint FROM push_subs')).map((s) => s.endpoint), [`${host}/ok`]);
    service.close();
  });

  await t.test('nonsense in a request is refused, not a crash', async () => {
    assert.equal((await boss('GET', '/api/texts/abc')).status, 404);
    assert.equal((await boss('PATCH', '/api/shifts/1', { venue_id: 'abc' })).status, 400);
    assert.equal((await boss('PATCH', '/api/shifts/1', { venue_id: 999999 })).status, 400);
  });

  await t.test("Supabase's own public API can see nothing", async () => {
    const open = await db.all(`SELECT relname FROM pg_class WHERE relnamespace = 'public'::regnamespace AND relkind = 'r' AND NOT relrowsecurity`);
    assert.deepEqual(open, []);
    assert.deepEqual(await db.all(`SELECT * FROM pg_policies WHERE schemaname = 'public'`), []);
  });
});
