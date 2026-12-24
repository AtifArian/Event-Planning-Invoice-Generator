import { accountName, choose, fillAccountSelects, loadAccounts, loadCosts, usualAccount } from "./accounts.js";
import { $, ask, attempt, call, cents, count, day, editing, el, hideToast, icon, invoke, listen, onClick, open, openMenu, show, taka, toast, today, when } from "./ui.js";

Object.assign(open, { list: loadList, team: loadTeam, settings: loadSettings, invoice: openInvoice });
for (const button of document.querySelectorAll(".nav")) {
  button.addEventListener("click", () => attempt(async () => { show(button.dataset.view); await open[button.dataset.view](); }));
}

// ---------- Invoice list ----------

const PAGE = 100;
const TABS = [["all", "All"], ["unpaid", "Unpaid"], ["paid", "Paid"], ["trash", "Trash"]];
const listing = { tab: "all", limit: PAGE, turn: 0 };

for (const [tab, label] of TABS) {
  $("tabs").append(el("button", { id: `tab-${tab}`, onclick: () => attempt(() => { listing.tab = tab; listing.limit = PAGE; return loadList(); }) }, label));
}
let typing;
$("search").addEventListener("input", () => {
  clearTimeout(typing);
  typing = setTimeout(() => attempt(() => { listing.limit = PAGE; return loadList(); }), 120);
});
onClick("show-more", () => { listing.limit += PAGE; return loadList(); });

async function loadList() {
  const turn = ++listing.turn;
  const query = $("search").value;
  const [invoices, counts] = await Promise.all([
    call("invoice:list", { segment: listing.tab, query, limit: listing.limit }),
    call("invoice:counts", { query })
  ]);
  if (turn !== listing.turn) return; // A newer search has started.
  for (const [tab, label] of TABS) {
    $(`tab-${tab}`).textContent = `${label} ${counts[tab]}`;
    $(`tab-${tab}`).setAttribute("aria-pressed", tab === listing.tab);
  }
  const total = counts[listing.tab];
  const owed = listing.tab === "all" || listing.tab === "unpaid" ? `, ${taka(counts.due)} still to collect` : "";
  const nothing = query.trim() ? "Nothing matches that search." : listing.tab === "all" ? "No invoices yet. Create the first one with New invoice." : "Nothing here.";
  $("list-summary").textContent = total ? `${count(total, "invoice")}${owed}` : nothing;
  $("invoices").replaceChildren(...invoices.map(invoiceRow));
  $("show-more").hidden = invoices.length >= total;
}

function invoiceRow(invoice) {
  const due = invoice.due_amount > 0;
  const trashed = Boolean(invoice.is_deleted);
  const preview = () => openPreview(invoice.id, invoice.invoice_number);
  const actions = trashed
    ? [["Preview PDF", preview], ["Restore", () => restore(invoice)], ["Delete forever", () => deleteForever(invoice), true]]
    : [
        ["Preview PDF", preview],
        ["Save PDF", () => savePdf(invoice.id)],
        !due && invoice.status === "pending" && ["Mark as done", () => markDone(invoice)],
        ["Move to trash", () => trash(invoice), true]
      ].filter(Boolean);
  const badge = due ? `${taka(invoice.due_amount)} due` : invoice.status === "completed" ? "Done" : "Paid";
  return el("li", {},
    el("button", { className: "open", onclick: () => attempt(() => (trashed ? preview() : openInvoice(invoice.id))) },
      el("span", {}, el("strong", {}, invoice.client_name), el("span", { className: "muted" }, invoice.invoice_number)),
      el("span", { className: "muted kind" }, invoice.type === "wedding" ? "Wedding" : "Birthday"),
      el("span", { className: "muted" }, day(invoice.event_date)),
      el("span", { className: "num total" }, taka(invoice.total_amount)),
      el("span", { className: `badge ${due ? "due" : "paid"}` }, badge)),
    el("button", { className: "icon", "aria-label": `More actions for ${invoice.client_name}`, onclick: (event) => openMenu(event.currentTarget, actions) }, icon("more"))
  );
}

async function trash(invoice) {
  await call("invoice:move-to-trash", { invoiceId: invoice.id, deletedBy: "desktop-user" });
  if (editing.id === invoice.id) fillEditor(null);
  await loadList();
  toast(`Moved ${invoice.client_name} to trash`, "Undo", () => restore(invoice));
}
async function restore(invoice) {
  await call("invoice:restore", invoice.id);
  await loadList();
  toast(`Restored ${invoice.client_name}`);
}
async function deleteForever(invoice) {
  const text = `${invoice.client_name}, ${invoice.invoice_number}\n\nThis can't be undone.`;
  if (!(await ask({ title: "Delete this invoice forever?", text, ok: "Delete forever" }))) return;
  await call("invoice:delete-permanent", invoice.id);
  await loadList();
  toast("Invoice deleted");
}
async function markDone(invoice) {
  await call("invoice:mark-complete", invoice.id);
  await loadList();
  toast(`${invoice.client_name} marked as done`);
}

// ---------- Invoice editor ----------

const form = $("editor");
let members = [];

const remover = (row, label) => el("button", { type: "button", className: "icon", "aria-label": label, onclick: () => { row.remove(); changed(); } }, icon("close"));

function addItem(item = {}) {
  const row = el("div", { className: "item" },
    el("input", { name: "description", value: item.description ?? "", "aria-label": "Description" }),
    el("input", { name: "quantity", type: "number", min: 1, step: 1, value: item.quantity ?? 1, "aria-label": "Quantity" }),
    el("input", { name: "unitPrice", type: "number", min: 0, step: 0.01, value: item.unit_price ?? "", "aria-label": "Unit price" }),
    el("span", { className: "num" }));
  row.append(remover(row, "Remove item"));
  $("items").append(row);
  return row;
}
function addEvent(entry = {}) {
  const row = el("div", { className: "event" },
    el("input", { name: "title", value: entry.title ?? "", placeholder: "Title (Holud, Ceremony)", "aria-label": "Event title" }),
    el("input", { name: "venue", value: entry.venue ?? "", placeholder: "Venue", "aria-label": "Event venue" }),
    el("input", { name: "date", type: "date", value: entry.date ?? "", "aria-label": "Event date" }),
    el("input", { name: "time", type: "time", value: entry.time ?? "", "aria-label": "Event time" }));
  row.append(remover(row, "Remove event"));
  $("itinerary").append(row);
  return row;
}
const read = (row) => Object.fromEntries([...row.querySelectorAll("input")].map((input) => [input.name, input.value.trim()]));

function setDirty(dirty) {
  editing.dirty = dirty;
  $("save-state").textContent = dirty ? "Unsaved changes" : editing.id ? "Saved" : "";
}
function changed() {
  setDirty(true);
  refreshTotals();
}
form.addEventListener("input", (event) => {
  event.target.classList.remove("bad");
  // Typing a payment or looking up a member doesn't change the invoice itself.
  if (["pay-amount", "pay-note", "pay-date", "pay-account", "squad-name"].includes(event.target.id)) return;
  if (event.target.name === "type") showType();
  changed();
});
const showType = () => ($("itinerary-card").hidden = form.elements.type.value !== "wedding");

function refreshTotals() {
  let total = 0;
  for (const row of $("items").children) {
    const { quantity, unitPrice } = read(row);
    const amount = Number(quantity) * Number(unitPrice) || 0;
    row.querySelector("span").textContent = taka(amount);
    total += amount;
  }
  const payments = (editing.invoice?.payments ?? []).reduce((sum, payment) => sum + payment.amount, 0);
  const paid = cents(payments + (Number(form.elements.advanceAmount.value) || 0));
  const due = Math.max(0, cents(total - paid));
  $("sum-total").textContent = taka(total);
  $("sum-paid").textContent = taka(paid);
  $("sum-due").textContent = taka(due);
  $("sum-due").className = due > 0 ? "owed" : total > 0 ? "clear" : "";
  $("pay-full").hidden = due <= 0;
  $("advance-account").hidden = !(Number(form.elements.advanceAmount.value) > 0);
  return cents(total);
}

function renderSquad() {
  $("squad").replaceChildren(
    ...editing.squad.map((member) => {
      const row = el("li", {}, el("span", {}, member.name, " ", el("span", { className: "muted" }, [member.role, member.phone].filter(Boolean).join(", "))));
      row.append(el("button", { type: "button", className: "icon", "aria-label": `Remove ${member.name}`, onclick: () => { editing.squad = editing.squad.filter((m) => m !== member); renderSquad(); changed(); } }, icon("close")));
      return row;
    })
  );
}

function fillEditor(invoice) {
  form.reset();
  Object.assign(editing, { id: invoice?.id ?? null, invoice, squad: invoice?.squad ?? [] });
  for (const bad of form.querySelectorAll(".bad")) bad.classList.remove("bad");
  for (const radio of form.elements.type) radio.disabled = Boolean(invoice);
  if (invoice) {
    const fields = { type: "type", clientName: "client_name", clientPhone: "client_phone", clientEmail: "client_email", eventDate: "event_date", eventVenue: "event_venue", advanceAmount: "advance_amount", notes: "notes" };
    for (const [name, column] of Object.entries(fields)) form.elements[name].value = invoice[column] ?? "";
  }
  $("items").replaceChildren();
  $("itinerary").replaceChildren();
  (invoice?.items?.length ? invoice.items : [{}]).forEach(addItem);
  (invoice?.itinerary?.length ? invoice.itinerary : [{}]).forEach(addEvent);
  $("editor-title").textContent = invoice?.client_name ?? "New invoice";
  $("editor-number").textContent = invoice?.invoice_number ?? "";
  fillAccountSelects();
  choose(form.elements.advanceAccountId, invoice ? invoice.advance_account_id : usualAccount());
  $("pay-account").value = usualAccount();
  $("pay-date").value = today();
  $("costs-card").hidden = !invoice;
  if (invoice) attempt(loadCosts);
  $("payments-card").hidden = !invoice;
  $("open-preview").hidden = !invoice;
  $("payments").replaceChildren(
    ...(invoice?.payments ?? []).map((payment) =>
      el("li", {}, el("span", {}, day(payment.paid_on), " ", el("span", { className: "muted" }, [accountName(payment.account_id), payment.note].filter(Boolean).join(", "))), el("span", { className: "num" }, taka(payment.amount))))
  );
  renderSquad();
  showType();
  refreshTotals();
  setDirty(false);
}

async function mayLeave() {
  if (!editing.dirty) return true;
  const name = form.elements.clientName.value.trim() || "the new invoice";
  return ask({ title: "Discard unsaved changes?", text: `Your changes to ${name} haven't been saved.`, ok: "Discard", cancel: "Keep editing" });
}
async function startEditor(invoice) {
  fillEditor(invoice);
  show("editor");
  members = await call("team-member:list");
  $("member-names").replaceChildren(...members.map((m) => el("option", { value: m.name }, m.role)));
}
async function openInvoice(id) {
  if (editing.id === id && editing.dirty) return show("editor");
  if (!(await mayLeave())) return show("editor");
  const invoice = await call("invoice:get", id);
  if (!invoice) throw "That invoice no longer exists.";
  await startEditor(invoice);
}
onClick("new-invoice", async () => {
  if (!editing.id && editing.dirty) return show("editor"); // Go back to the one already started.
  if (!(await mayLeave())) return show("editor");
  await startEditor(null);
  form.elements.clientName.focus();
});

/** Marks the field, moves to it, and stops the save. */
function reject(input, message) {
  input.classList.add("bad");
  input.focus();
  throw message;
}

function collect() {
  const field = form.elements;
  if (!field.clientName.value.trim()) reject(field.clientName, "Enter the client's name.");
  if (!field.clientPhone.value.trim()) reject(field.clientPhone, "Enter the client's phone number.");
  if (!field.clientEmail.value.trim() || !field.clientEmail.checkValidity()) reject(field.clientEmail, "Enter a valid email address.");
  if (!field.advanceAmount.checkValidity()) reject(field.advanceAmount, "The advance must be 0 or more, with at most 2 decimals.");

  const items = [];
  for (const row of $("items").children) {
    const { description, quantity, unitPrice } = read(row);
    const [text, amount, price] = row.querySelectorAll("input");
    if (!description && !unitPrice) continue; // An untouched row.
    if (!description) reject(text, "Give this item a description.");
    if (!quantity || !amount.checkValidity()) reject(amount, "Quantity must be a whole number, 1 or more.");
    if (!price.checkValidity()) reject(price, "The unit price must be 0 or more, with at most 2 decimals.");
    items.push({ description, quantity: Number(quantity), unitPrice: Number(unitPrice) });
  }
  if (refreshTotals() <= 0) reject($("items").querySelector("input") ?? addItem().querySelector("input"), "Add at least one item with a price.");

  const itinerary = [];
  if (field.type.value === "wedding") {
    for (const row of $("itinerary").children) {
      const entry = read(row);
      if (!Object.values(entry).some(Boolean)) continue;
      const [, venue, date] = row.querySelectorAll("input");
      if (!entry.venue) reject(venue, "Each event needs a venue.");
      if (!entry.date) reject(date, "Each event needs a date.");
      itinerary.push(entry);
    }
  }
  const text = (name) => field[name].value.trim();
  return {
    type: field.type.value, clientName: text("clientName"), clientPhone: text("clientPhone"), clientEmail: text("clientEmail"),
    // Empty text clears the saved value.
    eventDate: text("eventDate"), eventVenue: text("eventVenue"), notes: text("notes"),
    advanceAmount: Number(field.advanceAmount.value) || 0, advanceAccountId: field.advanceAccountId.value, totalAmount: refreshTotals(), items, itinerary, squad: editing.squad
  };
}

async function save() {
  const input = collect();
  const invoice = editing.id
    ? await call("invoice:update", { invoiceId: editing.id, ...input })
    : await call("invoice:create", { ...input, termsText: await call("terms:get") });
  fillEditor(invoice);
  return invoice;
}
form.addEventListener("submit", (event) => {
  event.preventDefault();
  attempt(async () => {
    const isNew = !editing.id;
    const invoice = await save();
    toast(isNew ? `Created ${invoice.invoice_number}` : "Invoice saved");
  }, $("save"));
});
addEventListener("keydown", (event) => {
  if (event.ctrlKey && event.key === "s") {
    event.preventDefault();
    if (!$("view-editor").hidden) form.requestSubmit($("save"));
  }
});
$("add-item").onclick = () => { addItem().querySelector("input").focus(); changed(); };
$("add-event").onclick = () => { addEvent().querySelector("input").focus(); changed(); };

async function pay(amount, { note = "", date = today(), account = usualAccount() } = {}) {
  const { payments } = await call("payment:add", { invoiceId: editing.id, amount, note, paidOn: date, accountId: account });
  if (account) localStorage.setItem("usual.account", account);
  hideToast();
  const added = payments.at(-1);
  const id = editing.id;
  fillEditor(await call("invoice:get", id));
  toast(`Payment of ${taka(amount)} added`, "Undo", async () => {
    const invoice = await call("payment:remove", added.id);
    if (editing.id === id && !editing.dirty) fillEditor(invoice);
    else if (editing.id === id) { editing.invoice.payments = invoice.payments; refreshTotals(); }
    if (!$("view-list").hidden) await loadList();
    toast("Payment removed");
  });
}
/** Payments go against the saved invoice, so save first if anything changed. */
async function saved() {
  return editing.id && !editing.dirty ? editing.invoice : save();
}
onClick("pay-full", async () => {
  const { due_amount: due } = await saved();
  if (due > 0) await pay(due);
});
onClick("add-payment", async () => {
  const amount = $("pay-amount");
  if (!(Number(amount.value) > 0) || !amount.checkValidity()) reject(amount, "Enter a payment amount above 0.");
  if (!$("pay-date").value) reject($("pay-date"), "Enter the payment date.");
  // Read these first: saving refills the form.
  const value = Number(amount.value);
  const extra = { note: $("pay-note").value.trim(), date: $("pay-date").value, account: $("pay-account").value };
  await saved();
  await pay(value, extra);
});
for (const id of ["pay-amount", "pay-note"]) {
  $(id).addEventListener("keydown", (event) => { if (event.key === "Enter") { event.preventDefault(); $("add-payment").click(); } });
}

onClick("add-squad", () => {
  const typed = $("squad-name").value.trim().toLowerCase();
  const member = typed && (members.find((m) => m.name.toLowerCase() === typed) ?? members.find((m) => m.name.toLowerCase().includes(typed)));
  if (!member) reject($("squad-name"), members.length ? "No team member has that name." : "Add people on the Team page first.");
  if (editing.squad.some((m) => m.name.toLowerCase() === member.name.toLowerCase())) throw `${member.name} is already in the squad.`;
  editing.squad = [...editing.squad, { name: member.name, role: member.role ?? "", phone: member.phone ?? "" }];
  $("squad-name").value = "";
  renderSquad();
  changed();
});
$("squad-name").addEventListener("keydown", (event) => { if (event.key === "Enter") { event.preventDefault(); $("add-squad").click(); } });

// ---------- PDF ----------

const previewing = { id: null, url: null };
async function openPreview(id, number) {
  previewing.id = id;
  $("preview-title").textContent = number;
  $("preview-status").textContent = "Making the PDF…";
  $("pdf").hidden = true;
  show("preview");
  const bytes = await invoke("pdf_preview", { id }).catch((error) => {
    $("preview-status").textContent = "The preview could not be made.";
    throw error;
  });
  if (previewing.id !== id) return;
  URL.revokeObjectURL(previewing.url);
  previewing.url = URL.createObjectURL(new Blob([bytes], { type: "application/pdf" }));
  $("pdf").src = `${previewing.url}#toolbar=0&navpanes=0&view=FitH`;
  $("pdf").hidden = false;
  $("preview-status").textContent = "This is exactly what your client gets.";
}
async function savePdf(id) {
  const name = await call("pdf:save", id);
  if (name) toast(`Saved ${name}`, "Open", () => call("pdf:open"));
}
onClick("open-preview", async () => { const invoice = await saved(); await openPreview(invoice.id, invoice.invoice_number); });
onClick("preview-edit", () => openInvoice(previewing.id));
onClick("preview-save", () => savePdf(previewing.id));

// ---------- Team ----------

async function loadTeam() {
  members = await call("team-member:list");
  $("events-card").hidden = true;
  $("members").replaceChildren(
    ...members.map((member) =>
      el("li", {},
        el("button", { className: "link", title: "Show events", onclick: () => attempt(() => showEvents(member)) }, member.name, " ", el("span", { className: "muted" }, `${member.role}, ${member.phone}`)),
        el("button", { className: "icon", "aria-label": `Remove ${member.name}`, onclick: () => attempt(() => removeMember(member)) }, icon("close"))))
  );
  if (!members.length) $("members").append(el("li", { className: "muted" }, "No one yet."));
}
async function showEvents(member) {
  const events = await call("team-member:events", member.id);
  $("events-title").textContent = events.length ? `${member.name}: ${count(events.length, "event")}` : `${member.name} has no events yet`;
  $("events").replaceChildren(
    ...events.map((event) =>
      el("li", {},
        el("button", { className: "link", onclick: () => attempt(() => openInvoice(event.invoice_id)) }, event.client_name, " ", el("span", { className: "muted" }, [day(event.event_date), event.event_venue].filter(Boolean).join(", "))),
        el("span", { className: "muted" }, event.assigned_role || member.role || "Member")))
  );
  $("events-card").hidden = false;
  $("events-card").scrollIntoView({ block: "nearest" });
}
async function removeMember(member) {
  await call("team-member:delete", member.id);
  await loadTeam();
  toast(`Removed ${member.name}`, "Undo", async () => { await call("team-member:upsert", member); await loadTeam(); });
}
$("member-form").addEventListener("submit", (event) => {
  event.preventDefault();
  attempt(async () => {
    const member = await call("team-member:upsert", Object.fromEntries(new FormData(event.target)));
    event.target.reset();
    event.target.elements.name.focus();
    await loadTeam();
    toast(`Saved ${member.name}`);
  });
});

// ---------- Settings, backups and updates ----------

async function loadSettings() {
  $("terms").value = await call("terms:get");
  await loadBackupStatus();
}
async function loadBackupStatus() {
  const status = await call("backup:status");
  const last = status.last && `${status.last.status === "success" ? "Last backup" : "Last backup failed"}: ${when(`${status.last.created_at.replace(" ", "T")}Z`)}`;
  const problem = status.last?.status === "failed" ? `. ${status.last.message}` : "";
  $("drive-status").textContent = !status.configured
    ? "Not set up on this PC: the .env file with your Google details is missing."
    : !status.connected ? "Not connected." : last ? last + problem : "Connected. No backup yet.";
  $("drive-login").textContent = status.connected ? "Log out" : "Log in with Google";
  $("drive-login").dataset.connected = status.connected;
  $("drive-backup").hidden = $("drive-restore").hidden = !status.connected;
  $("auto-backup").checked = status.enabled;
  if (![...$("auto-cron").options].some((option) => option.value === status.cron)) $("auto-cron").append(el("option", { value: status.cron }, `Custom (${status.cron})`));
  $("auto-cron").value = status.cron;
}
onClick("save-terms", async () => { $("terms").value = await call("terms:set", $("terms").value); toast("Terms saved"); });
onClick("drive-login", async () => {
  if ($("drive-login").dataset.connected === "true") {
    await call("backup:logout");
    toast("Logged out of Google");
  } else {
    toast("Finish logging in with your browser");
    await call("backup:login");
    toast("Google Drive connected");
  }
  await loadBackupStatus();
});
async function backUp() {
  try {
    await call("backup:now");
    toast("Backup saved to Google Drive");
  } finally {
    if (!$("view-settings").hidden) await loadBackupStatus();
  }
}
onClick("backup-top", backUp);
onClick("drive-backup", backUp);
onClick("drive-restore", async () => {
  const backups = await call("backup:list");
  if (!backups?.length) throw "There are no backups on Google Drive yet.";
  const choices = backups.map((b) => [b.id, `${when(b.createdTime)} (${Math.max(1, Math.round(b.size / 1024))} KB)`]);
  const text = "Invoices in the backup replace the ones here. Anything added since stays. A copy of today's data is kept on this PC first.";
  const id = await ask({ title: "Restore a backup", text, ok: "Restore", choices });
  if (!id) return;
  const { invoices } = await call("backup:restore", id);
  await loadAccounts();
  fillEditor(null);
  toast(`Restored ${count(invoices, "invoice")}`);
});
for (const id of ["auto-backup", "auto-cron"]) {
  $(id).addEventListener("change", () => attempt(async () => {
    await call("backup:schedule", { enabled: $("auto-backup").checked, cron: $("auto-cron").value });
    toast($("auto-backup").checked ? "Automatic backup is on" : "Automatic backup is off");
  }));
}
onClick("export", async () => { const name = await call("export:json"); if (name) toast(`Saved ${name}`); });
onClick("import", async () => {
  const result = await call("import:json");
  if (!result) return;
  await loadAccounts();
  await loadList();
  toast(`Imported. The file had ${count(result.invoices, "invoice")}; ones already here were left alone.`);
});

function updateReady(version) {
  $("update-text").textContent = `Version ${version} is ready`;
  $("update-bar").hidden = false;
}
$("update-later").onclick = () => { $("update-bar").hidden = true; toast("The update will install when you close the app"); };
async function installUpdate() {
  if (!(await mayLeave())) return;
  toast("Installing the update. The app will reopen by itself.");
  await call("update:install");
}
onClick("update-now", installUpdate);
onClick("check-update", async () => {
  toast("Checking for updates…");
  const version = await call("update:check");
  if (!version) return toast("You have the latest version");
  await installUpdate();
});
listen("update-ready", (event) => updateReady(event.payload));
listen("backup-done", () => { if (!$("view-settings").hidden) attempt(loadBackupStatus); });

// ---------- Start ----------

function setTheme(theme) {
  document.documentElement.className = theme;
  localStorage.setItem("ui.theme", theme);
  $("theme").textContent = theme === "dark" ? "Light mode" : "Dark mode";
}
$("theme").onclick = () => setTheme(document.documentElement.className === "dark" ? "light" : "dark");
setTheme(localStorage.getItem("ui.theme") ?? "dark");
show("list");
attempt(loadList);
attempt(async () => { await loadAccounts(); fillEditor(null); });
attempt(async () => {
  const { version } = await call("app:info");
  $("version").textContent = `v${version}`;
  $("about").textContent = `You have version ${version}. New versions download by themselves.`;
});
