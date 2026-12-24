/* Minimal Supabase REST (PostgREST) client — plain fetch, no dependencies.
   Uses only the public publishable/anon key from config.js; every permission
   comes from the database's Row Level Security policies:
     feedback       → insert only
     chat_messages  → insert + select
     chat_contracts → select (view over chat_messages, same RLS)            */
window.SupabaseDB = (function () {
  const cfg = window.APP_CONFIG || {};
  const BASE_URL = String(cfg.SUPABASE_URL || "").replace(/\/+$/, "");
  const KEY = String(cfg.SUPABASE_PUBLISHABLE_KEY || cfg.SUPABASE_ANON_KEY || "");
  const TIMEOUT_MS = 15000;

  // Refuse privileged keys outright: they must never be shipped to a browser.
  function isPrivilegedKey(key) {
    if (/^sb_secret_/i.test(key)) return true;
    if (/^eyJ/.test(key)) {
      try {
        const payload = JSON.parse(atob(key.split(".")[1].replace(/-/g, "+").replace(/_/g, "/")));
        return payload.role !== "anon";
      } catch (_) {
        return true;
      }
    }
    return false;
  }

  const privileged = KEY && isPrivilegedKey(KEY);
  if (privileged) {
    console.error("[supabase] config.js contains a privileged key. It will not be used. Use the publishable/anon key only.");
  }
  // Unfilled placeholders ("YOUR_…") or a non-http(s) URL count as not configured.
  const filledIn = /^https?:\/\//i.test(BASE_URL) && !/^YOUR_/i.test(KEY);
  const configured = Boolean(BASE_URL && KEY && filledIn && !privileged);
  if (!configured && !privileged) {
    console.warn("[supabase] Not configured: copy config.example.js to config.js and fill it in.");
  }

  class SupabaseError extends Error {
    constructor(message, { status = 0, code = null, kind = "server" } = {}) {
      super(message);
      this.name = "SupabaseError";
      this.status = status;
      this.code = code;
      this.kind = kind; // "config" | "network" | "timeout" | "server"
    }
  }

  function headers(extra) {
    const h = { apikey: KEY, "Content-Type": "application/json", ...extra };
    // Legacy anon keys are JWTs and also go in Authorization; publishable keys do not.
    if (/^eyJ/.test(KEY)) h.Authorization = "Bearer " + KEY;
    return h;
  }

  async function request(path, { method = "GET", body, prefer, raw = false } = {}) {
    if (!configured) {
      throw new SupabaseError("Supabase is not configured.", { kind: "config" });
    }
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
    let res;
    try {
      res = await fetch(BASE_URL + "/rest/v1/" + path, {
        method,
        headers: headers(prefer ? { Prefer: prefer } : {}),
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: controller.signal,
      });
    } catch (err) {
      if (err.name === "AbortError") throw new SupabaseError("Request timed out.", { kind: "timeout" });
      throw new SupabaseError("Network error.", { kind: "network" });
    } finally {
      clearTimeout(timer);
    }

    if (!res.ok) {
      let detail = {};
      try { detail = await res.json(); } catch (_) {}
      throw new SupabaseError(detail.message || "Request failed (HTTP " + res.status + ").", {
        status: res.status,
        code: detail.code || null,
      });
    }
    if (raw) return res;
    if (res.status === 201 || res.status === 204) return null;
    return res.json();
  }

  return {
    configured,
    SupabaseError,

    /** Insert one feedback row. Insert-only table: no row is read back. */
    insertFeedback(row) {
      return request("feedback", { method: "POST", body: row, prefer: "return=minimal" });
    },

    /** Insert one answered chat turn. */
    insertChatMessage(row) {
      return request("chat_messages", { method: "POST", body: row, prefer: "return=minimal" });
    },

    /** Contracts with saved chats, most recent activity first. */
    listChatContracts({ limit = 100 } = {}) {
      return request(
        "chat_contracts?select=contract_name,question_count,last_message_at" +
          "&order=last_message_at.desc&limit=" + limit
      );
    },

    /** The latest `limit` turns for one contract, returned oldest → newest. */
    async getChatMessages(contractName, { limit = 200 } = {}) {
      const rows = await request(
        "chat_messages?select=question,response,citation,reasoning,agent,created_at" +
          "&contract_name=eq." + encodeURIComponent(contractName) +
          "&order=created_at.desc&limit=" + limit
      );
      return rows.reverse();
    },

    /** How many chat responses are saved in total (all contracts). */
    async countChatMessages() {
      const res = await request("chat_messages?select=question&limit=1", {
        prefer: "count=exact",
        raw: true,
      });
      // Content-Range looks like "0-0/42" (or "*/0" when empty).
      const total = Number(String(res.headers.get("Content-Range") || "").split("/")[1]);
      if (!Number.isFinite(total)) {
        throw new SupabaseError("Could not read the number of saved responses.");
      }
      return total;
    },

    /** The newest `limit` responses (all when limit is null), returned oldest → newest.
        Only the exported fields are requested: no id or created_at. */
    async getLatestResponses(limit) {
      const PAGE = 1000; // PostgREST returns at most 1000 rows per request
      const rows = [];
      for (let offset = 0; ; offset += PAGE) {
        const size = limit == null ? PAGE : Math.min(PAGE, limit - rows.length);
        if (size <= 0) break;
        const page = await request(
          "chat_messages?select=question,response,citation,reasoning" +
            "&order=created_at.desc,id.desc&limit=" + size + "&offset=" + offset
        );
        rows.push(...page);
        if (page.length < size) break;
      }
      return rows.reverse();
    },
  };
})();
