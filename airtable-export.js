/* Export To Airtable (Key Legal Terms tab). The Foundry agent reads the contract and saves
   the row itself with its own tool; this app has no Airtable access of any kind. */
(function () {
  const $ = (id) => document.getElementById(id);
  const btn = $("export-airtable"), label = $("export-airtable-label"), tip = $("airtable-tip"), card = $("airtable-result");
  const FIELDS = ["Contract Name", "Service Provider", "Customer", "Start Date", "End Date"];
  const INSTRUCTION =
    "Extract the contract name, service provider, customer, start date and end date (YYYY-MM-DD) from the contract text, " +
    "then save them to Airtable using insertContractDetails with this body: " +
    '{"records":[{"fields":{"Contract Name":"","Service Provider":"","Customer":"","Start Date":"","End Date":""}}],"typecast":true}. ' +
    "If a field isn't found, omit it instead of sending an empty string. Reply with the five values and the Airtable record ID.";

  let contract = null;  // {fileName, text: Promise} for the PDF that is open
  let running = false;

  function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text != null) node.textContent = text;
    return node;
  }

  function refresh() {
    const reason = !FoundryAgent.configured ? "Set up foundry-config.js first" : !contract ? "Upload a PDF first" : "";
    btn.disabled = running;
    btn.toggleAttribute("aria-busy", running);
    if (running) btn.setAttribute("aria-busy", "true");
    if (reason) btn.setAttribute("aria-disabled", "true"); else btn.removeAttribute("aria-disabled");
    tip.textContent = reason;
    tip.hidden = !reason;
    label.textContent = running ? "Saving…" : "Export To Airtable";
    btn.querySelector(".spinner").hidden = !running;
  }

  document.addEventListener("contract:loaded", (e) => {
    contract = { fileName: e.detail.fileName, text: ContractPdf.getText() };
    if (!running) { card.hidden = true; card.replaceChildren(); }
    refresh();
  });

  /* ---------- Reading the agent's reply ---------- */

  // What the agent's save tool actually did, as reported by Foundry alongside the reply.
  function readToolCalls(output) {
    return output.filter((o) => /call$/.test(o.type || "") && /insertContractDetails/i.test(o.name || ""));
  }

  function fieldsFromCall(call) {
    try {
      const args = typeof call.arguments === "string" ? JSON.parse(call.arguments) : call.arguments;
      const records = (args.body || args).records;
      return records[0].fields || {};
    } catch (_) { return {}; }
  }

  // "- **Start Date:** 2003-05-28" → 2003-05-28
  function fieldFromReply(text, name) {
    const m = text.match(new RegExp(name.replace(" ", "[ _]?") + "[\"*_`]*\\s*[:|]\\s*[\"*_`]*\\s*([^\\n|]+)", "i"));
    return m ? m[1].replace(/[\s"*_`,]+$/, "").trim() : "";
  }

  const RECORD_ID = /\brec[A-Za-z0-9]{14}\b/;

  /* ---------- Result card ---------- */

  function cardHeader(title, tone, badge, fileName) {
    const head = el("div", "result-head");
    const text = el("div", "dialog-heading");
    text.append(el("h3", "split-title", title), el("p", "field-hint truncate", fileName));
    head.append(text, el("span", "badge " + tone, badge));
    return head;
  }

  function showResult(reply, fileName) {
    const calls = readToolCalls(reply.output);
    const id = (reply.text.match(RECORD_ID) || [])[0];
    // Trust the record ID only if Airtable's own response to the save tool contains it.
    const saved = Boolean(id && calls.some((c) => !c.error && JSON.stringify(c.output || "").includes(id)));
    const parts = [cardHeader("Airtable", saved ? "badge-active" : "badge-error", saved ? "Saved" : "Not confirmed", fileName)];

    if (saved) {
      const sent = fieldsFromCall(calls[calls.length - 1]);
      const list = el("dl", "result-list");
      FIELDS.forEach((name) => {
        const value = fieldFromReply(reply.text, name) || sent[name] || "";
        list.append(el("dt", null, name), el("dd", value ? null : "muted", value || "Not found"));
      });
      list.append(el("dt", null, "Record ID"), el("dd", "mono", id));
      parts.push(list);
    } else {
      parts.push(el("p", "acc-text", "The save could not be confirmed. Check your Airtable table before trying again. The agent replied:"));
      parts.push(el("p", "result-reply", reply.text));
    }
    if (calls.length > 1) {
      parts.push(el("p", "field-error", "The agent used its save tool " + calls.length + " times. Check Airtable for duplicate rows."));
    }
    parts.push(FoundryAgent.renderTrace(reply.trace));
    card.replaceChildren(...parts);
    card.hidden = false;
    return saved ? "Saved to Airtable: " + id : "The Airtable save for " + fileName + " could not be confirmed.";
  }

  function showError(err, job) {
    const parts = [cardHeader("Airtable", "badge-error", "Failed", job.fileName), el("p", "acc-text", err.message)];
    // No reply, or a server error part-way: the row may exist even though we didn't hear back.
    if (err.trace && (!err.status || err.status >= 500 || err.status === 200)) {
      parts.push(el("p", "field-error", "The row may already have been saved. Check Airtable before you retry, or you could get a duplicate."));
    }
    const retry = el("button", "btn btn-secondary btn-sm", "Retry");
    retry.type = "button";
    retry.addEventListener("click", () => run(job));
    parts.push(retry);
    if (err.trace) parts.push(FoundryAgent.renderTrace(err.trace));
    card.replaceChildren(...parts);
    card.hidden = false;
  }

  async function run(job) {
    if (running) return;
    running = true;
    card.hidden = true;
    refresh();
    let message = "";
    try {
      const text = await job.text;
      if (!text || !text.text) throw new Error("This PDF has no readable text, so there is nothing to send to the agent.");
      message = showResult(await FoundryAgent.ask(INSTRUCTION, text), job.fileName);
    } catch (err) {
      showError(err, job);
      message = "The Airtable export for " + job.fileName + " failed.";
    } finally {
      running = false;
      refresh();
      ContractPdf.toast(message); // still seen if you've moved to another tab or contract
    }
  }

  btn.addEventListener("click", () => {
    if (btn.getAttribute("aria-disabled") === "true" || !contract) return;
    run(contract);
  });

  refresh();
})();
