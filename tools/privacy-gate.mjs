#!/usr/bin/env node
/**
 * privacy-gate.mjs — refuses any note that contains a term from a deny list.
 *
 * Usage:
 *   node tools/privacy-gate.mjs [--deny-list <file>] [<note file or directory>...]
 *
 * Defaults: deny list tools/deny-list.txt (gitignored, because the real list is itself
 * private), notes directory notes/.
 *
 * Deny list format: one term per line; blank lines and lines starting with "#" are ignored.
 * Matching is by substring after normalisation: case-insensitive, accent-insensitive, and
 * any run of whitespace (line breaks included) counts as one space. The whole file is
 * scanned, front matter included.
 *
 * Output names the file, the line where the match starts, and the deny-list line of the
 * term. It never prints the term or the text around it.
 *
 * Exit codes: 0 = clean; 1 = at least one match; 2 = no usable deny list or unreadable input.
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const TOOLS_DIR = path.dirname(fileURLToPath(import.meta.url));
export const DEFAULT_DENY_LIST = path.join(TOOLS_DIR, 'deny-list.txt');
export const DEFAULT_NOTES_DIR = path.join(TOOLS_DIR, '..', 'notes');

export class GateInputError extends Error {}

function fold(text) {
  return text.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase();
}

/** Folds text and collapses whitespace; lines[i] is the 1-based source line of folded char i. */
function foldWithLines(text) {
  let folded = '';
  const lines = [];
  let line = 1;
  let pendingSpace = false;
  for (const ch of text) {
    if (/\s/u.test(ch)) {
      pendingSpace = folded.length > 0;
      if (ch === '\n') line++;
      continue;
    }
    if (pendingSpace) { folded += ' '; lines.push(line); pendingSpace = false; }
    for (const out of fold(ch)) { folded += out; lines.push(line); }
  }
  return { folded, lines };
}

/** Returns [{ line, folded }] where line is the term's line in the deny-list file. */
export function loadDenyList(file) {
  let text;
  try { text = fs.readFileSync(file, 'utf8'); }
  catch (err) { throw new GateInputError(`cannot read deny list ${file} (${err.code || err.message})`); }
  const terms = text.split(/\r?\n/)
    .map((raw, i) => ({ line: i + 1, raw: raw.trim() }))
    .filter((t) => t.raw && !t.raw.startsWith('#'))
    .map((t) => ({ line: t.line, folded: foldWithLines(t.raw).folded }))
    .filter((t) => t.folded);
  if (!terms.length) throw new GateInputError(`deny list ${file} has no terms; refusing to pass anything`);
  return terms;
}

export function listNoteFiles(target) {
  let stat;
  try { stat = fs.statSync(target); }
  catch (err) { throw new GateInputError(`cannot read ${target} (${err.code || err.message})`); }
  if (!stat.isDirectory()) return [target];
  return fs.readdirSync(target).filter((f) => f.endsWith('.md')).sort().map((f) => path.join(target, f));
}

/** Returns findings: [{ file, line, termLine }]. Never includes the term or surrounding text. */
export function scanFiles(files, terms) {
  const findings = [];
  for (const file of files) {
    const { folded, lines } = foldWithLines(fs.readFileSync(file, 'utf8'));
    for (const term of terms) {
      for (let at = folded.indexOf(term.folded); at !== -1; at = folded.indexOf(term.folded, at + 1)) {
        findings.push({ file, line: lines[at], termLine: term.line });
      }
    }
  }
  return findings.sort((a, b) => a.file.localeCompare(b.file) || a.line - b.line || a.termLine - b.termLine);
}

export function formatFinding(f) {
  return `${f.file}:${f.line}: contains the deny-listed term on deny-list line ${f.termLine}`;
}

function main(argv) {
  let denyList = DEFAULT_DENY_LIST;
  const targets = [];
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--deny-list') denyList = argv[++i];
    else targets.push(argv[i]);
  }
  try {
    if (!denyList) throw new GateInputError('--deny-list needs a file');
    const terms = loadDenyList(denyList);
    const files = (targets.length ? targets : [DEFAULT_NOTES_DIR]).flatMap(listNoteFiles);
    const findings = scanFiles(files, terms);
    for (const f of findings) console.error(formatFinding(f));
    console.error(findings.length
      ? `privacy-gate: FAIL (${findings.length} match${findings.length === 1 ? '' : 'es'} in ${files.length} file(s))`
      : `privacy-gate: PASS (${files.length} file(s), ${terms.length} term(s))`);
    return findings.length ? 1 : 0;
  } catch (err) {
    if (!(err instanceof GateInputError)) throw err;
    console.error(`privacy-gate: ${err.message}`);
    return 2;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(fs.realpathSync(process.argv[1])).href) {
  process.exit(main(process.argv.slice(2)));
}
