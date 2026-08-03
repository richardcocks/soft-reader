const fs = require('fs');
const path = require('path');

const SRC = path.join(__dirname, '..', 'src');
const SRColor = eval(fs.readFileSync(path.join(SRC, 'lib', 'color.js'), 'utf8') + ';SRColor');

let failures = 0;
function check(name, cond, extra) {
  if (!cond) { failures++; console.log('FAIL', name, extra === undefined ? '' : extra); }
  else console.log('ok  ', name, extra === undefined ? '' : extra);
}

const W = SRColor.WHITE, B = SRColor.BLACK;

// --- parsing
check('rgb()', JSON.stringify(SRColor.parse('rgb(17, 34, 51)')) === JSON.stringify({r:17,g:34,b:51,a:1}));
check('rgba()', SRColor.parse('rgba(0, 0, 0, 0.5)').a === 0.5);
check('rgb() slash alpha', SRColor.parse('rgb(0 0 0 / 40%)').a === 0.4);
check('transparent', SRColor.parse('transparent').a === 0);
check('color(srgb)', Math.round(SRColor.parse('color(srgb 1 0.5 0)').g) === 128);
check('garbage -> null', SRColor.parse('none') === null);

// --- luminance / contrast
check('black vs white = 21', Math.abs(SRColor.contrast(B, W) - 21) < 1e-9);
check('same colour = 1', SRColor.contrast(W, W) === 1);
check('#767676 on white is AA', SRColor.contrast({r:118,g:118,b:118,a:1}, W).toFixed(2) === '4.54',
  SRColor.contrast({r:118,g:118,b:118,a:1}, W).toFixed(2));

// --- compositing
const half = SRColor.over({r:0,g:0,b:0,a:0.5}, W);
check('50% black over white = 127.5', half.r === 127.5 && half.a === 1);
const nested = SRColor.over({r:255,g:0,b:0,a:0}, W);
check('transparent over white = white', nested.r === 255);

// --- ensureContrast
check('passing colour returns null', SRColor.ensureContrast(B, W, 4.5) === null);

for (const [fg, bg, target, label] of [
  [{r:153,g:153,b:153,a:1}, W, 4.5, 'grey on white'],
  [{r:85,g:85,b:85,a:1},    B, 4.5, 'dark grey on black'],
  [{r:100,g:140,b:255,a:1}, W, 7,   'blue on white AAA'],
  [{r:200,g:60,b:60,a:1},  {r:40,g:40,b:48,a:1}, 4.5, 'red on charcoal'],
  [{r:0,g:0,b:0,a:0.4},     W, 4.5, 'translucent black on white'],
]) {
  const fixed = SRColor.ensureContrast(fg, bg, target);
  const ratio = SRColor.contrast(fixed, bg);
  check(label + ' reaches target', ratio >= target - 1e-6, `-> ${SRColor.toCss(fixed)} @ ${ratio.toFixed(2)}:1`);
  check(label + ' is minimal', ratio < target + 0.15, `overshoot ${(ratio - target).toFixed(3)}`);
  check(label + ' stays opaque', fixed.a === 1);
}

// --- impossible target on a mid-grey backdrop: take the best pole, do not loop
const midGrey = {r:119,g:119,b:119,a:1};
const best = SRColor.ensureContrast({r:120,g:120,b:120,a:1}, midGrey, 12);
check('unreachable target returns a pole',
  (best.r === 255 && best.g === 255) || (best.r === 0 && best.g === 0),
  SRColor.toCss(best) + ' @ ' + SRColor.contrast(best, midGrey).toFixed(2) + ':1');

// --- hue is preserved rather than flattened to black
const warm = SRColor.ensureContrast({r:230,g:120,b:60,a:1}, W, 4.5);
check('hue preserved', warm.r > warm.g && warm.g > warm.b, SRColor.toCss(warm));

console.log(failures ? `\n${failures} FAILURES` : '\nall passed');
process.exit(failures ? 1 : 0);
