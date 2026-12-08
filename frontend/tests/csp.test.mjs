// Script policy checks (run: npm test). The pages are static files, so they cannot carry a per-request nonce: the
// policy is "scripts from this site's own files only", and these tests hold the pages and the source to it.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (f) => fs.readFileSync(path.join(root, f), 'utf8');
const walk = (dir) => fs.readdirSync(path.join(root, dir), { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(path.join(dir, e.name)) : [path.join(dir, e.name)]));
const pages = fs.readdirSync(root).filter((f) => f.endsWith('.html'));
const scripts = walk('src').filter((f) => f.endsWith('.js'));

test('the policy is enforced and allows scripts from this site only', () => {
  const block = read('security-headers.htaccess');
  assert.match(block, /Header always set Content-Security-Policy "/);
  assert.doesNotMatch(block, /Header always set Content-Security-Policy-Report-Only/);
  const scriptSrc = (block.match(/script-src ([^;]+);/) || [])[1];
  assert.equal(scriptSrc, "'self'");
  assert.match(block, /script-src-attr 'none'/);
});

test('no page has an inline script or an inline event handler', () => {
  for (const page of pages) {
    const html = read(page);
    for (const tag of html.match(/<script\b[^>]*>/g) || []) assert.match(tag, /\ssrc="/, `${page}: ${tag}`);
    assert.doesNotMatch(html, /\son[a-z]+\s*=\s*["']/i, `${page} has an inline handler`);
    assert.doesNotMatch(html, /href\s*=\s*["']javascript:/i, `${page} has a javascript: link`);
  }
});

test('no script builds an inline handler or evaluates text as code', () => {
  for (const file of scripts) {
    const src = read(file);
    assert.doesNotMatch(src, /\beval\s*\(|new Function\s*\(/, `${file} evaluates text as code`);
    assert.doesNotMatch(src, /<[a-z][^>]*\son(click|change|submit|input|load|error)\s*=/i, `${file} writes an inline handler into markup`);
  }
});
