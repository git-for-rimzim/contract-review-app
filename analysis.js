/* Contract analysis: the Key Legal Terms and Risk Analysis tabs, the Review Contract
   wizard, and the Original AI Reasoning drawer.
   All content comes from ANALYSIS_DATA.getAnalysis() (analysis-data.js), and nothing is
   stored: a new upload or a page reload clears it. */
(function () {
  const DATA = window.ANALYSIS_DATA;
  const PDF = window.ContractPdf;
  const $ = (id) => document.getElementById(id);

  const MIN_ANALYSING_MS = 1200; // long enough that "Analysing…" doesn't just flash

  const ICONS = {
    chevron: "M6 9l6 6 6-6",
    pin: "M12 21s-6.5-5.7-6.5-11a6.5 6.5 0 0 1 13 0c0 5.3-6.5 11-6.5 11z M12 12.5a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5z",
    sparkle: "M12 3l1.9 5.6a2.4 2.4 0 0 0 1.5 1.5L21 12l-5.6 1.9a2.4 2.4 0 0 0-1.5 1.5L12 21l-1.9-5.6a2.4 2.4 0 0 0-1.5-1.5L3 12l5.6-1.9a2.4 2.4 0 0 0 1.5-1.5z",
  };

  let fileName = "";
  let analysis = null;      // {keyTerms, riskItems, createdOn, playbook}
  let analysisRun = 0;      // bumped to drop results that belong to a replaced contract
  let choices = defaultChoices(); // what the wizard last confirmed

  function defaultChoices() {
    return {
      terms: new Set(DATA.termCategories.flatMap((c) => c.terms.map((t) => t.id))),
      contractType: DATA.contractTypes[0].id,
      playbookId: DATA.playbooks[0].id,
    };
  }

  /* ---------- Small helpers ---------- */

  function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text != null) node.textContent = text; // textContent: data is never rendered as HTML
    return node;
  }

  function icon(name, size) {
    const NS = "http://www.w3.org/2000/svg";
    const svg = document.createElementNS(NS, "svg");
    svg.setAttribute("viewBox", "0 0 24 24");
    svg.setAttribute("width", size);
    svg.setAttribute("height", size);
    svg.setAttribute("aria-hidden", "true");
    const path = document.createElementNS(NS, "path");
    path.setAttribute("d", ICONS[name]);
    svg.appendChild(path);
    return svg;
  }

  function button(className, text, onClick) {
    const b = el("button", className, text);
    b.type = "button";
    b.addEventListener("click", onClick);
    return b;
  }

  const matches = (query, ...texts) => {
    const q = query.trim().toLowerCase();
    return !q || texts.some((t) => String(t || "").toLowerCase().includes(q));
  };

  const plural = (n, one, many) => n + " " + (n === 1 ? one : many || one + "s");
  const unique = (list) => [...new Set(list)];

  // Keeps Tab inside a dialog (the browser alone would also let it reach the address bar).
  function trapFocus(dialog) {
    dialog.addEventListener("keydown", (e) => {
      if (e.key !== "Tab") return;
      const items = [...dialog.querySelectorAll("button, input, select, textarea, a[href]")]
        .filter((n) => !n.disabled && n.tabIndex >= 0 && n.offsetParent !== null);
      if (!items.length) return;
      const first = items[0], last = items[items.length - 1], active = document.activeElement;
      if (e.shiftKey && (active === first || !items.includes(active))) { e.preventDefault(); last.focus(); }
      else if (!e.shiftKey && active === last) { e.preventDefault(); first.focus(); }
    });
  }

  function openDialog(dialog, focusTarget) {
    const opener = document.activeElement;
    dialog.addEventListener("close", () => {
      if (opener && opener.isConnected && opener.offsetParent !== null) opener.focus();
    }, { once: true });
    dialog.showModal();
    focusTarget.focus();
  }

  /* ---------- Tabs ---------- */

  const tabBar = $("review-tabs");
  const tabs = [...tabBar.querySelectorAll(".tab")];

  function selectTab(tab, focus) {
    tabs.forEach((t) => {
      const on = t === tab;
      t.setAttribute("aria-selected", String(on));
      t.tabIndex = on ? 0 : -1;
      // Hidden with "visibility", so the chat keeps its size and scroll position.
      $(t.getAttribute("aria-controls")).toggleAttribute("data-inactive", !on);
    });
    if (focus) tab.focus();
  }

  tabs.forEach((tab, i) => {
    tab.addEventListener("click", () => selectTab(tab));
    tab.addEventListener("keydown", (e) => {
      const next = { ArrowRight: i + 1, ArrowLeft: i - 1, Home: 0, End: tabs.length - 1 }[e.key];
      if (next === undefined) return;
      e.preventDefault();
      selectTab(tabs[(next + tabs.length) % tabs.length], true);
    });
  });

  function setState(state) {
    document.querySelectorAll(".analysis-state").forEach((n) => { n.hidden = n.dataset.state !== state; });
  }

  /* ---------- New contract: start again ---------- */

  document.addEventListener("contract:loaded", (e) => {
    fileName = e.detail.fileName;
    analysisRun++;
    analysis = null;
    choices = defaultChoices();
    if (wizard.open) wizard.close();
    if (summary.open) summary.close();
    closeDrawer(false);
    $("terms-search").value = $("risk-search").value = "";
    riskFilter = null;
    $("terms-list").replaceChildren();
    $("risk-list").replaceChildren();
    setSampleNote(false);
    setState("empty");
    tabBar.hidden = false;
    selectTab(tabs[0]);
  });

  /* ---------- Running the analysis ---------- */

  async function runAnalysis() {
    const run = ++analysisRun;
    const playbook = DATA.playbooks.find((p) => p.id === choices.playbookId);
    closeDrawer(false);
    setState("loading");
    try {
      const [result] = await Promise.all([
        Promise.resolve(DATA.getAnalysis([...choices.terms], playbook)).then(checkPages),
        new Promise((done) => setTimeout(done, MIN_ANALYSING_MS)),
      ]);
      if (run !== analysisRun) return;
      analysis = { ...result, playbook, createdOn: new Date() };
      riskFilter = null;
      $("terms-search").value = $("risk-search").value = "";
      renderTerms();
      renderRisks();
      setSampleNote(result.isOtherContract);
      setState("results");
    } catch (err) {
      if (run !== analysisRun) return;
      console.error("[analysis] failed:", err);
      setState("error");
    }
  }

  // The sample was written from one particular contract. If the open PDF isn't that one, say so
  // for as long as the results are showing: the answers would be wrong for it.
  function setSampleNote(isOtherContract) {
    document.querySelectorAll("[data-sample-note]").forEach((n) => {
      n.textContent = isOtherContract ? "Written for a different contract. Don't rely on it." : "Example content, not AI output";
      n.classList.toggle("sample-warning", isOtherContract);
    });
  }

  // Page numbers are only useful if they're right for the PDF that is open, so every clause
  // is looked up first and its page corrected to where the text really is.
  async function checkPages(result) {
    let clausesTotal = 0, clausesFound = 0;
    for (const item of [...result.keyTerms, ...result.riskItems]) {
      const moved = new Map();
      for (const cite of item.citations || []) {
        const hit = await PDF.locate({ text: cite.text, page: cite.page, topics: item.searchTerms });
        clausesTotal++;
        if (!hit) continue;
        if (hit.kind === "exact") clausesFound++;
        if (!moved.has(cite.page)) moved.set(cite.page, hit.page);
        cite.page = hit.page;
      }
      const fix = (p) => (moved.has(p) ? moved.get(p) : p);
      if (item.pages) item.pages = unique(item.pages.map(fix));
      if (item.page) item.page = fix(item.page);
    }
    return { ...result, isOtherContract: PDF.isReadable() && clausesFound < clausesTotal / 2 };
  }

  document.querySelectorAll("[data-review-contract]").forEach((b) => b.addEventListener("click", () => openWizard("edit")));
  document.querySelectorAll("[data-analysis-retry]").forEach((b) => b.addEventListener("click", runAnalysis));

  /* ---------- Jump to a clause ---------- */

  async function showClause(item, page, cite) {
    const target = cite || (item.citations || []).find((c) => c.page === page) || (item.citations || [])[0] || {};
    const outcome = await PDF.goTo({ text: target.text, page, topics: item.searchTerms });
    if (outcome === "topic") PDF.toast("This sample clause isn't in your contract. Showing the closest passage on the same topic.");
    if (outcome === "missing") PDF.toast("This sample clause isn't in your contract, so there is nothing to highlight.");
    if (outcome === "no-text") PDF.toast("This PDF is a scan without readable text, so clauses can't be highlighted.");
  }

  /* ---------- Accordion ---------- */

  let nextId = 0;
  function accordionItem(header, buildBody) {
    const li = el("li", "acc");
    const id = "acc-" + ++nextId;
    const heading = el("h3", "acc-heading");
    const toggle = button("acc-toggle", null, () => {
      const open = toggle.getAttribute("aria-expanded") !== "true";
      toggle.setAttribute("aria-expanded", String(open));
      body.hidden = !open;
      if (open && !body.childElementCount) buildBody(body);
    });
    toggle.setAttribute("aria-expanded", "false");
    toggle.setAttribute("aria-controls", id);
    toggle.append(...header, icon("chevron", 16));
    heading.appendChild(toggle);
    const body = el("div", "acc-body");
    body.id = id;
    body.hidden = true;
    li.append(heading, body);
    return li;
  }

  /* ---------- Key Legal Terms ---------- */

  const termsList = $("terms-list");

  function renderTerms() {
    termsList.replaceChildren(...analysis.keyTerms.map((term) => {
      const value = el("span", "acc-value", term.value);
      const li = accordionItem([el("span", "acc-name", term.name), value], (body) => termBody(body, term, value));
      li.dataset.id = term.id;
      return li;
    }));
    filterTerms();
  }

  function termBody(body, term, valueEl) {
    const clause = el("div");
    showClauseValue();

    const pages = el("div");
    pages.appendChild(el("span", "meta-label", "Page number"));
    const chips = el("div", "page-chips");
    term.pages.forEach((page) => {
      const chip = button("page-chip", String(page), () => showClause(term, page));
      chip.setAttribute("aria-label", "Go to page " + page + " and highlight " + term.name);
      chips.appendChild(chip);
    });
    pages.appendChild(chips);

    const why = button("btn btn-secondary btn-sm", "View Justification", () => openDrawer(term, "term"));
    body.append(clause, pages, why);

    function showClauseValue(focusEdit) {
      const label = el("span", "meta-label", "Clause value");
      const row = el("div", "acc-row");
      const edit = button("link-btn", "Edit", editClauseValue);
      edit.setAttribute("aria-label", "Edit " + term.name);
      row.append(label, edit);
      if (term.edited) label.appendChild(el("span", "badge badge-pending edited-badge", "Edited by you"));
      clause.replaceChildren(row, el("p", "acc-text", term.clauseValue));
      if (focusEdit) edit.focus();
    }

    function editClauseValue() {
      const form = el("form", "edit-form");
      const short = field("Value", "input", term.value);
      const full = field("Clause value", "textarea", term.clauseValue);
      form.append(short.wrap, full.wrap, editButtons(() => showClauseValue(true)));
      form.addEventListener("submit", (e) => {
        e.preventDefault();
        const v = short.input.value.trim(), c = full.input.value.trim();
        const empty = !v ? short : !c ? full : null;
        if (empty) return empty.fail("Enter a value before saving.");
        if (v !== term.value || c !== term.clauseValue) term.edited = true;
        term.value = valueEl.textContent = v;
        term.clauseValue = c;
        showClauseValue(true);
      });
      cancelOnEsc(form, () => showClauseValue(true));
      clause.replaceChildren(form);
      short.input.focus();
    }
  }

  function field(labelText, kind, value) {
    const id = "edit-" + ++nextId;
    const wrap = el("div", "field");
    const label = el("label", "field-label", labelText);
    label.htmlFor = id;
    const input = el(kind, kind === "textarea" ? "input textarea" : "input");
    input.id = id;
    input.value = value;
    const error = el("p", "field-error");
    error.id = id + "-error";
    error.hidden = true;
    input.setAttribute("aria-describedby", error.id);
    input.addEventListener("input", () => { error.hidden = true; input.removeAttribute("aria-invalid"); });
    wrap.append(label, input, error);
    return {
      wrap, input,
      fail(text) {
        error.textContent = text;
        error.hidden = false;
        input.setAttribute("aria-invalid", "true");
        input.focus();
      },
    };
  }

  function editButtons(onCancel) {
    const row = el("div", "edit-actions");
    const save = el("button", "btn btn-primary btn-sm", "Save");
    save.type = "submit";
    row.append(save, button("btn btn-secondary btn-sm", "Cancel", onCancel));
    return row;
  }

  function cancelOnEsc(form, cancel) {
    form.addEventListener("keydown", (e) => {
      if (e.key !== "Escape") return;
      e.preventDefault();
      e.stopPropagation(); // the first Esc leaves the edit, not the drawer
      cancel();
    });
  }

  function filterTerms() {
    const query = $("terms-search").value;
    let shown = 0;
    analysis.keyTerms.forEach((term, i) => {
      const hit = matches(query, term.name, term.value, term.clauseValue);
      termsList.children[i].hidden = !hit;
      if (hit) shown++;
    });
    $("terms-none").hidden = shown > 0;
    $("terms-none").textContent = shown ? "" : "No key terms match “" + query.trim() + "”.";
  }
  $("terms-search").addEventListener("input", filterTerms);

  /* ---------- Risk Analysis ---------- */

  const riskList = $("risk-list");
  const STATUS = {
    risk: { label: "Risk", badge: "badge-error", chip: $("filter-risk") },
    favourable: { label: "Favourable", badge: "badge-active", chip: $("filter-favourable") },
  };
  let riskFilter = null; // null | "risk" | "favourable"

  function renderRisks() {
    riskList.replaceChildren(...analysis.riskItems.map((item) => {
      const status = STATUS[item.status];
      const li = accordionItem(
        [el("span", "acc-name", item.title), el("span", "badge " + status.badge, status.label)],
        (body) => riskBody(body, item)
      );
      li.dataset.id = item.id;
      return li;
    }));
    Object.entries(STATUS).forEach(([key, s]) => {
      const n = analysis.riskItems.filter((r) => r.status === key).length;
      s.chip.querySelector(".filter-count").textContent = n;
      s.chip.disabled = !n;
    });
    filterRisks();
  }

  function riskBody(body, item) {
    const actions = el("div", "round-actions");
    const pin = button("round-btn", null, () => showClause(item, item.page));
    pin.setAttribute("aria-label", "Show in contract, page " + item.page);
    pin.title = "Show in contract (page " + item.page + ")";
    pin.appendChild(icon("pin", 18));
    const why = button("round-btn", null, () => openDrawer(item, "risk"));
    why.setAttribute("aria-label", "View AI reasoning");
    why.title = "View AI reasoning";
    why.appendChild(icon("sparkle", 18));
    actions.append(pin, why);
    body.append(el("span", "topic-pill", item.topic), el("p", "acc-text", item.explanation), actions);
  }

  function filterRisks() {
    const query = $("risk-search").value;
    let shown = 0;
    analysis.riskItems.forEach((item, i) => {
      const hit = (!riskFilter || item.status === riskFilter) && matches(query, item.title, item.topic, item.explanation);
      riskList.children[i].hidden = !hit;
      if (hit) shown++;
    });
    Object.entries(STATUS).forEach(([key, s]) => s.chip.setAttribute("aria-pressed", String(riskFilter === key)));
    $("risk-none").hidden = shown > 0;
    $("risk-none").textContent = shown ? "" : query.trim() ? "No items match “" + query.trim() + "”." : "No items to show.";
  }
  $("risk-search").addEventListener("input", filterRisks);
  Object.entries(STATUS).forEach(([key, s]) => s.chip.addEventListener("click", () => {
    riskFilter = riskFilter === key ? null : key; // a second click shows everything again
    filterRisks();
  }));
  $("view-playbook").addEventListener("click", () => openWizard("view"));

  /* ---------- Original AI Reasoning drawer ---------- */

  const drawer = $("reasoning-drawer"), drawerBody = $("drawer-body"), shell = $("review-shell");
  const drawerEdit = $("drawer-edit");
  let drawerOpener = null, drawerItem = null, drawerKey = null, closeTimer = null;

  function openDrawer(item, kind) {
    clearTimeout(closeTimer);
    drawerOpener = document.activeElement;
    drawerItem = item;
    drawerKey = kind === "term" ? "justification" : "reasoning";
    $("drawer-created").textContent = "Created on " + analysis.createdOn.toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
    renderDrawer(kind);
    drawer.hidden = false;
    drawer.offsetWidth; // apply the start position so the slide-in runs
    drawer.classList.add("drawer-open");
    drawerBody.scrollTop = 0;
    shell.inert = true;
    $("drawer-back").focus({ preventScroll: true });
  }

  function closeDrawer(returnFocus) {
    if (!drawerItem) return;
    drawerItem = null;
    shell.inert = false;
    drawer.classList.remove("drawer-open");
    closeTimer = setTimeout(() => { drawer.hidden = true; }, 200);
    if (returnFocus && drawerOpener && drawerOpener.isConnected) drawerOpener.focus({ preventScroll: true });
  }

  function card(label, tone, content) {
    const box = el("section", "reason-card");
    box.append(el("span", "reason-tag reason-tag-" + tone, label), content);
    return box;
  }

  function renderDrawer(kind) {
    const item = drawerItem;
    const meta = el("div", "drawer-meta");
    meta.append(el("span", "badge badge-pending", "AI Reasoning"), el("span", "badge badge-muted", "Sample analysis"));
    const docName = el("span", "drawer-doc truncate", fileName);
    docName.title = fileName;
    meta.append(docName, el("span", "drawer-clause", "Clause: " + (kind === "term" ? item.name : item.topic)));

    const reasoning = card("Reasoning", "red", el("p", "acc-text", item[drawerKey]));
    reasoning.id = "drawer-reasoning";

    const cites = el("ul", "drawer-cites");
    (item.citations || []).forEach((c) => {
      const b = button("cite-btn", null, () => showClause(item, c.page, c));
      b.append(el("span", "cite-page", "Page " + c.page + ": "), el("span", null, "“" + c.text + "”"));
      const li = el("li");
      li.appendChild(b);
      cites.appendChild(li);
    });

    const parts = [meta, card("Answer", "blue", el("p", "acc-text", kind === "term" ? item.clauseValue : item.answer)), el("span", "meta-label ai-label"), reasoning];
    if (cites.childElementCount) parts.push(card("Citations", "green", cites));
    if (item.consequences) parts.push(card("Consequences", "red", el("p", "acc-text", item.consequences)));
    if (item.solution) parts.push(card("Solution", "green", el("p", "acc-text", item.solution)));
    drawerBody.replaceChildren(...parts);
    showAiLabel();
    drawerEdit.disabled = false;
  }

  function showAiLabel() {
    drawerBody.querySelector(".ai-label").textContent = drawerItem.reasoningEdited ? "AI generated, edited by you" : "AI generated";
  }

  drawerEdit.addEventListener("click", () => {
    const item = drawerItem, key = drawerKey;
    const box = $("drawer-reasoning");
    const text = box.querySelector(".acc-text");
    drawerEdit.disabled = true;
    const form = el("form", "edit-form");
    const area = field("Reasoning", "textarea", item[key]);
    area.input.rows = 6;
    area.wrap.querySelector("label").classList.add("visually-hidden"); // the card already says "Reasoning"
    const done = () => { form.replaceWith(text); drawerEdit.disabled = false; drawerEdit.focus(); };
    form.append(area.wrap, editButtons(done));
    form.addEventListener("submit", (e) => {
      e.preventDefault();
      const next = area.input.value.trim();
      if (!next) return area.fail("Enter the reasoning before saving.");
      if (next !== item[key]) item.reasoningEdited = true;
      item[key] = text.textContent = next;
      showAiLabel();
      done();
    });
    cancelOnEsc(form, done);
    text.replaceWith(form);
    area.input.focus();
  });

  $("drawer-back").addEventListener("click", () => closeDrawer(true));
  document.addEventListener("keydown", (e) => {
    if (e.key !== "Escape" || e.defaultPrevented || !drawerItem || document.querySelector("dialog[open]")) return;
    e.preventDefault();
    closeDrawer(true);
  });

  /* ---------- Review Contract wizard ---------- */

  const wizard = $("wizard");
  const primaryBtn = $("wizard-primary"), secondaryBtn = $("wizard-secondary");
  const typeSelects = [...wizard.querySelectorAll("[data-contract-type]")];
  const playbookSelect = $("wizard-playbook");
  let draft = null;        // choices being edited; only kept when Start Analysis is clicked
  let wizardStep = 1, readOnly = false;
  let categoryId = null, clauseId = null;

  trapFocus(wizard);

  function openWizard(purpose) {
    readOnly = purpose === "view";
    draft = { ...choices, terms: new Set(choices.terms) };
    categoryId = DATA.termCategories[0].id;
    clauseId = null;
    $("category-search").value = $("clause-search").value = "";
    $("wizard-title").textContent = readOnly ? "Playbook" : "Review Contract";
    $("wizard-file").textContent = $("wizard-file").title = fileName;
    $("wizard-steps").hidden = readOnly;
    typeSelects.forEach((s) => { fillSelect(s, DATA.contractTypes, draft.contractType); s.disabled = readOnly; });
    playbookSelect.disabled = readOnly;
    fillPlaybooks();
    showStep(readOnly ? 2 : 1);
    openDialog(wizard, $("wizard-title"));
  }

  function fillSelect(select, options, value) {
    select.replaceChildren(...options.map((o) => {
      const option = el("option", null, o.name);
      option.value = o.id;
      return option;
    }));
    select.value = value;
  }

  function fillPlaybooks() {
    const list = DATA.playbooks.filter((p) => p.contractType === draft.contractType);
    if (!list.some((p) => p.id === draft.playbookId)) draft.playbookId = list[0].id;
    fillSelect(playbookSelect, list, draft.playbookId);
  }

  function showStep(step) {
    wizardStep = step;
    $("wizard-step-1").hidden = step !== 1;
    $("wizard-step-2").hidden = step !== 2;
    [...$("wizard-steps").children].forEach((li, i) => {
      li.classList.toggle("step-current", i + 1 === step);
      li.classList.toggle("step-done", i + 1 < step);
      if (i + 1 === step) li.setAttribute("aria-current", "step"); else li.removeAttribute("aria-current");
    });
    secondaryBtn.hidden = readOnly;
    secondaryBtn.textContent = step === 1 ? "Cancel" : "Back";
    primaryBtn.textContent = readOnly ? "Close" : step === 1 ? "Continue" : "Start Analysis";
    if (step === 1) { renderCategories(); renderTermOptions(); } else renderClauses();
    updateFooter();
  }

  function updateFooter() {
    const n = draft.terms.size;
    primaryBtn.disabled = !readOnly && n === 0;
    $("wizard-count").textContent = readOnly ? "" : n ? plural(n, "key term") + " selected" : "Select at least one key term to continue.";
  }

  function optionButton(text, selected, onClick, count) {
    const li = el("li");
    const b = button("option", null, onClick);
    b.appendChild(el("span", "option-name", text));
    if (count) b.appendChild(el("span", "option-count", count));
    if (selected) b.setAttribute("aria-current", "true");
    li.appendChild(b);
    return li;
  }

  const countOn = (category) => category.terms.filter((t) => draft.terms.has(t.id)).length;

  function renderCategories() {
    const query = $("category-search").value;
    const list = DATA.termCategories.filter((c) => matches(query, c.name, ...c.terms.map((t) => t.name)));
    // While searching, keep the right-hand side on something that is still listed.
    if (list.length && !list.some((c) => c.id === categoryId)) { categoryId = list[0].id; renderTermOptions(); }
    $("category-list").replaceChildren(...list.map((c) =>
      optionButton(c.name, c.id === categoryId, () => {
        categoryId = c.id;
        renderCategories();
        renderTermOptions();
        $("category-list").querySelector("[aria-current]").focus();
      }, countOn(c) + "/" + c.terms.length)));
    $("category-none").hidden = list.length > 0;
  }

  function renderTermOptions() {
    const category = DATA.termCategories.find((c) => c.id === categoryId);
    $("category-title").textContent = category.name;
    $("term-options").replaceChildren(...category.terms.map((t) => {
      const label = el("label", "check-row");
      const box = el("input", "checkbox");
      box.type = "checkbox";
      box.checked = draft.terms.has(t.id);
      box.addEventListener("change", () => {
        if (box.checked) draft.terms.add(t.id); else draft.terms.delete(t.id);
        syncCounts(category);
      });
      label.append(box, el("span", null, t.name));
      return label;
    }));
    syncCounts(category);
  }

  function syncCounts(category) {
    $("enable-all").checked = countOn(category) === category.terms.length;
    renderCategories();
    updateFooter();
  }

  $("enable-all").addEventListener("change", (e) => {
    const category = DATA.termCategories.find((c) => c.id === categoryId);
    category.terms.forEach((t) => (e.target.checked ? draft.terms.add(t.id) : draft.terms.delete(t.id)));
    renderTermOptions();
  });
  $("category-search").addEventListener("input", renderCategories);

  function renderClauses() {
    const playbook = DATA.playbooks.find((p) => p.id === draft.playbookId);
    const query = $("clause-search").value;
    const list = playbook.clauseIds.filter((id) => matches(query, DATA.clauses[id].name, DATA.clauses[id].standard));
    if (!playbook.clauseIds.includes(clauseId)) clauseId = playbook.clauseIds[0];
    if (list.length && !list.includes(clauseId)) clauseId = list[0];
    $("clause-list").replaceChildren(...list.map((id) =>
      optionButton(DATA.clauses[id].name, id === clauseId, () => {
        clauseId = id;
        renderClauses();
        $("clause-list").querySelector("[aria-current]").focus();
      })));
    $("clause-none").hidden = list.length > 0;
    $("clause-title").textContent = DATA.clauses[clauseId].name;
    $("clause-text").textContent = DATA.clauses[clauseId].standard;
  }

  typeSelects.forEach((select) => select.addEventListener("change", () => {
    draft.contractType = select.value;
    typeSelects.forEach((s) => { s.value = draft.contractType; });
    fillPlaybooks();
    if (wizardStep === 2) renderClauses();
  }));
  playbookSelect.addEventListener("change", () => { draft.playbookId = playbookSelect.value; renderClauses(); });
  $("clause-search").addEventListener("input", renderClauses);

  secondaryBtn.addEventListener("click", () => {
    if (wizardStep === 1) return wizard.close();
    showStep(1);
    $("wizard-title").focus();
  });
  primaryBtn.addEventListener("click", () => {
    if (readOnly) return wizard.close();
    if (wizardStep === 1) { showStep(2); $("wizard-title").focus(); return; }
    choices = draft;
    wizard.close();
    runAnalysis();
    const active = tabs.find((t) => t.getAttribute("aria-selected") === "true");
    active.focus(); // the button that opened the wizard is gone now
  });
  wizard.querySelectorAll("[data-wizard-close]").forEach((b) => b.addEventListener("click", () => wizard.close()));

  $("manage-terms").addEventListener("click", () => openWizard("edit"));

  /* ---------- Export ---------- */

  // Quotes every cell, and stops a spreadsheet from running text that looks like a formula.
  function csvCell(value) {
    let text = String(value == null ? "" : value);
    if (/^[=+\-@\t\r]/.test(text)) text = "'" + text;
    return '"' + text.replace(/"/g, '""') + '"';
  }

  $("export-excel").addEventListener("click", () => {
    const rows = [["Key term", "Value", "Clause value", "Pages", "Justification", "Source"]];
    analysis.keyTerms.forEach((t) => rows.push([t.name, t.value, t.clauseValue, t.pages.join("; "), t.justification, "Sample analysis"]));
    const csv = "\uFEFF" + rows.map((r) => r.map(csvCell).join(",")).join("\r\n"); // BOM: Excel reads it as UTF-8
    const link = el("a");
    link.href = URL.createObjectURL(new Blob([csv], { type: "text/csv;charset=utf-8" }));
    link.download = fileName.replace(/\.pdf$/i, "") + " - key terms (sample).csv";
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(link.href), 1000);
    PDF.toast("Saved " + plural(analysis.keyTerms.length, "key term") + " to a file you can open in Excel.");
  });

  /* ---------- Summary ---------- */

  const summary = $("summary-dialog");
  const copyBtn = $("summary-copy");
  trapFocus(summary);

  $("generate-summary").addEventListener("click", () => {
    const group = (status) => analysis.riskItems.filter((r) => r.status === status);
    const section = (title, items) => {
      const box = el("section", "summary-section");
      box.appendChild(el("h3", "split-title", title));
      const list = el("ul", "summary-list");
      items.forEach(([strong, rest]) => {
        const li = el("li");
        li.append(el("strong", null, strong + ": "), rest);
        list.appendChild(li);
      });
      if (!items.length) list.appendChild(el("li", null, "None"));
      box.appendChild(list);
      return box;
    };
    $("summary-subtitle").textContent = fileName;
    $("summary-body").replaceChildren(
      section("Key terms", analysis.keyTerms.map((t) => [t.name, t.value])),
      section("Risks", group("risk").map((r) => [r.title, r.explanation])),
      section("Favourable", group("favourable").map((r) => [r.title, r.explanation]))
    );
    copyBtn.textContent = "Copy summary";
    openDialog(summary, $("summary-title"));
    $("summary-body").scrollTop = 0;
  });

  copyBtn.addEventListener("click", async () => {
    const text = [fileName + " (sample analysis)", ...[...$("summary-body").children].map((s) =>
      s.querySelector("h3").textContent + "\n" + [...s.querySelectorAll("li")].map((li) => "- " + li.textContent).join("\n"))].join("\n\n");
    try {
      await navigator.clipboard.writeText(text);
      copyBtn.textContent = "Copied";
    } catch (err) {
      console.warn("[analysis] copy failed:", err);
      copyBtn.textContent = "Couldn't copy";
    }
    setTimeout(() => { copyBtn.textContent = "Copy summary"; }, 2000);
  });
  summary.querySelectorAll("[data-summary-close]").forEach((b) => b.addEventListener("click", () => summary.close()));
})();
