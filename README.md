# Company Knowledge Hub – AI-Powered Document Versioning & RAG Assistant

A knowledge platform for company policies. When a new version of a document is uploaded, it is compared with the current one section by section, AI explains what changed, and an auditor picks which text is correct. The chat answers only from the approved result.

## Problem Statement

Company policies change over time, and a new version is not always right in every section. A normal RAG chatbot searches all stored text, so it can mix old and new rules, or use a change nobody has checked.

Company Knowledge Hub keeps **one final document per policy**. It is built from the sections an auditor accepted, and it is the only text the chat uses.

## How It Works

**One logical document → many uploaded versions → one active final document**

1. **V1 is uploaded.** It is split into chunks, embedded, and becomes the first final document. There is nothing to compare it with, so no review is needed.
2. **V2 is uploaded.** The current final document stays in use while V2 is checked.
3. **Code compares V2 with the final document**, section by section. Sections are matched by heading; the section number is ignored.
4. **Claude explains each modified section:** contradiction, same meaning, or unsure, with a short reason.
5. **A LangGraph agent helps when Claude is unsure.** It reads other sections of both versions to find the missing information.
6. **The auditor picks the old or the new text** for every modified section, then approves. They can also reject the whole version.
7. **A new final document is built** from the picks and becomes active. The previous one is kept as history.

V3 is then compared with this final document, not with V2.

| Section in the new version | What goes into the final document |
| -------------------------- | --------------------------------- |
| Unchanged                  | Kept                              |
| Modified                   | The text the auditor picked       |
| Added                      | Included                          |
| Missing                    | Kept from the current final, placed at the end |

### Example

| Section        | Current final | New version   | Auditor's pick | New final         |
| -------------- | ------------- | ------------- | -------------- | ----------------- |
| Guest Access   | 8 hours       | 4 hours       | New            | **4 hours**       |
| Wi-Fi Password | every 90 days | every 30 days | Old            | **every 90 days** |
| Support        | extension 101 | extension 101 | –              | extension 101     |

## Key Features

- **Section-level version comparison** in plain code, so every text change is found.
- **LLM judge with checked quotes:** for a contradiction, Claude must quote the differing words. Code checks that the quotes really exist in the texts; an invented quote is refused.
- **LangGraph agent** with three tools (list sections, read a section, search by meaning) and a limit on tool calls.
- **Human in the loop:** the AI only explains. The auditor makes every decision, and the app records who decided and when.
- **RAG chat with streamed answers and citations**, which searches only active final documents.
- **Department-based access**, applied inside the SQL search, so restricted text never leaves the database.
- **Security:** JWT login with refresh-token rotation, account lockout after failed logins, and Redis rate limiting.
- **Background worker** that uses PostgreSQL as its queue (`SELECT ... FOR UPDATE SKIP LOCKED`).

## Architecture

```text
            React + TypeScript
                    |
          Django REST Framework ------ Redis (rate limits)
             |             |
          Uploads       Chat (RAG)
          Reviews          |
             |             |
          PostgreSQL + pgvector
                    |
             Background worker
        1. chunk + embed an upload
        2. compare a new version  ----> Claude judge
                                   ----> LangGraph agent (if unsure)
        3. create the final document

   Claude and Titan Embeddings run on Amazon Bedrock
```

### Where embeddings are used

Embeddings find text about the same topic. They cannot tell whether two texts disagree: "24 hours" and "12 hours" have very similar vectors. So this project uses them for **search** (chat and the agent), and uses code plus Claude for **comparing versions**.

### Document states

| State                                             | Meaning                                       |
| ------------------------------------------------- | --------------------------------------------- |
| `processing`                                      | Being chunked and embedded                    |
| `awaiting_audit`                                  | Being compared with the final document        |
| `awaiting_approval`                               | Waiting for the auditor                       |
| `building`                                        | The final document is being created           |
| `approved` / `rejected` / `failed`                | Result of an upload                           |
| `live`                                            | The active final document (used by the chat)  |
| `archived`                                        | A previous final document                     |

## Technology Stack

| Category              | Technologies                          |
| --------------------- | ------------------------------------- |
| Backend               | Python, Django, Django REST Framework |
| Frontend              | React, TypeScript, Vite               |
| Database & search     | PostgreSQL, pgvector                  |
| LLM                   | Claude on Amazon Bedrock              |
| Embeddings            | Amazon Titan Embeddings               |
| AI frameworks         | LangGraph, LangChain text splitters   |
| Rate limiting         | Redis                                 |
| Background processing | Custom Django worker                  |
| Containers            | Docker, Docker Compose                |

## Running Locally

### Prerequisites

- Docker Desktop
- An AWS account with access to a Claude model and a Titan embedding model on Bedrock

### 1. Clone the repository

```bash
git clone https://github.com/kdanjana/company-knowledge-hub.git
cd company-knowledge-hub
```

### 2. Create the `.env` file

Create `.env` in the project folder with at least these values:

| Variable | Purpose |
| -------- | ------- |
| `POSTGRES_DB`, `POSTGRES_USER`, `POSTGRES_PASSWORD` | Database |
| `DJANGO_SECRET_KEY`, `DJANGO_DEBUG`, `DJANGO_ALLOWED_HOSTS` | Django |
| `AWS_REGION`, `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY` | AWS |
| `CHAT_MODEL_ID` | Claude model on Bedrock |
| `EMBED_MODEL_ID`, `EMBED_DIM` | Titan embedding model and its vector size (default 1024) |

Optional: `CHAT_MIN_SIMILARITY` (how close a passage must be to the question, default 0.6) and `INVESTIGATOR_MAX_STEPS` (tool calls the agent may make, default 4).

### 3. Start the application

```bash
docker compose -f docker-compose.dev.yml up -d --build
```

The backend applies the database migrations when it starts.

### 4. Create users and load the sample documents

```bash
docker compose -f docker-compose.dev.yml exec backend python manage.py create_demo_users
docker compose -f docker-compose.dev.yml exec backend python manage.py seed_kb
```

`create_demo_users` asks for one password and creates an auditor and employees in several departments (for example `auditor` and `userit1`). `seed_kb` loads the files in `data/quickbite_docs` and creates their final documents.

Open **http://localhost:5173**.

The worker does not reload by itself. After changing backend code:

```bash
docker compose -f docker-compose.dev.yml restart worker
```

## Try It

1. Log in as `userit1` and upload a Markdown file as a new document, or use a seeded one. Ask the chat about it.
2. Change a value in a copy of the file. Upload the copy with **New version of**. The chat still gives the old answer.
3. Log in as `auditor` and open **Documents → Awaiting approval**. Pick old or new for each modified section, then approve.
4. Log in as `userit1` again and start a new chat. The answers now match the picks.

## Document Format

```markdown
---
doc_id: wifi-policy
title: Office Wi-Fi Policy
status: active
owner: IT
---

# Office Wi-Fi Policy

## 1. Guest Access

Guest Wi-Fi access is valid for 8 hours.
```

- Each `##` heading starts a section. Two sections in one file cannot have the same name.
- `owner` must be one of the company's departments.
- An uploaded document can be used in chat by the uploader's department.
- A seeded document can be used by the departments in its `departments:` line (`all` = everyone), or only by its owner's department if there is none.
- One version per document can be in review at a time.

### Writing files that review well

- Put one rule in each `##` section. The auditor picks old or new for the whole section, so two rules in one section cannot be decided separately.
- Keep a section under 1000 characters if you can. A longer one is split into several chunks for search.
- Write an exception next to its rule, so the chat finds both together.
- In a new version, keep the same section names. The number may change: "8. Support" and "9. Support" match.
- A new version can contain changed and added sections. A section that is left out is kept, not deleted.
- The block between the `---` lines is optional for uploads: title, ID, status and owner can be filled in on the form.
- Files must be Markdown (`.md`) saved as UTF-8.

## Tests

```bash
docker compose -f docker-compose.dev.yml exec backend python -m pytest
```

The tests use fake AI clients, so they need no AWS calls.

## Known Limits

- A renamed section is treated as one missing and one added section, because sections are matched by name.
- Picking old text for one section and new text for another can leave two sections that do not fit together. The auditor has to check this.
- The auditor cannot mix old and new text inside one section, and a section cannot be deleted by uploading a version without it.
- Only Markdown files are supported.
- Different documents are not compared with each other. An earlier design did this; its code is still in the repository but is switched off.
