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

const PAGES = {"index": "<!doctype html><html lang=\"en\"><head><meta charset=\"utf-8\"><meta name=\"viewport\" content=\"width=device-width,initial-scale=1\">\n<title>BillChaser - invoices your Claude writes, you control</title><link rel=\"stylesheet\" href=\"/style.css\"></head><body><div class=\"wrap\">\n<h1>BillChaser</h1>\n<p class=\"mute\">Tell Claude about the work you did. It writes the invoice and files it here. You edit it, send a link, and BillChaser keeps watching who has paid.</p>\n<div class=\"card\" id=\"start\"><h2>Get your workspace</h2>\n<label>Your name or business</label><input id=\"name\" placeholder=\"e.g. Rohan Design Studio\">\n<p><button id=\"go\">Create workspace</button></p></div>\n<div class=\"card\" id=\"done\" style=\"display:none\"><h2>You are in</h2>\n<p><b>1. Connect Claude.</b> In Claude go to Settings &rarr; Connectors &rarr; Add custom connector. Paste this URL:</p>\n<p><code id=\"mcp\"></code></p>\n<p><b>2. Keep your dashboard link.</b> Anyone with this link can see your invoices, so treat it like a password.</p>\n<p><a class=\"btn\" id=\"dash\">Open dashboard</a></p>\n<p><b>3. Ask Claude:</b> <i>\"Invoice Mehta Traders for 3 logo concepts at 4500 each, plus 18% GST, due in 15 days.\"</i></p></div>\n</div>\n<script>\ndocument.getElementById('go').onclick=async()=>{\n const r=await fetch('/api/signup',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({name:document.getElementById('name').value})});\n const d=await r.json();document.getElementById('start').style.display='none';document.getElementById('done').style.display='block';\n document.getElementById('mcp').textContent=d.mcp;document.getElementById('dash').href=d.dashboard;\n try{localStorage.setItem('bc_dash',d.dashboard)}catch(e){}\n};\n</script></body></html>\n", "dashboard": "<!doctype html><html lang=\"en\"><head><meta charset=\"utf-8\"><meta name=\"viewport\" content=\"width=device-width,initial-scale=1\">\n<title>BillChaser dashboard</title><link rel=\"stylesheet\" href=\"/style.css\"></head><body><div class=\"wrap\">\n<div class=\"row\" style=\"justify-content:space-between\"><h1>BillChaser</h1><div class=\"row\"><button class=\"ghost\" id=\"biz\">Business details</button><button class=\"ghost\" id=\"csv\">Export CSV</button></div></div>\n<div class=\"stats\" id=\"stats\"></div>\n<div class=\"card\"><table id=\"tbl\"></table><p class=\"mute\" id=\"empty\" style=\"display:none\">No invoices yet. Ask Claude to create one.</p></div>\n<div class=\"card\"><h2>Connect Claude</h2><p class=\"mute\">Settings &rarr; Connectors &rarr; Add custom connector, then paste:</p><code id=\"mcp\"></code></div>\n</div>\n<div class=\"modal\" id=\"edit\"><div class=\"card\"><h2 id=\"etitle\"></h2>\n<div class=\"row\"><div style=\"flex:2\"><label>Client</label><input id=\"e_client\"></div><div style=\"flex:2\"><label>Email</label><input id=\"e_email\"></div><div style=\"flex:1\"><label>Phone (with country code)</label><input id=\"e_phone\"></div></div>\n<div class=\"row\"><div><label>Due date</label><input id=\"e_due\" type=\"date\"></div><div><label>Tax %</label><input id=\"e_tax\" type=\"number\" step=\"0.01\"></div><div><label>Currency</label><input id=\"e_cur\"></div></div>\n<label>Line items</label><table class=\"items\" id=\"e_items\"></table><button class=\"ghost\" id=\"addrow\">+ Add line</button>\n<label>Notes</label><textarea id=\"e_notes\" rows=\"2\"></textarea>\n<label>Reminder message (written by Claude, you can edit)</label><textarea id=\"e_rem\" rows=\"4\" placeholder=\"Ask Claude: 'write reminders for my overdue invoices'\"></textarea>\n<div class=\"row\" style=\"margin-top:12px\"><button id=\"save\">Save</button><button class=\"ghost\" id=\"wa\">WhatsApp reminder</button><button class=\"ghost\" id=\"mail\">Email reminder</button><button class=\"ghost\" id=\"open\">Open client page</button><button class=\"ghost\" id=\"close\">Close</button></div></div></div>\n<div class=\"modal\" id=\"bm\"><div class=\"card\"><h2>Business details</h2>\n<label>Business name</label><input id=\"b_name\"><label>GSTIN</label><input id=\"b_gst\"><label>UPI id (adds a Pay button for clients)</label><input id=\"b_upi\" placeholder=\"name@bank\">\n<div class=\"row\" style=\"margin-top:12px\"><button id=\"bsave\">Save</button><button class=\"ghost\" id=\"bclose\">Close</button></div></div></div>\n<script>\nconst key=location.pathname.split('/').pop(),api='/api/'+key;\nconst $=(i)=>document.getElementById(i);\nconst el=(t,txt,cls)=>{const e=document.createElement(t);if(txt!==undefined)e.textContent=txt;if(cls)e.className=cls;return e};\nconst money=(c,n)=>new Intl.NumberFormat('en-IN',{style:'currency',currency:c||'INR'}).format(n);\nlet data=null,cur=null;\nasync function load(){\n const r=await fetch(api+'/invoices');if(!r.ok){document.body.textContent='Workspace not found';return}\n data=await r.json();$('mcp').textContent=data.mcp;render();\n}\nfunction render(){\n const inv=data.invoices,sum=(f)=>inv.filter(f).reduce((s,i)=>s+i.total,0);\n const st=$('stats');st.textContent='';\n [['Outstanding',sum(i=>i.status!=='paid')],['Overdue',sum(i=>i.status==='overdue')],['Collected',sum(i=>i.status==='paid')]].forEach(([k,v])=>{const d=el('div','','stat');d.append(el('span',k,'mute'),el('b',money('INR',v)));st.append(d)});\n const t=$('tbl');t.textContent='';const hr=el('tr');['#','Client','Due','Total','Status',''].forEach(h=>hr.append(el('th',h)));t.append(hr);\n $('empty').style.display=inv.length?'none':'block';\n inv.forEach(i=>{const tr=el('tr');tr.append(el('td',i.number),el('td',i.client_name));\n  const due=el('td',i.due_date+(i.days_late?` (${i.days_late}d late)`:''));tr.append(due,el('td',money(i.currency,i.total)));\n  const s=el('td');s.append(el('span',i.status,'pill '+i.status));\n  if(i.client_says_paid_at&&i.status!=='paid')s.append(el('div','client says paid','mute'));\n  else if(i.viewed_at&&i.status!=='paid')s.append(el('div','client viewed','mute'));tr.append(s);\n  const a=el('td');const b=el('button','Open');b.className='ghost';b.onclick=()=>openEdit(i);a.append(b);\n  if(i.status!=='paid'){const p=el('button','Paid');p.style.marginLeft='6px';p.onclick=async()=>{await put(i.id,{status:'paid'});load()};a.append(p)}\n  tr.append(a);t.append(tr)});\n}\nconst put=(id,b)=>fetch(api+'/invoices/'+id,{method:'PUT',headers:{'content-type':'application/json'},body:JSON.stringify(b)});\nfunction addRow(x){const tr=el('tr');\n [['description',x.description,'text'],['qty',x.qty,'number'],['unit_price',x.unit_price,'number']].forEach(([k,v,ty])=>{const td=el('td');const i=document.createElement('input');i.type=ty;i.value=v;i.dataset.k=k;if(ty==='number')i.step='any';td.append(i);tr.append(td)});\n const td=el('td');const rm=el('button','x');rm.className='danger';rm.onclick=()=>tr.remove();td.append(rm);tr.append(td);$('e_items').append(tr)}\nfunction openEdit(i){cur=i;$('etitle').textContent=i.number+' - '+i.client_name;\n $('e_client').value=i.client_name||'';$('e_email').value=i.client_email||'';$('e_phone').value=i.client_phone||'';\n $('e_due').value=i.due_date||'';$('e_tax').value=i.tax_percent||0;$('e_cur').value=i.currency||'INR';\n $('e_notes').value=i.notes||'';$('e_rem').value=i.reminder_draft||'';$('e_items').textContent='';i.items.forEach(addRow);$('edit').classList.add('on')}\n$('addrow').onclick=()=>addRow({description:'',qty:1,unit_price:0});\n$('close').onclick=()=>$('edit').classList.remove('on');\n$('save').onclick=async()=>{\n const items=[...$('e_items').querySelectorAll('tr')].map(tr=>{const o={};tr.querySelectorAll('input').forEach(i=>o[i.dataset.k]=i.type==='number'?Number(i.value):i.value);return o});\n await put(cur.id,{client_name:$('e_client').value,client_email:$('e_email').value,client_phone:$('e_phone').value,due_date:$('e_due').value,\n  tax_percent:Number($('e_tax').value),currency:$('e_cur').value,notes:$('e_notes').value,items});\n $('edit').classList.remove('on');load()};\n$('open').onclick=()=>window.open(cur.public_link,'_blank');\nconst msg=()=>$('e_rem').value||`Hi ${cur.client_name}, a gentle reminder that invoice ${cur.number} for ${money(cur.currency,cur.total)} is due. ${cur.public_link}`;\n$('wa').onclick=()=>window.open('https://wa.me/'+($('e_phone').value||'').replace(/\\D/g,'')+'?text='+encodeURIComponent(msg()),'_blank');\n$('mail').onclick=()=>{location.href='mailto:'+encodeURIComponent($('e_email').value)+'?subject='+encodeURIComponent('Payment reminder: '+cur.number)+'&body='+encodeURIComponent(msg())};\n$('biz').onclick=()=>{$('b_name').value=data.workspace.business_name||'';$('b_gst').value=data.workspace.gstin||'';$('b_upi').value=data.workspace.upi_id||'';$('bm').classList.add('on')};\n$('bclose').onclick=()=>$('bm').classList.remove('on');\n$('bsave').onclick=async()=>{await fetch(api+'/business',{method:'PUT',headers:{'content-type':'application/json'},body:JSON.stringify({business_name:$('b_name').value,gstin:$('b_gst').value,upi_id:$('b_upi').value})});$('bm').classList.remove('on');load()};\n$('csv').onclick=()=>{const q=(s)=>'\"'+String(s??'').replace(/\"/g,'\"\"')+'\"';\n const rows=[['number','client','email','issue_date','due_date','currency','subtotal','tax','total','status']].concat(data.invoices.map(i=>[i.number,i.client_name,i.client_email,i.issue_date,i.due_date,i.currency,i.subtotal,i.tax,i.total,i.status]));\n const a=document.createElement('a');a.href=URL.createObjectURL(new Blob([rows.map(r=>r.map(q).join(',')).join('\\n')],{type:'text/csv'}));a.download='invoices.csv';a.click()};\nload();\n</script></body></html>\n", "invoice": "<!doctype html><html lang=\"en\"><head><meta charset=\"utf-8\"><meta name=\"viewport\" content=\"width=device-width,initial-scale=1\">\n<title>Invoice</title><link rel=\"stylesheet\" href=\"/style.css\"><style>@media print{.noprint{display:none}body{background:#fff}}</style></head><body><div class=\"wrap\" style=\"max-width:760px\">\n<div class=\"card\" id=\"inv\">Loading...</div></div>\n<script>\nconst pid=location.pathname.split('/').pop();\nconst el=(t,txt,cls)=>{const e=document.createElement(t);if(txt!==undefined)e.textContent=txt;if(cls)e.className=cls;return e};\nconst money=(c,n)=>new Intl.NumberFormat('en-IN',{style:'currency',currency:c||'INR'}).format(n);\n(async()=>{\n const r=await fetch('/api/public/'+pid);const root=document.getElementById('inv');root.textContent='';\n if(!r.ok){root.textContent='Invoice not found';return}\n const {invoice:i,business:b}=await r.json();document.title='Invoice '+i.number;\n const head=el('div');head.className='row';head.style.justifyContent='space-between';\n const l=el('div');l.append(el('h1',b.name||'Invoice'));if(b.gstin)l.append(el('div','GSTIN: '+b.gstin,'mute'));\n const rt=el('div');rt.style.textAlign='right';rt.append(el('h2',i.number));rt.append(el('span',i.status.toUpperCase(),'pill '+i.status));\n head.append(l,rt);root.append(head);\n root.append(el('p','Billed to: '+i.client_name+(i.client_email?' ('+i.client_email+')':'')));\n root.append(el('p','Issued '+i.issue_date+'   |   Due '+i.due_date,'mute'));\n const t=el('table');const hr=el('tr');['Description','Qty','Rate','Amount'].forEach((h,k)=>{const th=el('th',h);if(k)th.className='right';hr.append(th)});t.append(hr);\n i.items.forEach(x=>{const tr=el('tr');tr.append(el('td',x.description),el('td',String(x.qty),'right'),el('td',money(i.currency,x.unit_price),'right'),el('td',money(i.currency,x.qty*x.unit_price),'right'));t.append(tr)});\n root.append(t);\n const tot=el('div');tot.style.textAlign='right';tot.style.marginTop='12px';\n tot.append(el('div','Subtotal '+money(i.currency,i.subtotal)));\n if(i.tax_percent)tot.append(el('div','Tax ('+i.tax_percent+'%) '+money(i.currency,i.tax)));\n const g=el('h2','Total '+money(i.currency,i.total));tot.append(g);root.append(tot);\n if(i.notes)root.append(el('p',i.notes,'mute'));\n if(i.status!=='paid'){\n  const act=el('div','');act.className='row noprint';\n  if(b.upi_id&&(i.currency||'INR')==='INR'){const a=el('a','Pay with UPI','btn');\n   a.href='upi://pay?pa='+encodeURIComponent(b.upi_id)+'&pn='+encodeURIComponent(b.name||'')+'&am='+i.total+'&cu=INR&tn='+encodeURIComponent(i.number);act.append(a);}\n  const p=el('button',i.client_says_paid_at?'Thanks, noted as paid':\"I've paid this\");p.className='ghost';p.disabled=!!i.client_says_paid_at;\n  p.onclick=async()=>{await fetch('/api/public/'+pid+'/paid',{method:'POST'});p.textContent='Thanks, noted as paid';p.disabled=true};\n  const pr=el('button','Print / save PDF');pr.className='ghost';pr.onclick=()=>window.print();\n  act.append(p,pr);root.append(act);\n } else {const pr=el('button','Print / save PDF');pr.className='ghost noprint';pr.onclick=()=>window.print();root.append(pr);}\n})();\n</script></body></html>\n", "css": ":root{--bg:#f6f7fb;--card:#fff;--ink:#14161f;--mute:#667085;--line:#e4e7ee;--brand:#4f46e5;--ok:#16a34a;--warn:#d97706;--bad:#dc2626}\n*{box-sizing:border-box}body{margin:0;font:15px/1.5 system-ui,-apple-system,Segoe UI,Roboto,sans-serif;background:var(--bg);color:var(--ink)}\n.wrap{max-width:980px;margin:0 auto;padding:24px 16px}\nh1{font-size:26px;margin:0 0 6px}h2{font-size:18px;margin:0 0 10px}\n.card{background:var(--card);border:1px solid var(--line);border-radius:12px;padding:18px;margin-bottom:16px}\n.mute{color:var(--mute)}.row{display:flex;gap:12px;flex-wrap:wrap;align-items:center}\nbutton,.btn{background:var(--brand);color:#fff;border:0;border-radius:8px;padding:9px 14px;font:inherit;cursor:pointer;text-decoration:none;display:inline-block}\nbutton.ghost{background:#fff;color:var(--ink);border:1px solid var(--line)}button.danger{background:#fff;color:var(--bad);border:1px solid var(--line)}\ninput,textarea,select{font:inherit;padding:8px 10px;border:1px solid var(--line);border-radius:8px;width:100%;background:#fff}\nlabel{display:block;font-size:13px;color:var(--mute);margin:8px 0 3px}\ntable{width:100%;border-collapse:collapse}th,td{text-align:left;padding:10px 8px;border-bottom:1px solid var(--line);vertical-align:top}\nth{font-size:12px;text-transform:uppercase;letter-spacing:.04em;color:var(--mute)}\n.pill{padding:2px 9px;border-radius:99px;font-size:12px;font-weight:600}\n.pending{background:#eef2ff;color:var(--brand)}.paid{background:#dcfce7;color:var(--ok)}.overdue{background:#fee2e2;color:var(--bad)}\n.stats{display:grid;grid-template-columns:repeat(auto-fit,minmax(150px,1fr));gap:12px;margin-bottom:16px}\n.stat{background:var(--card);border:1px solid var(--line);border-radius:12px;padding:14px}.stat b{display:block;font-size:22px}\ncode{background:#eef0f6;padding:2px 6px;border-radius:6px;word-break:break-all}\n.modal{position:fixed;inset:0;background:#0007;display:none;align-items:flex-start;justify-content:center;overflow:auto;padding:20px}\n.modal.on{display:flex}.modal .card{width:100%;max-width:640px;margin-top:20px}\n.items td{padding:4px}.right{text-align:right}\n@media (max-width:640px){.hide-s{display:none}}\n"};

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
app.get('/', (req, res) => res.type('html').send(PAGES.index));
app.get('/style.css', (req, res) => res.type('css').send(PAGES.css));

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

app.get('/app/:key', (req, res) => res.type('html').send(PAGES.dashboard));

// Public invoice page: what the client sees
app.get('/i/:pid', (req, res) => {
  const inv = db.prepare('SELECT * FROM invoices WHERE public_id=?').get(req.params.pid);
  if (!inv) return res.status(404).send('Invoice not found');
  if (!inv.viewed_at) db.prepare('UPDATE invoices SET viewed_at=? WHERE id=?').run(new Date().toISOString(), inv.id);
  res.type('html').send(PAGES.invoice);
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
