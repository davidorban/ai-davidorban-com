#!/usr/bin/env node
/**
 * build-notes.mjs — renders notes/*.md into the field-notes section and an RSS feed.
 *
 * Usage:
 *   node tools/build-notes.mjs [--notes <dir>] [--out <dir>] [--deny-list <file>]
 *
 * Writes <out>/field-notes.html and <out>/feed.xml (default out: dist/). It does not touch
 * index.html. Every note is validated and passed through the privacy gate BEFORE anything
 * is written: one bad note means no output at all.
 *
 * Note format: front matter with `title` and `date` (YYYY-MM-DD), both required, and an
 * optional `number` (the label on the card; defaults to the note's position, oldest = 01).
 * The body is one or more paragraphs; `**text**` is the only inline markup.
 *
 * Deny list: --deny-list, else tools/deny-list.txt, else tools/deny-list.example.txt with a
 * warning (the example list is synthetic and is not a real privacy check).
 *
 * Exit codes: 0 = built; 1 = a note failed validation or the privacy gate; nothing written.
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
  DEFAULT_DENY_LIST, DEFAULT_NOTES_DIR, GateInputError,
  formatFinding, listNoteFiles, loadDenyList, scanFiles,
} from './privacy-gate.mjs';

const TOOLS_DIR = path.dirname(fileURLToPath(import.meta.url));
const EXAMPLE_DENY_LIST = path.join(TOOLS_DIR, 'deny-list.example.txt');
const SITE_URL = 'https://ai.davidorban.com/';
const SECTION_URL = `${SITE_URL}#field-notes`;
const FEED_TITLE = 'David Orban · Working with AI · Field notes';
const FEED_DESCRIPTION = 'Field notes on working alongside a personal fleet of AI agents.';

class NoteError extends Error {}

const escapeText = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const inline = (s) => escapeText(s).replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>');
const plain = (s) => s.replace(/\*\*(.+?)\*\*/g, '$1');

export function parseNote(file) {
  const text = fs.readFileSync(file, 'utf8');
  const m = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/.exec(text);
  if (!m) throw new NoteError(`${file}: missing front matter`);
  const meta = {};
  for (const line of m[1].split(/\r?\n/)) {
    const kv = /^([A-Za-z_]\w*):\s*(.*)$/.exec(line);
    if (kv) meta[kv[1]] = kv[2].trim().replace(/^"(.*)"$/, '$1').replace(/^'(.*)'$/, '$1');
  }
  if (!meta.title) throw new NoteError(`${file}: front matter has no title`);
  if (!meta.date) throw new NoteError(`${file}: front matter has no date`);
  const date = new Date(`${meta.date}T00:00:00Z`);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(meta.date) || Number.isNaN(date.getTime()) || date.toISOString().slice(0, 10) !== meta.date) {
    throw new NoteError(`${file}: date must be a real YYYY-MM-DD date`);
  }
  const paragraphs = m[2].trim().split(/\r?\n\s*\r?\n/).map((p) => p.replace(/\s*\r?\n\s*/g, ' ').trim()).filter(Boolean);
  if (!paragraphs.length) throw new NoteError(`${file}: note has no body`);
  return { file, slug: path.basename(file, '.md'), title: meta.title, date: meta.date, pubDate: date.toUTCString(), number: meta.number || '', paragraphs };
}

/** Newest first; ties broken by number then file name, so the order is stable. */
export function orderNotes(notes) {
  const oldestFirst = [...notes].sort((a, b) =>
    a.date.localeCompare(b.date) || a.number.localeCompare(b.number) || a.slug.localeCompare(b.slug));
  return oldestFirst
    .map((n, i) => ({ ...n, number: n.number || String(i + 1).padStart(2, '0') }))
    .reverse();
}

export function renderSection(notes) {
  const cards = notes.map((n) => [
    '  <div class="note">',
    `    <div class="n">${escapeText(n.number)}</div>`,
    ...n.paragraphs.map((p) => `    <p>${inline(p)}</p>`),
    '  </div>',
  ].join('\n'));
  return ['<div class="notes">', ...cards, '</div>', ''].join('\n');
}

export function renderFeed(notes) {
  const items = notes.map((n) => [
    '    <item>',
    `      <title>${escapeText(n.title)}</title>`,
    `      <link>${SECTION_URL}</link>`,
    `      <guid isPermaLink="false">ai.davidorban.com:field-note:${escapeText(n.slug)}</guid>`,
    `      <pubDate>${n.pubDate}</pubDate>`,
    `      <description>${escapeText(n.paragraphs.map(plain).join('\n\n'))}</description>`,
    '    </item>',
  ].join('\n'));
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<rss version="2.0">',
    '  <channel>',
    `    <title>${escapeText(FEED_TITLE)}</title>`,
    `    <link>${SECTION_URL}</link>`,
    `    <description>${escapeText(FEED_DESCRIPTION)}</description>`,
    '    <language>en</language>',
    ...items,
    '  </channel>',
    '</rss>',
    '',
  ].join('\n');
}

function resolveDenyList(explicit) {
  if (explicit) return explicit;
  if (fs.existsSync(DEFAULT_DENY_LIST)) return DEFAULT_DENY_LIST;
  console.error('build-notes: WARNING tools/deny-list.txt not found; using the synthetic example list, which is not a real privacy check');
  return EXAMPLE_DENY_LIST;
}

function main(argv) {
  const opts = { notes: DEFAULT_NOTES_DIR, out: path.join(TOOLS_DIR, '..', 'dist'), denyList: '' };
  for (let i = 0; i < argv.length; i += 2) {
    const key = { '--notes': 'notes', '--out': 'out', '--deny-list': 'denyList' }[argv[i]];
    if (!key || !argv[i + 1]) {
      console.error('usage: node tools/build-notes.mjs [--notes <dir>] [--out <dir>] [--deny-list <file>]');
      return 1;
    }
    opts[key] = argv[i + 1];
  }

  let section;
  let feed;
  let count;
  try {
    const files = listNoteFiles(opts.notes);
    if (!files.length) throw new NoteError(`${opts.notes}: no notes found`);
    const findings = scanFiles(files, loadDenyList(resolveDenyList(opts.denyList)));
    if (findings.length) {
      for (const f of findings) console.error(formatFinding(f));
      console.error('build-notes: FAIL privacy gate refused the notes; nothing written');
      return 1;
    }
    const errors = [];
    const parsed = [];
    for (const file of files) {
      try { parsed.push(parseNote(file)); }
      catch (err) { if (err instanceof NoteError) errors.push(err.message); else throw err; }
    }
    if (errors.length) throw new NoteError(errors.join('\n'));
    const notes = orderNotes(parsed);
    section = renderSection(notes);
    feed = renderFeed(notes);
    count = notes.length;
  } catch (err) {
    if (!(err instanceof NoteError) && !(err instanceof GateInputError)) throw err;
    console.error(err.message);
    console.error('build-notes: FAIL nothing written');
    return 1;
  }

  fs.mkdirSync(opts.out, { recursive: true });
  fs.writeFileSync(path.join(opts.out, 'field-notes.html'), section);
  fs.writeFileSync(path.join(opts.out, 'feed.xml'), feed);
  console.log(`build-notes: wrote ${count} notes to ${path.join(opts.out, 'field-notes.html')} and ${path.join(opts.out, 'feed.xml')}`);
  return 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(fs.realpathSync(process.argv[1])).href) {
  process.exit(main(process.argv.slice(2)));
}
