const { z } = require("zod");

const positiveMoney = z.number().finite().min(0);
const nonZeroMoney = z.number().finite().gt(0, "Total must be greater than 0");
const squadMemberSchema = z.object({
  name: z.string().min(1),
  role: z.string().optional(),
  phone: z.string().optional()
});
const itineraryEntrySchema = z.object({
  title: z.string().optional(),
  venue: z.string().min(1),
  date: z.string().min(1),
  time: z.string().optional()
});
const optionalEmailSchema = z.union([z.string().email(), z.literal("")]).optional();

const invoiceCreateSchema = z.object({
  type: z.enum(["birthday", "wedding"]).default("birthday"),
  invoiceNumber: z.string().min(1).optional(),
  clientName: z.string().min(1),
  clientPhone: z.string().optional(),
  clientEmail: optionalEmailSchema,
  totalAmount: nonZeroMoney,
  paidTotal: positiveMoney.default(0),
  advanceAmount: positiveMoney.default(0),
  eventDate: z.string().optional(),
  eventVenue: z.string().optional(),
  itinerary: z.array(itineraryEntrySchema).default([]),
  termsText: z.string().optional(),
  notes: z.string().optional(),
  squad: z.array(squadMemberSchema).default([]),
  items: z
    .array(
      z.object({
        description: z.string().min(1),
        quantity: z.number().int().min(1),
        unitPrice: positiveMoney
      })
    )
    .default([])
});

const invoiceUpdateSchema = z.object({
  invoiceId: z.string().min(1),
  clientName: z.string().min(1).optional(),
  clientPhone: z.string().optional(),
  clientEmail: optionalEmailSchema,
  totalAmount: nonZeroMoney.optional(),
  status: z.enum(["pending", "completed"]).optional(),
  advanceAmount: positiveMoney.optional(),
  eventDate: z.string().optional(),
  eventVenue: z.string().optional(),
  itinerary: z.array(itineraryEntrySchema).optional(),
  termsText: z.string().optional(),
  notes: z.string().optional(),
  squad: z.array(squadMemberSchema).optional(),
  items: z
    .array(
      z.object({
        description: z.string().min(1),
        quantity: z.number().int().min(1),
        unitPrice: positiveMoney
      })
    )
    .optional()
});

const paymentAddSchema = z.object({
  invoiceId: z.string().min(1),
  amount: positiveMoney.refine((v) => v > 0, "Payment must be greater than 0"),
  paidOn: z.string().optional(),
  note: z.string().optional()
});

function parse(schema, payload) {
  return schema.parse(payload);
}

module.exports = {
  invoiceCreateSchema,
  invoiceUpdateSchema,
  paymentAddSchema,
  parse
};
