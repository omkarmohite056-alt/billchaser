# BillChaser

Invoices that Claude writes, your clients can open, and you can edit.
There is no AI inside this app: no AI SDK, no API key. Claude runs on the customer's own plan and talks to the app over MCP.

## Run locally
    npm install
    npm start          # http://localhost:3000

## Deploy (needs a small persistent volume for the SQLite file)
Set `DB_PATH` to a file on a mounted volume (e.g. `/data/data.db`) and `BASE_URL` to your public https URL.
Start command: `node server.js`  (Node 22.13+). A Dockerfile is included.

## Connect to Claude
1. Open the live site, click "Create workspace".
2. Copy the MCP URL it shows (`https://YOUR-APP/mcp/<your-key>`).
3. Claude: Settings > Connectors > Add custom connector > paste the URL.
4. Ask: "Invoice Mehta Traders for 3 logo concepts at 4500 each, 18% GST, due in 15 days."

## MCP tools
create_invoice, list_invoices, get_invoice, update_invoice, mark_paid, get_overdue,
save_reminder_draft, set_business_details, dashboard_summary
