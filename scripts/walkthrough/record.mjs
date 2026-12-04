// Records the Life OS walkthrough video (macOS only).
// System Google Chrome is driven by playwright-core; frames come from the Chrome DevTools screencast;
// narration is generated with macOS `say`. Output goes to .walkthrough/ (frames, audio, timeline.json),
// which encode.swift turns into an MP4. Run everything with `npm run walkthrough` (see render.sh).
// Needs: the dev server on APP_URL (default http://localhost:3300) and the demo account from scripts/seed-demo.mjs.
import { chromium } from 'playwright-core';
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '../..');
const DIR = process.env.WALKTHROUGH_DIR ?? path.join(ROOT, '.walkthrough');
const APP = process.env.APP_URL ?? 'http://localhost:3300';
const CREDS = JSON.parse(readFileSync(path.join(ROOT, '.demo-credentials.json'), 'utf8'));
const W = 1440, H = 900;
const ONLY_AUDIO = process.argv.includes('--audio-only');

rmSync(path.join(DIR, 'frames'), { recursive: true, force: true });
rmSync(path.join(DIR, 'audio'), { recursive: true, force: true });
mkdirSync(path.join(DIR, 'frames'), { recursive: true });
mkdirSync(path.join(DIR, 'audio'), { recursive: true });

// ── invoice PDF used in the scan step (Latin-1 so umlauts render in Helvetica) ──
function makeInvoicePdf(file) {
  const L = ['Bäckerei Sonnenschein GmbH', 'Lindenstraße 8, 10115 Berlin', '', 'Rechnung Nr. RE-2026-1187', 'Rechnungsdatum: ' + de(new Date()), 'Kunde: Corner Café',
    '', '60x Croissants, 40x Laugenbrezeln, 12x Stollen', '', 'Nettobetrag 210,00 EUR', 'MwSt 7% 14,70 EUR', 'Gesamtbetrag 224,70 EUR', '', 'Zahlbar bis ' + de(addDays(new Date(), 14)), 'IBAN DE89 3704 0044 0532 0130 00'];
  const esc = (s) => s.replace(/[()\\]/g, (c) => '\\' + c);
  const content = 'BT /F1 13 Tf 60 760 Td 19 TL\n' + L.map((l) => `(${esc(l)}) Tj T*`).join('\n') + '\nET';
  const objs = ['<< /Type /Catalog /Pages 2 0 R >>', '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>',
    `<< /Length ${Buffer.byteLength(content, 'latin1')} >>\nstream\n${content}\nendstream`, '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>'];
  let pdf = '%PDF-1.4\n'; const off = [];
  objs.forEach((o, i) => { off.push(Buffer.byteLength(pdf, 'latin1')); pdf += `${i + 1} 0 obj\n${o}\nendobj\n`; });
  const x = Buffer.byteLength(pdf, 'latin1');
  pdf += `xref\n0 6\n0000000000 65535 f \n${off.map((n) => String(n).padStart(10, '0') + ' 00000 n \n').join('')}trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n${x}\n%%EOF`;
  writeFileSync(file, Buffer.from(pdf, 'latin1'));
}
function addDays(d, n) { const x = new Date(d); x.setDate(x.getDate() + n); return x; }
function de(d) { return `${String(d.getDate()).padStart(2, '0')}.${String(d.getMonth() + 1).padStart(2, '0')}.${d.getFullYear()}`; }
const INVOICE = path.join(DIR, 'baeckerei-sonnenschein-rechnung.pdf');
makeInvoicePdf(INVOICE);

// ── narration ──
const SCRIPT = [
  ['intro', 'Welcome to Life OS, your command center for life and business. In the next few minutes, this walkthrough shows how to use every part of it.'],
  ['signin', 'Sign in with your e-mail and password, or request a one-time sign-in link.'],
  ['dashboard', "The dashboard is your daily overview: today's agenda, anything overdue, open tasks, this month's income and expenses, cash flow, budgets, and upcoming contract deadlines."],
  ['dashboard2', 'You can choose which widgets to show, and add anything with the quick buttons at the top.'],
  ['workspaces', 'Everything lives in workspaces. Switch to a single business, like this café, or see all of your life and businesses combined.'],
  ['inbox', "Not sure where something belongs? Use the Smart Inbox. Just type it the way you'd say it."],
  ['inbox2', 'The inbox suggests what it is, which workspace it belongs to, and the date and time, with a confidence score. Check it, and confirm with one click.'],
  ['tasks', 'Tasks have priorities, due dates, checklists, subtasks, and repeats. The list groups them by when they are due, and overdue items stand out.'],
  ['board', 'Switch to the board to drag tasks between To do, In progress, Waiting, and Done.'],
  ['calendar', 'The calendar brings everything together: appointments, task deadlines, bills, money you are owed, and contract cancellation deadlines. All in one place, without copying anything.'],
  ['calendar2', 'Use day, week, month, or year view, filter by type, and drag items to reschedule them.'],
  ['finance', 'Finance shows income, expenses, and cash flow month by month, with spending by category, budgets, and account balances.'],
  ['open', 'Payables and receivables show who you owe, and who owes you. Overdue items are flagged. Mark them as paid with one click.'],
  ['scan', 'To capture a bill, scan it. Take a photo, or choose a PDF. The text is read on your device.'],
  ['scan2', 'Life OS extracts the supplier, invoice number, dates, net amount, VAT, and total. You review everything before saving, and duplicates are blocked automatically.'],
  ['contracts', 'Contracts and subscriptions show what each one costs per month and per year, and most importantly, the last day you can cancel.'],
  ['contract2', 'Open a contract to see its cancellation deadline, plan the cancellation, and create a reminder task, so it never renews by accident.'],
  ['documents', 'The document vault keeps your original files private. Search inside the recognised text, organise with folders and tags, and link documents to payments and contracts.'],
  ['documents2', 'Analyse a document to find deadlines and payment obligations, and turn them into tasks or calendar entries.'],
  ['palette', 'Press Command K anywhere to search across everything, or jump straight to a page.'],
  ['quickadd', 'And the plus button adds a task, appointment, expense, or document from any screen.'],
  ['settings', 'Reminders arrive in the notification bell. In Settings, choose what to be reminded about, manage workspaces, categories, and accounts.'],
  ['privacy', 'Your data stays yours. Export everything, or delete your account at any time. The optional AI assistant only runs with your consent.'],
  ['outro', "Life OS works in light and dark mode, and on your phone. Capture everything, see everything, and never miss a deadline again."],
];
const narration = {};
for (const [id, text] of SCRIPT) {
  const f = path.join(DIR, 'audio', `${id}.aiff`);
  execFileSync('say', ['-v', process.env.VOICE ?? 'Samantha', '-r', process.env.VOICE_RATE ?? '178', '-o', f, text]);
  const dur = Number(execFileSync('afinfo', [f]).toString().match(/estimated duration: ([\d.]+)/)[1]);
  narration[id] = { text, file: f, dur };
}
console.log('narration total', Object.values(narration).reduce((s, n) => s + n.dur, 0).toFixed(1), 's');
if (ONLY_AUDIO) process.exit(0);

// ── overlay injected into every page ──
const OVERLAY = () => {
  const install = () => {
    if (document.getElementById('__wt')) return;
    const root = document.createElement('div');
    root.id = '__wt';
    root.innerHTML = `
      <style>
        #__wt{position:fixed;inset:0;pointer-events:none;z-index:2147483647;font-family:Inter,ui-sans-serif,system-ui,sans-serif}
        #__wt .cap{position:absolute;left:50%;bottom:34px;transform:translate(-50%,12px);max-width:980px;width:max-content;padding:14px 22px;border-radius:16px;
          background:rgba(24,27,25,.86);color:#fff;font-size:21px;line-height:1.4;text-align:center;box-shadow:0 10px 30px rgba(0,0,0,.25);opacity:0;transition:opacity .35s,transform .35s;backdrop-filter:blur(6px)}
        #__wt .cap.on{opacity:1;transform:translate(-50%,0)}
        #__wt .cap b{display:block;font-size:13px;letter-spacing:.08em;text-transform:uppercase;color:#b9d4c2;font-weight:600;margin-bottom:2px}
        #__wt .cur{position:absolute;left:0;top:0;width:26px;height:26px;transition:transform .55s cubic-bezier(.4,0,.2,1);transform:translate(720px,450px)}
        #__wt .cur svg{filter:drop-shadow(0 2px 3px rgba(0,0,0,.35))}
        #__wt .ring{position:absolute;width:40px;height:40px;margin:-20px 0 0 -20px;border-radius:50%;border:3px solid rgba(120,170,140,.9);opacity:0;transform:scale(.4)}
        #__wt .ring.go{animation:wtr .5s ease-out}
        @keyframes wtr{0%{opacity:1;transform:scale(.4)}100%{opacity:0;transform:scale(1.4)}}
        #__wt .card{position:absolute;inset:0;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:18px;color:#1f2a24;
          background:linear-gradient(135deg,#e7f0ea 0%,#ece8f6 55%,#e3eef7 100%);opacity:0;transition:opacity .6s}
        #__wt .card.on{opacity:1}
        #__wt .card .logo{width:86px;height:86px;border-radius:24px;background:linear-gradient(135deg,#7fa88f,#9b8fc4);display:grid;place-items:center;color:#fff;font-size:40px;font-weight:700;box-shadow:0 12px 30px rgba(80,110,95,.3)}
        #__wt .card h1{font-size:56px;font-weight:700;letter-spacing:-.02em;margin:0}
        #__wt .card p{font-size:24px;color:#4b5a52;margin:0}
        #__wt .card small{font-size:16px;color:#6b7a72;margin-top:8px}
      </style>
      <div class="card"><div class="logo">L</div><h1></h1><p></p><small></small></div>
      <div class="ring"></div>
      <div class="cur"><svg width="26" height="26" viewBox="0 0 24 24"><path d="M4 2l15 9-6.5 1.5L16 20l-3 1.5-3.5-7.5L4 18z" fill="#fff" stroke="#111" stroke-width="1.4" stroke-linejoin="round"/></svg></div>
      <div class="cap"><b></b><span></span></div>`;
    document.documentElement.appendChild(root);
    const st = JSON.parse(sessionStorage.getItem('__wt') || '{}');
    if (st.x != null) { const c = root.querySelector('.cur'); c.style.transition = 'none'; c.style.transform = `translate(${st.x}px,${st.y}px)`; requestAnimationFrame(() => (c.style.transition = '')); }
    if (st.text) window.__wtCaption(st.label, st.text);
  };
  window.__wtCaption = (label, text) => {
    const cap = document.querySelector('#__wt .cap'); if (!cap) return;
    sessionStorage.setItem('__wt', JSON.stringify({ ...JSON.parse(sessionStorage.getItem('__wt') || '{}'), label, text }));
    if (!text) { cap.classList.remove('on'); return; }
    cap.querySelector('b').textContent = label; cap.querySelector('span').textContent = text; cap.classList.add('on');
  };
  window.__wtCursor = (x, y) => {
    const c = document.querySelector('#__wt .cur'); if (!c) return;
    c.style.transform = `translate(${x - 4}px,${y - 2}px)`;
    sessionStorage.setItem('__wt', JSON.stringify({ ...JSON.parse(sessionStorage.getItem('__wt') || '{}'), x: x - 4, y: y - 2 }));
  };
  window.__wtRing = (x, y) => { const r = document.querySelector('#__wt .ring'); r.style.left = x + 'px'; r.style.top = y + 'px'; r.classList.remove('go'); void r.offsetWidth; r.classList.add('go'); };
  window.__wtCard = (title, sub, small) => {
    const c = document.querySelector('#__wt .card'); if (!c) return;
    if (!title) return c.classList.remove('on');
    c.querySelector('h1').textContent = title; c.querySelector('p').textContent = sub; c.querySelector('small').textContent = small || ''; c.classList.add('on');
  };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', install); else install();
};

const browser = await chromium.launch({ channel: 'chrome', headless: true, args: ['--hide-scrollbars'] });
const ctx = await browser.newContext({ viewport: { width: W, height: H }, deviceScaleFactor: 1, colorScheme: 'light', locale: 'en-GB', timezoneId: 'Europe/Berlin' });
await ctx.addInitScript(OVERLAY);
const page = await ctx.newPage();
page.setDefaultTimeout(20000);
const dbg = (m) => process.env.DEBUG && console.log(`   ${((Date.now() - (globalThis.T0s ?? Date.now())) / 1000).toFixed(1)} ${m}`);

// warm up every route so dev compilation doesn't show up in the video
await page.goto(`${APP}/login`);
await page.fill('#email', CREDS.email); await page.fill('#pw', CREDS.password);
await page.click('button[type=submit]'); await page.waitForURL(`${APP}/`);
for (const r of ['/', '/inbox', '/tasks', '/calendar', '/finance', '/contracts', '/documents', '/notifications', '/settings']) { await page.goto(APP + r); await page.waitForLoadState('networkidle').catch(() => {}); }
await page.evaluate(() => { localStorage.setItem('lifeos.workspace', 'all'); });
await ctx.clearCookies();
await page.goto(`${APP}/login`);
await page.evaluate(() => sessionStorage.clear());
await page.waitForTimeout(800);

// ── capture ──
const frames = []; const audio = [];
const cdp = await ctx.newCDPSession(page);
let n = 0; const T0 = Date.now(); globalThis.T0s = T0;
const now = () => (Date.now() - T0) / 1000;
cdp.on('Page.screencastFrame', async (f) => {
  const file = path.join(DIR, 'frames', `${String(n++).padStart(6, '0')}.jpg`);
  writeFileSync(file, Buffer.from(f.data, 'base64'));
  frames.push({ t: now(), file });
  cdp.send('Page.screencastFrameAck', { sessionId: f.sessionId }).catch(() => {});
});
await cdp.send('Page.startScreencast', { format: 'jpeg', quality: 88, maxWidth: W, maxHeight: H, everyNthFrame: 1 });

const sleep = (ms) => page.waitForTimeout(ms);
const caption = (label, text) => page.evaluate(([l, t]) => window.__wtCaption?.(l, t), [label, text]).catch(() => {});
async function cursorTo(x, y) { dbg(`cursor ${Math.round(x)},${Math.round(y)}`); await page.evaluate(([a, b]) => window.__wtCursor?.(a, b), [x, y]).catch(() => {}); await page.mouse.move(x, y, { steps: 8 }); await sleep(600); }
async function target(loc) { await loc.first().scrollIntoViewIfNeeded().catch(() => {}); const b = await loc.first().boundingBox(); if (!b) throw new Error('no box'); return [b.x + b.width / 2, b.y + b.height / 2]; }
async function click(loc, pause = 350) {
  const [x, y] = await target(loc);
  await cursorTo(x, y);
  await page.evaluate(([a, b]) => window.__wtRing?.(a, b), [x, y]).catch(() => {});
  await page.mouse.click(x, y);
  await sleep(pause);
}
async function type(loc, text) { await click(loc, 150); await loc.first().pressSequentially(text, { delay: 42 }); }
async function smoothScroll(dy, ms = 1800) { const steps = Math.round(ms / 40); for (let i = 0; i < steps; i++) { await page.mouse.wheel(0, dy / steps); await sleep(40); } }

/** one narrated chapter: caption + audio start now; actions run while it plays; waits for the narration to finish */
async function chapter(id, label, actions = async () => {}, tail = 700) {
  const nar = narration[id];
  const start = now();
  audio.push({ t: start + 0.15, file: nar.file });
  await caption(label, nar.text);
  page.setDefaultTimeout(9000);
  try { await actions(); } catch (e) { console.warn(`[${id}] action failed:`, e.message.split('\n')[0]); }
  const left = start + nar.dur + tail / 1000 - now();
  if (left > 0) await sleep(left * 1000);
  console.log(`${id.padEnd(11)} ${start.toFixed(1)}s → ${now().toFixed(1)}s`);
}
const nav = (name) => page.locator('nav[aria-label="Main"] a', { hasText: name });

// ── storyboard ──
await sleep(500);
await page.evaluate(() => window.__wtCard('Life OS', 'Your personal & business command center', 'How to use it — a quick walkthrough'));
await sleep(900);
await chapter('intro', '', async () => {}, 600);
await page.evaluate(() => window.__wtCard(null));
await sleep(700);

await chapter('signin', 'Sign in', async () => {
  await type(page.locator('#email'), CREDS.email);
  await type(page.locator('#pw'), CREDS.password);
  await click(page.getByRole('button', { name: 'Sign in' }).last(), 200);
  await page.waitForURL(`${APP}/`);
  await page.waitForLoadState('networkidle').catch(() => {});
}, 300);

await chapter('dashboard', 'Dashboard', async () => {
  await sleep(2500);
  await cursorTo(700, 520);
  await smoothScroll(900, 3500);
  await sleep(1500);
  await smoothScroll(900, 3000);
  await sleep(1000);
});
await chapter('dashboard2', 'Dashboard', async () => {
  await smoothScroll(-2400, 2200);
  await sleep(400);
  await click(page.getByRole('button', { name: 'Customise dashboard' }), 1800);
  await page.keyboard.press('Escape');
  await sleep(400);
  await cursorTo(...(await target(page.getByRole('main').getByRole('button', { name: 'Expense' }))));
});

await chapter('workspaces', 'Workspaces', async () => {
  const sw = page.getByRole('banner').getByRole('button', { name: /All workspaces/ });
  await click(sw, 900);
  await click(page.getByRole('menuitem', { name: /Corner Café/ }), 2600);
  await click(page.getByRole('banner').getByRole('button', { name: /Corner Café/ }), 900);
  await click(page.getByRole('menuitem', { name: /All workspaces/ }), 800);
});

await chapter('inbox', 'Smart Inbox', async () => {
  await click(nav('Smart Inbox'), 900);
  await type(page.locator('#inbox-text'), 'Call Müller GmbH about the catering order tomorrow at 10am');
  await sleep(300);
  await click(page.getByRole('button', { name: 'Process' }), 300);
  await page.getByRole('button', { name: /^Create/ }).first().waitFor();
}, 300);
await chapter('inbox2', 'Smart Inbox', async () => {
  await sleep(800);
  await cursorTo(...(await target(page.getByLabel('Save as').first())));
  await sleep(900);
  await cursorTo(...(await target(page.getByLabel('Time').first())));
  await sleep(900);
  await click(page.getByRole('button', { name: /^Create/ }).first(), 1200);
});

await chapter('tasks', 'Tasks & projects', async () => {
  await click(nav('Tasks'), 1200);
  await cursorTo(520, 420);
  await sleep(1500);
  await click(page.getByText('Renew passport', { exact: true }).filter({ visible: true }), 2200);
  await page.keyboard.press('Escape');
});
await chapter('board', 'Tasks & projects', async () => {
  await click(page.getByRole('tab', { name: 'Board' }), 1200);
  const card = page.getByText('Hire weekend staff for December', { exact: true }).filter({ visible: true });
  const [x, y] = await target(card);
  const dest = page.getByRole('region', { name: 'Waiting' });
  const [dx, dy] = await target(dest);
  await cursorTo(x, y);
  await page.mouse.down();
  for (let i = 1; i <= 30; i++) {
    const cx = x + ((dx - x) * i) / 30, cy = y + ((dy - 150 - y) * i) / 30;
    await page.mouse.move(cx, cy);
    await page.evaluate(([a, b]) => window.__wtCursor?.(a, b), [cx, cy]);
    await sleep(35);
  }
  await sleep(250);
  await page.mouse.up();
  await sleep(900);
});

await chapter('calendar', 'Calendar', async () => {
  await click(nav('Calendar'), 1500);
  await cursorTo(900, 480);
  await sleep(2500);
});
await chapter('calendar2', 'Calendar', async () => {
  await click(page.getByRole('main').getByText('Week', { exact: true }), 2200);
  await click(page.getByRole('main').getByText('Year', { exact: true }), 2000);
  await click(page.getByRole('main').getByText('Month', { exact: true }), 600);
});

await chapter('finance', 'Finance', async () => {
  await click(nav('Finance'), 1500);
  await cursorTo(800, 600);
  await smoothScroll(700, 2500);
  await sleep(1200);
  await smoothScroll(-700, 1500);
});
await chapter('open', 'Payables & receivables', async () => {
  await click(page.getByRole('tab', { name: 'Payables & receivables' }), 1200);
  const row = page.locator('li', { hasText: 'Kanzlei Weber' }).first();
  await click(row.getByRole('button', { name: 'Actions' }), 700);
  await click(page.getByRole('menuitem', { name: /Mark as received/ }), 1200);
});

await chapter('scan', 'Scan an invoice', async () => {
  await click(page.getByRole('button', { name: 'Scan invoice' }), 1200);
  const chooser = page.waitForEvent('filechooser');
  await click(page.getByRole('dialog').getByRole('button', { name: /Choose/ }).first(), 100);
  await (await chooser).setFiles(INVOICE);
  await page.getByText('Review extracted invoice').waitFor({ timeout: 30000 });
}, 200);
await chapter('scan2', 'Scan an invoice', async () => {
  await sleep(600);
  const dlg = page.getByRole('dialog');
  await dlg.getByLabel('Workspace').selectOption({ label: 'Corner Café' }).catch(() => {});
  await cursorTo(...(await target(dlg.getByLabel(/Total/))));
  await sleep(1200);
  await cursorTo(...(await target(dlg.getByLabel(/Invoice number/))));
  await sleep(1200);
  await click(dlg.getByRole('button', { name: /^Save/ }).last(), 1500);
});

await chapter('contracts', 'Contracts & subscriptions', async () => {
  await click(nav('Contracts'), 1500);
  await cursorTo(700, 330);
  await sleep(2500);
});
await chapter('contract2', 'Contracts & subscriptions', async () => {
  await click(page.getByRole('button', { name: /Telekom/ }).first(), 2400);
  await cursorTo(...(await target(page.getByRole('button', { name: /Cancellation task/ }))));
  await sleep(1500);
  await page.keyboard.press('Escape');
});

await chapter('documents', 'Document vault', async () => {
  await click(nav('Documents'), 1300);
  await type(page.getByLabel('Search documents'), 'croissants');
  await sleep(1600);
});
await chapter('documents2', 'Document vault', async () => {
  await click(page.getByRole('main').getByRole('listitem').first().getByRole('button').first(), 1500);
  await click(page.getByRole('tab', { name: 'Insights' }), 600);
  await click(page.getByRole('button', { name: 'Analyse', exact: true }), 3500);
  await page.keyboard.press('Escape');
});

await chapter('palette', 'Search everything', async () => {
  await sleep(300);
  await page.keyboard.press('Meta+k');
  await sleep(600);
  await page.keyboard.type('telekom', { delay: 80 });
  await sleep(1800);
  await page.keyboard.press('Escape');
});
await chapter('quickadd', 'Quick add', async () => {
  await click(page.getByRole('button', { name: 'Quick add' }), 2600);
  await click(page.getByRole('button', { name: 'Close quick add' }), 300);
});

await chapter('settings', 'Notifications & settings', async () => {
  await click(page.getByRole('banner').getByRole('button', { name: /Notifications/ }), 1800);
  await page.keyboard.press('Escape');
  await click(page.getByRole('link', { name: 'Settings' }), 1000);
  await click(page.getByRole('tab', { name: 'Notifications' }), 1600);
  await click(page.getByRole('tab', { name: 'Workspaces' }), 1200);
});
await chapter('privacy', 'Privacy & data', async () => {
  await click(page.getByRole('tab', { name: 'Privacy & data' }), 1200);
  await cursorTo(...(await target(page.getByRole('link', { name: /Export my data/ }))));
  await sleep(1200);
});

await chapter('outro', 'Light & dark', async () => {
  await click(nav('Dashboard'), 900);
  await click(page.getByRole('button', { name: 'Theme' }), 600);
  await click(page.getByRole('menuitem', { name: /Dark/ }), 2800);
}, 400);
await caption('', '');
await page.evaluate(() => window.__wtCard('Life OS', 'Capture everything. See everything. Miss nothing.', 'Personal & business — one place'));
await sleep(3500);

await cdp.send('Page.stopScreencast');
await browser.close();
const end = now();
writeFileSync(path.join(DIR, 'timeline.json'), JSON.stringify({ width: W, height: H, duration: end, frames, audio }, null, 1));
console.log(`done: ${frames.length} frames, ${end.toFixed(1)}s`);
