// BillChaser - invoices that Claude writes, clients can open, and you can edit.
// There is no AI in this file. No AI SDK, no API key. Claude (the customer's own plan)
// does the thinking and calls the MCP tools below; this app stores, serves and tracks.

const express = require('express');
const crypto = require('crypto');
const path = require('path');
const { DatabaseSync } = require('node:sqlite');
const { McpServer } = require('@modelcontextprotocol/sdk/server/mcp.js');
const { StreamableHTTPServerTransport } = require('@modelcontextprotocol/sdk/server/streamableHttp.js');
const { z } = require('zod');

const PORT = process.env.PORT || 3000;
const DB_PATH = process.env.DB_PATH || path.join(__dirname, 'data.db');
const BASE_URL = (process.env.BASE_URL || '').replace(/\/$/, '');

require('fs').mkdirSync(path.dirname(DB_PATH), { recursive: true });
const db = new DatabaseSync(DB_PATH);
db.exec(`
CREATE TABLE IF NOT EXISTS workspaces (
  key TEXT PRIMARY KEY, name TEXT, business_name TEXT, upi_id TEXT, gstin TEXT, created_at TEXT
);
CREATE TABLE IF NOT EXISTS invoices (
  id INTEGER PRIMARY KEY AUTOINCREMENT, ws_key TEXT NOT NULL, public_id TEXT UNIQUE NOT NULL,
  number TEXT, client_name TEXT, client_email TEXT, client_phone TEXT, currency TEXT DEFAULT 'INR',
  items TEXT, tax_percent REAL DEFAULT 0, notes TEXT, issue_date TEXT, due_date TEXT,
  status TEXT DEFAULT 'pending', paid_at TEXT, viewed_at TEXT, claimed_at TEXT, reminder TEXT, created_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_inv_ws ON invoices(ws_key);
`);

const today = () => new Date().toISOString().slice(0, 10);
const rand = (n) => crypto.randomBytes(n).toString('hex');
const baseUrl = (req) => BASE_URL || `${req.protocol}://${req.get('host')}`;

function totals(inv) {
  const items = JSON.parse(inv.items || '[]');
  const subtotal = items.reduce((s, i) => s + i.qty * i.unit_price, 0);
  const tax = subtotal * (inv.tax_percent || 0) / 100;
  return { items, subtotal: round(subtotal), tax: round(tax), total: round(subtotal + tax) };
}
const round = (n) => Math.round(n * 100) / 100;

function shape(inv, req) {
  const t = totals(inv);
  const overdue = inv.status === 'pending' && inv.due_date && inv.due_date < today();
  const daysLate = overdue ? Math.floor((Date.parse(today()) - Date.parse(inv.due_date)) / 86400000) : 0;
  return {
    id: inv.id, number: inv.number, client_name: inv.client_name, client_email: inv.client_email,
    client_phone: inv.client_phone, currency: inv.currency, items: t.items, tax_percent: inv.tax_percent,
    subtotal: t.subtotal, tax: t.tax, total: t.total, notes: inv.notes, issue_date: inv.issue_date,
    due_date: inv.due_date, status: overdue ? 'overdue' : inv.status, paid_at: inv.paid_at,
    viewed_at: inv.viewed_at, client_says_paid_at: inv.claimed_at, days_late: daysLate,
    reminder_draft: inv.reminder, public_link: `${baseUrl(req)}/i/${inv.public_id}`,
  };
}

const getWs = (key) => db.prepare('SELECT * FROM workspaces WHERE key = ?').get(key);
const getInv = (key, id) => db.prepare('SELECT * FROM invoices WHERE ws_key = ? AND id = ?').get(key, id);

function nextNumber(key) {
  const n = db.prepare('SELECT COUNT(*) c FROM invoices WHERE ws_key = ?').get(key).c + 1;
  return 'INV-' + String(n).padStart(4, '0');
}

const itemSchema = z.object({
  description: z.string().describe('What was sold or done'),
  qty: z.number().positive().default(1),
  unit_price: z.number().nonnegative().describe('Price per unit, before tax'),
});

// ---------- MCP ----------
function buildMcp(key, req) {
  const server = new McpServer({ name: 'billchaser', version: '1.0.0' });
  const text = (o) => ({ content: [{ type: 'text', text: typeof o === 'string' ? o : JSON.stringify(o, null, 2) }] });
  const fail = (m) => ({ isError: true, content: [{ type: 'text', text: m }] });

  server.tool('create_invoice',
    'Create an invoice in the user\'s BillChaser account. Returns a public link to send to the client and the invoice id. Dates are YYYY-MM-DD.',
    {
      client_name: z.string(), client_email: z.string().optional(), client_phone: z.string().optional(),
      items: z.array(itemSchema).min(1),
      currency: z.string().default('INR'),
      tax_percent: z.number().min(0).max(100).default(0).describe('GST or other tax percent, 0 if none'),
      issue_date: z.string().optional(), due_date: z.string().describe('YYYY-MM-DD'),
      notes: z.string().optional().describe('Payment terms or a thank-you line'),
    },
    async (a) => {
      const public_id = rand(8);
      const r = db.prepare(`INSERT INTO invoices (ws_key, public_id, number, client_name, client_email, client_phone,
        currency, items, tax_percent, notes, issue_date, due_date, created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`)
        .run(key, public_id, nextNumber(key), a.client_name, a.client_email || null, a.client_phone || null,
          a.currency, JSON.stringify(a.items), a.tax_percent, a.notes || null, a.issue_date || today(), a.due_date, new Date().toISOString());
      return text(shape(getInv(key, Number(r.lastInsertRowid)), req));
    });

  server.tool('list_invoices', 'List invoices. Optional status filter: pending, paid, overdue.',
    { status: z.enum(['pending', 'paid', 'overdue']).optional() },
    async ({ status }) => {
      let rows = db.prepare('SELECT * FROM invoices WHERE ws_key = ? ORDER BY id DESC').all(key).map((r) => shape(r, req));
      if (status) rows = rows.filter((r) => r.status === status);
      return text(rows.map(({ items, ...rest }) => rest));
    });

  server.tool('get_invoice', 'Get one invoice with all line items.', { id: z.number() },
    async ({ id }) => { const i = getInv(key, id); return i ? text(shape(i, req)) : fail('Invoice not found'); });

  server.tool('update_invoice', 'Change fields on an invoice. Only send the fields that change.',
    {
      id: z.number(), client_name: z.string().optional(), client_email: z.string().optional(),
      client_phone: z.string().optional(), items: z.array(itemSchema).optional(), tax_percent: z.number().optional(),
      due_date: z.string().optional(), notes: z.string().optional(), currency: z.string().optional(),
    },
    async ({ id, ...f }) => {
      const i = getInv(key, id); if (!i) return fail('Invoice not found');
      const upd = { ...f }; if (upd.items) upd.items = JSON.stringify(upd.items);
      for (const [k, v] of Object.entries(upd)) if (v !== undefined)
        db.prepare(`UPDATE invoices SET ${k} = ? WHERE id = ? AND ws_key = ?`).run(v, id, key);
      return text(shape(getInv(key, id), req));
    });

  server.tool('mark_paid', 'Mark an invoice as paid.', { id: z.number() }, async ({ id }) => {
    if (!getInv(key, id)) return fail('Invoice not found');
    db.prepare("UPDATE invoices SET status='paid', paid_at=? WHERE id=? AND ws_key=?").run(new Date().toISOString(), id, key);
    return text(shape(getInv(key, id), req));
  });

  server.tool('get_overdue',
    'List unpaid invoices past their due date, with days late and the public link. Use this to write reminders.', {},
    async () => text(db.prepare('SELECT * FROM invoices WHERE ws_key = ?').all(key).map((r) => shape(r, req))
      .filter((r) => r.status === 'overdue').sort((a, b) => b.days_late - a.days_late)));

  server.tool('save_reminder_draft',
    'Save a payment reminder message you wrote for an invoice. The user sees it in their dashboard and sends it with one click (WhatsApp or email).',
    { id: z.number(), message: z.string() },
    async ({ id, message }) => {
      if (!getInv(key, id)) return fail('Invoice not found');
      db.prepare('UPDATE invoices SET reminder=? WHERE id=? AND ws_key=?').run(message, id, key);
      return text('Reminder saved. The user can send it from their dashboard.');
    });

  server.tool('set_business_details',
    'Save the user\'s business name, GST number and UPI id. These appear on every invoice; the UPI id adds a Pay button for clients.',
    { business_name: z.string().optional(), gstin: z.string().optional(), upi_id: z.string().optional() },
    async (a) => {
      for (const [k, v] of Object.entries(a)) if (v !== undefined) db.prepare(`UPDATE workspaces SET ${k}=? WHERE key=?`).run(v, key);
      return text(getWs(key));
    });

  server.tool('dashboard_summary', 'Totals: outstanding, overdue, collected, and a link to the dashboard.', {},
    async () => {
      const all = db.prepare('SELECT * FROM invoices WHERE ws_key = ?').all(key).map((r) => shape(r, req));
      const sum = (f) => round(all.filter(f).reduce((s, r) => s + r.total, 0));
      return text({
        invoices: all.length, outstanding: sum((r) => r.status !== 'paid'), overdue: sum((r) => r.status === 'overdue'),
        collected: sum((r) => r.status === 'paid'), dashboard: `${baseUrl(req)}/app/${key}`,
      });
    });

  return server;
}

// ---------- HTTP ----------
const app = express();
app.set('trust proxy', 1);
app.use(express.json({ limit: '1mb' }));
app.use(express.static(path.join(__dirname, 'public')));

app.post('/mcp/:key', async (req, res) => {
  if (!getWs(req.params.key)) return res.status(404).json({ error: 'Unknown workspace key' });
  const server = buildMcp(req.params.key, req);
  const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
  res.on('close', () => { transport.close(); server.close(); });
  await server.connect(transport);
  await transport.handleRequest(req, res, req.body);
});
app.all('/mcp/:key', (req, res) => res.status(405).json({ error: 'Use POST' }));

app.post('/api/signup', (req, res) => {
  const key = rand(16);
  const name = String(req.body.name || '').slice(0, 80);
  db.prepare('INSERT INTO workspaces (key, name, business_name, created_at) VALUES (?,?,?,?)')
    .run(key, name, name, new Date().toISOString());
  res.json({ key, dashboard: `${baseUrl(req)}/app/${key}`, mcp: `${baseUrl(req)}/mcp/${key}` });
});

const ws = (req, res, next) => { const w = getWs(req.params.key); if (!w) return res.status(404).json({ error: 'not found' }); req.ws = w; next(); };

app.get('/api/:key/invoices', ws, (req, res) => {
  const rows = db.prepare('SELECT * FROM invoices WHERE ws_key=? ORDER BY id DESC').all(req.params.key).map((r) => shape(r, req));
  res.json({ workspace: { ...req.ws, key: undefined }, mcp: `${baseUrl(req)}/mcp/${req.params.key}`, invoices: rows });
});

app.put('/api/:key/invoices/:id', ws, (req, res) => {
  const i = getInv(req.params.key, req.params.id); if (!i) return res.status(404).end();
  const b = req.body; const set = {};
  for (const k of ['client_name', 'client_email', 'client_phone', 'notes', 'due_date', 'currency']) if (typeof b[k] === 'string') set[k] = b[k];
  if (typeof b.tax_percent === 'number') set.tax_percent = b.tax_percent;
  if (Array.isArray(b.items)) set.items = JSON.stringify(b.items.map((x) => ({
    description: String(x.description || ''), qty: Number(x.qty) || 1, unit_price: Number(x.unit_price) || 0 })));
  if (b.status === 'paid') { set.status = 'paid'; set.paid_at = new Date().toISOString(); }
  if (b.status === 'pending') { set.status = 'pending'; set.paid_at = null; }
  for (const [k, v] of Object.entries(set)) db.prepare(`UPDATE invoices SET ${k}=? WHERE id=? AND ws_key=?`).run(v, i.id, req.params.key);
  res.json(shape(getInv(req.params.key, i.id), req));
});

app.put('/api/:key/business', ws, (req, res) => {
  for (const k of ['business_name', 'gstin', 'upi_id'])
    if (typeof req.body[k] === 'string') db.prepare(`UPDATE workspaces SET ${k}=? WHERE key=?`).run(req.body[k], req.params.key);
  res.json({ ok: true });
});

app.delete('/api/:key/invoices/:id', ws, (req, res) => {
  db.prepare('DELETE FROM invoices WHERE id=? AND ws_key=?').run(req.params.id, req.params.key); res.json({ ok: true });
});

app.get('/app/:key', (req, res) => res.sendFile(path.join(__dirname, 'public', 'dashboard.html')));

// Public invoice page: what the client sees
app.get('/i/:pid', (req, res) => {
  const inv = db.prepare('SELECT * FROM invoices WHERE public_id=?').get(req.params.pid);
  if (!inv) return res.status(404).send('Invoice not found');
  if (!inv.viewed_at) db.prepare('UPDATE invoices SET viewed_at=? WHERE id=?').run(new Date().toISOString(), inv.id);
  res.sendFile(path.join(__dirname, 'public', 'invoice.html'));
});
app.get('/api/public/:pid', (req, res) => {
  const inv = db.prepare('SELECT * FROM invoices WHERE public_id=?').get(req.params.pid);
  if (!inv) return res.status(404).end();
  const w = getWs(inv.ws_key);
  const s = shape(inv, req);
  delete s.reminder_draft;
  res.json({ invoice: s, business: { name: w.business_name, gstin: w.gstin, upi_id: w.upi_id } });
});
app.post('/api/public/:pid/paid', (req, res) => {
  const r = db.prepare("UPDATE invoices SET claimed_at=? WHERE public_id=? AND status='pending'").run(new Date().toISOString(), req.params.pid);
  res.json({ ok: r.changes > 0 });
});

app.listen(PORT, () => console.log('BillChaser on :' + PORT));
