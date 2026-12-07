# Contract Review App

A lightweight web app for asking questions about a contract. Upload a PDF, read it on the left, and chat about it on the right. Answers come from an [n8n](https://n8n.io) workflow and include the exact clauses they're based on.

Built with plain HTML, CSS and JavaScript — no frameworks, no npm, no build step.

## Key features

- **PDF upload**: drag and drop a PDF, or click to browse. Non-PDF files are rejected.
- **One-time indexing**: right after upload, the contract is sent once to an n8n ingestion webhook. An "Indexing…" status shows while it runs, and the chat stays locked until it succeeds. If it fails, you're asked to upload again.
- **Side-by-side review**: the contract preview and the chat sit next to each other, and each scrolls on its own.
- **AI answers with sources**: each question is sent on its own to an n8n chat webhook, which answers from the indexed contract. The reply shows:
  - the **answer**
  - numbered **citations**: the exact clauses, with section or page, that support it
  - a short **reasoning** note explaining how the citations support the answer
- **Clear "not found" answers**: if the contract doesn't cover the question, the app says so instead of guessing.
- **Suggested questions**: one-click prompts such as "Summarize key obligations".
- **Saved chat history**: every answered question is saved to Supabase under the contract's name. **Chat history** in the header lists past conversations by contract, and re-uploading a contract with the same name brings its earlier conversation back into the chat.
- **Feedback form**: a **Feedback** button opens a short form (1–5 rating, comment, optional name and email) that is saved to Supabase.
- **Polished UI**: built on the team design system (blue brand palette, Inter type scale, 4px spacing grid), with a typing indicator, friendly error messages, and layouts for desktop, tablet and phone.

## Run it locally

1. Download or clone this repository:
   ```bash
   git clone https://github.com/git-for-rimzim/contract-review-app.git
   ```
2. Copy `config.example.js` to `config.js` and fill in your Supabase project URL and **publishable** key (Supabase dashboard → Project Settings → API Keys). `config.js` is git-ignored, so it is never committed. Never put a `service_role` or secret key in it.
3. Open `index.html` in your web browser by double-clicking it.

That's it — there's nothing to install.

> **Note:** answers depend on both n8n workflows being **active**, and each Webhook node must allow requests from the browser (set **Allowed Origins (CORS)** to `*`). URLs containing `/webhook-test/` only respond while n8n is listening for a test event; use the `/webhook/` production URLs for regular use.

## Webhook integration

The app talks to two n8n webhooks, both set at the top of `app.js`. The backend keeps a single shared vector store that is cleared and rebuilt on every upload, so one contract is loaded at a time and no session or document ID is sent.

### 1. Ingestion — `INGEST_WEBHOOK_URL`

Called once, right after a PDF is uploaded.

**Request**: `POST` as `multipart/form-data`:

| Field  | Content                   |
|--------|---------------------------|
| `data` | the uploaded PDF (binary) |

**Response**: any success status (2xx) unlocks the chat. The response body is ignored.

### 2. Chat — `CHAT_WEBHOOK_URL`

Called for each question, after indexing has succeeded.

**Request**: `POST` as `multipart/form-data`:

| Field     | Content             |
|-----------|---------------------|
| `message` | the user's question |

**Response**: a JSON object in this shape:

```json
{
  "response": "Final answer based only on the contract",
  "citation": ["Section 7.2 (page 3): exact clause text…"],
  "reasoning": "1–2 sentences on how the citations support the answer"
}
```

If the contract doesn't contain the answer, `response` is `"This information is not mentioned in the contract."`, `citation` is `[]` and `reasoning` is `""`.

## Supabase

The app has no login, so the database is locked down with row-level security instead:

| Table | What it stores | Public access |
|---|---|---|
| `feedback` | rating, feedback, name, email, created_at | insert only |
| `chat_messages` | contract_name, question, response, citation, reasoning, created_at | insert and read only |

A read-only view, `chat_contracts`, groups saved chats by contract for the history list. Nobody using the public key can edit or delete rows, or read feedback. Without `config.js` the app still works; chats just aren't saved and history is unavailable.

## Project structure

```
index.html   Page layout: header, contract panel, chat panel
styles.css   Design-system tokens, styling and responsive layout
app.js       PDF upload and indexing, chat, and webhook integration
supabase.js  Small Supabase client (plain fetch, publishable key only)
feedback.js  Feedback dialog: validation and saving
history.js   Chat history dialog
config.example.js  Template for config.js (your Supabase URL and key)
```
