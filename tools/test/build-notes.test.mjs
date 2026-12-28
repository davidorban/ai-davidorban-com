import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ROOT, BUILD, tmpSite, note, run, build } from './helpers.mjs';

const THREE = {
  'b-middle.md': note({ title: 'Middle synthetic note', date: '2030-02-10', number: '02', body: 'The **middle** one, with <angle> & ampersand.' }),
  'a-oldest.md': note({ title: 'Oldest synthetic note', date: '2030-01-05', number: '01', body: 'The **oldest** one.' }),
  'c-newest.md': note({ title: 'Newest synthetic note', date: '2030-03-20', number: '03', body: 'The **newest** one.' }),
};

// Minimal well-formedness check: one root, every tag closed in order, no stray "<" or "&".
function assertWellFormed(xml) {
  assert.match(xml, /^<\?xml version="1\.0" encoding="UTF-8"\?>\n/);
  const body = xml.replace(/^<\?xml[^>]*\?>/, '');
  const stack = [];
  let roots = 0;
  let last = 0;
  const text = [];
  for (const m of body.matchAll(/<(\/?)([A-Za-z][\w:.-]*)((?:\s+[\w:.-]+="[^"<]*")*)\s*(\/?)>/g)) {
    text.push(body.slice(last, m.index));
    last = m.index + m[0].length;
    const [, closing, name, , selfClosing] = m;
    if (closing) assert.equal(stack.pop(), name, `mismatched </${name}>`);
    else {
      if (!stack.length) roots++;
      if (!selfClosing) stack.push(name);
    }
  }
  text.push(body.slice(last));
  assert.deepEqual(stack, [], 'unclosed tags');
  assert.equal(roots, 1, 'exactly one root element');
  for (const chunk of text) {
    assert.doesNotMatch(chunk, /</, `stray "<" in: ${chunk.slice(0, 60)}`);
    assert.doesNotMatch(chunk, /&(?!(amp|lt|gt|quot|apos|#\d+|#x[0-9a-fA-F]+);)/, `bare "&" in: ${chunk.slice(0, 60)}`);
  }
}

test('renders one entry per note file in date order', (t) => {
  const site = tmpSite(t, THREE);
  const res = build(site);
  assert.equal(res.code, 0, res.out);
  const html = fs.readFileSync(path.join(site.out, 'field-notes.html'), 'utf8');
  assert.equal(html.match(/<div class="note">/g).length, 3);
  const order = ['newest', 'middle', 'oldest'].map((w) => html.indexOf(`<strong>${w}</strong>`));
  assert.ok(order.every((i) => i >= 0), html);
  assert.deepEqual([...order].sort((a, b) => a - b), order, 'newest first');
  assert.ok(html.includes('&lt;angle&gt; &amp; ampersand'), 'body text is HTML-escaped');
});

test('existing five notes round-trip', (t) => {
  const out = fs.mkdtempSync(path.join(os.tmpdir(), 'field-notes-out-'));
  t.after(() => fs.rmSync(out, { recursive: true, force: true }));
  const deny = path.join(out, 'deny.txt');
  fs.writeFileSync(deny, 'Synthetic Forbidden Term\n');
  const res = run(BUILD, ['--notes', path.join(ROOT, 'notes'), '--out', path.join(out, 'dist'), '--deny-list', deny]);
  assert.equal(res.code, 0, res.out);
  const html = fs.readFileSync(path.join(out, 'dist', 'field-notes.html'), 'utf8');

  // The source of truth for "current notes" is the live page, which this slice does not change.
  const page = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
  const section = page.slice(page.indexOf('<section id="field-notes">'), page.indexOf('</section>', page.indexOf('<section id="field-notes">')));
  const current = [...section.matchAll(/<div class="n">(\d+)<\/div>\s*(<p>[\s\S]*?<\/p>)/g)].map((m) => ({ number: m[1], p: m[2] }));
  assert.equal(current.length, 5);
  assert.equal(html.match(/<div class="note">/g).length, 5);
  for (const { number, p } of current) {
    assert.ok(html.includes(`<div class="n">${number}</div>`), `number ${number}`);
    assert.ok(html.includes(p), `note ${number} paragraph is byte-identical to index.html`);
    // Each note's title is its bolded phrase (sentence-cased), so it is in the rendered section.
    const file = fs.readdirSync(path.join(ROOT, 'notes')).find((f) => f.startsWith(`${number}-`));
    const title = /^title:\s*"(.*)"$/m.exec(fs.readFileSync(path.join(ROOT, 'notes', file), 'utf8'))[1];
    assert.ok(html.toLowerCase().includes(title.toLowerCase()), `title of note ${number}`);
  }
});

test('feed.xml is well-formed and has one item per note', (t) => {
  const site = tmpSite(t, THREE);
  assert.equal(build(site).code, 0);
  const xml = fs.readFileSync(path.join(site.out, 'feed.xml'), 'utf8');
  assertWellFormed(xml);
  assert.equal(xml.match(/<item>/g).length, 3);
  const titles = [...xml.matchAll(/<item>\s*<title>([^<]*)<\/title>/g)].map((m) => m[1]);
  assert.deepEqual(titles, ['Newest synthetic note', 'Middle synthetic note', 'Oldest synthetic note']);
  assert.match(xml, /<pubDate>Wed, 20 Mar 2030 00:00:00 GMT<\/pubDate>/);
  assert.ok(xml.includes('&lt;angle&gt; &amp; ampersand'));
  assert.equal(new Set([...xml.matchAll(/<guid[^>]*>([^<]*)<\/guid>/g)].map((m) => m[1])).size, 3);
});

test('build fails when the privacy gate fails', (t) => {
  const site = tmpSite(t, {
    ...THREE,
    'd-leaky.md': note({ title: 'Leaky synthetic note', date: '2030-04-01', body: 'It mentions the synthetic forbidden term in passing.' }),
  });
  const res = build(site);
  assert.equal(res.code, 1, res.out);
  assert.match(res.out, /d-leaky\.md/);
  assert.ok(!fs.existsSync(site.out) || fs.readdirSync(site.out).length === 0, 'nothing written to dist');
});

test('a note without date or title front matter fails the build with the file name', (t) => {
  for (const [name, broken] of [
    ['no-date.md', note({ title: 'Synthetic note without a date', body: 'Body.' })],
    ['no-title.md', note({ date: '2030-05-01', body: 'Body.' })],
    ['bad-date.md', note({ title: 'Synthetic note', date: 'next Tuesday', body: 'Body.' })],
  ]) {
    const site = tmpSite(t, { ...THREE, [name]: broken });
    const res = build(site);
    assert.equal(res.code, 1, res.out);
    assert.ok(res.out.includes(name), res.out);
    assert.ok(!fs.existsSync(site.out) || fs.readdirSync(site.out).length === 0, 'nothing written to dist');
  }
});
