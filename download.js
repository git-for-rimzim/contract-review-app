/* Download Responses: exports the most recent saved chat responses from the
   Supabase `chat_messages` table as config.json (oldest first). */
(function () {
  const dialog     = document.getElementById("download-dialog");
  const openBtn    = document.getElementById("download-btn");
  const closeBtns  = dialog.querySelectorAll("[data-download-close]");
  const titleEl    = document.getElementById("download-title");
  const loadingEl  = document.getElementById("download-loading");
  const errorEl    = document.getElementById("download-error");
  const errorText  = document.getElementById("download-error-text");
  const retryBtn   = document.getElementById("download-retry");
  const emptyEl    = document.getElementById("download-empty");
  const choicesEl  = document.getElementById("download-choices");
  const countEl    = document.getElementById("download-count");
  const successEl  = document.getElementById("download-success");
  const optionBtns = dialog.querySelectorAll(".download-option");

  const FILE_NAME = "config.json";

  let opener = null;
  let total = 0;          // saved responses available
  let busy = false;       // a download is in flight
  let requestId = 0;      // ignores responses from superseded requests
  let retryAction = null; // what "Try again" repeats

  function db() {
    return window.SupabaseDB && window.SupabaseDB.configured ? window.SupabaseDB : null;
  }

  function plural(n) {
    return n + (n === 1 ? " saved response" : " saved responses");
  }

  function friendlyError(err, action) {
    if (!db()) return "Saved responses aren't available right now.";
    if (err && (err.kind === "network" || err.kind === "timeout")) {
      return action === "download"
        ? "We couldn't reach the server, so no file was saved. Check your connection and try again."
        : "We couldn't reach the server. Check your connection and try again.";
    }
    return action === "download"
      ? "We couldn't download your responses. No file was saved. Please try again."
      : "We couldn't check your saved responses. Please try again.";
  }

  function show(state) {
    loadingEl.hidden = state !== "loading";
    errorEl.hidden   = state !== "error";
    emptyEl.hidden   = state !== "empty";
    choicesEl.hidden = state !== "choices" && state !== "error-choices";
    if (state === "error-choices") errorEl.hidden = false;
    if (state !== "choices") successEl.hidden = true;
  }

  function showError(err, action, retry) {
    console.warn("[download] " + action + " failed:", err);
    errorText.textContent = friendlyError(err, action);
    retryAction = retry;
    show(action === "download" ? "error-choices" : "error");
  }

  /* ---------- Count ---------- */

  async function loadCount() {
    const id = ++requestId;
    show("loading");
    try {
      if (!db()) throw new Error("Supabase is not configured");
      const n = await db().countChatMessages();
      if (id !== requestId) return;
      total = n;
      if (!n) { show("empty"); return; }
      countEl.textContent = "You have " + plural(n) + ".";
      optionBtns.forEach((b) => {
        const limit = b.dataset.limit === "all" ? null : Number(b.dataset.limit);
        b.disabled = limit !== null && limit > n;
        b.title = b.disabled ? "Only " + plural(n) + " available" : "";
      });
      show("choices");
    } catch (err) {
      if (id !== requestId) return;
      showError(err, "count", loadCount);
    }
  }

  /* ---------- Download ---------- */

  function setBusy(btn, on) {
    busy = on;
    optionBtns.forEach((b) => {
      if (on) { b.dataset.wasDisabled = b.disabled; b.disabled = true; }
      else { b.disabled = b.dataset.wasDisabled === "true"; delete b.dataset.wasDisabled; }
    });
    if (on) {
      btn.setAttribute("aria-busy", "true");
      btn.prepend(Object.assign(document.createElement("span"), { className: "spinner" }));
    } else {
      btn.removeAttribute("aria-busy");
      const s = btn.querySelector(".spinner");
      if (s) s.remove();
    }
  }

  function saveFile(rows) {
    const blob = new Blob([JSON.stringify(rows, null, 2) + "\n"], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = FILE_NAME;
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  async function download(btn) {
    if (busy) return;
    const limit = btn.dataset.limit === "all" ? null : Number(btn.dataset.limit);
    const id = ++requestId;
    errorEl.hidden = true;
    successEl.hidden = true;
    setBusy(btn, true);
    try {
      if (!db()) throw new Error("Supabase is not configured");
      const rows = await db().getLatestResponses(limit);
      if (id !== requestId) return;
      if (!rows.length) { show("empty"); return; }
      // Export only these fields, in the order the questions were asked.
      const data = rows.map((r) => ({
        question: r.question,
        response: r.response,
        citation: Array.isArray(r.citation) ? r.citation : [],
        reasoning: r.reasoning || "",
      }));
      saveFile(data);
      successEl.textContent = "Downloaded " + data.length + (data.length === 1 ? " response" : " responses") + " as " + FILE_NAME + ".";
      successEl.hidden = false;
    } catch (err) {
      if (id !== requestId) return;
      showError(err, "download", () => { show("choices"); download(btn); });
    } finally {
      setBusy(btn, false);
    }
  }

  /* ---------- Open / close ---------- */

  function open() {
    if (dialog.open) return;
    opener = document.activeElement;
    dialog.showModal();
    titleEl.focus();
    loadCount(); // always refetch so newly saved responses are counted
  }

  function close() {
    if (busy || !dialog.open) return;
    dialog.close();
  }

  dialog.addEventListener("close", () => {
    requestId++; // drop any in-flight response
    if (opener && typeof opener.focus === "function") opener.focus();
  });
  dialog.addEventListener("cancel", (e) => { if (busy) e.preventDefault(); });
  dialog.addEventListener("click", (e) => { if (e.target === dialog) close(); });

  openBtn.addEventListener("click", open);
  closeBtns.forEach((b) => b.addEventListener("click", close));
  optionBtns.forEach((b) => b.addEventListener("click", () => download(b)));
  retryBtn.addEventListener("click", () => { if (retryAction) retryAction(); });
})();
