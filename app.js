(function () {
  // Webhook URLs come from config.js (window.APP_CONFIG); see config.example.js.
  const APP_CONFIG = window.APP_CONFIG || {};
  // Ingestion: receives the PDF once, right after upload, and (re)builds the vector store.
  const INGEST_WEBHOOK_URL = APP_CONFIG.INGEST_WEBHOOK_URL || "";
  // Chat: receives only the typed message, once per turn.
  const CHAT_WEBHOOK_URL = APP_CONFIG.CHAT_WEBHOOK_URL || "";
  if (!INGEST_WEBHOOK_URL || !CHAT_WEBHOOK_URL) {
    console.error("[config] INGEST_WEBHOOK_URL / CHAT_WEBHOOK_URL missing. Copy config.example.js to config.js and fill it in.");
  }
  const REQUEST_TIMEOUT_MS = 120000; // indexing and analysis can take a while
  const NOT_FOUND_REPLY = "This information is not mentioned in the contract.";

  const dropZone = document.getElementById("drop-zone");
  const fileInput = document.getElementById("file-input");
  const dropError = document.getElementById("drop-error");
  const viewer = document.getElementById("pdf-viewer");
  const filePill = document.getElementById("file-pill");
  const fileNameEl = document.getElementById("file-name");
  const fileSizeEl = document.getElementById("file-size");
  const uploadBtn = document.getElementById("upload-btn");
  const uploadBtnLabel = document.getElementById("upload-btn-label");
  const statusBadge = document.getElementById("status-badge");

  const messages = document.getElementById("messages");
  const form = document.getElementById("chat-form");
  const input = document.getElementById("chat-input");
  const sendBtn = form.querySelector('button[type="submit"]');
  const chips = document.querySelectorAll(".chip");

  const PLACEHOLDER_READY = input.placeholder;

  let currentUrl = null;
  // "none" (no file yet) | "indexing" | "ready" | "error"
  let ingestState = "none";
  // Bumped on every upload so a slow, older ingestion can't overwrite a newer one.
  let ingestRun = 0;
  let waitingForReply = false;
  // Display name of the loaded contract; also the key chat history is saved under.
  let currentContractName = null;

  // "Master_Services_Agreement.pdf" → "Master_Services_Agreement"
  function contractNameFromFile(fileName) {
    const name = String(fileName || "").replace(/\.[^./\\]+$/, "").trim();
    return name || "Untitled contract";
  }

  /* ---------- File upload ---------- */

  function isPdf(file) {
    return file && (file.type === "application/pdf" || /\.pdf$/i.test(file.name));
  }

  function formatSize(bytes) {
    if (bytes < 1024) return bytes + " B";
    if (bytes < 1024 * 1024) return Math.round(bytes / 1024) + " KB";
    return (bytes / (1024 * 1024)).toFixed(1) + " MB";
  }

  function setBadge(text, variant) {
    statusBadge.textContent = text;
    statusBadge.className = "badge badge-" + variant;
  }

  function loadFile(file) {
    if (!file) return;
    if (!isPdf(file)) {
      dropError.textContent = "That file isn't a PDF. Please choose a .pdf file.";
      return;
    }
    dropError.textContent = "";

    if (currentUrl) URL.revokeObjectURL(currentUrl);
    currentUrl = URL.createObjectURL(file);

    // Show the PDF in the left panel using the browser's built-in viewer.
    viewer.src = currentUrl;
    viewer.hidden = false;
    dropZone.hidden = true;

    currentContractName = contractNameFromFile(file.name);
    fileNameEl.textContent = file.name;
    fileSizeEl.textContent = "· " + formatSize(file.size);
    filePill.hidden = false;
    uploadBtnLabel.textContent = "Replace contract";

    ingest(file);
  }

  async function ingest(file) {
    const run = ++ingestRun;
    ingestState = "indexing";
    setBadge("Indexing…", "pending");
    updateChatAvailability();

    // Earlier questions about a contract with this name go above the new session.
    loadPriorHistory(currentContractName, run);

    const content = createMessage("assistant");
    renderStatus(content, "Indexing contract…");
    scrollToBottom();

    const body = new FormData();
    body.append("data", file, file.name);

    // A newer upload took over while this one was in flight: retire its status bubble.
    const superseded = () =>
      content.replaceChildren(el("div", "bubble", file.name + " was replaced by a newer upload."));

    try {
      await postForm(INGEST_WEBHOOK_URL, body, "indexing service");
      if (run !== ingestRun) return superseded();
      ingestState = "ready";
      setBadge("Ready", "active");
      content.replaceChildren(
        el("div", "bubble", "I've indexed " + file.name + ". Ask me anything about it.")
      );
    } catch (err) {
      if (run !== ingestRun) return superseded();
      ingestState = "error";
      setBadge("Indexing failed", "error");
      renderError(
        content,
        "Couldn't index " + file.name + ". " + err.message +
          " Use “Replace contract” to upload it again."
      );
    } finally {
      if (run === ingestRun) {
        updateChatAvailability();
        scrollToBottom();
      }
    }
  }

  function openPicker() {
    fileInput.value = "";
    fileInput.click();
  }

  dropZone.addEventListener("click", openPicker);
  dropZone.addEventListener("keydown", (e) => {
    if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      openPicker();
    }
  });
  uploadBtn.addEventListener("click", openPicker);
  fileInput.addEventListener("change", () => loadFile(fileInput.files[0]));

  ["dragenter", "dragover"].forEach((type) =>
    dropZone.addEventListener(type, (e) => {
      e.preventDefault();
      dropZone.classList.add("dragover");
    })
  );
  ["dragleave", "drop"].forEach((type) =>
    dropZone.addEventListener(type, (e) => {
      e.preventDefault();
      dropZone.classList.remove("dragover");
    })
  );
  dropZone.addEventListener("drop", (e) => loadFile(e.dataTransfer.files[0]));

  // Stop the browser from opening a PDF dropped outside the drop zone.
  window.addEventListener("dragover", (e) => e.preventDefault());
  window.addEventListener("drop", (e) => e.preventDefault());

  /* ---------- Chat rendering ---------- */

  function scrollToBottom() {
    messages.scrollTop = messages.scrollHeight;
  }

  // Returns the content column for a new message row (appended to `parent`).
  function createMessage(role, parent = messages) {
    const row = document.createElement("div");
    row.className = "message " + role;
    if (role !== "user") {
      const avatar = document.createElement("div");
      avatar.className = "avatar";
      avatar.setAttribute("aria-hidden", "true");
      avatar.textContent = "CR";
      row.appendChild(avatar);
    }
    const content = document.createElement("div");
    content.className = "message-content";
    row.appendChild(content);
    parent.appendChild(row);
    return content;
  }

  function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text != null) node.textContent = text; // textContent: never render webhook text as HTML
    return node;
  }

  function addMessage(role, text) {
    createMessage(role).appendChild(el("div", "bubble", text));
    scrollToBottom();
  }

  function renderTyping(content) {
    const bubble = el("div", "bubble");
    bubble.innerHTML =
      '<span class="typing" aria-label="Assistant is typing"><span></span><span></span><span></span></span>';
    content.appendChild(bubble);
  }

  // A bubble with the typing dots followed by a short status label.
  function renderStatus(content, text) {
    const bubble = el("div", "bubble status-bubble");
    bubble.innerHTML = '<span class="typing" aria-hidden="true"><span></span><span></span><span></span></span>';
    bubble.appendChild(el("span", null, text));
    content.replaceChildren(bubble);
  }

  function renderAnswer(content, answer) {
    content.replaceChildren(el("div", "bubble", answer.response));

    if (answer.citation.length) {
      const sources = el("div", "sources");
      sources.appendChild(
        el("span", "meta-label", answer.citation.length === 1 ? "Citation" : "Citations")
      );
      const list = el("ol", "citation-list");
      answer.citation.forEach((c) => list.appendChild(el("li", "citation", c)));
      sources.appendChild(list);
      content.appendChild(sources);
    }

    if (answer.reasoning) {
      const reasoning = el("div", "reasoning");
      reasoning.appendChild(el("span", "meta-label", "Reasoning"));
      reasoning.appendChild(el("p", null, answer.reasoning));
      content.appendChild(reasoning);
    }
  }

  function renderError(content, text) {
    content.closest(".message").classList.add("error");
    content.replaceChildren(el("div", "bubble", text));
  }

  // Renders one saved question + answer with the same components as a live turn.
  function renderTurn(parent, row) {
    createMessage("user", parent).appendChild(el("div", "bubble", row.question));
    renderAnswer(createMessage("assistant", parent), {
      response: row.response,
      citation: Array.isArray(row.citation) ? row.citation : [],
      reasoning: row.reasoning || "",
    });
  }

  // "Earlier conversation · 3 questions" divider between saved and new turns.
  function historyDivider(text) {
    const divider = el("div", "history-divider");
    divider.setAttribute("role", "separator");
    divider.appendChild(el("span", "history-divider-label", text));
    return divider;
  }

  /* ---------- Saved chat history (Supabase) ---------- */

  // Fire-and-forget: saving must never block, delay or break the chat.
  function saveTurn(contractName, question, answer) {
    try {
      const db = window.SupabaseDB;
      if (!db || !db.configured) return;
      db.insertChatMessage({
        contract_name: contractName || "Untitled contract",
        question,
        response: answer.response,
        citation: answer.citation.length ? answer.citation : null,
        reasoning: answer.reasoning || null,
      }).catch((err) => console.warn("[chat history] save failed", err));
    } catch (err) {
      console.warn("[chat history] save failed", err);
    }
  }

  // Shows earlier turns for this contract above the new session. Silent on failure.
  async function loadPriorHistory(contractName, run) {
    const db = window.SupabaseDB;
    if (!db || !db.configured || !contractName) return;

    const block = el("div", "prior-history");
    block.setAttribute("aria-label", "Earlier conversation about " + contractName);
    block.hidden = true;
    messages.appendChild(block);

    try {
      const rows = await db.getChatMessages(contractName);
      if (run !== ingestRun || !rows.length) return block.remove();
      const n = rows.length;
      block.appendChild(historyDivider("Earlier conversation · " + n + (n === 1 ? " question" : " questions")));
      rows.forEach((row) => renderTurn(block, row));
      block.appendChild(historyDivider("New session"));
      block.hidden = false;
      scrollToBottom();
    } catch (err) {
      block.remove();
      console.warn("[chat history] could not load earlier messages", err);
    }
  }

  // Shared with history.js so saved conversations look identical to live ones.
  window.ContractChat = {
    renderTurn,
    getCurrentContractName: () => currentContractName,
  };

  /* ---------- Webhooks ---------- */

  // POSTs form-data with a timeout; returns the Response or throws a friendly Error.
  async function postForm(url, body, serviceName) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
    let res;
    try {
      res = await fetch(url, { method: "POST", body, signal: controller.signal });
    } catch (err) {
      if (err.name === "AbortError") throw new Error("The request timed out. Please try again.");
      throw new Error(
        "Couldn't reach the " + serviceName + ". Check your connection, and that the n8n workflow is listening."
      );
    } finally {
      clearTimeout(timer);
    }
    if (!res.ok) {
      throw new Error("The " + serviceName + " returned an error (HTTP " + res.status + ").");
    }
    return res;
  }

  // Checks the webhook's JSON and normalises it to {response, citation[], reasoning}.
  function parseAnswer(data) {
    if (Array.isArray(data) && data.length === 1) data = data[0]; // n8n sometimes wraps items
    if (!data || typeof data !== "object" || typeof data.response !== "string") {
      throw new Error("The webhook returned an unexpected format.");
    }
    const citation = Array.isArray(data.citation)
      ? data.citation.filter((c) => typeof c === "string" && c.trim())
      : [];
    const reasoning = typeof data.reasoning === "string" ? data.reasoning.trim() : "";
    return { response: data.response.trim() || NOT_FOUND_REPLY, citation, reasoning };
  }

  async function askWebhook(message) {
    const body = new FormData();
    body.append("message", message);

    const res = await postForm(CHAT_WEBHOOK_URL, body, "contract assistant");
    let data;
    try {
      data = await res.json();
    } catch (_) {
      throw new Error("The webhook response wasn't valid JSON.");
    }
    return parseAnswer(data);
  }

  /* ---------- Chat availability ---------- */

  // Chat works only once the current contract is indexed, and one question at a time.
  function updateChatAvailability() {
    const ready = ingestState === "ready";
    const canSend = ready && !waitingForReply;
    input.disabled = !ready;
    sendBtn.disabled = !canSend;
    chips.forEach((c) => (c.disabled = !canSend));
    input.placeholder =
      ingestState === "indexing" ? "Indexing contract…"
      : ready ? PLACEHOLDER_READY
      : "Upload a contract to start asking questions";
  }

  function setBusy(busy) {
    waitingForReply = busy;
    updateChatAvailability();
  }

  async function send(text) {
    text = text.trim();
    if (!text || waitingForReply || ingestState !== "ready") return;
    const contractName = currentContractName; // the contract this question is about

    addMessage("user", text);
    input.value = "";
    autoResize();

    setBusy(true);
    const content = createMessage("assistant");
    renderTyping(content);
    scrollToBottom();

    try {
      const answer = await askWebhook(text);
      renderAnswer(content, answer);
      saveTurn(contractName, text, answer); // after display; never awaited
    } catch (err) {
      renderError(content, err.message);
    } finally {
      setBusy(false);
      scrollToBottom();
    }
  }

  /* ---------- Input ---------- */

  function autoResize() {
    input.style.height = "auto";
    input.style.height = input.scrollHeight + "px";
  }

  form.addEventListener("submit", (e) => {
    e.preventDefault();
    send(input.value);
  });

  // Enter sends, Shift+Enter adds a new line.
  input.addEventListener("keydown", (e) => {
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      form.requestSubmit();
    }
  });
  input.addEventListener("input", autoResize);

  chips.forEach((chip) => chip.addEventListener("click", () => send(chip.textContent)));

  updateChatAvailability();
})();
