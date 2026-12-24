# Contract Review App

A lightweight web app for asking questions about a contract. Upload a PDF, read it on the left, and chat about it on the right. Answers come from an [n8n](https://n8n.io) workflow, which includes the exact clauses they're based on, or from an [Azure AI Foundry](https://ai.azure.com) agent. You choose which one answers.

Built with plain HTML, CSS and JavaScript — no frameworks, no npm, no build step.

## Key features

- **PDF upload**: drag and drop a PDF, or click to browse. Non-PDF files are rejected.
- **Two chat agents**: an **Answer with** menu above the chat box switches between the n8n agent (default) and the Foundry agent. Every answer shows which agent wrote it, including in saved history.
- **One-time indexing (n8n)**: right after upload, the contract is sent once to an n8n ingestion webhook. An "Indexing…" status shows while it runs, and the chat stays locked until it succeeds. If it fails, you're asked to upload again.
- **Side-by-side review**: the contract preview and the chat sit next to each other, and each scrolls on its own.
- **AI answers with sources (n8n)**: each question is sent on its own to an n8n chat webhook, which answers from the indexed contract. The reply shows:
  - the **answer**
  - numbered **citations**: the exact clauses, with section or page, that support it
  - a short **reasoning** note explaining how the citations support the answer
- **Clear "not found" answers**: if the contract doesn't cover the question, the app says so instead of guessing.
- **Trace (Foundry)**: each Foundry answer has a collapsible Trace showing the agent, model, HTTP status, response time, how much contract text was sent, tokens and request IDs.
- **Export To Airtable**: saves the contract name, service provider, customer, start date and end date as a row in Airtable, through the Foundry agent.
- **Key Legal Terms and Risk Analysis tabs**: show clauses highlighted in the PDF. These tabs currently show **sample data**, not an analysis of your contract.
- **Download Responses**: saves your most recent answers as a `config.json` file.
- **Suggested questions**: one-click prompts such as "Summarize key obligations".
- **Saved chat history**: every answered question is saved to Supabase under the contract's name. **Chat history** in the header lists past conversations by contract, and re-uploading a contract with the same name brings its earlier conversation back into the chat.
- **Feedback form**: a **Feedback** button opens a short form (1–5 rating, comment, optional name and email) that is saved to Supabase.
- **Polished UI**: built on the team design system (blue brand palette, Inter type scale, 4px spacing grid), with a typing indicator, friendly error messages, and layouts for desktop, tablet and phone.

## Run it locally

1. Download or clone this repository:
   ```bash
   git clone https://github.com/git-for-rimzim/contract-review-app.git
   ```
2. Copy `config.example.js` to `config.js` and fill in your two n8n webhook URLs, your Supabase project URL and your **publishable** key (Supabase dashboard → Project Settings → API Keys). `config.js` is git-ignored, so it is never committed. Never put a `service_role` or secret key in it.
3. Optional: to use the Foundry agent and Airtable export, copy `foundry-config.example.js` to `foundry-config.js` and fill it in (see [Azure Foundry agent](#azure-foundry-agent)).
4. Open `index.html` in your web browser by double-clicking it.

That's it — there's nothing to install.

> **Note:** n8n answers depend on both n8n workflows being **active**, and each Webhook node must allow requests from the browser (set **Allowed Origins (CORS)** to `*`). URLs containing `/webhook-test/` only respond while n8n is listening for a test event; use the `/webhook/` production URLs for regular use.

## Webhook integration

The app talks to two n8n webhooks, both set in `config.js`. The backend keeps a single shared vector store that is cleared and rebuilt on every upload, so one contract is loaded at a time and no session or document ID is sent.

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

## Azure Foundry agent

The Foundry agent is called straight from the browser. It doesn't use n8n: the app reads the text of the uploaded PDF and sends it along with every question. Without a PDF, the agent still answers, but without contract context.

### Setup

1. In Azure AI Foundry, create and publish an agent. Its model and instructions are managed there, not in this app.
2. Copy `foundry-config.example.js` to `foundry-config.js` and fill in:

   | Setting | Value |
   |---|---|
   | `AZURE_API_KEY` | an API key for your Foundry resource |
   | `AZURE_AGENT_ENDPOINT` | the agent's own endpoint, ending in `/endpoint/protocols/openai/responses` |

   Use the agent endpoint, not an `openai.azure.com` or `/openai/v1` address: those reach a model rather than your agent.
3. Reload the app and choose **Foundry Agent** under **Answer with**.

Without `foundry-config.js`, the Foundry option and the Airtable export are switched off and everything else works as usual.

> **Keep your key safe.** `foundry-config.js` is git-ignored; never commit it. Because the browser uses the key directly, anyone who can open the running app can read it. Use the app on your own computer, and put a server in front of Foundry before hosting it anywhere.

### Good to know

- The agent can reply in plain text, or as JSON with `response`, `citation` and `reasoning`. Citations and reasoning only appear with the JSON form.
- Scanned PDFs without readable text can't be sent to the agent.
- **HTTP 429** means your Azure usage limit was reached. Wait a minute and retry. Very long contracts can go over the limit on their own.
- If a call fails, nothing is saved and a **Retry** button asks the same question again.

## Export To Airtable

The **Export To Airtable** button is in the Key Legal Terms tab. It needs an uploaded PDF and the Foundry setup above.

The app never contacts Airtable and holds no Airtable token or IDs. It sends the contract text to the Foundry agent, and the agent saves the row with its own tool.

To set it up, give your Foundry agent a tool named `insertContractDetails` that creates a record in your Airtable table, and store the Airtable credentials in Foundry. The table needs these columns:

`Contract Name`, `Service Provider`, `Customer`, `Start Date`, `End Date`

After an export, a card shows the values and the Airtable record ID. **Saved** appears only when Airtable's response contains that ID; otherwise the card says the save could not be confirmed. Check your table before retrying, because each successful export adds a new row.

## Supabase

The app has no login, so the database is locked down with row-level security instead:

| Table | What it stores | Public access |
|---|---|---|
| `feedback` | rating, feedback, name, email, created_at | insert only |
| `chat_messages` | contract_name, question, response, citation, reasoning, agent (`n8n` or `foundry`), created_at | insert and read only |

A read-only view, `chat_contracts`, groups saved chats by contract for the history list. Nobody using the public key can edit or delete rows, or read feedback. Without the Supabase settings in `config.js`, you can still chat; chats just aren't saved and history is unavailable.

## Project structure

```
index.html          Page layout: header, contract panel, review tabs, dialogs
styles.css          Design-system tokens, styling and responsive layout
app.js              PDF upload and indexing, chat, and the n8n integration
foundry.js          Azure Foundry agent client and Trace
airtable-export.js  Export To Airtable, through the Foundry agent
pdf-viewer.js       PDF viewer, highlighting and contract text (pdf.js)
analysis.js         Key Legal Terms and Risk Analysis tabs
analysis-data.js    Sample data for those tabs
supabase.js         Small Supabase client (plain fetch, publishable key only)
feedback.js         Feedback dialog: validation and saving
history.js          Chat history dialog
download.js         Download Responses dialog
evaluation-dataset.jsonl   Sample questions and expected answers for evaluation
config.example.js          Template for config.js
foundry-config.example.js  Template for foundry-config.js (Foundry key and endpoint)
```
