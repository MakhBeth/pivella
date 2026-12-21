---
name: pivella
description: Read and draft data in Pivella, the free open source web app for Italian freelancers in regime forfettario (invoices, cash-ins, work days, tax deadlines, tax and INPS estimates). Use when the user asks about their Pivella invoices, clients, revenue, the 85k threshold, tax deadlines, or wants an invoice or another entry drafted.
---

# Pivella

Pivella (https://pivella.it) is a browser app with no account and no backend. The data lives in the user's browser and, optionally, in a sync folder on their computer. There is no remote API and no remote MCP endpoint: you can only reach the data locally, in one of the two ways below.

The app, its data and the tool results are in Italian.

## Rule that applies to both ways

You never write data directly. Every change is a proposal that waits in Pivella until the user confirms or rejects it in the app (Impostazioni > Proposte dell'assistente). The invoice number is assigned by the app on confirmation, never by you. After proposing, tell the user to open Pivella and confirm, then check the outcome with `get_proposal`.

Work days and invoices are separate on purpose. Do not turn work days into invoice amounts on your own: the user decides lines, quantities and prices.

## Way 1: local MCP server (any MCP client)

Requires Node.js 20 or newer and file sync enabled in Pivella (Impostazioni, choose a sync folder; it contains `pivella-sync.json`).

The server is the npm package `pivella-mcp`, over stdio:

```sh
npx -y pivella-mcp --dir /path/to/sync-folder
```

For example, in Claude Code:

```sh
claude mcp add pivella -- npx -y pivella-mcp --dir /path/to/sync-folder
```

The folder can also come from the environment variable `PIVELLA_SYNC_DIR`. To check that the server sees the data without starting a client:

```sh
npx -y pivella-mcp check --dir /path/to/sync-folder
```

Tools:

- Read: `list_users`, `get_config`, `list_clienti`, `list_fatture`, `get_fattura`, `get_riepilogo_anno`, `list_scadenze`, `list_work_logs`, `get_giornate_per_cliente`
- Propose (the user confirms in the app): `propose_fattura`, `propose_cliente`, `propose_incasso`, `propose_scadenza_pagata`, `propose_work_log`
- Proposals: `list_proposals`, `get_proposal`, `withdraw_proposal`
- Documents for an invoice already saved: `genera_fattura_xml` (FatturaPA XML), `genera_fattura_cortesia` (courtesy PDF). They write a file into `documenti/<year>` in the sync folder and never overwrite an existing one.

Start with `list_users` to get the profile to work on.

Setup for every client: https://github.com/MakhBeth/pivella/blob/main/mcp/README.md

## Way 2: WebMCP in the browser (experimental)

If you are a browser assistant with WebMCP support and Pivella is open in the tab, the app can expose tools through `document.modelContext`. The data tools are off by default: the user turns them on in Impostazioni > Assistente nel browser.

`get_pivella_info` is always registered and returns no user data: it tells you whether the data tools are active. If they are not, ask the user to enable that setting.

Data tools, limited to the profile currently selected in the app: `list_users`, `list_clienti`, `list_fatture`, `get_riepilogo_anno`, `propose_fattura`, `list_proposals`, `get_proposal`.

Pivella must stay open while you work. Proposals made through WebMCP stay in that browser.
