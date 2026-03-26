const { v4: uuidv4 } = require("uuid");

class InvoiceService {
  constructor(db) {
    this.db = db;
  }

  normalizeSquadMembers(squad) {
    const uniqueByName = new Map();

    for (const member of Array.isArray(squad) ? squad : []) {
      const memberName = String(member?.name || "").trim();
      if (!memberName) {
        continue;
      }

      const key = memberName.toLowerCase();
      const assignedRole = String(member?.role || "").trim() || null;
      uniqueByName.set(key, { name: memberName, role: assignedRole });
    }

    return Array.from(uniqueByName.values());
  }

  syncInvoiceMemberEvents(invoiceId, squad) {
    const normalizedMembers = this.normalizeSquadMembers(squad);
    this.db.prepare("DELETE FROM team_member_events WHERE invoice_id = ?").run(invoiceId);

    if (!normalizedMembers.length) {
      return;
    }

    const insertLink = this.db.prepare(
      `INSERT INTO team_member_events (member_name, invoice_id, assigned_role, updated_at)
       VALUES (?, ?, ?, datetime('now'))
       ON CONFLICT(member_name, invoice_id) DO UPDATE SET
         assigned_role = excluded.assigned_role,
         updated_at = datetime('now')`
    );

    for (const member of normalizedMembers) {
      insertLink.run(member.name, invoiceId, member.role);
    }
  }

  parseItinerary(raw) {
    try {
      const parsed = JSON.parse(raw || "[]");
      return Array.isArray(parsed) ? parsed : [];
    } catch (_error) {
      return [];
    }
  }

  buildItineraryFallback(eventDate, eventVenue) {
    if (!eventDate && !eventVenue) {
      return [];
    }

    return [
      {
        title: "",
        venue: eventVenue || "",
        date: eventDate || "",
        time: ""
      }
    ];
  }

  normalizeItinerary(type, itinerary, eventDate, eventVenue) {
    if (type !== "wedding") {
      return [];
    }

    const cleaned = (Array.isArray(itinerary) ? itinerary : [])
      .map((entry) => ({
        title: String(entry.title || "").trim(),
        venue: String(entry.venue || "").trim(),
        date: String(entry.date || "").trim(),
        time: String(entry.time || "").trim()
      }))
      .filter((entry) => entry.venue || entry.date || entry.title || entry.time);

    if (cleaned.length > 0) {
      return cleaned;
    }

    return this.buildItineraryFallback(eventDate, eventVenue);
  }

  generateInvoiceNumber(type) {
    const prefix = type === "wedding" ? "WED" : "BDAY";
    const now = new Date();
    const yyyy = String(now.getFullYear());
    const mm = String(now.getMonth() + 1).padStart(2, "0");
    const dd = String(now.getDate()).padStart(2, "0");
    const datePart = `${yyyy}${mm}${dd}`;

    for (let attempt = 0; attempt < 20; attempt += 1) {
      const randomPart = Math.random().toString(36).slice(2, 6).toUpperCase();
      const invoiceNumber = `${prefix}-${datePart}-${randomPart}`;
      const exists = this.db
        .prepare("SELECT 1 FROM invoices WHERE invoice_number = ? LIMIT 1")
        .get(invoiceNumber);

      if (!exists) {
        return invoiceNumber;
      }
    }

    throw new Error("Unable to generate unique invoice number. Please retry.");
  }

  createInvoice(input) {
    const id = uuidv4();
    const advanceAmount = Number(input.advanceAmount ?? input.paidTotal ?? 0);
    const paidTotal = Math.max(0, advanceAmount);
    const dueAmount = Math.max(0, Number(input.totalAmount) - paidTotal);
    const status = dueAmount > 0 ? "pending" : "completed";
    const invoiceNumber = this.generateInvoiceNumber(input.type);

    const insertInvoice = this.db.prepare(`
      INSERT INTO invoices (
        id, type, invoice_number, client_name, client_phone, client_email, total_amount, paid_total, due_amount, status, advance_amount, event_date, event_venue, notes, terms_text, squad_json, itinerary_json, updated_at
      ) VALUES (
        @id, @type, @invoice_number, @client_name, @client_phone, @client_email, @total_amount, @paid_total, @due_amount, @status, @advance_amount, @event_date, @event_venue, @notes, @terms_text, @squad_json, @itinerary_json, datetime('now')
      )
    `);

    const insertItem = this.db.prepare(`
      INSERT INTO invoice_items (invoice_id, description, quantity, unit_price, line_total)
      VALUES (@invoice_id, @description, @quantity, @unit_price, @line_total)
    `);

    const transaction = this.db.transaction(() => {
      const itinerary = this.normalizeItinerary(
        input.type,
        input.itinerary,
        input.eventDate,
        input.eventVenue
      );

      insertInvoice.run({
        id,
        type: input.type,
        invoice_number: invoiceNumber,
        client_name: input.clientName,
        client_phone: input.clientPhone || null,
        client_email: input.clientEmail || null,
        total_amount: Number(input.totalAmount),
        paid_total: paidTotal,
        due_amount: dueAmount,
        status,
        advance_amount: advanceAmount,
        event_date: input.eventDate || null,
        event_venue: input.eventVenue || null,
        notes: input.notes || null,
        terms_text: input.termsText || null,
        squad_json: JSON.stringify(input.squad || []),
        itinerary_json: JSON.stringify(itinerary)
      });

      for (const item of input.items || []) {
        insertItem.run({
          invoice_id: id,
          description: item.description,
          quantity: Number(item.quantity),
          unit_price: Number(item.unitPrice),
          line_total: Number(item.quantity) * Number(item.unitPrice)
        });
      }

      this.syncInvoiceMemberEvents(id, input.squad || []);
    });

    transaction();
    return this.getInvoiceById(id);
  }

  getInvoiceById(invoiceId) {
    const invoice = this.db.prepare("SELECT * FROM invoices WHERE id = ?").get(invoiceId);
    if (!invoice) {
      return null;
    }

    const items = this.db
      .prepare("SELECT * FROM invoice_items WHERE invoice_id = ? ORDER BY id ASC")
      .all(invoiceId);
    const payments = this.db
      .prepare("SELECT * FROM invoice_payments WHERE invoice_id = ? ORDER BY id ASC")
      .all(invoiceId);

    let squad = [];
    try {
      squad = JSON.parse(invoice.squad_json || "[]");
    } catch (_error) {
      squad = [];
    }

    const itinerary = this.normalizeItinerary(
      invoice.type,
      this.parseItinerary(invoice.itinerary_json),
      invoice.event_date,
      invoice.event_venue
    );

    return {
      ...invoice,
      squad,
      itinerary,
      items,
      payments
    };
  }

  listInvoices({ segment = "pending", query = "" } = {}) {
    let where = "WHERE 1=1";

    if (segment === "trash") {
      where += " AND is_deleted = 1";
    } else if (segment === "all") {
      where += " AND is_deleted = 0";
    } else {
      where += " AND is_deleted = 0";
      if (segment === "completed") {
        where += " AND status = 'completed'";
      } else {
        where += " AND status = 'pending'";
      }
    }

    const hasQuery = query && query.trim().length > 0;
    if (hasQuery) {
      where += " AND (invoice_number LIKE @query OR client_name LIKE @query OR created_at LIKE @query)";
    }

    return this.db
      .prepare(`
        SELECT *
        FROM invoices
        ${where}
        ORDER BY datetime(created_at) DESC
      `)
      .all({ query: `%${query}%` });
  }

  updateInvoice(input) {
    const existing = this.getInvoiceById(input.invoiceId);
    if (!existing) {
      throw new Error("Invoice not found");
    }

    const clientName = input.clientName ?? existing.client_name;
    const clientPhone = input.clientPhone ?? existing.client_phone;
    const clientEmail = input.clientEmail ?? existing.client_email;
    const totalAmount = Number(input.totalAmount ?? existing.total_amount);
    const paymentsTotal = this.db
      .prepare("SELECT COALESCE(SUM(amount), 0) as total FROM invoice_payments WHERE invoice_id = ?")
      .get(input.invoiceId).total;
    const advanceAmount = Number(input.advanceAmount ?? existing.advance_amount ?? 0);
    const paidTotal = Number(paymentsTotal) + advanceAmount;
    const dueAmount = Math.max(0, totalAmount - paidTotal);
    const status = input.status ?? (dueAmount > 0 ? "pending" : "completed");

    const eventDate = input.eventDate ?? existing.event_date;
    const eventVenue = input.eventVenue ?? existing.event_venue;
    const notes = input.notes ?? existing.notes;
    const termsText = input.termsText ?? existing.terms_text;
    const squad = input.squad ?? existing.squad;
    const itinerary = this.normalizeItinerary(
      existing.type,
      input.itinerary ?? existing.itinerary,
      eventDate,
      eventVenue
    );

    const transaction = this.db.transaction(() => {
      this.db
        .prepare(
          `UPDATE invoices SET client_name = ?, client_phone = ?, client_email = ?, total_amount = ?, paid_total = ?, due_amount = ?, status = ?, advance_amount = ?, event_date = ?, event_venue = ?, notes = ?, terms_text = ?, squad_json = ?, itinerary_json = ?, updated_at = datetime('now') WHERE id = ?`
        )
        .run(
          clientName,
          clientPhone || null,
          clientEmail || null,
          totalAmount,
          paidTotal,
          dueAmount,
          status,
          advanceAmount,
          eventDate || null,
          eventVenue || null,
          notes || null,
          termsText || null,
          JSON.stringify(squad || []),
          JSON.stringify(itinerary),
          input.invoiceId
        );

      if (Array.isArray(input.items)) {
        this.db.prepare("DELETE FROM invoice_items WHERE invoice_id = ?").run(input.invoiceId);
        const insertItem = this.db.prepare(
          "INSERT INTO invoice_items (invoice_id, description, quantity, unit_price, line_total) VALUES (@invoice_id, @description, @quantity, @unit_price, @line_total)"
        );

        for (const item of input.items) {
          insertItem.run({
            invoice_id: input.invoiceId,
            description: item.description,
            quantity: Number(item.quantity),
            unit_price: Number(item.unitPrice),
            line_total: Number(item.quantity) * Number(item.unitPrice)
          });
        }
      }

      this.syncInvoiceMemberEvents(input.invoiceId, squad || []);
    });

    transaction();

    return this.getInvoiceById(input.invoiceId);
  }

  markComplete(invoiceId) {
    const invoice = this.getInvoiceById(invoiceId);
    if (!invoice) {
      throw new Error("Invoice not found");
    }

    if (Number(invoice.due_amount) > 0) {
      throw new Error("Cannot mark complete until due amount is zero");
    }

    this.db
      .prepare("UPDATE invoices SET status = 'completed', updated_at = datetime('now') WHERE id = ?")
      .run(invoiceId);

    return this.getInvoiceById(invoiceId);
  }

  moveToTrash(invoiceId, deletedBy = "system") {
    this.db
      .prepare(
        "UPDATE invoices SET is_deleted = 1, deleted_at = datetime('now'), deleted_by = ?, updated_at = datetime('now') WHERE id = ?"
      )
      .run(deletedBy, invoiceId);

    return this.getInvoiceById(invoiceId);
  }

  restoreFromTrash(invoiceId) {
    this.db
      .prepare(
        "UPDATE invoices SET is_deleted = 0, deleted_at = NULL, deleted_by = NULL, updated_at = datetime('now') WHERE id = ?"
      )
      .run(invoiceId);

    return this.getInvoiceById(invoiceId);
  }

  permanentlyDelete(invoiceId) {
    const transaction = this.db.transaction(() => {
      this.db.prepare("DELETE FROM team_member_events WHERE invoice_id = ?").run(invoiceId);
      this.db.prepare("DELETE FROM invoice_items WHERE invoice_id = ?").run(invoiceId);
      this.db.prepare("DELETE FROM invoice_payments WHERE invoice_id = ?").run(invoiceId);
      this.db.prepare("DELETE FROM invoices WHERE id = ?").run(invoiceId);
    });

    transaction();
    return { invoiceId, deleted: true };
  }
}

module.exports = { InvoiceService };
