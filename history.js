/* Chat history: lists saved conversations per contract (from Supabase) and
   reopens one using the chat's own message components (window.ContractChat). */
(function () {
  const dialog    = document.getElementById("history-dialog");
  const openBtn   = document.getElementById("history-btn");
  const backBtn   = document.getElementById("history-back");
  const closeBtns = dialog.querySelectorAll("[data-history-close]");
  const titleEl   = document.getElementById("history-title");
  const subtitle  = document.getElementById("history-subtitle");
  const loadingEl = document.getElementById("history-loading");
  const errorEl   = document.getElementById("history-error");
  const errorText = document.getElementById("history-error-text");
  const retryBtn  = document.getElementById("history-retry");
  const emptyEl   = document.getElementById("history-empty");
  const listEl    = document.getElementById("history-list");
  const threadWrap = document.getElementById("history-thread-wrap");
  const threadEl  = document.getElementById("history-thread");
  const limitNote = document.getElementById("history-limit-note");

  const MESSAGE_LIMIT = 200;
  const LIST_SUBTITLE = "Saved questions and answers, grouped by contract.";

  let opener = null;
  let view = "list";          // "list" | "thread"
  let currentContract = null; // contract shown in thread view
  let requestId = 0;          // ignores responses from superseded requests
  let lastListFocus = null;   // contract name to refocus when going back

  /* ---------- Helpers ---------- */

  function db() {
    return window.SupabaseDB && window.SupabaseDB.configured ? window.SupabaseDB : null;
  }

  function show(state) {
    loadingEl.hidden  = state !== "loading";
    errorEl.hidden    = state !== "error";
    emptyEl.hidden    = state !== "empty";
    listEl.hidden     = state !== "list";
    threadWrap.hidden = state !== "thread";
    dialog.querySelector(".history-body").setAttribute("aria-busy", state === "loading" ? "true" : "false");
  }

  function friendlyError(err) {
    if (!db()) return "Chat history isn't available right now.";
    if (err && (err.kind === "network" || err.kind === "timeout")) {
      return "We couldn't reach the server. Check your connection and try again.";
    }
    return "We couldn't load your chat history. Please try again.";
  }

  function showError(err) {
    console.warn("[history] load failed:", err);
    errorText.textContent = friendlyError(err);
    retryBtn.hidden = false;
    show("error");
  }

  function formatWhen(iso) {
    const d = new Date(iso);
    if (isNaN(d)) return "";
    const now = new Date();
    const time = d.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });
    const sameDay = (a, b) => a.toDateString() === b.toDateString();
    const yesterday = new Date(now); yesterday.setDate(now.getDate() - 1);
    if (sameDay(d, now)) return "Today, " + time;
    if (sameDay(d, yesterday)) return "Yesterday, " + time;
    const opts = { month: "short", day: "numeric" };
    if (d.getFullYear() !== now.getFullYear()) opts.year = "numeric";
    return d.toLocaleDateString(undefined, opts) + ", " + time;
  }

  function plural(n, word) {
    return n + " " + word + (n === 1 ? "" : "s");
  }

  /* ---------- List view ---------- */

  async function loadList() {
    view = "list";
    currentContract = null;
    backBtn.hidden = true;
    titleEl.textContent = "Chat history";
    titleEl.removeAttribute("title");
    subtitle.textContent = LIST_SUBTITLE;
    const id = ++requestId;
    show("loading");
    try {
      if (!db()) throw new Error("Supabase is not configured");
      const rows = await db().listChatContracts({ limit: 100 });
      if (id !== requestId) return;
      renderList(rows || []);
    } catch (err) {
      if (id !== requestId) return;
      showError(err);
    }
  }

  function renderList(rows) {
    listEl.textContent = "";
    if (!rows.length) { show("empty"); return; }
    const current = window.ContractChat && window.ContractChat.getCurrentContractName();
    rows.forEach((row) => {
      const li = document.createElement("li");
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "history-item";
      btn.dataset.contract = row.contract_name;

      const icon = document.createElement("span");
      icon.className = "history-item-icon";
      icon.setAttribute("aria-hidden", "true");
      icon.innerHTML = '<svg viewBox="0 0 24 24" width="16" height="16"><path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z M14 3v5h5"/></svg>';

      const text = document.createElement("span");
      text.className = "history-item-text";
      const name = document.createElement("span");
      name.className = "history-item-name";
      name.textContent = row.contract_name;
      name.title = row.contract_name;
      const meta = document.createElement("span");
      meta.className = "history-item-meta";
      const time = document.createElement("time");
      time.dateTime = row.last_message_at;
      time.textContent = formatWhen(row.last_message_at);
      meta.append(plural(row.question_count, "question") + " · ", time);
      text.append(name, meta);

      btn.append(icon, text);
      if (current && current === row.contract_name) {
        const badge = document.createElement("span");
        badge.className = "badge badge-pending history-item-badge";
        badge.textContent = "Open now";
        btn.append(badge);
      }
      const chev = document.createElement("span");
      chev.className = "history-item-chevron";
      chev.setAttribute("aria-hidden", "true");
      chev.innerHTML = '<svg viewBox="0 0 24 24" width="16" height="16"><path d="M9 6l6 6-6 6"/></svg>';
      btn.append(chev);

      btn.addEventListener("click", () => openThread(row.contract_name));
      li.append(btn);
      listEl.append(li);
    });
    show("list");
    if (lastListFocus) {
      const target = [...listEl.querySelectorAll(".history-item")]
        .find((b) => b.dataset.contract === lastListFocus);
      lastListFocus = null;
      if (target) target.focus();
    }
  }

  /* ---------- Thread view ---------- */

  async function openThread(contractName) {
    view = "thread";
    currentContract = contractName;
    backBtn.hidden = false;
    titleEl.textContent = contractName;
    titleEl.title = contractName;
    subtitle.textContent = "Loading conversation…";
    threadEl.textContent = "";
    const id = ++requestId;
    show("loading");
    titleEl.focus();
    try {
      if (!db()) throw new Error("Supabase is not configured");
      const rows = await db().getChatMessages(contractName, { limit: MESSAGE_LIMIT });
      if (id !== requestId) return;
      renderThread(rows || []);
    } catch (err) {
      if (id !== requestId) return;
      subtitle.textContent = "";
      showError(err);
    }
  }

  function renderThread(rows) {
    threadEl.textContent = "";
    if (!window.ContractChat) {
      // app.js didn't load, so messages can't be drawn; retrying wouldn't help.
      console.warn("[history] window.ContractChat is missing; is app.js loaded before history.js?");
      subtitle.textContent = "";
      errorText.textContent = "Chat history can't be shown right now. Please reload the page.";
      retryBtn.hidden = true;
      show("error");
      return;
    }
    if (!rows.length) {
      subtitle.textContent = "";
      show("empty");
      return;
    }
    rows.forEach((row) => window.ContractChat.renderTurn(threadEl, row));
    const last = rows[rows.length - 1];
    subtitle.textContent = plural(rows.length, "question") + " · last message " + formatWhen(last.created_at).replace(/^(Today|Yesterday)/, (m) => m.toLowerCase());
    limitNote.hidden = rows.length < MESSAGE_LIMIT;
    show("thread");
    const body = dialog.querySelector(".history-body");
    body.scrollTop = 0;
  }

  function goBack() {
    lastListFocus = currentContract;
    loadList();
  }

  /* ---------- Open / close ---------- */

  function open() {
    if (dialog.open) return;
    opener = document.activeElement;
    dialog.showModal();
    loadList(); // always refetch so newly saved messages appear
    titleEl.focus();
  }

  function close() {
    if (dialog.open) dialog.close();
  }

  dialog.addEventListener("close", () => {
    requestId++; // drop any in-flight response
    threadEl.textContent = "";
    if (opener && typeof opener.focus === "function") opener.focus();
  });

  // Esc in a conversation goes back to the list first; Esc on the list closes.
  dialog.addEventListener("cancel", (e) => {
    if (view === "thread") { e.preventDefault(); goBack(); }
  });

  dialog.addEventListener("click", (e) => {
    if (e.target === dialog) close();
  });

  openBtn.addEventListener("click", open);
  backBtn.addEventListener("click", goBack);
  closeBtns.forEach((b) => b.addEventListener("click", close));
  retryBtn.addEventListener("click", () => {
    if (view === "thread" && currentContract) openThread(currentContract);
    else loadList();
  });
})();
