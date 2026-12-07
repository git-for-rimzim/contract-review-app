/* Runtime configuration (this app has no build step, so this file plays the
   role of environment variables).

   Setup: copy this file to `config.js` and fill in the values.
   `config.js` is listed in .gitignore and is never committed.

   Use ONLY the project's publishable key (sb_publishable_…) or the legacy
   "anon" key. These are designed to be public; access is controlled by the
   database's Row Level Security policies.
   NEVER put a service_role / secret key (sb_secret_…) here: anything in this
   file is visible to every visitor. supabase.js refuses to use such a key. */
window.APP_CONFIG = {
  // Supabase (Dashboard → Project Settings → API Keys)
  SUPABASE_URL: "YOUR_SUPABASE_URL",
  SUPABASE_ANON_KEY: "YOUR_SUPABASE_ANON_KEY",

  // n8n webhooks (Webhook node → Production/Test URL)
  INGEST_WEBHOOK_URL: "YOUR_INGEST_WEBHOOK_URL",
  CHAT_WEBHOOK_URL: "YOUR_CHAT_WEBHOOK_URL",
};
