// Legal page checks (run: npm test). No browser, no dependencies.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (f) => fs.readFileSync(path.join(root, f), 'utf8');

test('the privacy policy and the terms exist and are part of the build', () => {
  const config = read('vite.config.js');
  for (const page of ['privacy', 'terms']) {
    assert.ok(fs.existsSync(path.join(root, `${page}.html`)), page);
    assert.match(config, new RegExp(`'${page}\\.html'`), `${page} is a build input`);
  }
});

test('the privacy policy says what happens to a chart screenshot and how to reach us', () => {
  const html = read('privacy.html');
  assert.match(html, /read once to find the symbol, then deleted/);
  assert.match(html, /privacy@infodot\.co\.za/);
  assert.match(html, /href="\/terms\.html"/);
});

test('the terms say the output is not financial advice', () => {
  const html = read('terms.html');
  assert.match(html, /It is not financial advice/);
  assert.match(html, /href="\/privacy\.html"/);
});

test('the chart page, the home page and the sign-in page link to both', () => {
  for (const page of ['index.html', 'home.html', 'login.html']) {
    const html = read(page);
    assert.match(html, /href="\/privacy\.html"/, page);
    assert.match(html, /href="\/terms\.html"/, page);
  }
});

test('the legal pages name the registered company, and the terms open with the disclaimer', () => {
  for (const page of ['privacy.html', 'terms.html']) {
    assert.match(read(page), /BluePin Media, trading as BluPin Inc/, page);
    assert.doesNotMatch(read(page), /BluePin Inc/, page);
  }
  assert.match(read('terms.html'), /Please read this first[\s\S]*not financial, investment, tax, legal[\s\S]*has not been tested in real businesses[\s\S]*1\. What Dot\.Charts is/);
});
