// Shared test helpers. Every note and deny-list term written here is synthetic.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
export const BUILD = path.join(ROOT, 'tools', 'build-notes.mjs');
export const GATE = path.join(ROOT, 'tools', 'privacy-gate.mjs');

export function tmpSite(t, notes, denyTerms = ['Synthetic Forbidden Term']) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'field-notes-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.mkdirSync(path.join(dir, 'notes'));
  for (const [name, text] of Object.entries(notes)) fs.writeFileSync(path.join(dir, 'notes', name), text);
  fs.writeFileSync(path.join(dir, 'deny-list.txt'), '# synthetic deny list\n' + denyTerms.join('\n') + '\n');
  return {
    dir,
    notes: path.join(dir, 'notes'),
    out: path.join(dir, 'dist'),
    deny: path.join(dir, 'deny-list.txt'),
  };
}

export function note({ title, date, number, body }) {
  const head = ['---'];
  if (title !== undefined) head.push(`title: "${title}"`);
  if (date !== undefined) head.push(`date: ${date}`);
  if (number !== undefined) head.push(`number: "${number}"`);
  head.push('---', '', body, '');
  return head.join('\n');
}

export function run(script, args) {
  const res = spawnSync(process.execPath, [script, ...args], { encoding: 'utf8' });
  return { code: res.status, out: res.stdout + res.stderr };
}

export const build = (site) => run(BUILD, ['--notes', site.notes, '--out', site.out, '--deny-list', site.deny]);
