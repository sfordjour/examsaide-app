// ExamsAide browser journey check (runs in GitHub Actions with Playwright).
// Signs up a brand-new throwaway student by email, answers "Who are you?", opens a package's
// buy page and presses Pay until the Paystack checkout appears. It never pays.
// Test accounts use zzselftest-web-...@example.com; the nightly Moodle self-test deletes them.
//
//   BASE_URL=https://teach.examsaide.com node tools/journey-check.js
const { chromium } = require('playwright');
const fs = require('fs');

const BASE = (process.env.BASE_URL || 'https://teach.examsaide.com').replace(/\/$/, '');
const P = BASE + '/local/examsaide/pages';
const SHOTS = 'journey-shots';
fs.mkdirSync(SHOTS, { recursive: true });

const results = [];
const log = (status, msg) => { results.push([status, msg]); console.log(`${status} ${msg}`); };
const rnd = () => Math.random().toString(36).slice(2, 8);

async function noError(page, where) {
  const html = await page.content();
  if (/class="[^"]*errorbox|<b>(Fatal error|Parse error|Warning)<\/b>|Error code: |Coding error detected/i.test(html)) {
    throw new Error(`${where} shows an error message`);
  }
}

async function shot(page, name) { await page.screenshot({ path: `${SHOTS}/${name}.png`, fullPage: true }).catch(() => {}); }

async function studentJourney(browser) {
  const ctx = await browser.newContext({ viewport: { width: 412, height: 915 }, userAgent: 'Mozilla/5.0 (Linux; Android 13) ExamsAide-JourneyCheck' });
  const page = await ctx.newPage();
  const stamp = Date.now();
  const email = `zzselftest-web-${stamp}@example.com`;
  const pw = `Zz${rnd()}!${Math.floor(Math.random() * 90 + 10)}Q${rnd()}`;   // fresh each run, meets the password rules
  try {
    // 1. Sign-up page and the email method.
    await page.goto(`${P}/join.php`, { waitUntil: 'domcontentloaded' });
    await noError(page, 'join.php');
    await page.getByText('Continue with email').click();
    await page.fill('#j-email', email);
    await page.fill('#j-pw', pw);
    await shot(page, '1-email');
    await Promise.all([page.waitForLoadState('domcontentloaded'), page.locator('form button[type=submit]').click()]);
    await noError(page, 'email sign-up');
    if (!(await page.getByText('Who are you?').count())) { await shot(page, '1-email-failed'); throw new Error('After email sign-up the "Who are you?" step did not appear'); }
    log('PASS', `Email sign-up created a new account (${email}).`);

    // 2. "Who are you?" → student → details.
    await page.getByText("I'm a student").click();
    await page.waitForSelector('#j-fn');
    await page.fill('#j-fn', 'ZZ SelfTest');
    await page.fill('#j-ln', 'Web');
    const cls = page.locator('#j-class');
    if (await cls.count()) {
      const vals = await cls.locator('option').evaluateAll(o => o.map(x => x.value).filter(Boolean));
      await cls.selectOption(vals.includes('jhs1') ? 'jhs1' : vals[0]);
    }
    await shot(page, '2-details');
    await Promise.all([page.waitForLoadState('domcontentloaded'), page.locator('form button[type=submit]').click()]);
    await noError(page, 'details step');
    if (!(await page.getByText("You're in").count())) { await shot(page, '2-details-failed'); throw new Error('After the details step the "You\'re in" page did not appear'); }
    log('PASS', '"Who are you?" (student, JHS 1) and details saved; course choices shown.');
    await shot(page, '3-start');

    // 3. Pick the first package offered and open its buy page.
    const hrefs = await page.locator('a[href*="packageid="]').evaluateAll(a => a.map(x => x.href));
    if (!hrefs.length) throw new Error('The "You\'re in" page offers no courses for JHS 1');
    const pkg = new URL(hrefs[0]).searchParams.get('packageid');
    await page.goto(`${P}/buy.php?packageid=${pkg}`, { waitUntil: 'domcontentloaded' });
    await noError(page, 'buy.php');
    const btn = page.locator('#ea-pay-btn');
    if (!(await btn.count())) { await shot(page, '4-buy-failed'); throw new Error(`Buy page for package ${pkg} has no Pay button (landed on ${page.url()})`); }
    const priceText = (await page.locator('body').innerText()).match(/(GH₵|₦|GHS|NGN)\s?[\d,.]+/);
    log('PASS', `Buy page opens for package ${pkg}${priceText ? ' at ' + priceText[0] : ''}.`);
    await shot(page, '4-buy');

    // 4. Press Pay: the Paystack checkout must appear (we stop there).
    await btn.click();
    const frame = await page.waitForSelector('iframe[src*="paystack"]', { timeout: 30000 }).catch(() => null);
    if (!frame) { await shot(page, '5-paystack-failed'); throw new Error('Pressing Pay did not open the Paystack checkout within 30 s'); }
    await page.waitForTimeout(6000);
    const f = await frame.contentFrame();
    const txt = f ? (await f.locator('body').innerText().catch(() => '')) : '';
    await shot(page, '5-paystack');
    if (/invalid key|merchant.*not|error/i.test(txt) && !/card|mobile money|pay/i.test(txt)) { throw new Error('Paystack opened but shows an error: ' + txt.slice(0, 150)); }
    log('PASS', 'Pressing Pay opens the Paystack checkout' + (/(mobile money|card)/i.test(txt) ? ' (card / mobile money options shown).' : '.'));
  } catch (e) {
    log('FAIL', 'Student journey: ' + e.message);
    await shot(page, 'x-student-error');
  } finally {
    await ctx.close();
  }
}

async function pagesLoad(browser) {
  const ctx = await browser.newContext();
  const page = await ctx.newPage();
  for (const [path, must] of [['/school_register.php', 'school'], ['/agent_register.php', 'agent'], ['/catalogue.php', 'ExamsAide']]) {
    try {
      const r = await page.goto(P + path, { waitUntil: 'domcontentloaded' });
      await noError(page, path);
      if (!r || r.status() !== 200) throw new Error(`HTTP ${r && r.status()}`);
      if (!new RegExp(must, 'i').test(await page.content())) throw new Error(`missing "${must}"`);
      if (!(await page.locator('form, a[href*="buy.php"], a[href*="trial_start.php"], .ea-len').count()) && path !== '/catalogue.php') throw new Error('no form on the page');
      log('PASS', `${path.slice(1)} opens with its form.`);
    } catch (e) { log('FAIL', `${path.slice(1)}: ${e.message}`); await shot(page, 'x' + path.replace(/\W/g, '-')); }
  }
  await ctx.close();
}

(async () => {
  console.log(`ExamsAide journey check on ${BASE}`);
  const browser = await chromium.launch();
  try {
    await pagesLoad(browser);
    await studentJourney(browser);
  } finally { await browser.close(); }
  const failed = results.filter(r => r[0] === 'FAIL').length;
  const summary = [`## Journey check on ${BASE}`, '', ...results.map(([s, m]) => `- **${s}** ${m}`)].join('\n');
  if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, summary + '\n');
  process.exit(failed ? 1 : 0);
})();
