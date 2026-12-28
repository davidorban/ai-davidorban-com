import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { GATE, tmpSite, note, run } from './helpers.mjs';

const gate = (site) => run(GATE, ['--deny-list', site.deny, site.notes]);

test('privacy gate rejects a note containing a deny-listed term', (t) => {
  const site = tmpSite(t, {
    'clean.md': note({ title: 'Clean synthetic note', date: '2030-01-01', body: 'Nothing private.' }),
    'leaky.md': note({
      title: 'Leaky synthetic note',
      date: '2030-01-02',
      body: 'First body line.\nNEIGHBOURBEFORE Synthetic Forbidden Term NEIGHBOURAFTER\nLast line.',
    }),
  });
  const res = gate(site);
  assert.equal(res.code, 1, res.out);
  // Front matter is 4 lines, then a blank line: the term sits on line 7 of the file.
  assert.match(res.out, /leaky\.md:7\b/);
  assert.doesNotMatch(res.out, /clean\.md/);
  assert.doesNotMatch(res.out, /NEIGHBOUR/, 'the matching line is never printed');
  assert.doesNotMatch(res.out, /forbidden/i, 'the term itself is never printed');

  const clean = tmpSite(t, { 'clean.md': note({ title: 'Clean synthetic note', date: '2030-01-01', body: 'Nothing private.' }) });
  assert.equal(gate(clean).code, 0);
});

test('privacy gate is case- and accent-insensitive', (t) => {
  const cases = [
    ['Zoë Exämple', 'we met ZOE EXAMPLE today'],
    ['zoe example', 'we met Zoë Exämple today'],
    ['Synthetic Forbidden Term', 'the SYNTHETIC   forbidden\nterm wraps over a line break'],
  ];
  for (const [term, body] of cases) {
    const site = tmpSite(t, { 'n.md': note({ title: 'Synthetic note', date: '2030-01-01', body }) }, [term]);
    const res = gate(site);
    assert.equal(res.code, 1, `${term} vs ${JSON.stringify(body)}: ${res.out}`);
    assert.match(res.out, new RegExp(`${path.basename('n.md')}:6\\b`));
  }
});

test('privacy gate fails closed without a usable deny list', (t) => {
  const site = tmpSite(t, { 'n.md': note({ title: 'Synthetic note', date: '2030-01-01', body: 'Body.' }) }, []);
  assert.equal(gate(site).code, 2, 'an empty deny list is an error, not a pass');
  assert.equal(run(GATE, ['--deny-list', path.join(site.dir, 'missing.txt'), site.notes]).code, 2);
});
