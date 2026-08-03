'use strict';

/**
 * Soft Reader content script.
 *
 * The whole point is to leave the page's structure alone. We never move, hide
 * or reparent anything — we only raise a few typographic floors on elements
 * that actually hold text, using !important inline styles that we can put back
 * exactly as we found them when the addon is switched off.
 */

(function () {
  // Elements that never contain readable prose, or that break when restyled.
  const SKIP_TAGS = new Set([
    'SCRIPT', 'STYLE', 'NOSCRIPT', 'TEMPLATE', 'HEAD', 'TITLE', 'META', 'LINK', 'BASE',
    'CANVAS', 'IFRAME', 'IMG', 'VIDEO', 'AUDIO', 'OBJECT', 'EMBED', 'PICTURE', 'SOURCE',
    'TRACK', 'MAP', 'AREA', 'PROGRESS', 'METER', 'SVG'
  ]);

  // Monospace by intent — size and contrast still apply, the serif does not.
  const MONO_TAGS = new Set(['CODE', 'PRE', 'KBD', 'SAMP', 'TT', 'VAR']);

  // Form controls hold text but have no child text nodes, so they need naming.
  const CONTROL_TAGS = new Set(['INPUT', 'TEXTAREA', 'SELECT', 'BUTTON', 'OPTION', 'OPTGROUP']);

  const BLOCKISH = /(^|-)(block|flex|grid|list-item|flow-root|table-cell|table-caption)$/;

  // Font stacks we should not overwrite: already serif, or glyph fonts where
  // swapping the family would turn icons into tofu.
  const ALREADY_SERIF = /(^|,)\s*"?(serif|georgia|garamond|times|palatino|cambria|charter|iowan|constantia|book antiqua|merriweather|lora|pt serif|source serif|noto serif|libre baskerville|droid serif)/i;
  const GLYPH_FONT = /icon|awesome|glyphicon|material|feather|entypo|ionicons|octicons|symbol|webding|wingding/i;

  // Private Use Area — an icon smuggled in as a character.
  const PUA = /[\uE000-\uF8FF]/;

  const idle = window.requestIdleCallback
    ? window.requestIdleCallback.bind(window)
    : (cb) => setTimeout(() => cb({ timeRemaining: () => 8 }), 16);

  let settings = null;
  let origin = null;
  let active = false;
  let pageScale = 1;
  let observer = null;
  let pending = null;
  // Bumped whenever we start or stop; a chunked pass from an older generation
  // must not write its now-stale plans over a fresh one.
  let generation = 0;

  // Running on this page, but holding off because the page reads well already.
  let steppedBack = false;
  let verdict = null;
  let evidence = [];
  const EVIDENCE_CAP = 4000; // enough to judge by; infinite scroll must not grow forever

  /** Every element we have touched, with the inline values we displaced. */
  const touched = [];
  let touchedSet = new WeakSet();
  let records = new WeakMap();

  // ---------------------------------------------------------------- styling

  function setProp(record, prop, value) {
    const el = record.el;
    if (!(prop in record.saved)) {
      record.saved[prop] = [el.style.getPropertyValue(prop), el.style.getPropertyPriority(prop)];
    }
    el.style.setProperty(prop, value, 'important');
  }

  function revertAll() {
    for (const record of touched) {
      for (const prop of Object.keys(record.saved)) {
        const [value, priority] = record.saved[prop];
        if (value) record.el.style.setProperty(prop, value, priority);
        else record.el.style.removeProperty(prop);
      }
    }
    touched.length = 0;
    touchedSet = new WeakSet();
    records = new WeakMap();
    document.documentElement.removeAttribute('data-soft-reader');
  }

  // ------------------------------------------------------------- traversal

  /** The element's own text, ignoring anything its descendants contribute. */
  function directText(el) {
    let text = '';
    for (let node = el.firstChild; node; node = node.nextSibling) {
      if (node.nodeType === Node.TEXT_NODE) text += node.nodeValue;
    }
    return text;
  }

  function hasDirectText(el) {
    for (let node = el.firstChild; node; node = node.nextSibling) {
      if (node.nodeType === Node.TEXT_NODE && /\S/.test(node.nodeValue)) return true;
    }
    return false;
  }

  /**
   * Collect text-bearing elements in document order, descending into shadow
   * roots. `noSerif` is inherited so anything under a <pre> or a control keeps
   * its font family.
   */
  function collect(root, out, noSerif) {
    for (let el = root.firstElementChild; el; el = el.nextElementSibling) {
      const tag = el.tagName.toUpperCase();
      if (SKIP_TAGS.has(tag) || el.namespaceURI === 'http://www.w3.org/2000/svg') continue;

      const mono = noSerif || MONO_TAGS.has(tag) || CONTROL_TAGS.has(tag);

      const text = directText(el).trim();
      if (text) {
        // The character count is what weights this element in the assessment:
        // a paragraph should count for far more than a nav link.
        if (!PUA.test(text)) out.push({ el, noSerif: mono, chars: text.length });
      } else if (CONTROL_TAGS.has(tag)) {
        out.push({ el, noSerif: mono, chars: 0 });
      }

      if (el.shadowRoot) collect(el.shadowRoot, out, mono);
      collect(el, out, mono);
    }
  }

  function hasTouchedAncestor(el) {
    for (let node = el.parentElement; node; node = node.parentElement) {
      if (touchedSet.has(node)) return true;
    }
    return false;
  }

  // ------------------------------------------------------------ background

  let bgCache = new WeakMap();

  /**
   * Walk outwards to find the colour this text is actually sitting on,
   * compositing translucent layers as we go. Returns null when an ancestor
   * paints an image or gradient, since we cannot know the real backdrop.
   */
  function effectiveBackground(el) {
    if (bgCache.has(el)) return bgCache.get(el);

    let acc = { r: 0, g: 0, b: 0, a: 0 };
    let result = null;
    let textured = false;

    for (let node = el; node; ) {
      const cs = getComputedStyle(node);
      if (cs.backgroundImage && cs.backgroundImage !== 'none') {
        textured = true;
        break;
      }
      const layer = SRColor.parse(cs.backgroundColor);
      if (layer && layer.a > 0) {
        acc = SRColor.over(acc, layer);
        if (acc.a >= 0.999) {
          result = acc;
          break;
        }
      }

      const parent = node.parentElement;
      if (parent) {
        node = parent;
      } else {
        const root = node.getRootNode();
        node = root && root.host ? root.host : null;
      }
    }

    // Nothing opaque all the way up: the canvas shows through, and that is
    // white. If any layer on the way was an image or gradient we give up
    // instead, because the true backdrop is unknowable.
    if (!textured && result === null) result = SRColor.over(acc, SRColor.WHITE);

    bgCache.set(el, result);
    return result;
  }

  // ----------------------------------------------------------- measurement

  /** WCAG allows a lower ratio for large text; mirror that. */
  function contrastTargetFor(size, bold) {
    const large = size >= 24 || (size >= 18.66 && bold);
    return large ? Math.max(3, settings.minContrast - 1.5) : settings.minContrast;
  }

  /**
   * Read every decision for one element without writing anything. Returns both
   * the changes we would make and a sample of how the element reads *now* —
   * the assessment needs the latter even for elements needing no change, since
   * those are the evidence that a page is fine as it stands.
   */
  function measure(entry, allowScale) {
    const el = entry.el;
    const cs = getComputedStyle(el);
    if (cs.display === 'none' || cs.visibility === 'hidden') return null;

    const fontSize = parseFloat(cs.fontSize) || 0;
    if (fontSize <= 0) return null;

    const bold = (parseInt(cs.fontWeight, 10) || 400) >= 700;
    const props = {};
    const sample = {
      chars: entry.chars || 0,
      fontSize,
      leading: 0,
      contrast: null,
      threshold: contrastTargetFor(fontSize, bold)
    };

    // --- size
    const scale = allowScale ? pageScale : 1;
    const target = Math.max(settings.minFontSize, fontSize * scale);
    const finalSize = target > fontSize + 0.5 ? target : fontSize;
    if (finalSize !== fontSize) props['font-size'] = `${finalSize.toFixed(2)}px`;

    // --- leading, on block containers only; forcing it on inline spans
    // produces uneven lines inside a paragraph.
    if (BLOCKISH.test(cs.display)) {
      const raw = cs.lineHeight;
      const ratio = raw === 'normal' ? 1.2 : (parseFloat(raw) || 0) / fontSize;
      if (ratio > 0) {
        sample.leading = ratio;
        if (settings.minLineHeight > 0 && ratio < settings.minLineHeight) {
          props['line-height'] = String(settings.minLineHeight);
        }
      }
    }

    // --- contrast. The sample records how it reads at the current size; the
    // correction is aimed at the size we are about to render it at.
    const fg = SRColor.parse(cs.color);
    const bg = effectiveBackground(el);
    const invisibleByDesign = fg && fg.a === 0; // gradient text, clipping tricks
    if (fg && !invisibleByDesign && (bg || !settings.skipTexturedBackgrounds)) {
      const backdrop = bg || SRColor.WHITE;
      const flat = fg.a < 1 ? SRColor.over(fg, backdrop) : fg;
      sample.contrast = SRColor.contrast(flat, backdrop);

      if (settings.minContrast > 0) {
        const fixed = SRColor.ensureContrast(fg, backdrop, contrastTargetFor(finalSize, bold));
        if (fixed) props['color'] = SRColor.toCss(fixed);
      }
    }

    // --- serif
    if (settings.serif && !entry.noSerif) {
      const family = cs.fontFamily || '';
      if (!ALREADY_SERIF.test(family) && !GLYPH_FONT.test(family) && !/monospace/i.test(family)) {
        props['font-family'] = settings.serifStack;
      }
    }

    return { el, props, sample, changes: Object.keys(props).length };
  }

  // ------------------------------------------------------------ assessment

  // Judging a page is deliberately stricter than fixing one. A floor exists to
  // be applied wherever it is breached, but tipping a whole page into reader
  // treatment should take a real problem, not a near miss.
  const CRAMPED_LEADING = 1.25;   // below this, lines genuinely crowd
  const FAINT_SHARE = 0.2;        // share of body text allowed to fail contrast
  const MIN_EVIDENCE = 250;       // characters needed before judging at all
  const PROSE_CHARS = 40;         // a run this long is prose, not a nav link

  /** The value at `q` through the pool, weighted by how much text carries it. */
  function weightedQuantile(pool, pick, q) {
    const sorted = pool.slice().sort((a, b) => pick(a) - pick(b));
    const total = sorted.reduce((n, s) => n + s.chars, 0);
    if (!total) return null;
    let seen = 0;
    for (const s of sorted) {
      seen += s.chars;
      if (seen >= total * q) return pick(s);
    }
    return pick(sorted[sorted.length - 1]);
  }

  /**
   * Decide whether this page needs help, judged on the text a reader actually
   * reads: long runs of prose, weighted by length, so a cramped nav bar cannot
   * condemn a well-set article and one faint caption cannot either.
   */
  function assess(samples) {
    let pool = samples.filter((s) => s.chars >= PROSE_CHARS);
    if (pool.length < 3) pool = samples.filter((s) => s.chars >= 15);
    const totalChars = pool.reduce((n, s) => n + s.chars, 0);

    if (totalChars < MIN_EVIDENCE) {
      return { decided: false, needsHelp: false, reasons: [], totalChars };
    }

    const bodyFontSize = weightedQuantile(pool, (s) => s.fontSize, 0.5);

    const leadingPool = pool.filter((s) => s.leading > 0);
    const bodyLeading = leadingPool.length ? weightedQuantile(leadingPool, (s) => s.leading, 0.5) : null;

    const measured = pool.filter((s) => s.contrast !== null);
    const measuredChars = measured.reduce((n, s) => n + s.chars, 0);
    const faintChars = measured
      .filter((s) => s.contrast < s.threshold)
      .reduce((n, s) => n + s.chars, 0);
    const faintShare = measuredChars ? faintChars / measuredChars : 0;
    const bodyContrast = measured.length ? weightedQuantile(measured, (s) => s.contrast, 0.5) : null;

    const reasons = [];
    if (bodyFontSize < settings.minFontSize - 0.5) {
      reasons.push(`body text is ${bodyFontSize.toFixed(0)}px`);
    }
    if (settings.minContrast > 0 && faintShare > FAINT_SHARE) {
      reasons.push(`${Math.round(faintShare * 100)}% of the text is under ${settings.minContrast}:1`);
    }
    if (settings.minLineHeight > 0 && bodyLeading !== null && bodyLeading < CRAMPED_LEADING) {
      reasons.push(`lines are set ${bodyLeading.toFixed(2)} apart`);
    }

    return {
      decided: true,
      needsHelp: reasons.length > 0,
      reasons,
      bodyFontSize,
      bodyContrast,
      bodyLeading,
      faintShare,
      totalChars
    };
  }

  function applyPlan(plan) {
    let record = records.get(plan.el);
    if (!record) {
      record = { el: plan.el, saved: {} };
      records.set(plan.el, record);
      touched.push(record);
      touchedSet.add(plan.el);
    }
    for (const prop of Object.keys(plan.props)) setProp(record, prop, plan.props[prop]);
  }

  // ------------------------------------------------------------- scheduling

  /**
   * Measure everything before writing anything. Interleaving the two would let
   * a parent's new font size leak into a child's em-relative computed size and
   * get scaled twice.
   */
  function process(entries, allowScale, done) {
    const pass = generation;
    const plans = [];
    const samples = [];
    let i = 0;

    function readChunk(deadline) {
      if (pass !== generation) return;
      const budget = deadline && deadline.timeRemaining ? deadline.timeRemaining() : 8;
      const limit = budget > 4 ? 400 : 120;
      const end = Math.min(entries.length, i + limit);
      for (; i < end; i++) {
        const result = measure(entries[i], allowScale && !hasTouchedAncestor(entries[i].el));
        if (!result) continue;
        if (result.sample.chars > 0) samples.push(result.sample);
        if (result.changes) plans.push(result);
      }
      if (i < entries.length) idle(readChunk);
      else if (done) done(plans, samples);
      else for (const plan of plans) applyPlan(plan);
    }

    if (entries.length) idle(readChunk);
    else if (done) done([], []);
  }

  function applyAll(plans) {
    for (const plan of plans) applyPlan(plan);
  }

  function computePageScale() {
    if (!settings.scaleUp || !document.body) return 1;
    const base = parseFloat(getComputedStyle(document.body).fontSize) || 16;
    if (base >= settings.minFontSize) return 1;
    return Math.min(settings.maxScale, settings.minFontSize / base);
  }

  // ------------------------------------------------------------ mutations

  function watch() {
    if (observer) return;
    observer = new MutationObserver((mutations) => {
      if (!active) return;
      const roots = [];
      for (const mutation of mutations) {
        if (mutation.type === 'characterData') {
          if (mutation.target.parentElement) roots.push(mutation.target.parentElement);
          continue;
        }
        for (const node of mutation.addedNodes) {
          if (node.nodeType === Node.ELEMENT_NODE) roots.push(node);
          else if (node.nodeType === Node.TEXT_NODE && node.parentElement) roots.push(node.parentElement);
        }
      }
      if (!roots.length) return;
      if (pending) clearTimeout(pending);
      pending = setTimeout(() => {
        pending = null;
        if (!active) return;

        const entries = [];
        for (const root of roots) {
          if (!root.isConnected) continue;
          const noSerif = !!root.closest('code, pre, kbd, samp, var, input, textarea, select, button');
          const tag = root.tagName.toUpperCase();
          if (!SKIP_TAGS.has(tag)) {
            if (hasDirectText(root)) {
              const text = directText(root);
              if (!PUA.test(text)) entries.push({ el: root, noSerif, chars: text.trim().length });
            } else if (CONTROL_TAGS.has(tag)) {
              entries.push({ el: root, noSerif, chars: 0 });
            }
          }
          collect(root, entries, noSerif);
        }
        if (!entries.length) return;

        if (steppedBack) {
          // Content arriving late can change the picture — an article that
          // renders after its shell, say. Re-judge on the evidence so far
          // rather than staying out on the strength of an empty page.
          process(entries, true, (plans, samples) => {
            evidence = evidence.concat(samples).slice(0, EVIDENCE_CAP);
            const next = assess(evidence);
            if (next.decided && next.needsHelp) {
              steppedBack = false;
              treat();
            } else {
              verdict = next;
              report();
            }
          });
        } else {
          // New nodes are measured inside an already-restyled page, so their
          // computed size already carries any inherited bump: clamp only.
          process(entries, false, applyAll);
        }
      }, steppedBack ? 700 : 200);
    });
    observer.observe(document.documentElement, { childList: true, subtree: true, characterData: true });
  }

  function unwatch() {
    if (observer) observer.disconnect();
    observer = null;
    if (pending) clearTimeout(pending);
    pending = null;
  }

  // ----------------------------------------------------------------- entry

  function scan() {
    const entries = [];
    if (hasDirectText(document.body)) {
      const text = directText(document.body);
      if (!PUA.test(text)) entries.push({ el: document.body, noSerif: false, chars: text.trim().length });
    }
    collect(document.body, entries, false);
    return entries;
  }

  /** Apply the treatment to the whole document and keep it applied. */
  function treat() {
    document.documentElement.setAttribute('data-soft-reader', 'on');
    process(scan(), true, (plans) => {
      applyAll(plans);
      report();
      watch();
    });
  }

  function enable() {
    if (!document.body) return;
    generation++;
    active = true;
    bgCache = new WeakMap();
    pageScale = computePageScale();
    steppedBack = false;
    evidence = [];
    verdict = null;

    if (!srShouldAssess(settings, origin)) {
      treat();
      return;
    }

    // Measure first, then decide. The read pass costs the same either way, so
    // assessing is free — what it buys is leaving good pages alone.
    process(scan(), true, (plans, samples) => {
      evidence = samples.slice(0, EVIDENCE_CAP);
      verdict = assess(evidence);
      if (verdict.needsHelp) {
        document.documentElement.setAttribute('data-soft-reader', 'on');
        applyAll(plans);
      } else {
        steppedBack = true;
        document.documentElement.setAttribute('data-soft-reader', 'standby');
      }
      report();
      watch();
    });
  }

  function disable() {
    generation++;
    active = false;
    steppedBack = false;
    verdict = null;
    evidence = [];
    unwatch();
    revertAll();
    report();
  }

  /**
   * A per-site switch should govern the whole tab, so an embedded frame follows
   * its host page rather than its own origin. Only the background script can
   * see the tab's URL from inside a cross-origin frame.
   */
  async function resolveOrigin() {
    try {
      const fromTab = await browser.runtime.sendMessage({ type: 'sr:origin' });
      if (fromTab) return fromTab;
    } catch (e) {
      // Background not listening yet; the frame's own origin is close enough.
    }
    return srOrigin(location.href);
  }

  async function sync() {
    if (!origin) origin = await resolveOrigin();
    if (!origin) return;

    settings = await srGet();
    const shouldRun = srIsActive(settings, origin);
    if (active) disable();
    if (shouldRun) enable();
  }

  browser.storage.onChanged.addListener((changes, area) => {
    if (area === 'local' && changes.settings) sync();
  });

  function state() {
    if (!active) return 'off';
    return steppedBack ? 'standby' : 'applied';
  }

  /** Tell the toolbar button what happened here. Top frame only. */
  function report() {
    if (window.top !== window) return;
    try {
      browser.runtime.sendMessage({ type: 'sr:verdict', state: state() });
    } catch (e) {
      // Background asleep; the popup asks directly anyway.
    }
  }

  browser.runtime.onMessage.addListener((message) => {
    if (!message) return undefined;
    if (message.type === 'sr:sync') {
      sync();
      return undefined;
    }
    if (message.type === 'sr:status') {
      return Promise.resolve({ state: state(), verdict, origin });
    }
    return undefined;
  });

  sync();
})();
