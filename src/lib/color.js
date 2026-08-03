'use strict';

/**
 * Colour maths for the contrast pass: parsing computed colour strings, alpha
 * compositing, WCAG relative luminance, and nudging a text colour just far
 * enough toward black or white to clear a contrast target.
 */

const SRColor = (function () {
  const WHITE = { r: 255, g: 255, b: 255, a: 1 };
  const BLACK = { r: 0, g: 0, b: 0, a: 1 };

  const RGB_RE = /^rgba?\(\s*([\d.]+)[\s,]+([\d.]+)[\s,]+([\d.]+)(?:\s*[,/]\s*([\d.]+%?))?\s*\)$/i;
  const SRGB_RE = /^color\(\s*srgb\s+([\d.]+)\s+([\d.]+)\s+([\d.]+)(?:\s*\/\s*([\d.]+%?))?\s*\)$/i;

  function alphaOf(raw) {
    if (raw === undefined || raw === null || raw === '') return 1;
    const n = parseFloat(raw);
    if (Number.isNaN(n)) return 1;
    return String(raw).endsWith('%') ? n / 100 : n;
  }

  /** Parse a computed-style colour. Returns null for anything unrecognised. */
  function parse(str) {
    if (!str) return null;
    const s = String(str).trim();
    if (s === 'transparent') return { r: 0, g: 0, b: 0, a: 0 };

    let m = RGB_RE.exec(s);
    if (m) {
      return {
        r: Math.min(255, parseFloat(m[1])),
        g: Math.min(255, parseFloat(m[2])),
        b: Math.min(255, parseFloat(m[3])),
        a: alphaOf(m[4])
      };
    }

    m = SRGB_RE.exec(s);
    if (m) {
      return {
        r: Math.min(255, parseFloat(m[1]) * 255),
        g: Math.min(255, parseFloat(m[2]) * 255),
        b: Math.min(255, parseFloat(m[3]) * 255),
        a: alphaOf(m[4])
      };
    }

    return null;
  }

  /** Source-over compositing of `top` onto `bottom`. */
  function over(top, bottom) {
    const a = top.a + bottom.a * (1 - top.a);
    if (a <= 0) return { r: 0, g: 0, b: 0, a: 0 };
    const mix = (t, b) => (t * top.a + b * bottom.a * (1 - top.a)) / a;
    return { r: mix(top.r, bottom.r), g: mix(top.g, bottom.g), b: mix(top.b, bottom.b), a };
  }

  function channelLuminance(v) {
    const c = v / 255;
    return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
  }

  function luminance(c) {
    return 0.2126 * channelLuminance(c.r) +
           0.7152 * channelLuminance(c.g) +
           0.0722 * channelLuminance(c.b);
  }

  function contrast(a, b) {
    const la = luminance(a);
    const lb = luminance(b);
    const hi = Math.max(la, lb);
    const lo = Math.min(la, lb);
    return (hi + 0.05) / (lo + 0.05);
  }

  function mix(from, to, t) {
    return {
      r: from.r + (to.r - from.r) * t,
      g: from.g + (to.g - from.g) * t,
      b: from.b + (to.b - from.b) * t,
      a: 1
    };
  }

  function toCss(c) {
    const q = (v) => Math.max(0, Math.min(255, Math.round(v)));
    return `rgb(${q(c.r)}, ${q(c.g)}, ${q(c.b)})`;
  }

  /**
   * Return an opaque version of `fg` that reaches `target` contrast against the
   * opaque `bg`, or null if `fg` already passes. The hue is preserved: we only
   * slide toward whichever of black/white the background isn't. If neither pole
   * reaches the target (a mid-grey background), we return the better pole.
   */
  function ensureContrast(fg, bg, target) {
    const flat = fg.a < 1 ? over(fg, bg) : { r: fg.r, g: fg.g, b: fg.b, a: 1 };
    if (contrast(flat, bg) >= target) return null;

    const bgL = luminance(bg);
    let pole = bgL < 0.5 ? WHITE : BLACK;
    const other = pole === WHITE ? BLACK : WHITE;
    if (contrast(other, bg) > contrast(pole, bg)) pole = other;

    // Contrast is monotonic as we slide toward a pole, so bisect for the
    // smallest shift that clears the bar and keep as much of the hue as we can.
    if (contrast(pole, bg) < target) return pole;

    let lo = 0;
    let hi = 1;
    for (let i = 0; i < 14; i++) {
      const mid = (lo + hi) / 2;
      if (contrast(mix(flat, pole, mid), bg) >= target) hi = mid;
      else lo = mid;
    }
    return mix(flat, pole, hi);
  }

  return { parse, over, luminance, contrast, ensureContrast, toCss, WHITE, BLACK };
})();
