// Invites, and keeping each person's alerts apart.
import { HOUR, PASSCODE, SMALL_PHONE, finish, ok, openPhone, serveApp, startServer, subscriptionFor, until, wait } from './setup.mjs';

const app = await serveApp(), server = await startServer({ origin: app.origin }), { call, sent, last } = server;
const get = (path, code) => call(path, undefined, code);

// ---- the server alone ----
const sync = (name, id, code) => call('/sync', { subscription: subscriptionFor(name), timer: { id, name: `${name}’s timer`, start: Date.now() - 4 * HOUR + 1500, limitMinutes: 240 }, review: null }, code);
const people = async () => (await get('/people')).data.people;
const ownerKey = (await get('/key')).data;
ok('the passcode is the owner', ownerKey.owner === true);
const ana = (await call('/people', { name: 'Ana' })).data, ben = (await call('/people', { name: 'Ben' })).data;
const anaKey = (await get('/key', ana.code)).data;
ok('a guest isn’t the owner, and has their own key', anaKey.owner === false && anaKey.key !== ownerKey.key);
const attempts = await Promise.all([get('/people', ana.code), call('/people', { name: 'x' }, ana.code), call('/people/renew', { id: ben.id }, ana.code), call('/people/remove', { id: ben.id }, ana.code)]);
ok('guests can’t list, invite, renew or remove anyone', attempts.every(r => r.status === 404) && (await people()).length === 2);
ok('made-up and mixed codes are refused', (await get('/key', `${'A'.repeat(12)}.${'B'.repeat(32)}`)).status === 401 && (await get('/key', `${ana.id}.${ben.code.split('.')[1]}`)).status === 401);
await sync('me', 'm'); await sync('ana', 'a', ana.code); await sync('ben', 'b', ben.code); await wait(2600);
ok('each phone gets only its own alert', sent.length === 3 && sent.every(s => s.accepted) && ['me', 'ana', 'ben'].every(n => sent.filter(s => s.to === n).map(s => s.message.title).join() === `${n}’s timer has been running for 4 hours`));
ok('the owner’s list has only names and status', (await people()).every(p => Object.keys(p).sort().join() === 'id,name,on' && p.on === true));
await call('/off', {}, ben.code);
ok('status follows', (await people()).find(p => p.name === 'Ben').on === false);
const renewed = (await call('/people/renew', { id: ana.id })).data;
ok('a new link replaces the old one', (await get('/key', ana.code)).status === 401 && (await get('/key', renewed.code)).status === 200);
await sync('ana', 'a2', renewed.code); await call('/people/remove', { id: ana.id });
const count = sent.length;
await wait(2400);
ok('removing someone stops their alerts and access', sent.length === count && (await get('/key', renewed.code)).status === 401);
await call('/people/remove', { id: ben.id });
ok('the owner is unaffected', (await call('/test', {})).data.status === 201 && last().to === 'me');

// ---- the owner's phone, connected before sharing existed ----
const permissions = ['notifications', 'clipboard-read', 'clipboard-write'], phone = (name, options) => openPhone({ subscription: subscriptionFor(name), permissions, ...options });
const owner = await phone('owner');
await owner.page.goto(app.url);
await owner.page.evaluate(([url, passcode, key]) => {
  localStorage.setItem('test.sub', 1);
  localStorage.setItem('hours.alerts', JSON.stringify({ url, passcode, key, on: true, review: { on: true, day: 0, time: '19:00' } }));
}, [server.url, PASSCODE, ownerKey.key]);
await owner.page.reload();
await owner.tab('setup');
ok('an already connected owner gets Sharing', await until(() => owner.page.locator('[data-act=invite]').count()) && await owner.page.evaluate(() => alerts.on));
await owner.page.click('[data-act=invite]');
await owner.page.fill('[name=name]', 'Mia <b>'); await owner.page.click('dialog .main');
const link = await owner.page.inputValue('[name=link]');
await owner.shot('invite');
await owner.page.click('[data-act=invite-copy]');
ok('the link copies', await until(async () => await owner.page.evaluate(() => navigator.clipboard.readText()) === link));
await owner.page.click('text=Done');
const listed = status => until(async () => (await owner.text('#view')).replace(/\s+/g, ' ').includes(`Mia <b> ${status}`));
ok('listed as not set up', await listed('Not set up yet'));

// ---- the guest ----
const safari = await phone('safari', { userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.5 Mobile/15E148 Safari/604.1' });
await safari.page.goto(link);
ok('Safari on iPhone explains the steps', await safari.page.locator('dialog[open] .steps li').count() === 4 && await safari.page.inputValue('[name=link]') === link);
await safari.shot('invited');
const mia = await phone('mia');
await mia.page.goto(app.url);
await mia.tab('setup');
await mia.page.click('[data-act=alerts-connect]');
await mia.page.fill('[name=link]', link.slice(0, -5)); await mia.page.click('dialog .main');
ok('a cut-off link is explained', (await mia.text('dialog .msg')).includes('complete invite'));
await mia.page.fill('[name=link]', `Here’s your invite to Hours, open it in Safari: ${link}`); await mia.page.click('dialog .main');
await mia.page.click('[data-act=alerts-on]');
ok('connects from a pasted message', await until(() => mia.page.evaluate(() => alerts.on && !alertsProblem)));
ok('guests don’t see Sharing', !await mia.page.locator('[data-act=invite]').count());
await mia.page.click('text=Send test alert');
ok('their test alert goes to them', await until(() => last().to === 'mia' && last().message.type === 'test'));

await owner.tab('now'); await owner.tab('setup');
ok('the owner sees their alerts are on', await listed('Alerts on'));
await owner.page.click('[data-act=person]'); await owner.page.click('[data-act=person-remove]');
ok('removed in the app', await until(async () => !(await owner.text('#view')).includes('Mia')));
await mia.page.reload(); await mia.tab('setup');
ok('the guest is told their invite ended', await until(async () => (await mia.text('#view')).includes('no longer works')));
const other = await phone('android');
await other.page.goto(link);
ok('other phones connect straight from the link', await other.page.evaluate(() => sheet.open && !location.hash) && await other.page.inputValue('[name=link]') === link);
await owner.page.setViewportSize(SMALL_PHONE);
ok('fits a small phone', await owner.fits());
finish();
