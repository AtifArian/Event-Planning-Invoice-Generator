// Writes inputs.jsonl: one scenario per line, for `rust-anything app record --inputs`.
import { writeFileSync } from "node:fs";
const c = (ch, arg) => ({ ch, arg });
const item = (description, quantity, unitPrice) => ({ description, quantity, unitPrice });
const bday = (over = {}) => ({
  type: "birthday", clientName: "Ayaan", clientPhone: "01700000000", clientEmail: "ayaan@example.com",
  eventDate: "2027-01-05", eventVenue: "Dhaka Club", itinerary: [], notes: "Blue theme", termsText: "One\nTwo",
  advanceAmount: 0, totalAmount: 5000, items: [item("Photos", 2, 1500), item("Album", 1, 2000)], squad: [], ...over
});
const wed = (over = {}) =>
  bday({
    type: "wedding", clientName: "Nadia & Rafi", totalAmount: 90000, advanceAmount: 20000,
    items: [item("Full day", 1, 90000)],
    itinerary: [
      { title: "Holud", venue: "Hall A", date: "2027-02-01", time: "18:30" },
      { title: " ", venue: " Hall B ", date: "2027-02-03", time: "" }
    ],
    squad: [{ name: "Tanvir", role: "Photographer", phone: "018" }, { name: "Mitu", role: "" }],
    ...over
  });
const get = (n) => c("invoice:get", `$${n}`);
const list = (segment, query = "") => c("invoice:list", { segment, query });
const pay = (n, amount, extra = {}) => c("payment:add", { invoiceId: `$${n}`, amount, note: "", ...extra });
const update = (n, over) => c("invoice:update", { invoiceId: `$${n}`, ...over });
const bad = (over) => c("invoice:create", bday(over));

const cases = {
  "create-birthday": [c("invoice:create", bday()), get(1), list("all"), list("pending"), list("completed")],
  "create-wedding": [c("invoice:create", wed()), get(1)],
  "create-minimal": [c("invoice:create", { clientName: "Solo", totalAmount: 10 }), get(1)],
  "create-fully-paid": [c("invoice:create", bday({ advanceAmount: 5000 })), list("completed"), list("pending")],
  "create-advance-over-total": [c("invoice:create", bday({ advanceAmount: 6000 }))],
  "wedding-itinerary-fallback": [
    c("invoice:create", wed({ itinerary: [] })), get(1),
    c("invoice:create", wed({ itinerary: [], eventDate: undefined, eventVenue: undefined })), get(2)
  ],
  "birthday-ignores-itinerary": [c("invoice:create", bday({ itinerary: [{ venue: "X", date: "2027-01-01" }] })), get(1)],
  "unicode-and-html": [
    c("invoice:create", bday({ clientName: "চিত্রদর্পন <b>&'\" 🎂", notes: "naïve\ttab\nline", squad: [{ name: " ÉLODIE ", role: " Lead " }] })),
    get(1), list("all", "চিত্র"), list("all", "🎂"), list("all", "%"), list("all", "_"), list("all", "'")
  ],
  "squad-duplicates": [
    c("team-member:upsert", { name: "Tanvir", role: "Photographer", phone: "018" }),
    c("invoice:create", wed({ squad: [{ name: "Tanvir", role: "A" }, { name: "TANVIR", role: "B" }, { name: "  " }] })),
    c("team-member:events", 1), c("export:json")
  ],
  "validation-create": [
    bad({ clientName: "" }), bad({ clientName: undefined }), bad({ clientEmail: "nope" }), bad({ clientEmail: "a..b@example.com" }),
    bad({ clientEmail: ".a@example.com" }), bad({ clientEmail: "a.@example.com" }), bad({ clientEmail: "a@b" }), bad({ clientEmail: "a+b_c'd@x-y.example.co" }),
    bad({ clientEmail: "" }), bad({ clientEmail: null }), bad({ totalAmount: 0 }), bad({ totalAmount: -1 }), bad({ totalAmount: "5" }),
    bad({ advanceAmount: -1 }), bad({ type: "party" }), bad({ items: [item("", 1, 1)] }), bad({ items: [item("x", 0, 1)] }),
    bad({ items: [item("x", 1.5, 1)] }), bad({ items: [item("x", 1, -1)] }), bad({ items: [item("ok", 1, 0)] }), bad({ itinerary: [{ venue: "", date: "" }] }),
    bad({ squad: [{ name: "" }] }), bad({ squad: [{ name: "x", role: null }] }), bad({ notes: 5 }), bad({ clientName: "", totalAmount: 0, items: "no" }), c("invoice:create", null)
  ],
  "validation-other": [
    update(1, {}), c("invoice:update", { invoiceId: "", clientName: "" }), c("invoice:update", { invoiceId: "missing", status: "odd" }), c("invoice:update", { invoiceId: "missing" }),
    c("payment:add", { invoiceId: "missing", amount: 5 }), c("payment:add", { invoiceId: "x", amount: 0 }), c("payment:add", { invoiceId: "x", amount: -4 }), c("payment:add", {})
  ],
  "update-fields": [
    c("invoice:create", wed()),
    update(1, { clientName: "New & Name", clientPhone: "", clientEmail: "", notes: "", eventDate: "", eventVenue: "", termsText: "" }), get(1),
    update(1, { itinerary: [], eventDate: "2027-03-03", eventVenue: "Garden" }), update(1, { itinerary: [] }),
    update(1, { squad: [{ name: "Mitu", role: "Editor" }] }), c("export:json")
  ],
  "update-omitted-keeps": [c("invoice:create", bday()), update(1, {}), update(1, { clientName: "Only name" })],
  "update-items-and-status": [
    c("invoice:create", bday()), pay(1, 1000), update(1, { totalAmount: 900, items: [item("Small", 1, 900)] }),
    update(1, { totalAmount: 9000, items: [item("Big", 3, 3000)], advanceAmount: 500 }), update(1, { items: [] }),
    update(1, { status: "completed" }), list("completed"), update(1, {}), list("pending")
  ],
  "payments": [
    c("invoice:create", bday()), pay(1, 1000), pay(1, 1500.5, { note: "bKash", paidOn: "2026-12-01" }), pay(1, 99999), pay(1, 99999, { allowOverpayment: true }),
    get(1), c("invoice:mark-complete", "$1"), get(1), c("payment:list", "$1")
  ],
  "payment-exact-then-done": [c("invoice:create", bday()), c("invoice:mark-complete", "$1"), pay(1, 5000), list("pending"), c("invoice:mark-complete", "$1"), list("completed")],
  "trash-cycle": [
    c("invoice:create", bday()), c("invoice:create", wed()), c("invoice:move-to-trash", { invoiceId: "$1", deletedBy: "desktop-user" }), list("trash"), list("all"),
    pay(1, 5), c("invoice:restore", "$1"), list("trash"), c("invoice:delete-permanent", "$1"), get(1), c("export:json"),
    c("invoice:mark-complete", "missing"), c("invoice:restore", "missing"), c("invoice:delete-permanent", "missing")
  ],
  "search": [
    c("invoice:create", bday({ clientName: "Alpha One" })), c("invoice:create", bday({ clientName: "beta two" })),
    list("all", "alpha"), list("all", "BETA"), list("all", "two"), list("all", "BDAY-"), list("all", "zzz"), list("all", "   "), list("all", " two"), c("invoice:list", null), list("odd")
  ],
  "team": [
    c("team-member:upsert", { name: " Zara ", role: "", phone: " 017 " }), c("team-member:upsert", { name: "adil", role: "Editor", phone: "019" }),
    c("team-member:upsert", { name: "ZARA", role: "Lead", phone: "016" }), c("team-member:list"), c("team-member:upsert", { name: "", phone: "1" }), c("team-member:upsert", { name: "X", phone: " " }),
    c("invoice:create", bday({ squad: [{ name: "zara", role: "Lead" }] })), c("invoice:create", bday({ eventDate: undefined, squad: [{ name: "Zara" }] })),
    c("invoice:create", bday({ eventDate: "2027-09-09", squad: [{ name: "Zara", role: "Second" }] })), c("team-member:events", 1),
    c("invoice:move-to-trash", { invoiceId: "$3" }), c("team-member:events", 1), c("team-member:events", 0), c("team-member:events", 1.5), c("team-member:delete", 1), c("team-member:delete", 1), c("team-member:delete", -2), c("team-member:list")
  ],
  "export-import-skip": [
    c("invoice:create", wed()), pay(1, 700, { note: "n" }), c("team-member:upsert", { name: "Tanvir", role: "P", phone: "018" }), c("export:json"),
    update(1, { clientName: "Changed" }), c("import:json", { data: "$snapshot", mode: "skip" }), get(1), c("invoice:delete-permanent", "$1"), c("import:json", { data: "$snapshot", mode: "skip" }), get(1), c("export:json")
  ],
  "export-import-overwrite": [
    c("invoice:create", wed()), pay(1, 700), c("export:json"), update(1, { clientName: "Changed" }), pay(1, 5), c("import:json", { data: "$snapshot", mode: "overwrite" }), get(1), c("export:json")
  ],
  "import-old-backup": [
    c("import:json", { mode: "skip", data: {
      invoices: [{ id: "old-1", type: "wedding", invoice_number: "WED-OLD", client_name: "Old", total_amount: 100, paid_total: 0, due_amount: 100, status: "pending", is_deleted: 0, deleted_at: null, deleted_by: null, squad: [{ name: "Mitu", role: "Lead" }], itinerary: [{ title: "A", venue: "B", date: "2025-01-01", time: "" }], termsText: "T", created_at: "2025-01-01 10:00:00", updated_at: "2025-01-01T10:00:00.000Z" }],
      invoiceItems: [{ invoice_id: "old-1", description: "d", quantity: 1, unit_price: 100, line_total: 100 }, { invoice_id: "ghost", description: "d", quantity: 1, unit_price: 1, line_total: 1 }],
      invoicePayments: [{ invoice_id: "old-1", payment_label: "payment-1", amount: 10, paid_on: "2025-01-02" }],
      templates: [{ id: "t1", template_type: "x", name: "T", content_json: "{}" }, { id: " " }], teamMembers: [{ name: "Mitu", phone: "1" }, { name: "NoPhone" }] } }),
    c("invoice:get", "old-1"), c("team-member:events", 1), c("export:json"), list("all", "2025-01")
  ],
  "import-squad-json-only": [
    c("import:json", { mode: "skip", data: { invoices: [{ id: "a", type: "birthday", invoice_number: "B-1", client_name: "C", total_amount: 1, paid_total: 0, due_amount: 1, status: "pending", is_deleted: 0, deleted_at: null, deleted_by: null, squad_json: "[{\"name\":\"Mitu\"},{\"name\":\"mitu\",\"role\":\"X\"}]", created_at: "2025-01-01 10:00:00", updated_at: "2025-01-01 10:00:00" }] } }), c("export:json")
  ],
  "import-bad": [
    c("import:json", { mode: "skip", data: {} }), c("import:json", { mode: "skip", data: { invoices: [{ id: "a" }] } }),
    c("invoice:create", bday()), c("export:json"), c("invoice:list", { segment: "all" })
  ],
  "survives-restart": [c("invoice:create", wed()), pay(1, 100), c("restart"), get(1), c("export:json"), c("restart"), c("export:json")],
  "large-and-fractional": [c("invoice:create", bday({ totalAmount: 12345678.25, items: [item("x", 3, 4115226.083333)] })), pay(1, 0.25), get(1)]
};
const out = Object.entries(cases).map(([name, commands]) =>
  JSON.stringify({ name, args: [], stdin: `${commands.map((x) => JSON.stringify(x)).join("\n")}\n` })
);
writeFileSync(new URL("inputs.jsonl", import.meta.url), `${out.join("\n")}\n`);
console.log(`${out.length} scenarios, ${Object.values(cases).flat().length} commands`);
