// The Accounts page, and the account and cost parts of the invoice editor.
import { $, ask, attempt, call, cents, count, day, editing, el, icon, onClick, open, openMenu, taka, toast, today } from "./ui.js";

const openInvoice = (id) => open.invoice(id);

const CATEGORIES = {
  expense: ["Team payment", "Travel", "Equipment", "Printing and albums", "Food", "Venue and studio", "Marketing", "Rent and bills", "Software", "Other"],
  income: ["Equipment rental", "Print sales", "Tips", "Refund", "Other"]
};
const TITLES = { expense: "expense", income: "income", transfer: "transfer" };
const TABS = [["overview", "Overview"], ["transactions", "Transactions"], ["accounts", "Accounts"], ["owed", "To collect"]];
const PAGE = 100;
const page = { tab: "overview", limit: PAGE, turn: 0 };
let accounts = [];
let unassigned = { count: 0, amount: 0 };

// ---------- Accounts everywhere ----------

export async function loadAccounts() {
  ({ accounts, unassigned } = await call("accounts:list"));
  fillAccountSelects();
}
export const accountName = (id) => accounts.find((account) => account.id === id)?.name ?? "";

/** The account used last time, or the first one. */
export function usualAccount() {
  const active = accounts.filter((account) => !account.archived);
  return (active.find((account) => account.id === localStorage.getItem("usual.account")) ?? active[0])?.id ?? "";
}

/** Fills every account list on the page, keeping what was chosen. */
export function fillAccountSelects() {
  for (const select of document.querySelectorAll(".account-select")) {
    const chosen = select.value;
    const shown = accounts.filter((account) => !account.archived || "archived" in select.dataset || account.id === chosen);
    select.replaceChildren(
      ...(select.dataset.empty ? [el("option", { value: "" }, select.dataset.empty)] : []),
      ...shown.map((account) => el("option", { value: account.id }, account.name)),
      ...(select.dataset.none ? [el("option", { value: "none" }, select.dataset.none)] : [])
    );
    select.value = chosen;
    if (select.selectedIndex < 0) select.selectedIndex = 0;
  }
}
/** Shows an account in a list even if it has been archived since. */
export function choose(select, id) {
  if (id && ![...select.options].some((option) => option.value === id)) select.append(el("option", { value: id }, accountName(id) || "Deleted account"));
  select.value = id ?? "";
}

// ---------- Page ----------

for (const [tab, label] of TABS) {
  $("money-tabs").append(el("button", { id: `money-tab-${tab}`, onclick: () => attempt(() => openTab(tab)) }, label));
}
function openTab(tab) {
  page.tab = tab;
  page.limit = PAGE;
  return loadMoney();
}

function range() {
  const now = new Date();
  const iso = (year, month, date) => new Date(year, month, date).toLocaleDateString("en-CA");
  const [year, month] = [now.getFullYear(), now.getMonth()];
  switch ($("period").value) {
    case "month": return { from: iso(year, month, 1), to: iso(year, month + 1, 0) };
    case "last-month": return { from: iso(year, month - 1, 1), to: iso(year, month, 0) };
    case "year": return { from: iso(year, 0, 1), to: iso(year, 11, 31) };
    case "last-year": return { from: iso(year - 1, 0, 1), to: iso(year - 1, 11, 31) };
    case "custom": return { from: $("from").value, to: $("to").value };
    default: return { from: "", to: "" };
  }
}

export async function loadMoney() {
  const turn = ++page.turn;
  const current = () => turn === page.turn;
  for (const [tab] of TABS) {
    $(`money-tab-${tab}`).setAttribute("aria-pressed", tab === page.tab);
    $(`money-${tab}`).hidden = tab !== page.tab;
  }
  $("period-box").hidden = !["overview", "transactions"].includes(page.tab);
  await loadAccounts();
  if (!current()) return;
  $("unassigned").hidden = !unassigned.count || page.tab === "owed";
  $("unassigned").firstElementChild.textContent = `${taka(unassigned.amount)} from ${count(unassigned.count, "earlier payment")} isn't in an account yet, so balances don't include it.`;
  await { overview: loadOverview, transactions: loadTransactions, accounts: renderAccounts, owed: loadOwed }[page.tab](current);
}
open.accounts = loadMoney;

$("period").addEventListener("change", () => {
  const custom = $("period").value === "custom";
  $("custom-dates").hidden = !custom;
  if (custom && !$("from").value) [$("from").value, $("to").value] = [`${today().slice(0, 8)}01`, today()];
  attempt(loadMoney);
});
for (const id of ["from", "to", "money-kind", "money-account"]) $(id).addEventListener("change", () => attempt(loadMoney));
$("unassigned").querySelector("button").addEventListener("click", () => attempt(async () => {
  const id = await pickAccount("Put earlier payments in an account", "Payments from before you used accounts all go into the one you choose. You can change single payments later under Transactions.");
  if (!id) return;
  const changed = await call("ledger:assign", { id: "unassigned", accountId: id });
  await loadMoney();
  toast(`Put ${count(changed, "payment")} in ${accountName(id)}`);
}));
const pickAccount = (title, text) =>
  ask({ title, text, ok: "Choose", choices: accounts.filter((account) => !account.archived).map((account) => [account.id, account.name]) });

// ---------- Overview ----------

async function loadOverview(current) {
  const [now, first] = [new Date(), new Date()];
  first.setMonth(now.getMonth() - 11, 1);
  const [period, year] = await Promise.all([
    call("ledger:summary", range()),
    call("ledger:summary", { from: first.toLocaleDateString("en-CA"), to: today() })
  ]);
  if (!current()) return;
  const tile = (label, value, note, className = "") => el("div", { className: "tile" }, el("span", { className: "muted" }, label), el("strong", { className }, value), el("span", { className: "muted" }, note));
  $("tiles").replaceChildren(
    tile("Received", taka(period.received), "Client payments and other income"),
    tile("Spent", taka(period.spent), "All expenses"),
    tile(period.profit < 0 ? "Loss" : "Profit", taka(Math.abs(period.profit)), "Received minus spent", period.profit < 0 ? "danger" : ""),
    tile("Still to collect", taka(period.outstanding.owed), `${count(period.outstanding.invoices, "unpaid invoice")}, all dates`)
  );
  renderChart(year.months, first);

  const most = period.categories[0]?.amount ?? 0;
  $("categories").replaceChildren(
    ...period.categories.map(({ category, amount }) =>
      el("div", { className: "hbar" }, el("span", {}, category), el("span", { className: "num" }, taka(amount)), el("div", { className: "track" }, el("div", { style: `width:${(amount / most) * 100}%` }))))
  );
  if (!period.categories.length) $("categories").append(el("p", { className: "muted" }, "No expenses in this period."));
  $("balances").replaceChildren(
    ...accounts.filter((account) => !account.archived).map((account) =>
      el("li", {}, el("span", { className: "row" }, icon(account.type), account.name), el("span", { className: `num ${account.balance < 0 ? "danger" : ""}` }, signed(account.balance))))
  );
}
const signed = (amount) => (amount < 0 ? `−${taka(-amount)}` : taka(amount));

/** Short amounts for the axis: 50K, 1.5L (lakh), 2Cr (crore). */
function short(amount) {
  for (const [size, unit] of [[1e7, "Cr"], [1e5, "L"], [1e3, "K"]]) if (amount >= size) return `${cents(amount / size)}${unit}`;
  return String(cents(amount));
}

function renderChart(data, first) {
  const months = Array.from({ length: 12 }, (_, i) => {
    const date = new Date(first.getFullYear(), first.getMonth() + i, 1);
    const found = data.find(({ month }) => month === date.toLocaleDateString("en-CA").slice(0, 7));
    return { date, in: found?.received ?? 0, out: found?.spent ?? 0 };
  });
  const most = Math.max(...months.flatMap((month) => [month.in, month.out]));
  if (!most) {
    $("chart").replaceChildren(el("p", { className: "muted" }, "Payments and expenses will show up here month by month."));
    $("chart-table").parentElement.hidden = true;
    return;
  }
  const rough = most / 4;
  const power = 10 ** Math.floor(Math.log10(rough));
  const step = [1, 2, 2.5, 5, 10].map((n) => n * power).find((n) => n >= rough);
  const top = step * Math.ceil(most / step);
  const lines = Array.from({ length: Math.round(top / step) + 1 }, (_, i) => i * step);
  const long = (date) => date.toLocaleDateString("en-GB", { month: "long", year: "numeric" });
  $("chart").replaceChildren(
    el("div", { className: "grid", "aria-hidden": "true" }, ...lines.map((value) => el("div", { style: `bottom:${(value / top) * 100}%` }, el("span", {}, short(value))))),
    el("div", { className: "bars" }, ...months.map((month) =>
      el("div", { className: "month", tabIndex: 0, role: "img", "aria-label": `${long(month.date)}: ${taka(month.in)} in, ${taka(month.out)} out` },
        el("div", { className: "in", style: `height:${(month.in / top) * 100}%` }),
        el("div", { className: "out", style: `height:${(month.out / top) * 100}%` }),
        el("span", { className: "tip" }, el("b", {}, long(month.date)), el("span", {}, el("i", { className: "in" }), `${taka(month.in)} in`), el("span", {}, el("i", { className: "out" }), `${taka(month.out)} out`)),
        el("span", { className: "label" }, month.date.toLocaleDateString("en-GB", { month: "short" })))))
  );
  const row = (tag, ...cells) => el("tr", {}, ...cells.map((cell, i) => el(tag, { className: i ? "num" : "" }, cell)));
  $("chart-table").parentElement.hidden = false;
  $("chart-table").replaceChildren(row("th", "Month", "In", "Out", "Left"), ...months.map((month) => row("td", long(month.date), taka(month.in), taka(month.out), signed(month.in - month.out))));
}

// ---------- Transactions ----------

const filters = () => ({ ...range(), kind: $("money-kind").value, account: $("money-account").value, query: $("money-search").value });
let typing;
$("money-search").addEventListener("input", () => {
  clearTimeout(typing);
  typing = setTimeout(() => attempt(loadMoney), 120);
});
onClick("money-more", () => { page.limit += PAGE; return loadMoney(); });
onClick("export-csv", async () => { const name = await call("ledger:csv", filters()); if (name) toast(`Saved ${name}`); });

async function loadTransactions(current) {
  const [entries, sum] = await Promise.all([call("ledger:list", { ...filters(), limit: page.limit }), call("ledger:summary", filters())]);
  if (!current()) return;
  $("money-summary").textContent = sum.count ? `${count(sum.count, "transaction")}: ${taka(sum.received)} in, ${taka(sum.spent)} out` : "No transactions match.";
  $("transactions").replaceChildren(...entries.map(entryRow));
  $("money-more").hidden = entries.length >= sum.count;
}

const isClient = (entry) => entry.kind === "payment" || entry.kind === "advance";
function amountCell(entry) {
  const [sign, className] = { expense: ["−", ""], transfer: ["", "muted"] }[entry.kind] ?? ["+", "ok"];
  return el("span", { className: `num ${className}` }, `${sign}${taka(entry.amount)}`);
}
function entryRow(entry) {
  const main = entry.kind === "transfer" ? `${entry.account ?? "?"} to ${entry.to_account ?? "?"}` : entry.payee || entry.category;
  const event = !isClient(entry) && entry.client_name ? `for ${entry.client_name}` : "";
  const about = [entry.payee || entry.kind === "transfer" ? entry.category : "", event, entry.note].filter(Boolean).join(", ");
  const act = () => (isClient(entry) ? openInvoice(entry.invoice_id) : editEntry(entry));
  const actions = isClient(entry)
    ? [["Open invoice", act], ["Change account", () => reassign(entry)]]
    : [["Edit", act], entry.client_name && ["Open invoice", () => openInvoice(entry.invoice_id)], ["Delete", () => removeEntry(entry), true]].filter(Boolean);
  return el("li", {},
    el("button", { className: "open entry", onclick: () => attempt(act) },
      el("span", { className: "muted" }, day(entry.date)),
      el("span", {}, el("strong", {}, main), el("span", { className: "muted" }, about)),
      el("span", { className: "muted" }, entry.kind === "transfer" ? "" : entry.account ?? "No account"),
      amountCell(entry)),
    el("button", { className: "icon", "aria-label": `More actions for ${main}`, onclick: (e) => openMenu(e.currentTarget, actions) }, icon("more")));
}
async function reassign(entry) {
  const id = await pickAccount("Which account did this go into?", `${entry.payee}, ${taka(entry.amount)} on ${day(entry.date)}`);
  if (!id) return;
  await call("ledger:assign", { id: entry.id, accountId: id });
  await loadMoney();
  toast(`Moved to ${accountName(id)}`);
}
const asInput = (entry) => ({
  id: entry.id, kind: entry.kind, date: entry.date, amount: entry.amount, accountId: entry.account_id, toAccountId: entry.to_account_id,
  category: entry.category, payee: entry.payee, invoiceId: entry.invoice_id, note: entry.note
});
async function removeEntry(entry) {
  await call("ledger:delete", entry.id);
  await refresh();
  toast(`Deleted ${taka(entry.amount)} ${TITLES[entry.kind]}`, "Undo", async () => { await call("ledger:save", asInput(entry)); await refresh(); });
}
/** Redraws whichever screen shows money right now. */
async function refresh() {
  if (!$("view-accounts").hidden) await loadMoney();
  else await loadAccounts();
  if (editing.id) await loadCosts();
}

// ---------- Adding and editing ----------

const entryForm = $("entry-form");
let entry = {};
async function editEntry(start) {
  entry = start;
  const field = entryForm.elements;
  const [invoices, members] = await Promise.all([call("invoice:list", { segment: "all", limit: 300 }), call("team-member:list")]);
  if (!accounts.some((account) => !account.archived)) throw "Add an account first.";
  entryForm.reset();
  entryForm.querySelector(".error").textContent = "";
  $("entry-title").textContent = `${entry.id ? "Edit" : "Add"} ${TITLES[entry.kind]}`;
  $("payee-label").textContent = entry.kind === "expense" ? "Paid to (optional)" : "Received from (optional)";
  $("account-label").textContent = { expense: "Paid from", income: "Received into", transfer: "From account" }[entry.kind];
  for (const part of entryForm.querySelectorAll("[data-for]")) part.hidden = !part.dataset.for.split(" ").includes(entry.kind);
  $("category-names").replaceChildren(...(CATEGORIES[entry.kind] ?? []).map((value) => el("option", { value })));
  $("payee-names").replaceChildren(...members.map((member) => el("option", { value: member.name }, member.role)));
  $("entry-invoice").replaceChildren(el("option", { value: "" }, "None"), ...invoices.map((i) => el("option", { value: i.id }, [i.client_name, day(i.event_date)].filter(Boolean).join(", "))));
  if (entry.invoice_id && !invoices.some((i) => i.id === entry.invoice_id)) $("entry-invoice").append(el("option", { value: entry.invoice_id }, entry.client_name ?? "Deleted invoice"));
  field.amount.value = entry.amount ?? "";
  field.date.value = entry.date ?? today();
  field.category.value = entry.category ?? "";
  field.payee.value = entry.payee ?? "";
  field.note.value = entry.note ?? "";
  field.invoiceId.value = entry.invoice_id ?? "";
  choose(field.accountId, entry.account_id ?? usualAccount());
  choose(field.toAccountId, entry.to_account_id ?? accounts.find((a) => !a.archived && a.id !== field.accountId.value)?.id);
  $("entry-dialog").showModal();
  field.amount.focus();
}

/** Saves a dialog's form; problems are shown inside the dialog. */
function onSave(dialog, action) {
  const form = dialog.querySelector("form");
  form.querySelector("[data-close]").onclick = () => dialog.close();
  form.addEventListener("submit", (event) => {
    event.preventDefault();
    const button = form.querySelector(".primary");
    attempt(async () => {
      try {
        const done = await action(form.elements);
        dialog.close();
        await done();
      } catch (error) {
        if (!dialog.open) throw error;
        form.querySelector(".error").textContent = String(error?.message ?? error);
      }
    }, button);
  });
}
onSave($("entry-dialog"), async (field) => {
  const value = Object.fromEntries(["date", "category", "payee", "accountId", "toAccountId", "invoiceId", "note"].map((name) => [name, field[name].value]));
  if (!field.amount.checkValidity() || !field.amount.value) throw "Enter an amount above 0, with at most 2 decimals.";
  await call("ledger:save", { ...value, id: entry.id ?? "", kind: entry.kind, amount: Number(field.amount.value) });
  localStorage.setItem("usual.account", value.accountId);
  return async () => {
    await refresh();
    toast(`Saved ${taka(field.amount.value)} ${TITLES[entry.kind]}`);
  };
});
for (const kind of Object.keys(TITLES)) onClick(`add-${kind}`, () => editEntry({ kind }));

// ---------- Accounts tab ----------

const KINDS = { cash: "Cash", mobile: "Mobile banking", bank: "Bank", card: "Card" };
function renderAccounts() {
  $("account-cards").replaceChildren(
    ...accounts.map((account) => {
      const actions = [
        ["Edit", () => editAccount(account)],
        ["See transactions", () => seeTransactions(account)],
        [account.archived ? "Use again" : "Archive", () => archive(account, !account.archived)],
        !account.used && ["Delete", () => removeAccount(account), true]
      ].filter(Boolean);
      return el("div", { className: `card account ${account.archived ? "archived" : ""}` },
        el("div", { className: "row" }, icon(account.type), el("strong", {}, account.name),
          el("button", { className: "icon", "aria-label": `More actions for ${account.name}`, onclick: (e) => openMenu(e.currentTarget, actions) }, icon("more"))),
        el("span", { className: "muted" }, account.archived ? "Archived" : KINDS[account.type] ?? account.type),
        el("strong", { className: `balance ${account.balance < 0 ? "danger" : ""}` }, signed(account.balance)),
        el("span", { className: "muted details" }, account.details || "No payment details"),
        el("span", { className: "muted" }, account.show_on_invoice ? "Printed on invoices" : "Not printed on invoices"));
    })
  );
}
async function seeTransactions(account) {
  $("period").value = "all";
  $("custom-dates").hidden = true;
  $("money-search").value = $("money-kind").value = "";
  $("money-account").value = account.id;
  await openTab("transactions");
}
const accountInput = (account) => ({ id: account.id, name: account.name, type: account.type, details: account.details, opening: account.opening_balance, showOnInvoice: Boolean(account.show_on_invoice), archived: Boolean(account.archived) });
async function archive(account, archived) {
  await call("accounts:save", { ...accountInput(account), archived });
  await loadMoney();
  toast(archived ? `Archived ${account.name}. Its history stays.` : `${account.name} is in use again`);
}
async function removeAccount(account) {
  await call("accounts:delete", account.id);
  await loadMoney();
  toast(`Deleted ${account.name}`, "Undo", async () => { await call("accounts:save", accountInput(account)); await loadMoney(); });
}
let account = {};
function editAccount(start = {}) {
  account = start;
  const form = $("account-form");
  form.reset();
  form.querySelector(".error").textContent = "";
  $("account-title").textContent = account.id ? `Edit ${account.name}` : "Add account";
  if (account.id) {
    for (const name of ["name", "type", "details"]) form.elements[name].value = account[name];
    form.elements.opening.value = account.opening_balance;
    form.elements.showOnInvoice.checked = Boolean(account.show_on_invoice);
  }
  $("account-dialog").showModal();
}
onClick("add-account", () => editAccount());
onSave($("account-dialog"), async (field) => {
  if (!field.opening.checkValidity()) throw "Enter the balance as a number, with at most 2 decimals.";
  if (field.showOnInvoice.checked && !field.details.value.trim()) throw "Enter the payment details to print on invoices.";
  await call("accounts:save", {
    id: account.id ?? "", name: field.name.value, type: field.type.value, details: field.details.value,
    opening: Number(field.opening.value) || 0, showOnInvoice: field.showOnInvoice.checked, archived: Boolean(account.archived)
  });
  return async () => {
    await loadMoney();
    toast("Account saved");
  };
});

// ---------- To collect ----------

async function loadOwed(current) {
  const invoices = await call("accounts:owed");
  if (!current()) return;
  const total = invoices.reduce((sum, invoice) => sum + invoice.due_amount, 0);
  $("owed-summary").textContent = invoices.length ? `${taka(total)} to collect from ${count(invoices.length, "invoice")}` : "Everyone has paid. Nothing to collect.";
  $("owed").replaceChildren(
    ...invoices.map((invoice) => {
      const { days } = invoice;
      const timing = days == null ? "No date" : days === 0 ? "Today" : days > 0 ? `In ${count(days, "day")}` : `${count(-days, "day")} ago`;
      return el("li", {},
        el("button", { className: "open owed", onclick: () => attempt(() => openInvoice(invoice.id)) },
          el("span", {}, el("strong", {}, invoice.client_name), el("span", { className: "muted" }, [invoice.client_phone, invoice.invoice_number].filter(Boolean).join(", "))),
          el("span", { className: "muted" }, day(invoice.event_date)),
          el("span", { className: days != null && days < 0 ? "danger" : "muted" }, timing),
          el("span", { className: "num muted" }, `${taka(invoice.paid_total)} of ${taka(invoice.total_amount)}`),
          el("span", { className: "badge due" }, `${taka(invoice.due_amount)} due`)));
    })
  );
}

// ---------- Costs in the invoice editor ----------

export async function loadCosts() {
  const { id, invoice } = editing;
  if (!id) return;
  const entries = await call("ledger:list", { invoiceId: id });
  if (editing.id !== id) return;
  const costs = entries.filter((item) => item.kind === "expense");
  const extra = entries.filter((item) => item.kind === "income").reduce((sum, item) => sum + item.amount, 0);
  const spent = costs.reduce((sum, item) => sum + item.amount, 0);
  $("costs").replaceChildren(
    ...costs.map((cost) => el("li", {},
      el("button", { type: "button", className: "link", onclick: () => attempt(() => editEntry(cost)) }, cost.payee || cost.category, " ", el("span", { className: "muted" }, [cost.payee && cost.category, day(cost.date), cost.note].filter(Boolean).join(", "))),
      el("span", { className: "num" }, taka(cost.amount)),
      el("button", { type: "button", className: "icon", "aria-label": `Delete ${cost.category} cost`, onclick: () => attempt(() => removeEntry(cost)) }, icon("close"))))
  );
  const profit = cents(invoice.total_amount + extra - spent);
  $("event-profit").textContent = costs.length
    ? `${taka(spent)} spent. ${profit < 0 ? "Loss" : "Profit"} once fully paid: ${taka(Math.abs(profit))}`
    : "Add what this event costs you, such as team payments or travel, to see its profit. Clients never see this.";
}
onClick("add-cost", () => editEntry({ kind: "expense", invoice_id: editing.id, client_name: editing.invoice.client_name }));
