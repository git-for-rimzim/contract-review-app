/* PDF viewer: renders the contract with pdf.js (canvas + text layer, scrolling stack)
   so clauses can be found and highlighted. Exposes window.ContractPdf.

   pdf.js needs a "worker" script. Browsers often refuse to start one from a CDN or
   from a page opened as a file, so three ways are tried in turn (see STRATEGIES).
   Only if all of them fail does the browser's own viewer take over. */
window.ContractPdf = (function () {
  const CDN = "https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/";
  const LIB_URL = CDN + "pdf.min.js";
  const WORKER_URL = CDN + "pdf.worker.min.js";
  // The browser refuses the file if it isn't byte-for-byte this release.
  const LIB_SRI = "sha512-q+4liFwdPC/bNdhUpZx6aXDx/h77yEQtn4I1slHydcbZK34nLaR3cAeYSJshoxIOq3mjEf7xJE8YWIUHMn+oCQ==";
  const WORKER_SRI = "sha512-BbrZ76UNZq5BhH7LL7pn9A4TKQpQeNCHOo65/akfelcIBbcVvYWOFQKPXIrykE3qZxYjmDX573oa4Ywsc7rpTw==";

  const LOAD_TIMEOUT_MS = 20000;
  const CSS_UNITS = 96 / 72;            // PDF points → CSS pixels at 100%
  const MIN_ZOOM = 0.5, MAX_ZOOM = 3, MAX_FIT_ZOOM = 1.25;
  const MAX_CANVAS_PIXELS = 16777216;   // safe canvas size in every browser
  const PAGE_GUTTER = 24;

  const $ = (id) => document.getElementById(id);
  const root = $("pdf-root"), scroller = $("pdf-scroll"), pagesEl = $("pdf-pages");
  const frame = $("pdf-viewer"), statusEl = $("pdf-status"), toastEl = $("pdf-toast");
  const prevBtn = $("pdf-prev"), nextBtn = $("pdf-next");
  const pageForm = $("pdf-page-form"), pageInput = $("pdf-page-input"), pageCount = $("pdf-page-count");
  const goBtn = $("pdf-go"), zoomOutBtn = $("pdf-zoom-out"), zoomInBtn = $("pdf-zoom-in"), zoomLabel = $("pdf-zoom-label");
  const searchBtn = $("pdf-search-btn"), searchBar = $("pdf-search"), searchInput = $("pdf-search-input");
  const searchCount = $("pdf-search-count"), searchPrev = $("pdf-search-prev"), searchNext = $("pdf-search-next");
  const searchClose = $("pdf-search-close");

  let run = 0;             // bumped per contract, so a slow older load can't overwrite a newer one
  let mode = "none";       // "none" | "loading" | "pdfjs" | "iframe"
  let closeDoc = null, doc = null, frameUrl = null;
  let pages = [];          // [{num, el, page, canvas, …}]
  let current = 1;
  let scale = 1, fitWidth = true;
  let observer = null;
  let clauseMark = null;   // {page, segs}
  let search = { hits: [], index: -1, run: 0 };
  let settled = Promise.resolve();
  let contractText = null; // cached result of getText() for the open PDF

  /* ---------- Loading pdf.js ---------- */

  function addScript(src, integrity) {
    return new Promise((resolve, reject) => {
      const s = document.createElement("script");
      s.src = src;
      if (integrity) { s.integrity = integrity; s.crossOrigin = "anonymous"; }
      s.onload = resolve;
      s.onerror = () => { s.remove(); reject(new Error("Couldn't load " + src)); };
      document.head.appendChild(s);
    });
  }

  let libPromise = null;
  function ensureLib() {
    if (window.pdfjsLib) return Promise.resolve(window.pdfjsLib);
    if (!libPromise) {
      libPromise = addScript(LIB_URL, LIB_SRI).then(() => {
        if (!window.pdfjsLib) throw new Error("pdf.js loaded but did not start");
        return window.pdfjsLib;
      });
      libPromise.catch(() => { libPromise = null; }); // allow a retry on the next upload
    }
    return libPromise;
  }

  const blobUrl = (text) => URL.createObjectURL(new Blob([text], { type: "text/javascript" }));

  /* Each way returns a running worker, or null to run without one. The worker is started here
     rather than by pdf.js, because pdf.js wraps it in a second script that Chrome blocks when
     index.html is opened as a file. */
  let workerBlob = null;
  const STRATEGIES = [
    {
      name: "worker from a local copy",
      async start() {
        if (!workerBlob) {
          const res = await fetch(WORKER_URL, { integrity: WORKER_SRI });
          if (!res.ok) throw new Error("Worker download failed (HTTP " + res.status + ")");
          workerBlob = blobUrl(await res.text());
        }
        return new Worker(workerBlob);
      },
    },
    {
      name: "worker importing the CDN script",
      async start() {
        return new Worker(blobUrl("importScripts(" + JSON.stringify(WORKER_URL) + ");"));
      },
    },
    {
      // With window.pdfjsWorker present, pdf.js does the work in the page itself.
      name: "no worker",
      async start() {
        if (!window.pdfjsWorker) await addScript(WORKER_URL, WORKER_SRI);
        return null;
      },
    },
  ];

  function withTimeout(promise, ms, message) {
    let timer;
    const limit = new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(message)), ms); });
    return Promise.race([promise, limit]).finally(() => clearTimeout(timer));
  }

  const closer = (task, thread) => () => {
    if (task) task.destroy().catch(() => {});
    if (thread) thread.terminate();
  };

  async function loadDocument(bytes, isStale) {
    const lib = await withTimeout(ensureLib(), LOAD_TIMEOUT_MS, "pdf.js took too long to download");
    let lastError;
    for (const strategy of STRATEGIES) {
      if (isStale()) return null;
      let task = null, thread = null;
      try {
        thread = await withTimeout(strategy.start(), LOAD_TIMEOUT_MS, "The PDF worker took too long to download");
        const crashed = new Promise((_, reject) => {
          if (thread) thread.addEventListener("error", (e) => reject(new Error("The PDF worker stopped: " + (e.message || "blocked by the browser"))));
        });
        crashed.catch(() => {}); // only matters while the document is opening
        const options = {
          data: bytes.slice(),      // pdf.js takes ownership of the bytes, so each try gets a copy
          isEvalSupported: false,   // this release can otherwise run code hidden in a malicious PDF
          verbosity: 0,
        };
        if (thread) options.worker = new lib.PDFWorker({ port: thread, verbosity: 0 });
        task = lib.getDocument(options);
        const loaded = await withTimeout(Promise.race([task.promise, crashed]), LOAD_TIMEOUT_MS, "Opening the PDF took too long");
        return { doc: loaded, close: closer(task, thread) };
      } catch (err) {
        closer(task, thread)();
        lastError = err;
        // The file itself is the problem: another worker won't help.
        if (err && /^(PasswordException|InvalidPDFException|MissingPDFException)$/.test(err.name)) break;
        console.warn("[pdf] " + strategy.name + " failed, trying the next way:", err);
      }
    }
    throw lastError;
  }

  /* ---------- Opening a contract ---------- */

  function setStatus(text) {
    statusEl.textContent = text || "";
    statusEl.hidden = !text;
  }

  function reset() {
    if (observer) observer.disconnect();
    observer = null;
    pages.forEach(evict);
    pages = [];
    pagesEl.replaceChildren();
    if (closeDoc) closeDoc();
    closeDoc = null;
    doc = null;
    contractText = null;
    clauseMark = null;
    closeSearch(false);
    hideToast();
    frame.hidden = true;
    frame.removeAttribute("src");
    scroller.hidden = false;
    scroller.scrollTop = 0;
    current = 1;
    fitWidth = true;
  }

  // `url` is the object URL the app already made; only the browser-viewer fallback uses it.
  function open(file, url) {
    const myRun = ++run;
    const isStale = () => myRun !== run;
    reset();
    mode = "loading";
    frameUrl = url;
    root.hidden = false;
    setStatus("Opening PDF…");
    updateToolbar();

    settled = (async () => {
      try {
        const bytes = new Uint8Array(await file.arrayBuffer());
        const loaded = await loadDocument(bytes, isStale);
        if (!loaded) return;
        if (isStale()) return loaded.close();
        closeDoc = loaded.close;
        doc = loaded.doc;
        await buildPages(isStale);
        if (isStale()) return;
        mode = "pdfjs";
        setStatus("");
        updateToolbar();
      } catch (err) {
        if (isStale()) return;
        console.error("[pdf] could not open the PDF with pdf.js:", err);
        useFrame(err);
      }
    })();
    return settled;
  }

  function useFrame(err) {
    mode = "iframe";
    scroller.hidden = true;
    frame.src = frameUrl;
    frame.hidden = false;
    const reason = String((err && err.message) || err || "unknown error").replace(/\.$/, "");
    setStatus("Highlighting is unavailable. (" + reason + ")");
    updateToolbar();
  }

  async function buildPages(isStale) {
    const first = await doc.getPage(1);
    if (isStale()) return;
    const size = first.getViewport({ scale: 1 });
    for (let num = 1; num <= doc.numPages; num++) {
      const el = document.createElement("div");
      el.className = "pdf-page";
      el.dataset.page = num;
      el.setAttribute("role", "group");
      el.setAttribute("aria-label", "Page " + num);
      const p = { num, el, page: null, canvas: null, task: null, drawnScale: 0, text: null, textDivs: null, marks: null, content: null };
      setPageSize(p, size);
      pages.push(p);
      pagesEl.appendChild(el);
    }
    pages[0].page = first;
    applyScale(fitScale());

    observer = new IntersectionObserver((entries) => {
      entries.forEach((entry) => {
        const p = pages[entry.target.dataset.page - 1];
        if (!p || p.el !== entry.target) return;
        p.near = entry.isIntersecting;
        if (p.near) { draw(p); buildText(p); } else evict(p);
      });
    }, { root: scroller, rootMargin: "800px 0px" });
    pages.forEach((p) => observer.observe(p.el));

    // Correct the size of any page that differs from page 1 (e.g. landscape exhibits).
    for (const p of pages) {
      const page = await getPage(p);
      if (isStale()) return;
      const v = page.getViewport({ scale: 1 });
      if (v.width !== size.width || v.height !== size.height) setPageSize(p, v);
    }
  }

  function setPageSize(p, v) {
    p.width = v.width;
    p.el.style.setProperty("--page-w", v.width);
    p.el.style.setProperty("--page-h", v.height);
  }

  async function getPage(p) {
    if (!p.page) p.page = await doc.getPage(p.num);
    return p.page;
  }

  /* ---------- Drawing pages ---------- */

  async function draw(p) {
    if (p.drawnScale === scale) return;
    const target = (p.drawnScale = scale);
    const myRun = run;
    if (p.task) p.task.cancel();
    try {
      const page = await getPage(p);
      const stale = () => myRun !== run || p.drawnScale !== target;
      if (stale()) return;
      const viewport = page.getViewport({ scale: target });
      const density = Math.min(
        window.devicePixelRatio || 1,
        Math.sqrt(MAX_CANVAS_PIXELS / (viewport.width * viewport.height))
      );
      const canvas = document.createElement("canvas");
      canvas.className = "pdf-canvas";
      canvas.setAttribute("aria-hidden", "true"); // the text layer is what screen readers use
      canvas.width = Math.floor(viewport.width * density);
      canvas.height = Math.floor(viewport.height * density);
      const task = (p.task = page.render({
        canvasContext: canvas.getContext("2d"),
        viewport,
        transform: density === 1 ? null : [density, 0, 0, density, 0, 0],
      }));
      await task.promise;
      if (stale()) return;
      // Swapped only when finished: until then the old picture stays, stretched to size.
      if (p.canvas) p.canvas.replaceWith(canvas); else p.el.prepend(canvas);
      p.canvas = canvas;
    } catch (err) {
      if (err && err.name === "RenderingCancelledException") return;
      if (myRun !== run) return;
      p.drawnScale = 0;
      console.error("[pdf] page " + p.num + " could not be drawn:", err);
    }
  }

  // Lays invisible, selectable text over the page. Scales with the page, so it's built once.
  function buildText(p) {
    if (p.text) return p.text;
    const myRun = run;
    const mine = (p.text = (async () => {
      const page = await getPage(p);
      const content = await textOf(p);
      if (myRun !== run || p.text !== mine) return;
      const layer = document.createElement("div");
      layer.className = "textLayer";
      const divs = [];
      p.el.appendChild(layer); // in the page first, so --scale-factor applies
      await window.pdfjsLib.renderTextLayer({
        textContentSource: content,
        container: layer,
        viewport: page.getViewport({ scale }),
        textDivs: divs,
      }).promise;
      if (myRun !== run || p.text !== mine) return void layer.remove();
      p.layer = layer;
      p.textDivs = divs;
      paintMarks(p);
    })().catch((err) => {
      if (myRun !== run) return;
      p.text = null;
      console.error("[pdf] text of page " + p.num + " could not be read:", err);
    }));
    return mine;
  }

  // Frees a page's memory once it is far from view. Its size, and its text, are kept.
  function evict(p) {
    if (p.task) p.task.cancel();
    p.task = null;
    p.drawnScale = 0;
    if (p.canvas) { p.canvas.width = p.canvas.height = 0; p.canvas.remove(); p.canvas = null; }
    if (p.layer) { p.layer.remove(); p.layer = null; }
    if (p.marks) { p.marks.remove(); p.marks = null; }
    p.text = null;
    p.textDivs = null;
  }

  /* ---------- Page navigation and zoom ---------- */

  const clamp = (n, min, max) => Math.min(max, Math.max(min, n));

  function updateToolbar() {
    const ready = mode === "pdfjs", any = ready || mode === "iframe";
    const total = pages.length;
    prevBtn.disabled = !any || current <= 1;
    nextBtn.disabled = !any || (ready && current >= total);
    pageInput.disabled = goBtn.disabled = !any;
    if (document.activeElement !== pageInput) pageInput.value = any ? current : "";
    if (ready) pageInput.max = total; else pageInput.removeAttribute("max");
    pageCount.textContent = ready ? "/ " + total : "";
    const zoom = scale / CSS_UNITS;
    zoomOutBtn.disabled = !ready || zoom <= MIN_ZOOM + 0.001;
    zoomInBtn.disabled = !ready || zoom >= MAX_ZOOM - 0.001;
    zoomLabel.disabled = searchBtn.disabled = !ready;
    zoomLabel.textContent = ready ? Math.round(zoom * 100) + "%" : "–";
  }

  function showPage(num) {
    if (mode === "iframe") {
      current = Math.max(1, num);
      // The browser's viewer only honours #page on a fresh load.
      frame.src = "about:blank";
      setTimeout(() => { frame.src = frameUrl + "#page=" + current; }, 30);
      return updateToolbar();
    }
    if (!pages.length) return;
    current = clamp(num, 1, pages.length);
    scroller.scrollTop = pages[current - 1].el.offsetTop - 12;
    updateToolbar();
  }

  let scrollQueued = false;
  scroller.addEventListener("scroll", () => {
    if (scrollQueued) return;
    scrollQueued = true;
    requestAnimationFrame(() => {
      scrollQueued = false;
      if (mode !== "pdfjs") return;
      const line = scroller.scrollTop + scroller.clientHeight / 3;
      let lo = 0, hi = pages.length - 1;
      while (lo < hi) {
        const mid = (lo + hi + 1) >> 1;
        if (pages[mid].el.offsetTop <= line) lo = mid; else hi = mid - 1;
      }
      if (lo + 1 !== current) { current = lo + 1; updateToolbar(); }
    });
  });

  function fitScale() {
    const room = scroller.clientWidth - PAGE_GUTTER * 2;
    return clamp(room / pages[0].width, 0.3 * CSS_UNITS, MAX_FIT_ZOOM * CSS_UNITS);
  }

  function applyScale(next) {
    scale = next;
    pagesEl.style.setProperty("--scale-factor", scale);
  }

  // Changes zoom while keeping the same spot of the contract in view.
  function zoomTo(next) {
    if (!pages.length || Math.abs(next - scale) < 0.001) return;
    const p = pages[current - 1];
    const spot = (scroller.scrollTop - p.el.offsetTop) / p.el.offsetHeight;
    const mid = (scroller.scrollLeft + scroller.clientWidth / 2) / scroller.scrollWidth;
    applyScale(next);
    scroller.scrollTop = p.el.offsetTop + spot * p.el.offsetHeight;
    scroller.scrollLeft = mid * scroller.scrollWidth - scroller.clientWidth / 2;
    pages.forEach((q) => { if (q.near) draw(q); });
    updateToolbar();
  }

  function zoomStep(direction) {
    fitWidth = false;
    const zoom = Math.round((scale / CSS_UNITS) * 100) / 10; // in tens of percent
    const next = direction > 0 ? Math.floor(zoom + 1.001) : Math.ceil(zoom - 1.001);
    zoomTo(clamp(next / 10, MIN_ZOOM, MAX_ZOOM) * CSS_UNITS);
  }

  let resizeTimer = null;
  new ResizeObserver(() => {
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(() => {
      if (mode === "pdfjs" && fitWidth && scroller.clientWidth) zoomTo(fitScale());
    }, 120);
  }).observe(scroller);

  prevBtn.addEventListener("click", () => showPage(current - 1));
  nextBtn.addEventListener("click", () => showPage(current + 1));
  pageForm.addEventListener("submit", (e) => {
    e.preventDefault();
    const wanted = parseInt(pageInput.value, 10);
    if (Number.isFinite(wanted)) {
      if (mode === "pdfjs" && (wanted < 1 || wanted > pages.length)) {
        toast("This contract has " + pages.length + (pages.length === 1 ? " page." : " pages."));
      }
      showPage(wanted);
    }
    pageInput.value = current;
  });
  pageInput.addEventListener("focus", () => pageInput.select());
  pageInput.addEventListener("blur", updateToolbar);
  zoomOutBtn.addEventListener("click", () => zoomStep(-1));
  zoomInBtn.addEventListener("click", () => zoomStep(1));
  zoomLabel.addEventListener("click", () => { fitWidth = true; if (pages.length) zoomTo(fitScale()); });

  /* ---------- Text index ----------
     Each page's text is flattened into one string, with a map from every character back to
     the text-layer piece it came from.
       "compact": letters and digits only. Ignores spacing, case, quotes and hyphenation, so a
                  clause still matches when the PDF breaks its lines differently.
       "words":   keeps single spaces and sentence punctuation, for typed searches. */

  function textOf(p) {
    if (!p.content) {
      p.content = getPage(p).then((page) => page.getTextContent());
      p.content.catch(() => { p.content = null; });
    }
    return p.content;
  }

  function foldChar(ch, kind) {
    const code = ch.charCodeAt(0);
    if (code < 128) {
      if ((code >= 97 && code <= 122) || (code >= 48 && code <= 57)) return ch;
      if (code >= 65 && code <= 90) return ch.toLowerCase();
      if (kind === "compact" || ch === "-") return "";
      return code <= 32 ? " " : ch;
    }
    if (kind === "words") {
      if (/[\u00AD\u2010\u2011]/.test(ch)) return "";
      if (/[\s\u2012-\u2015]/.test(ch)) return " ";
      if (/[\u2018\u2019]/.test(ch)) return "'";
      if (/[\u201C\u201D]/.test(ch)) return '"';
    }
    const folded = ch.normalize("NFKD").toLowerCase().replace(/\p{M}/gu, "");
    return kind === "compact" ? folded.replace(/[^\p{L}\p{N}]/gu, "") : folded;
  }

  function foldQuery(text, kind) {
    let out = "";
    for (const ch of String(text)) out += foldChar(ch, kind);
    return out.replace(/\s+/g, " ").trim();
  }

  async function indexOf(p, kind) {
    const content = await textOf(p);
    const key = kind + "Index";
    if (p[key]) return p[key];
    const chars = [], item = [], offset = [];
    const push = (c, i, o) => {
      if (c === " " && (!chars.length || chars[chars.length - 1] === " ")) return;
      chars.push(c); item.push(i); offset.push(o);
    };
    content.items.forEach((it, i) => {
      const str = it.str || "";
      for (let o = 0; o < str.length; o++) {
        for (const c of foldChar(str[o], kind)) push(c, i, o);
      }
      // A line ending in a hyphen continues the same word on the next line.
      if (kind === "words" && it.hasEOL && !/[-\u00AD\u2010\u2011]\s*$/.test(str)) push(" ", -1, 0);
    });
    return (p[key] = { text: chars.join(""), item, offset });
  }

  // Characters [start, end) of an index → pieces of the text layer.
  function toSegments(index, start, end) {
    const segs = [];
    for (let k = start; k < end; k++) {
      const i = index.item[k];
      if (i < 0) continue;
      const last = segs[segs.length - 1];
      if (last && last.item === i) last.to = index.offset[k] + 1;
      else segs.push({ item: i, from: index.offset[k], to: index.offset[k] + 1 });
    }
    return segs;
  }

  /* ---------- Finding a clause ---------- */

  // The longest run of consecutive words that appears on the page.
  function longestRun(text, words) {
    let best = { count: 0, needle: "" }, from = 0;
    for (let to = 0; to < words.length; to++) {
      while (from <= to && !text.includes(words.slice(from, to + 1).join(""))) from++;
      if (to - from + 1 > best.count) best = { count: to - from + 1, needle: words.slice(from, to + 1).join("") };
    }
    return best;
  }

  const wordsOf = (text) => String(text).split(/\s+/).map((w) => foldQuery(w, "compact")).filter(Boolean);

  /* Looks for `text`, starting with `page`, then its neighbours, then the rest:
       "exact"   the whole clause
       "partial" its longest matching phrase, if long enough to be more than boilerplate
       "topic"   a sentence containing one of `topics`, when the clause itself isn't there
     Resolves to {page, kind, segs} or null. */
  async function find({ text, page, topics }) {
    const myRun = run;
    const near = page || 1;
    const order = pages.slice().sort((a, b) => Math.abs(a.num - near) - Math.abs(b.num - near));
    // "first part … last part" is a quote with words left out: match its parts separately.
    const parts = String(text || "").split(/\.{3,}|…/).map(wordsOf).filter((w) => w.join("").length >= 4);

    if (parts.length) {
      for (const p of order) {
        const index = await indexOf(p, "compact");
        if (myRun !== run) return null;
        const at = parts.map((w) => index.text.indexOf(w.join("")));
        if (at.every((n) => n >= 0)) {
          return { page: p.num, kind: "exact", segs: parts.flatMap((w, i) => toSegments(index, at[i], at[i] + w.join("").length)) };
        }
      }
      let best = null;
      for (const p of order) {
        const index = await indexOf(p, "compact");
        if (myRun !== run) return null;
        let count = 0;
        const segs = [];
        parts.forEach((words) => {
          const r = longestRun(index.text, words);
          if (r.count >= 12 || (r.count >= 6 && r.count >= words.length * 0.35)) {
            const at = index.text.indexOf(r.needle);
            count += r.count;
            segs.push(...toSegments(index, at, at + r.needle.length));
          }
        });
        if (count && (!best || count > best.count)) best = { page: p.num, kind: "partial", segs, count };
      }
      if (best) return best;
    }

    for (const topic of topics || []) {
      const needle = foldQuery(topic, "words");
      if (!needle) continue;
      for (const p of pages) {
        const index = await indexOf(p, "words");
        if (myRun !== run) return null;
        for (let at = index.text.indexOf(needle); at >= 0; at = index.text.indexOf(needle, at + 1)) {
          const before = Math.max(index.text.lastIndexOf(". ", at) + 2, at - 200, 0);
          const stop = index.text.indexOf(". ", at + needle.length);
          const start = index.text.lastIndexOf(". ", at) < 0 ? Math.max(0, at - 60) : before;
          const end = Math.min(stop < 0 ? index.text.length : stop + 1, at + 400);
          const sentence = index.text.slice(start, end);
          if (sentence.length < 60 || /\. ?\. ?\./.test(sentence)) continue; // a heading or contents line
          return { page: p.num, kind: "topic", segs: toSegments(index, start, end) };
        }
      }
    }
    return null;
  }

  // Used while analysing: where is this clause, without moving the view?
  async function locate(target) {
    await settled;
    if (mode !== "pdfjs") return null;
    const hit = await find(target);
    return hit && { page: hit.page, kind: hit.kind };
  }

  /* Jumps to a clause and marks it yellow.
     Resolves to "exact" | "partial" | "topic" | "missing" | "no-text" | "unavailable". */
  let jumpRun = 0;
  async function goTo(target) {
    const myJump = ++jumpRun;
    await settled;
    if (myJump !== jumpRun) return "stale";
    if (mode !== "pdfjs") {
      if (mode === "iframe" && target.page) showPage(target.page);
      return "unavailable";
    }
    const myRun = run;
    const hit = await find(target);
    if (myRun !== run || myJump !== jumpRun) return "stale";

    const old = clauseMark && pages[clauseMark.page - 1];
    clauseMark = hit && { page: hit.page, segs: hit.segs };
    if (old) paintMarks(old);

    if (!hit) {
      showPage(target.page || 1);
      const contents = await Promise.all(pages.slice(0, 5).map(textOf));
      return contents.some((c) => c.items.some((it) => it.str.trim())) ? "missing" : "no-text";
    }
    await reveal(hit.page, "clause");
    return hit.kind;
  }

  // Brings a page into view, waits for its text, then scrolls to the mark on it.
  async function reveal(num, kind) {
    const p = pages[num - 1];
    showPage(num);
    p.near = true;
    draw(p);
    await buildText(p);
    if (!p.el.isConnected) return;
    paintMarks(p);
    const mark = p.marks && p.marks.querySelector(kind === "search" ? ".pdf-mark-current" : ".pdf-mark-clause");
    if (!mark) return;
    const box = mark.getBoundingClientRect(), view = scroller.getBoundingClientRect();
    scroller.scrollTop += box.top - view.top - view.height * 0.3;
    if (box.left < view.left || box.right > view.right) scroller.scrollLeft += box.left - view.left - PAGE_GUTTER;
    current = num;
    updateToolbar();
  }

  /* ---------- Drawing the yellow marks ---------- */

  // Measures the matched text and joins the pieces on each line into one clean bar.
  function lineBoxes(p, segs) {
    const page = p.el.getBoundingClientRect();
    const lines = [];
    segs.forEach((seg) => {
      const node = p.textDivs[seg.item] && p.textDivs[seg.item].firstChild;
      if (!node || !node.isConnected) return;
      const range = document.createRange();
      range.setStart(node, Math.min(seg.from, node.length));
      range.setEnd(node, Math.min(seg.to, node.length));
      for (const r of range.getClientRects()) {
        if (!r.width || !r.height) continue;
        const line = lines.find((l) =>
          Math.min(l.bottom, r.bottom) - Math.max(l.top, r.top) > Math.min(r.height, l.bottom - l.top) * 0.5 &&
          r.left - l.right < r.height * 2 && l.left - r.right < r.height * 2);
        if (line) {
          line.left = Math.min(line.left, r.left); line.right = Math.max(line.right, r.right);
          line.top = Math.min(line.top, r.top); line.bottom = Math.max(line.bottom, r.bottom);
        } else lines.push({ left: r.left, right: r.right, top: r.top, bottom: r.bottom });
      }
    });
    const pct = (n, of) => (n / of) * 100 + "%"; // percentages keep the bars right at any zoom
    return lines.map((l) => ({
      left: pct(l.left - page.left, page.width), top: pct(l.top - page.top, page.height),
      width: pct(l.right - l.left, page.width), height: pct(l.bottom - l.top, page.height),
    }));
  }

  function paintMarks(p) {
    if (p.marks) { p.marks.remove(); p.marks = null; }
    if (!p.textDivs) return;
    const layer = document.createElement("div");
    layer.className = "pdf-marks";
    layer.setAttribute("aria-hidden", "true");
    const add = (segs, className) => lineBoxes(p, segs).forEach((box) => {
      const bar = document.createElement("div");
      bar.className = "pdf-mark " + className;
      Object.assign(bar.style, box);
      layer.appendChild(bar);
    });
    if (clauseMark && clauseMark.page === p.num) add(clauseMark.segs, "pdf-mark-clause");
    search.hits.forEach((hit, i) => {
      if (hit.page === p.num) add(hit.segs, i === search.index ? "pdf-mark-current" : "pdf-mark-search");
    });
    if (!layer.childElementCount) return;
    p.el.insertBefore(layer, p.layer);
    p.marks = layer;
  }

  const repaint = () => pages.forEach((p) => { if (p.textDivs) paintMarks(p); });

  /* ---------- Text search ---------- */

  function openSearch() {
    searchBar.hidden = false;
    searchBtn.setAttribute("aria-expanded", "true");
    searchInput.focus();
    searchInput.select();
    if (searchInput.value.trim()) runSearch();
  }

  function closeSearch(returnFocus) {
    clearTimeout(searchTimer);
    searchBar.hidden = true;
    searchBtn.setAttribute("aria-expanded", "false");
    search = { hits: [], index: -1, run: search.run + 1 };
    repaint();
    if (returnFocus) searchBtn.focus();
    else searchInput.value = "";
    updateSearch("");
  }

  function updateSearch(text) {
    const n = search.hits.length;
    searchCount.textContent = text != null ? text : n ? search.index + 1 + " of " + n : "No matches";
    searchPrev.disabled = searchNext.disabled = !n;
  }

  async function runSearch() {
    const myRun = run, mine = ++search.run;
    const needle = foldQuery(searchInput.value, "words");
    search.hits = [];
    search.index = -1;
    if (!needle) { repaint(); return updateSearch(""); }
    updateSearch("Searching…");
    const hits = [];
    for (const p of pages) {
      const index = await indexOf(p, "words");
      if (myRun !== run || mine !== search.run) return;
      for (let at = index.text.indexOf(needle); at >= 0; at = index.text.indexOf(needle, at + needle.length)) {
        hits.push({ page: p.num, segs: toSegments(index, at, at + needle.length) });
      }
    }
    search.hits = hits;
    if (!hits.length) { repaint(); return updateSearch(); }
    const ahead = hits.findIndex((h) => h.page >= current);
    showHit(ahead < 0 ? 0 : ahead);
  }

  function showHit(i) {
    const n = search.hits.length;
    if (!n) return;
    search.index = (i + n) % n;
    updateSearch();
    repaint();
    reveal(search.hits[search.index].page, "search");
  }

  let searchTimer = null;
  searchBtn.addEventListener("click", () => (searchBar.hidden ? openSearch() : closeSearch(true)));
  searchClose.addEventListener("click", () => closeSearch(true));
  searchInput.addEventListener("input", () => { clearTimeout(searchTimer); searchTimer = setTimeout(runSearch, 250); });
  searchPrev.addEventListener("click", () => showHit(search.index - 1));
  searchNext.addEventListener("click", () => showHit(search.index + 1));
  searchBar.addEventListener("keydown", (e) => {
    if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); closeSearch(true); }
    if (e.key === "Enter" && e.target === searchInput) {
      e.preventDefault();
      if (search.hits.length) showHit(search.index + (e.shiftKey ? -1 : 1));
      else { clearTimeout(searchTimer); runSearch(); }
    }
  });

  /* ---------- Whole-contract text (for the Foundry agent) ---------- */

  // Resolves to {text, pages, chars}. When there is no text to give, text is "" and reason says why.
  function getText() {
    if (contractText) return contractText;
    const myRun = run;
    const opening = settled;
    const none = (reason) => ({ text: "", pages: 0, chars: 0, reason });
    return (contractText = (async () => {
      await opening;
      if (myRun !== run) return none("the PDF was replaced");
      if (mode !== "pdfjs") return none("the PDF could not be read");
      const list = pages.slice();
      const parts = [];
      let found = false;
      for (const p of list) {
        const content = await textOf(p);
        const text = content.items.map((it) => (it.str || "") + (it.hasEOL ? "\n" : "")).join("").trim();
        if (text) found = true;
        parts.push("[Page " + p.num + "]\n" + text);
      }
      if (!found) return none("the PDF is a scan without readable text");
      const text = parts.join("\n\n");
      return { text, pages: list.length, chars: text.length };
    })().catch((err) => {
      console.error("[pdf] could not read the contract text:", err);
      return none("the PDF's text could not be read");
    }));
  }

  /* ---------- Toast ---------- */

  let toastTimer = null;
  function hideToast() { clearTimeout(toastTimer); toastEl.hidden = true; }
  function toast(text) {
    clearTimeout(toastTimer);
    toastEl.textContent = text;
    toastEl.hidden = false;
    toastTimer = setTimeout(hideToast, 5000);
  }

  ensureLib().catch((err) => console.warn("[pdf] pdf.js isn't loaded yet; it will be retried on upload:", err));
  updateToolbar();

  return { open, goTo, locate, getText, toast, isReadable: () => mode === "pdfjs" };
})();
