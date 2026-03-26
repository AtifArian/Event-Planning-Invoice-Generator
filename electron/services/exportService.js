const fs = require("fs");
const path = require("path");
const { BrowserWindow, dialog } = require("electron");

class ExportService {
  constructor(db) {
    this.db = db;
  }

  async exportInvoicePdf(invoice, suggestedName = "invoice.pdf") {
    const { canceled, filePath } = await dialog.showSaveDialog({
      title: "Export Invoice PDF",
      defaultPath: suggestedName,
      filters: [{ name: "PDF", extensions: ["pdf"] }]
    });

    if (canceled || !filePath) {
      return { canceled: true };
    }

    const tempWindow = new BrowserWindow({
      show: false,
      webPreferences: { sandbox: true }
    });

    const safe = (value) =>
      String(value ?? "-")
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/\"/g, "&quot;")
        .replace(/'/g, "&#39;");

    const formatDateLong = (value) => {
      if (!value) return "-";
      const date = new Date(value);
      if (Number.isNaN(date.getTime())) return safe(value);
      return date.toLocaleDateString("en-US", {
        year: "numeric",
        month: "long",
        day: "numeric"
      });
    };

    const formatDateShort = (value) => {
      if (!value) return "-";
      const date = new Date(value);
      if (Number.isNaN(date.getTime())) return safe(value);
      return date.toLocaleDateString("en-US", {
        month: "short",
        day: "numeric",
        year: "numeric"
      });
    };

    const formatMoneyBdt = (value) => {
      const amount = Number(value || 0);
      const hasDecimals = Math.abs(amount % 1) > 0;
      return new Intl.NumberFormat("en-IN", {
        minimumFractionDigits: hasDecimals ? 2 : 0,
        maximumFractionDigits: 2
      }).format(amount);
    };

    const formatTime = (value) => {
      if (!value) return "-";
      const [h, m] = String(value).split(":");
      const hours = Number(h);
      const minutes = Number(m);
      if (Number.isNaN(hours) || Number.isNaN(minutes)) {
        return safe(value);
      }
      const normalizedHours = ((hours % 24) + 24) % 24;
      const period = normalizedHours >= 12 ? "PM" : "AM";
      const hour12 = normalizedHours % 12 || 12;
      return `${hour12}:${String(minutes).padStart(2, "0")} ${period}`;
    };

    let squad = [];
    if (Array.isArray(invoice.squad)) {
      squad = invoice.squad;
    } else {
      try {
        squad = JSON.parse(invoice.squad_json || "[]");
      } catch (_error) {
        squad = [];
      }
    }

    const items = Array.isArray(invoice.items) ? invoice.items : [];
    const payments = Array.isArray(invoice.payments) ? invoice.payments : [];
    const itinerarySource = Array.isArray(invoice.itinerary)
      ? invoice.itinerary
      : (() => {
          try {
            const parsed = JSON.parse(invoice.itinerary_json || "[]");
            return Array.isArray(parsed) ? parsed : [];
          } catch (_error) {
            return [];
          }
        })();

    const itinerary = itinerarySource.length
      ? itinerarySource
      : invoice.event_date || invoice.event_venue
        ? [
            {
              title: "",
              venue: invoice.event_venue || "",
              date: invoice.event_date || "",
              time: ""
            }
          ]
        : [];

    const clientLines = safe(invoice.client_name)
      .split(" & ")
      .filter(Boolean);
    const primaryClient = clientLines[0] || safe(invoice.client_name);
    const secondaryClient = clientLines[1] || "";

    const totalFromItems = items.reduce(
      (sum, item) =>
        sum +
        Number(
          item.line_total ||
            Number(item.quantity) * Number(item.unit_price || item.unitPrice || 0)
        ),
      0
    );

    const itineraryHtml = itinerary.length
      ? itinerary
          .map(
            (entry) => `
              <div class="itinerary-row">
                <div>
                  <p class="itinerary-title">${safe(entry.title || "Event")}</p>
                  <p class="itinerary-venue">${safe(entry.venue || "-")}</p>
                </div>
                <p class="itinerary-datetime">${safe(formatDateShort(entry.date || ""))}<br><span>${safe(formatTime(entry.time || ""))}</span></p>
              </div>
            `
          )
          .join("")
      : `
        <div class="itinerary-row">
          <div>
            <p class="itinerary-title">-</p>
            <p class="itinerary-venue">-</p>
          </div>
          <p class="itinerary-datetime">-<br><span>-</span></p>
        </div>
      `;

    const itemsHtml = items.length
      ? items
          .map(
            (item) => `
              <div class="service-row">
                <div class="service-name">${safe(item.description || "-")}</div>
                <div class="service-details">${safe(item.description || "-")}</div>
                <div class="service-amount">৳ ${formatMoneyBdt(item.line_total || Number(item.quantity) * Number(item.unit_price || item.unitPrice || 0))}</div>
              </div>
            `
          )
          .join("")
      : `
        <div class="service-row">
          <div class="service-name">-</div>
          <div class="service-details">-</div>
          <div class="service-amount">৳ 0</div>
        </div>
      `;

    const defaultTerms = [
      "Final media delivery may take up to 45 business days from the final event date.",
      "For every extra hour of coverage beyond the agreed schedule, a fee of ৳ 2,000 will be charged.",
      "Booking advance is non-refundable and required to secure your event dates."
    ];
    const termsLines = String(invoice.terms_text || "")
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean);
    const termsHtml = (termsLines.length ? termsLines : defaultTerms)
      .map((line) => `<li>${safe(line)}</li>`)
      .join("");

    const qrTargetUrl = "https://www.facebook.com/ChitraDarpanBD";
    const fallbackQrImageUrl = `https://quickchart.io/qr?text=${encodeURIComponent(
      qrTargetUrl
    )}&size=520&ecLevel=H&margin=2`;
    const qrImageCandidates = [
      path.join(process.cwd(), "qrcode.png"),
      path.join(process.cwd(), "assets", "qr-code.png"),
      path.join(process.cwd(), "assets", "qr-code.jpg"),
      path.join(process.cwd(), "assets", "qr-code.jpeg"),
      path.join(process.cwd(), "qr-code.png")
    ];

    let qrImageUrl = fallbackQrImageUrl;
    for (const candidate of qrImageCandidates) {
      if (!fs.existsSync(candidate)) {
        continue;
      }

      const imageBuffer = fs.readFileSync(candidate);
      const ext = path.extname(candidate).toLowerCase();
      const mime = ext === ".jpg" || ext === ".jpeg" ? "image/jpeg" : "image/png";
      qrImageUrl = `data:${mime};base64,${imageBuffer.toString("base64")}`;
      break;
    }

    const html = `<!DOCTYPE html>
<html>
<head>
<meta charset="UTF-8">
<title>${safe(invoice.invoice_number)}</title>
<style>
  @page {
    size: A4;
    margin: 0;
  }
  * { box-sizing: border-box; }
  body {
    margin: 0;
    background-color: #f5f5f5;
    color: #1a1c1c;
    font-family: Inter, "Segoe UI", Arial, sans-serif;
    -webkit-print-color-adjust: exact;
    print-color-adjust: exact;
    line-height: 1.35;
  }
  .a4-page {
    width: 210mm;
    height: 297mm;
    box-sizing: border-box;
    margin: 0;
    background-color: #ffffff;
    padding: 40px 48px;
    border: 1px solid #e5e7eb;
    display: flex;
    flex-direction: column;
    overflow: hidden;
  }
  @media print {
    body { background: white; margin: 0; }
    .a4-page {
      margin: 0;
      border: none;
      width: 210mm;
      height: 297mm;
    }
  }
  .header {
    display: flex;
    justify-content: space-between;
    align-items: flex-start;
    margin-bottom: 20px;
    border-bottom: 1px solid rgba(198, 198, 198, 0.6);
    padding-bottom: 20px;
    gap: 16px;
  }
  .brand {
    margin: 0 0 4px;
    font-size: 30px;
    font-weight: 900;
    letter-spacing: -0.02em;
    color: #1a1c1c;
  }
  .brand-sub {
    margin: 0;
    font-size: 11px;
    letter-spacing: 0.2em;
    text-transform: uppercase;
    color: #5d5f5f;
    font-weight: 500;
  }
  .doc-card {
    margin-top: 18px;
    background: #f7f7f7;
    border: 1px solid rgba(198, 198, 198, 0.45);
    border-radius: 8px;
    padding: 12px 14px;
    min-width: 260px;
    width: fit-content;
  }
  .doc-label,
  .section-label {
    font-size: 10px;
    text-transform: uppercase;
    letter-spacing: 0.18em;
    color: #5d5f5f;
    margin: 0 0 4px;
    font-weight: 700;
  }
  .doc-id {
    margin: 0;
    font-size: 26px;
    line-height: 1.1;
    font-weight: 600;
    letter-spacing: -0.02em;
  }
  .doc-date {
    margin: 4px 0 0;
    color: #5d5f5f;
    font-size: 13px;
  }
  .qr-wrap {
    display: flex;
    flex-direction: column;
    align-items: flex-end;
    gap: 10px;
  }
  .qr-wrap a {
    display: inline-block;
    line-height: 0;
  }
  .qr-wrap img {
    width: 132px;
    height: 132px;
    border: 1px solid #c6c6c6;
    border-radius: 6px;
    padding: 4px;
    background: #fff;
    object-fit: cover;
  }
  .qr-caption {
    margin: 0;
    font-size: 10px;
    text-transform: uppercase;
    letter-spacing: 0.16em;
    color: #5d5f5f;
    font-weight: 600;
  }
  .editorial-grid {
    display: grid;
    grid-template-columns: 1.2fr 1.5fr;
    gap: 1.5rem;
    margin-bottom: 20px;
  }
  .card {
    background: #f7f7f7;
    border: 1px solid rgba(198, 198, 198, 0.45);
    border-radius: 8px;
    padding: 16px;
  }
  .invoice-to-name {
    margin: 0;
    font-size: 19px;
    font-weight: 700;
    color: #1a1c1c;
    line-height: 1.25;
  }
  .invoice-contact {
    margin: 8px 0 0;
    color: #5d5f5f;
    font-size: 13px;
    line-height: 1.4;
  }
  .itinerary-header {
    margin: 0 0 8px;
    padding-bottom: 8px;
    border-bottom: 1px solid rgba(198, 198, 198, 0.4);
    font-size: 10px;
    text-transform: uppercase;
    letter-spacing: 0.18em;
    color: #5d5f5f;
    font-weight: 700;
  }
  .itinerary-row {
    display: flex;
    justify-content: space-between;
    align-items: flex-start;
    gap: 10px;
    margin-bottom: 10px;
  }
  .itinerary-title {
    margin: 0;
    font-size: 13px;
    color: #1a1c1c;
    font-weight: 700;
    line-height: 1.25;
  }
  .itinerary-venue {
    margin: 2px 0 0;
    font-size: 11px;
    color: #5d5f5f;
    line-height: 1.35;
  }
  .itinerary-datetime {
    margin: 0;
    text-align: right;
    font-size: 12px;
    color: #1a1c1c;
    font-weight: 600;
    line-height: 1.25;
    white-space: nowrap;
  }
  .itinerary-datetime span {
    font-size: 10px;
    color: #5d5f5f;
    font-weight: 400;
  }
  .services {
    margin-bottom: 20px;
    border: 1px solid rgba(198, 198, 198, 0.5);
    border-radius: 8px;
    overflow: hidden;
    background: #fff;
  }
  .service-head,
  .service-row {
    display: grid;
    grid-template-columns: 4fr 5fr 3fr;
    gap: 10px;
    align-items: start;
    padding: 11px 12px;
  }
  .service-head {
    background: #f0efef;
    border-bottom: 1px solid rgba(198, 198, 198, 0.5);
    color: #1a1c1c;
    font-size: 10px;
    letter-spacing: 0.14em;
    text-transform: uppercase;
    font-weight: 700;
  }
  .service-row {
    border-bottom: 1px solid rgba(198, 198, 198, 0.35);
    font-size: 12px;
  }
  .service-row:last-child { border-bottom: none; }
  .service-name {
    font-size: 13px;
    color: #1a1c1c;
    font-weight: 600;
    line-height: 1.35;
  }
  .service-details {
    color: #5d5f5f;
    font-size: 12px;
    line-height: 1.45;
  }
  .service-amount {
    color: #1a1c1c;
    text-align: right;
    font-size: 14px;
    font-weight: 500;
  }
  .finance {
    margin-top: 0;
    background: #f7f7f7;
    border: 1px solid rgba(198, 198, 198, 0.5);
    border-radius: 8px;
    padding: 16px;
    display: flex;
    justify-content: space-between;
    align-items: flex-start;
    gap: 14px;
  }
  .terms {
    max-width: 55%;
    padding-right: 14px;
    border-right: 1px solid rgba(198, 198, 198, 0.45);
  }
  .terms h4 {
    margin: 0 0 8px;
    font-size: 10px;
    text-transform: uppercase;
    letter-spacing: 0.14em;
    color: #1a1c1c;
    font-weight: 700;
  }
  .terms ul {
    margin: 0;
    padding-left: 16px;
    color: #5d5f5f;
    font-size: 11px;
    line-height: 1.45;
  }
  .summary {
    width: 235px;
    margin-left: auto;
  }
  .summary-row {
    display: flex;
    justify-content: space-between;
    gap: 10px;
    padding: 2px 4px;
    font-size: 13px;
    color: #5d5f5f;
  }
  .summary-row b { color: #1a1c1c; }
  .summary-row.advance {
    border-bottom: 1px solid rgba(198, 198, 198, 0.45);
    margin-bottom: 8px;
    padding-bottom: 8px;
  }
  .remaining {
    background: #1a1c1c;
    color: #fff;
    border-radius: 12px;
    padding: 12px 14px;
    margin-top: 8px;
    position: relative;
    overflow: hidden;
  }
  .remaining-label {
    margin: 0 0 2px;
    font-size: 9px;
    text-transform: uppercase;
    letter-spacing: 0.14em;
    color: rgba(255,255,255,0.85);
    font-weight: 700;
  }
  .remaining-value {
    margin: 0;
    font-size: 27px;
    line-height: 1.1;
    letter-spacing: -0.02em;
    font-weight: 900;
    color: #fff;
  }
  .remaining-glow {
    position: absolute;
    width: 92px;
    height: 92px;
    right: -30px;
    bottom: -34px;
    border-radius: 999px;
    background: rgba(255,255,255,0.12);
    filter: blur(14px);
  }
  .footer {
    margin-top: 16px;
    padding-top: 12px;
    border-top: 2px solid rgba(198, 198, 198, 0.5);
    display: flex;
    justify-content: space-between;
    align-items: flex-end;
    gap: 12px;
  }
  .footer-thanks {
    margin: 0;
    font-size: 12px;
    color: #1a1c1c;
    font-weight: 700;
    letter-spacing: -0.01em;
  }
  .signature-label {
    margin: 0 0 4px;
    font-size: 9px;
    text-transform: uppercase;
    letter-spacing: 0.14em;
    color: #1a1c1c;
    font-weight: 700;
    text-align: right;
  }
  .signature-line {
    width: 160px;
    height: 2px;
    background: rgba(26, 28, 28, 0.25);
    margin: 0 0 4px auto;
  }
  .signature-role {
    margin: 0;
    font-size: 9px;
    text-transform: uppercase;
    letter-spacing: 0.14em;
    color: #5d5f5f;
    font-weight: 600;
    text-align: right;
  }
</style>
</head>
<body>
  <main class="a4-page">
    <header class="header">
      <div>
        <h1 class="brand">চিত্রদর্পন - ChitraDarpan</h1>
        <p class="brand-sub">Mirror of Memories</p>
        <div class="doc-card">
          <p class="doc-label">Document Identification</p>
          <h2 class="doc-id">${safe(invoice.invoice_number)}</h2>
          <p class="doc-date">Issued: ${safe(formatDateLong(invoice.created_at))}</p>
        </div>
      </div>
      <div class="qr-wrap">
        <a href="${qrTargetUrl}" target="_blank" rel="noopener noreferrer">
          <img alt="QR Code" src="${qrImageUrl}" />
        </a>
        <p class="qr-caption">Facebook Page</p>
      </div>
    </header>

    <section class="editorial-grid">
      <div class="card">
        <h3 class="section-label">Invoice To</h3>
        <p class="invoice-to-name">${primaryClient}</p>
        ${secondaryClient ? `<p class="invoice-to-name">&amp; ${secondaryClient}</p>` : ""}
        <div class="invoice-contact">
          <p style="margin:0;">${safe(invoice.client_phone || "-")}</p>
          <p style="margin:0;">${safe(invoice.client_email || "-")}</p>
        </div>
      </div>
      <div class="card">
        <h3 class="itinerary-header">Event Itinerary &amp; Venues</h3>
        ${itineraryHtml}
      </div>
    </section>

    <section class="services">
      <div class="service-head">
        <div>Service / Package</div>
        <div>Details</div>
        <div style="text-align:right;">Amount</div>
      </div>
      ${itemsHtml}
    </section>

    <section class="finance">
      <div class="terms">
        <h4>Terms &amp; Conditions</h4>
        <ul>
          ${termsHtml}
        </ul>
      </div>
      <div class="summary">
        <div class="summary-row"><span>Subtotal</span><b>৳ ${formatMoneyBdt(totalFromItems || invoice.total_amount)}</b></div>
        <div class="summary-row advance"><span>Booking Advance</span><b>-৳ ${formatMoneyBdt(invoice.advance_amount)}</b></div>
        <div class="remaining">
          <p class="remaining-label">Remaining Balance</p>
          <p class="remaining-value">৳ ${formatMoneyBdt(invoice.due_amount)}</p>
          <div class="remaining-glow"></div>
        </div>
      </div>
    </section>

    <footer class="footer">
      <div>
        <p class="footer-thanks">Thank you for letting us capture your story.</p>
      </div>
      <div>
        <p class="signature-label">Authorized Signature</p>
        <div class="signature-line"></div>
        <p class="signature-role">Management</p>
      </div>
    </footer>
  </main>
</body>
</html>`;

    await tempWindow.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`);
    const pdfBuffer = await tempWindow.webContents.printToPDF({
      printBackground: true,
      pageSize: "A4",
      landscape: false,
      margins: {
        top: 0,
        bottom: 0,
        left: 0,
        right: 0
      },
      preferCSSPageSize: true
    });

    fs.writeFileSync(filePath, pdfBuffer);
    tempWindow.destroy();

    return { canceled: false, filePath };
  }

  async exportJsonBundle(payload) {
    const { canceled, filePath } = await dialog.showSaveDialog({
      title: "Export Data JSON",
      defaultPath: `invoice-export-${Date.now()}.json`,
      filters: [{ name: "JSON", extensions: ["json"] }]
    });

    if (canceled || !filePath) {
      return { canceled: true };
    }

    fs.writeFileSync(filePath, JSON.stringify(payload, null, 2), "utf8");
    return { canceled: false, filePath };
  }

  async importJsonBundle() {
    const { canceled, filePaths } = await dialog.showOpenDialog({
      title: "Import Data JSON",
      properties: ["openFile"],
      filters: [{ name: "JSON", extensions: ["json"] }]
    });

    if (canceled || !filePaths.length) {
      return { canceled: true };
    }

    const raw = fs.readFileSync(filePaths[0], "utf8");
    const data = JSON.parse(raw);
    return { canceled: false, sourceFile: filePaths[0], data };
  }

  snapshotData() {
    const invoices = this.db.prepare("SELECT * FROM invoices").all();
    const invoiceItems = this.db.prepare("SELECT * FROM invoice_items").all();
    const invoicePayments = this.db.prepare("SELECT * FROM invoice_payments").all();
    const templates = this.db.prepare("SELECT * FROM templates").all();
    const teamMembers = this.db.prepare("SELECT * FROM team_members").all();
    const teamMemberEvents = this.db.prepare("SELECT * FROM team_member_events").all();

    return {
      exportedAt: new Date().toISOString(),
      invoices,
      invoiceItems,
      invoicePayments,
      templates,
      teamMembers,
      teamMemberEvents
    };
  }

  importData(data, mode = "skip") {
    const transaction = this.db.transaction(() => {
      const importedInvoiceIds = new Set();
      const importedInvoiceSquads = new Map();

      const insertMemberEvent = this.db.prepare(
        `INSERT INTO team_member_events (member_name, invoice_id, assigned_role, updated_at)
         VALUES (@member_name, @invoice_id, @assigned_role, @updated_at)
         ON CONFLICT(member_name, invoice_id) DO UPDATE SET
           assigned_role = excluded.assigned_role,
           updated_at = excluded.updated_at`
      );

      for (const invoice of data.invoices || []) {
        const exists = this.db.prepare("SELECT id FROM invoices WHERE id = ?").get(invoice.id);
        if (exists && mode === "skip") {
          continue;
        }
        if (exists && mode === "overwrite") {
          this.db.prepare("DELETE FROM team_member_events WHERE invoice_id = ?").run(invoice.id);
          this.db.prepare("DELETE FROM invoice_items WHERE invoice_id = ?").run(invoice.id);
          this.db.prepare("DELETE FROM invoice_payments WHERE invoice_id = ?").run(invoice.id);
          this.db.prepare("DELETE FROM invoices WHERE id = ?").run(invoice.id);
        }

        let squadList = [];
        try {
          const parsed = JSON.parse(invoice.squad_json || "[]");
          squadList = Array.isArray(parsed) ? parsed : [];
        } catch (_error) {
          squadList = Array.isArray(invoice.squad) ? invoice.squad : [];
        }

        this.db
          .prepare(
            `INSERT INTO invoices (id, type, invoice_number, client_name, client_phone, client_email, total_amount, paid_total, due_amount, status, is_deleted, deleted_at, deleted_by, advance_amount, event_date, event_venue, notes, terms_text, squad_json, itinerary_json, created_at, updated_at)
             VALUES (@id, @type, @invoice_number, @client_name, @client_phone, @client_email, @total_amount, @paid_total, @due_amount, @status, @is_deleted, @deleted_at, @deleted_by, @advance_amount, @event_date, @event_venue, @notes, @terms_text, @squad_json, @itinerary_json, @created_at, @updated_at)`
          )
          .run({
            ...invoice,
            client_phone: invoice.client_phone ?? null,
            client_email: invoice.client_email ?? null,
            advance_amount: invoice.advance_amount ?? 0,
            event_date: invoice.event_date ?? null,
            event_venue: invoice.event_venue ?? null,
            notes: invoice.notes ?? null,
            terms_text: invoice.terms_text ?? invoice.termsText ?? null,
            squad_json: invoice.squad_json ?? JSON.stringify(squadList),
            itinerary_json:
              invoice.itinerary_json ??
              JSON.stringify(Array.isArray(invoice.itinerary) ? invoice.itinerary : [])
          });

        importedInvoiceIds.add(invoice.id);
        importedInvoiceSquads.set(invoice.id, squadList);
      }

      for (const item of data.invoiceItems || []) {
        if (!importedInvoiceIds.has(item.invoice_id)) {
          continue;
        }

        this.db
          .prepare(
            "INSERT INTO invoice_items (invoice_id, description, quantity, unit_price, line_total) VALUES (@invoice_id, @description, @quantity, @unit_price, @line_total)"
          )
          .run({
            invoice_id: item.invoice_id,
            description: item.description,
            quantity: item.quantity,
            unit_price: item.unit_price,
            line_total: item.line_total
          });
      }

      for (const payment of data.invoicePayments || []) {
        if (!importedInvoiceIds.has(payment.invoice_id)) {
          continue;
        }

        this.db
          .prepare(
            "INSERT INTO invoice_payments (invoice_id, payment_label, amount, paid_on, note, created_at) VALUES (@invoice_id, @payment_label, @amount, @paid_on, @note, @created_at)"
          )
          .run({
            invoice_id: payment.invoice_id,
            payment_label: payment.payment_label,
            amount: payment.amount,
            paid_on: payment.paid_on,
            note: payment.note ?? null,
            created_at: payment.created_at ?? new Date().toISOString()
          });
      }

      for (const template of data.templates || []) {
        const templateId = String(template.id || "").trim();
        if (!templateId) {
          continue;
        }

        this.db
          .prepare(
            `INSERT INTO templates (id, template_type, name, content_json, created_at, updated_at)
             VALUES (@id, @template_type, @name, @content_json, @created_at, @updated_at)
             ON CONFLICT(id) DO UPDATE SET
               template_type = excluded.template_type,
               name = excluded.name,
               content_json = excluded.content_json,
               updated_at = excluded.updated_at`
          )
          .run({
            id: templateId,
            template_type: template.template_type,
            name: template.name,
            content_json: template.content_json,
            created_at: template.created_at ?? new Date().toISOString(),
            updated_at: template.updated_at ?? new Date().toISOString()
          });
      }

      for (const member of data.teamMembers || []) {
        const memberName = String(member.name || "").trim();
        const memberPhone = String(member.phone || "").trim();
        if (!memberName || !memberPhone) {
          continue;
        }

        this.db
          .prepare(
            `INSERT INTO team_members (name, role, phone, created_at, updated_at)
             VALUES (@name, @role, @phone, @created_at, @updated_at)
             ON CONFLICT(name) DO UPDATE SET
               role = excluded.role,
               phone = excluded.phone,
               updated_at = excluded.updated_at`
          )
          .run({
            name: memberName,
            role: member.role ?? "Unassigned",
            phone: memberPhone,
            created_at: member.created_at ?? new Date().toISOString(),
            updated_at: member.updated_at ?? new Date().toISOString()
          });
      }

      if (Array.isArray(data.teamMemberEvents) && data.teamMemberEvents.length > 0) {
        for (const eventLink of data.teamMemberEvents) {
          if (!importedInvoiceIds.has(eventLink.invoice_id)) {
            continue;
          }

          const memberName = String(eventLink.member_name || eventLink.memberName || "").trim();
          if (!memberName) {
            continue;
          }

          insertMemberEvent.run({
            member_name: memberName,
            invoice_id: eventLink.invoice_id,
            assigned_role: String(eventLink.assigned_role || "").trim() || null,
            updated_at: eventLink.updated_at ?? new Date().toISOString()
          });
        }
      } else {
        for (const [invoiceId, squadList] of importedInvoiceSquads.entries()) {
          const uniqueByName = new Map();
          for (const member of Array.isArray(squadList) ? squadList : []) {
            const memberName = String(member?.name || "").trim();
            if (!memberName) {
              continue;
            }

            const role = String(member?.role || "").trim() || null;
            uniqueByName.set(memberName.toLowerCase(), { memberName, role });
          }

          for (const { memberName, role } of uniqueByName.values()) {
            insertMemberEvent.run({
              member_name: memberName,
              invoice_id: invoiceId,
              assigned_role: role,
              updated_at: new Date().toISOString()
            });
          }
        }
      }
    });

    transaction();
    return { imported: true };
  }
}

module.exports = { ExportService };
