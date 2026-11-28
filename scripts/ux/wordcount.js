// Text-diet inventory (UX audit). Needs Playwright + Chrome:
//   set NODE_PATH to the repo node_modules, then:
//   node scripts/ux/wordcount.js http://127.0.0.1:8768 <out.json> [width] [shotsDir tag]
// For each screen: total visible words in <main> (header/footer counted
// separately) and every visible text block of 8+ words of its own text
// (paragraphs, captions, helper lines, empty states), with its word count.
const { chromium } = require('playwright');
const fs = require('fs');
const [,, base, out, widthArg, shotsDir, tag] = process.argv;
const W = +(widthArg || 375);
const PAGES = [
  ['home', '/'],
  ['today', '/sd/today'],
  ['boats', '/sd/boats'],
  ['boat', '/sd/boat/Producer'],
  ['landing', '/sd/landing/' + encodeURIComponent('Seaforth Sportfishing')],
  ['charts', '/sd/charts'],
  ['tripplanner', '/sd/tripplanner'],
  ['pick', '/sd/pick'],
  ['surf-report', '/sd/surf'],
  ['surf-forecast', '/sd/surf/forecast'],
  ['surf-map', '/sd/surf/map'],
  ['surf-cams', '/sd/surf/cams'],
  ['surf-break', '/sd/surf/break/' + encodeURIComponent('blacks')],
  ['paddle', '/sd/surf/paddle'],
  ['races', '/sd/surf/races'],
];
const only = process.env.PAGES ? process.env.PAGES.split(',') : null;
(async () => {
  const b = await chromium.launch({ channel: 'chrome' });
  const res = {};
  for (const [name, path] of PAGES) {
    if (only && !only.includes(name)) continue;
    const mob = W < 768;
    const ctx = await b.newContext({ viewport: { width: W, height: mob ? 812 : 900 }, isMobile: mob, hasTouch: mob, serviceWorkers: 'block' });
    const p = await ctx.newPage();
    const errs = []; p.on('pageerror', e => errs.push(e.message.slice(0, 120)));
    try { await p.goto(base + path, { waitUntil: 'load', timeout: 45000 }); } catch (e) { errs.push('goto ' + e.message.slice(0, 60)); }
    await p.waitForTimeout(4500);
    const r = await p.evaluate(() => {
      const words = t => (t.trim().match(/[A-Za-z0-9][\w'’.%°$-]*/g) || []).length;
      const vis = e => { const s = getComputedStyle(e); const b = e.getBoundingClientRect(); return s.visibility !== 'hidden' && s.display !== 'none' && b.width > 0 && b.height > 0; };
      const footer = document.querySelector('footer');
      const header = document.querySelector('header, .app-header, .th-header, nav.top, .site-header');
      const all = document.body.innerText || '';
      const fw = footer ? words(footer.innerText) : 0;
      const hw = header ? words(header.innerText) : 0;
      const blocks = [];
      document.querySelectorAll('body *').forEach(e => {
        if (/^(SCRIPT|STYLE|NOSCRIPT|SVG|PATH|OPTION|SELECT)$/.test(e.tagName)) return;
        if (!vis(e)) return;
        // own text: text nodes plus inline children (b, i, strong, a, span without block display)
        let t = '';
        for (const n of e.childNodes) {
          if (n.nodeType === 3) t += n.textContent;
          else if (n.nodeType === 1 && /^(B|I|EM|STRONG|A|SPAN|SMALL|ABBR|CODE|SUP|SUB|BR|TIME|MARK|U)$/.test(n.tagName) && getComputedStyle(n).display.startsWith('inline')) t += n.textContent;
        }
        const wc = words(t);
        if (wc < 8) return;
        // skip if an ancestor already counted the same text
        const cls = (e.className && typeof e.className === 'string') ? '.' + e.className.trim().split(/\s+/).slice(0, 2).join('.') : '';
        const where = footer && footer.contains(e) ? 'footer' : header && header.contains(e) ? 'header' : 'main';
        blocks.push({ where, sel: e.tagName.toLowerCase() + cls, wc, text: t.trim().replace(/\s+/g, ' ').slice(0, 140) });
      });
      return { total: words(all), footer: fw, header: hw, main: words(all) - fw - hw, blocks, h: document.documentElement.scrollHeight };
    });
    r.errs = errs;
    res[name] = r;
    console.log(`${name.padEnd(14)} main ${String(r.main).padStart(5)}  header ${r.header}  footer ${r.footer}  blocks ${r.blocks.length}  h ${r.h}${errs.length ? '  ERR ' + errs[0] : ''}`);
    if (shotsDir) await p.screenshot({ path: `${shotsDir}/diet-${tag}-${name}-${W}.png`, fullPage: true });
    await ctx.close();
  }
  fs.writeFileSync(out, JSON.stringify(res, null, 1));
  await b.close();
})();
