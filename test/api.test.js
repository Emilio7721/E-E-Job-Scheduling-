const test = require('node:test');
const assert = require('node:assert/strict');
const { start, setNow } = require('./helper');

test('the app', async (t) => {
  const { base, db, client, join } = await start('2026-11-17T20:00:00Z');
  const boss = await join('Ana Boss');
  const bo = await join('Bo Worker');
  const cy = await join('Cy Other');

  await t.test('first person in is the admin; everyone else is not', async () => {
    assert.equal((await boss('GET', '/api/me')).body.user.role, 'admin');
    assert.equal((await bo('GET', '/api/me')).body.user.role, 'member');
    assert.deepEqual((await client()('GET', '/api/bootstrap')).body, { user: null });
    assert.equal((await client()('GET', '/api/users')).status, 401);
  });

  await t.test('bootstrap carries what each role may see', async () => {
    const mine = (await bo('GET', '/api/bootstrap')).body;
    assert.equal(mine.user.id, bo.id);
    assert.doesNotMatch(JSON.stringify(mine), new RegExp(`"pin":"(${boss.pin}|${cy.pin})"`));
    assert.doesNotMatch(JSON.stringify(mine), /ach_/);
  });

  await t.test('wrong PINs lock out that address only', async () => {
    const thief = client('203.0.113.5');
    for (let i = 0; i < 15; i++) assert.equal((await thief('POST', '/api/auth/login', { pin: 'xxxxx' })).status, 401);
    assert.equal((await thief('POST', '/api/auth/login', { pin: bo.pin })).status, 429);
    const honest = client('203.0.113.9');
    for (let i = 0; i < 20; i++) assert.equal((await honest('POST', '/api/auth/login', { pin: bo.pin })).status, 200);
  });

  await t.test('the session cookie is Secure over HTTPS', async () => {
    const res = await client()('POST', '/api/auth/login', { pin: bo.pin }, { 'X-Forwarded-Proto': 'https' });
    assert.match(res.headers.get('set-cookie'), /HttpOnly.*Secure/);
  });

  await t.test('schedule, reply, conflict', async () => {
    const shift = { title: 'Gala', starts_at: '2026-11-20T18:00:00.000Z', ends_at: '2026-11-21T02:00:00.000Z', assignee_ids: [bo.id] };
    assert.equal((await bo('POST', '/api/shifts', shift)).status, 403);
    assert.equal((await boss('POST', '/api/shifts', shift)).status, 200);
    assert.equal((await bo('POST', '/api/shifts/1/respond', { status: 'accepted' })).status, 200);
    const mine = (await bo('GET', '/api/shifts?mine=1')).body.shifts;
    assert.equal(mine[0].assignees[0].status, 'accepted');
    const clash = await boss('POST', '/api/shifts/check-conflicts', { ...shift, assignee_ids: [bo.id, cy.id] });
    assert.match(JSON.stringify(clash.body), /Bo Worker/);
    assert.doesNotMatch(JSON.stringify(clash.body), /Cy Other/);
  });

  await t.test('guest tips: off until turned on, first names only, and links that expire', async () => {
    await bo('PUT', '/api/tips/profile', { venmo: 'https://venmo.com/u/bo-worker' });
    assert.equal((await bo('GET', '/api/tips')).body.link, null);
    assert.equal((await bo('PUT', '/api/settings', { tips_enabled: '1' })).status, 403);
    await boss('PUT', '/api/settings', { tips_enabled: '1' });
    assert.equal((await cy('PUT', '/api/tips/profile', { venmo: '"><script>' })).status, 400);
    await cy('PUT', '/api/tips/profile', { venmo: '@cy-other' });

    const guest = client();
    const own = new URL((await bo('GET', '/api/tips')).body.link.url).pathname;
    const page = await guest('GET', own);
    assert.equal(page.status, 200);
    assert.match(page.body, /venmo\.com\/bo-worker\?txn=pay/);
    assert.doesNotMatch(page.body, /Worker</);

    assert.equal((await cy('GET', '/api/shifts/1/tip-link')).body.link, null); // not on that job
    const job = new URL((await bo('GET', '/api/shifts/1/tip-link')).body.link.url).pathname;
    const crew = await guest('GET', job);
    assert.match(crew.body, /bo-worker/);
    assert.doesNotMatch(crew.body, /cy-other/);
    setNow('2026-11-25T20:00:00Z');
    assert.equal((await guest('GET', job)).status, 404);
    assert.equal((await guest('GET', own)).status, 200);
    assert.equal((await guest('GET', '/t/nope')).status, 404);
    await boss('PUT', '/api/settings', { tips_enabled: '0' });
    assert.equal((await guest('GET', own)).status, 404);
  });

  await t.test('people can only delete their own logged tips', async () => {
    assert.equal((await bo('POST', '/api/tips/log', { date: '2026-11-20', cents: 2000 })).status, 200);
    const { id } = (await bo('GET', '/api/tips')).body.log[0];
    assert.equal((await cy('DELETE', `/api/tips/log/${id}`)).status, 404);
    assert.equal((await bo('DELETE', `/api/tips/log/${id}`)).status, 200);
  });

  await t.test('unknown API paths are JSON 404s', async () => {
    const res = await fetch(`${base}/api/nope`);
    assert.equal(res.status, 404);
    assert.ok((await res.json()).error);
  });

  await t.test('removing a person leaves no broken references', async () => {
    assert.equal((await boss('DELETE', `/api/users/${bo.id}`)).status, 200);
    assert.equal((await db.all('SELECT * FROM shift_assignees WHERE user_id = ?', bo.id)).length, 0);
    assert.equal((await bo('GET', '/api/me')).status, 401);
  });
});
