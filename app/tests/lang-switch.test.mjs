// Krok Org L3 + L4: prepínač jazyka so 4 a viac jazykmi ide na vlastný riadok na každej šírke (vzhľad sa overuje v prehliadači).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { root } from './helpers.mjs';

for (const file of ['src/app.template.html', 'dist/steganosaurus-web.html']) {
  test(`L4: ${file} – prepínač na vlastnom riadku iba so štvrtým tlačidlom jazyka, na každej šírke`, () => {
    const style = readFileSync(join(root, file), 'utf8').match(/<style>([\s\S]*?)<\/style>/)[1];
    const rules = style.split('\n').map((l) => l.trim()).filter((l) => l.includes('nth-child('));
    assert.equal(rules.length, 4);
    for (const r of rules) {
      assert.match(r, /:has\((\.lang )?button:nth-child\(4\)\)/, r);
      assert.ok(!/(left|right)\s*:/.test(r), `iba logické vlastnosti (RTL): ${r}`);
    }
    // mimo @media: odstránením všetkých @media blokov pravidlá ostanú
    const outside = style.replace(/@media[^{]*\{(?:[^{}]*\{[^{}]*\})*[^{}]*\}/g, '');
    assert.equal(outside.split('\n').filter((l) => l.includes('nth-child(')).length, 4, 'pravidlá nesmú byť v @media');
    assert.ok(outside.includes('flex: 1 1 100%') && outside.includes('white-space: nowrap'));
  });
}
