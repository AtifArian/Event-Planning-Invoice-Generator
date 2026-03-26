const { CHANNELS } = require("../channels");
const {
  invoiceCreateSchema,
  invoiceUpdateSchema,
  paymentAddSchema,
  parse
} = require("../../utils/validate");

function ok(data) {
  return { ok: true, data };
}

function fail(error) {
  return { ok: false, error: error.message || String(error) };
}

function registerDataHandlers({ ipcMain, invoiceService, paymentService, templateService, teamMemberService }) {
  ipcMain.handle(CHANNELS.INVOICE_CREATE, (_event, payload) => {
    try {
      const input = parse(invoiceCreateSchema, payload);
      return ok(invoiceService.createInvoice(input));
    } catch (error) {
      return fail(error);
    }
  });

  ipcMain.handle(CHANNELS.INVOICE_UPDATE, (_event, payload) => {
    try {
      const input = parse(invoiceUpdateSchema, payload);
      return ok(invoiceService.updateInvoice(input));
    } catch (error) {
      return fail(error);
    }
  });

  ipcMain.handle(CHANNELS.INVOICE_GET, (_event, invoiceId) => {
    try {
      return ok(invoiceService.getInvoiceById(invoiceId));
    } catch (error) {
      return fail(error);
    }
  });

  ipcMain.handle(CHANNELS.INVOICE_LIST, (_event, payload) => {
    try {
      return ok(invoiceService.listInvoices(payload || {}));
    } catch (error) {
      return fail(error);
    }
  });

  ipcMain.handle(CHANNELS.INVOICE_MARK_COMPLETE, (_event, invoiceId) => {
    try {
      return ok(invoiceService.markComplete(invoiceId));
    } catch (error) {
      return fail(error);
    }
  });

  ipcMain.handle(CHANNELS.INVOICE_MOVE_TO_TRASH, (_event, payload) => {
    try {
      return ok(invoiceService.moveToTrash(payload.invoiceId, payload.deletedBy));
    } catch (error) {
      return fail(error);
    }
  });

  ipcMain.handle(CHANNELS.INVOICE_RESTORE, (_event, invoiceId) => {
    try {
      return ok(invoiceService.restoreFromTrash(invoiceId));
    } catch (error) {
      return fail(error);
    }
  });

  ipcMain.handle(CHANNELS.INVOICE_DELETE_PERMANENT, (_event, invoiceId) => {
    try {
      return ok(invoiceService.permanentlyDelete(invoiceId));
    } catch (error) {
      return fail(error);
    }
  });

  ipcMain.handle(CHANNELS.PAYMENT_ADD, (_event, payload) => {
    try {
      const input = parse(paymentAddSchema, payload);
      return ok(
        paymentService.addPayment({
          ...input,
          allowOverpayment: payload.allowOverpayment === true
        })
      );
    } catch (error) {
      return fail(error);
    }
  });

  ipcMain.handle(CHANNELS.PAYMENT_LIST, (_event, invoiceId) => {
    try {
      return ok(paymentService.listPayments(invoiceId));
    } catch (error) {
      return fail(error);
    }
  });

  ipcMain.handle(CHANNELS.TEMPLATE_CREATE, (_event, payload) => {
    try {
      return ok(templateService.createTemplate(payload));
    } catch (error) {
      return fail(error);
    }
  });

  ipcMain.handle(CHANNELS.TEMPLATE_UPDATE, (_event, payload) => {
    try {
      return ok(templateService.updateTemplate(payload));
    } catch (error) {
      return fail(error);
    }
  });

  ipcMain.handle(CHANNELS.TEMPLATE_LIST, (_event, payload) => {
    try {
      return ok(templateService.listTemplates(payload?.templateType));
    } catch (error) {
      return fail(error);
    }
  });

  ipcMain.handle(CHANNELS.TEMPLATE_DELETE, (_event, templateId) => {
    try {
      return ok(templateService.deleteTemplate(templateId));
    } catch (error) {
      return fail(error);
    }
  });

  ipcMain.handle(CHANNELS.TEAM_MEMBER_LIST, () => {
    try {
      return ok(teamMemberService.listMembers());
    } catch (error) {
      return fail(error);
    }
  });

  ipcMain.handle(CHANNELS.TEAM_MEMBER_UPSERT, (_event, payload) => {
    try {
      return ok(teamMemberService.upsertMember(payload || {}));
    } catch (error) {
      return fail(error);
    }
  });

  ipcMain.handle(CHANNELS.TEAM_MEMBER_DELETE, (_event, memberId) => {
    try {
      return ok(teamMemberService.deleteMember(memberId));
    } catch (error) {
      return fail(error);
    }
  });

  ipcMain.handle(CHANNELS.TEAM_MEMBER_EVENTS, (_event, memberId) => {
    try {
      return ok(teamMemberService.listMemberEvents(memberId));
    } catch (error) {
      return fail(error);
    }
  });
}

module.exports = { registerDataHandlers };
