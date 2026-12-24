/* Azure Foundry agent client. Settings come from foundry-config.js (git-ignored).
   Calls the agent's own endpoint, which already knows its model and instructions, so only
   the question is sent. Exposes window.FoundryAgent. */
window.FoundryAgent = (function () {
  const cfg = window.FOUNDRY_CONFIG || {};
  const KEY = String(cfg.AZURE_API_KEY || "").trim();
  const ENDPOINT = String(cfg.AZURE_AGENT_ENDPOINT || "").trim().replace(/\/+$/, "");
  const API_VERSION = "2025-05-15-preview"; // other versions are refused by this endpoint
  const TIMEOUT_MS = 180000;

  const configured = Boolean(KEY && /^https:\/\//i.test(ENDPOINT));
  // Works whether or not the saved endpoint already ends in /responses.
  const URL_ = (/\/responses$/i.test(ENDPOINT) ? ENDPOINT : ENDPOINT + "/responses") + "?api-version=" + API_VERSION;
  const agentName = decodeURIComponent((ENDPOINT.match(/\/agents\/([^/]+)/) || [])[1] || "Foundry Agent");

  class FoundryError extends Error {
    constructor(message, status, trace) {
      super(message);
      this.name = "FoundryError";
      this.status = status; // HTTP status, or 0 when no reply arrived
      this.trace = trace;
    }
  }

  // contract: {text, pages, chars}, or null when there is nothing to send.
  function buildInput(contract, question) {
    return contract && contract.text ? "CONTRACT TEXT:\n" + contract.text + "\n\nQUESTION: " + question : question;
  }

  /* Sends one question. Resolves to {text, output, trace}, or throws a FoundryError. */
  async function ask(question, contract) {
    const trace = {
      agent: agentName,
      status: null,
      latencyMs: 0,
      contract: contract && contract.text
        ? contract.pages + (contract.pages === 1 ? " page, " : " pages, ") + contract.chars.toLocaleString() + " chars"
        : "none sent" + (contract && contract.reason ? " (" + contract.reason + ")" : ""),
      model: null, tokens: null, responseId: null, requestId: null,
    };
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
    const started = performance.now();
    try {
      const res = await fetch(URL_, {
        method: "POST",
        headers: { "Content-Type": "application/json", "api-key": KEY },
        body: JSON.stringify({ input: [{ role: "user", content: buildInput(contract, question) }] }),
        signal: controller.signal,
      });
      trace.status = res.status;
      trace.requestId = res.headers.get("apim-request-id") || res.headers.get("x-request-id");
      const raw = await res.text();
      let data = null;
      try { data = JSON.parse(raw); } catch (_) { /* reported below */ }
      if (!res.ok) {
        console.error("[foundry] HTTP " + res.status, raw.slice(0, 500));
        throw new FoundryError("Couldn't reach the Foundry agent. Foundry returned HTTP " + res.status + "." +
          (res.status === 429 ? " Your Azure usage limit was reached. Wait a minute and retry; a very long contract may be over the limit on its own." : ""),
          res.status, trace);
      }
      if (data) {
        trace.responseId = data.id || null;
        trace.model = typeof data.model === "string" && data.model ? data.model : null;
        if (data.usage) trace.tokens = data.usage;
      }
      const output = (data && Array.isArray(data.output)) ? data.output : [];
      const text = data && typeof data.output_text === "string" && data.output_text
        ? data.output_text
        : output.filter((o) => o.type === "message")
            .flatMap((o) => (Array.isArray(o.content) ? o.content : []))
            .filter((c) => c.type === "output_text" && typeof c.text === "string")
            .map((c) => c.text).join("\n\n");
      if (!text.trim()) {
        console.error("[foundry] no answer in reply", data && (data.error || data.incomplete_details || data.status));
        throw new FoundryError("The Foundry agent replied without an answer. Foundry returned HTTP " + res.status + ".", res.status, trace);
      }
      return { text: text.trim(), output, trace };
    } catch (err) {
      if (err instanceof FoundryError) throw err;
      console.error("[foundry] request failed:", err);
      throw new FoundryError(
        controller.signal.aborted
          ? "The Foundry agent took too long to answer."
          : "Couldn't reach the Foundry agent. No reply arrived, so there is no HTTP status. Check your connection.",
        trace.status || 0, trace
      );
    } finally {
      clearTimeout(timer);
      trace.latencyMs = Math.round(performance.now() - started);
    }
  }

  // {"response","citation","reasoning"} if the agent answers in JSON (also inside ``` fences);
  // anything else is shown as the answer.
  function parseAnswer(text) {
    const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/i);
    for (const candidate of [text, fenced && fenced[1]]) {
      if (!candidate) continue;
      try {
        const data = JSON.parse(candidate.trim());
        if (data && typeof data.response === "string" && data.response.trim()) {
          const cites = Array.isArray(data.citation) ? data.citation : data.citation ? [data.citation] : [];
          return {
            response: data.response.trim(),
            citation: cites.filter((c) => typeof c === "string" && c.trim()),
            reasoning: typeof data.reasoning === "string" ? data.reasoning.trim() : "",
          };
        }
      } catch (_) { /* not JSON */ }
    }
    return { response: text, citation: [], reasoning: "" };
  }

  // Collapsible details of one call. Built with textContent only.
  function renderTrace(trace) {
    const box = document.createElement("details");
    box.className = "trace";
    const summary = document.createElement("summary");
    summary.textContent = "Trace";
    const list = document.createElement("dl");
    const t = trace.tokens;
    [
      ["Agent", trace.agent],
      ["Model", trace.model || "not reported"],
      ["HTTP status", trace.status || "no reply"],
      ["Latency", (trace.latencyMs / 1000).toFixed(1) + " s"],
      ["Contract text", trace.contract],
      ["Tokens", t ? t.total_tokens.toLocaleString() + " (" + t.input_tokens.toLocaleString() + " in, " + t.output_tokens.toLocaleString() + " out)" : "not reported"],
      ["Response ID", trace.responseId || "none"],
      ["Request ID", trace.requestId || "not reported"],
    ].forEach(([label, value]) => {
      const dt = document.createElement("dt"), dd = document.createElement("dd");
      dt.textContent = label;
      dd.textContent = String(value);
      list.append(dt, dd);
    });
    box.append(summary, list);
    return box;
  }

  return { configured, agentName, ask, parseAnswer, renderTrace };
})();
