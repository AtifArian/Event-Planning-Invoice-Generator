class PaymentService {
  constructor(db) {
    this.db = db;
  }

  addPayment({ invoiceId, amount, paidOn, note, allowOverpayment = false }) {
    const invoice = this.db.prepare("SELECT * FROM invoices WHERE id = ?").get(invoiceId);
    if (!invoice) {
      throw new Error("Invoice not found");
    }

    if (invoice.is_deleted) {
      throw new Error("Cannot add payment to a trashed invoice");
    }

    const paymentAmount = Number(amount);
    const nextDue = Number(invoice.due_amount) - paymentAmount;
    if (!allowOverpayment && nextDue < 0) {
      throw new Error("Payment exceeds due amount");
    }

    const nextPaymentNumber =
      this.db
        .prepare("SELECT COUNT(1) as count FROM invoice_payments WHERE invoice_id = ?")
        .get(invoiceId).count + 1;

    const effectivePaidOn = paidOn || new Date().toISOString().slice(0, 10);

    const transaction = this.db.transaction(() => {
      this.db
        .prepare(
          `
            INSERT INTO invoice_payments (invoice_id, payment_label, amount, paid_on, note)
            VALUES (?, ?, ?, ?, ?)
          `
        )
        .run(invoiceId, `payment-${nextPaymentNumber}`, paymentAmount, effectivePaidOn, note || null);

      this.db
        .prepare(
          `
            UPDATE invoices
            SET paid_total = paid_total + ?,
                due_amount = MAX(0, due_amount - ?),
                status = CASE WHEN MAX(0, due_amount - ?) = 0 THEN status ELSE 'pending' END,
                updated_at = datetime('now')
            WHERE id = ?
          `
        )
        .run(paymentAmount, paymentAmount, paymentAmount, invoiceId);
    });

    transaction();

    const updated = this.db.prepare("SELECT * FROM invoices WHERE id = ?").get(invoiceId);
    const payments = this.listPayments(invoiceId);
    return { invoice: updated, payments };
  }

  listPayments(invoiceId) {
    return this.db
      .prepare("SELECT * FROM invoice_payments WHERE invoice_id = ? ORDER BY id ASC")
      .all(invoiceId);
  }
}

module.exports = { PaymentService };
