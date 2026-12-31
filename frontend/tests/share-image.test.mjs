import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');

test('the front page carries the share picture, a title and a description once', () => {
  assert.ok(html.includes('content="https://charts.infodot.co.za/images/share-charts.png"'));
  assert.ok(html.includes('<meta name="twitter:card" content="summary_large_image" />'));
  for (const tag of ['property="og:image"', 'property="og:title"', 'property="og:description"', 'property="og:url"']) {
    assert.equal(html.split(tag).length - 1, 1, tag);
  }
});

test('the picture is a PNG of 1200 by 630, light enough for a chat', () => {
  const png = readFileSync(new URL('../public/images/share-charts.png', import.meta.url));
  assert.equal(png.toString('latin1', 1, 4), 'PNG');
  assert.deepEqual([png.readUInt32BE(16), png.readUInt32BE(20)], [1200, 630]);
  assert.ok(png.length < 300 * 1024);
});
