"use server";

import { prisma } from "@/lib/prisma";
import { requireSession } from "@/lib/session";
import { calcInvoiceTotals } from "@/lib/invoice-calc";
import { nextQuoteNumber, nextInvoiceNumber } from "@/lib/invoice-number";
import { writeAudit } from "@/lib/audit";
import { parseOptionalDate } from "@/lib/parse-date";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { z } from "zod";

const lineSchema = z.object({
  productId: z.string().optional(),
  description: z.string().min(1),
  quantity: z.coerce.number().positive(),
  unitPrice: z.coerce.number().nonnegative(),
  taxRate: z.coerce.number().min(0).max(1),
});

function parseLines(fd: FormData) {
  const descriptions = fd.getAll("description").map(String);
  const quantities = fd.getAll("quantity");
  const unitPrices = fd.getAll("unitPrice");
  const taxRates = fd.getAll("taxRate");
  const productIds = fd.getAll("productId").map(String);
  const lines = descriptions
    .map((description, i) => {
      const productId = productIds[i] || undefined;
      const desc = description.trim();
      if (!desc && !productId) return null;
      if (!desc && productId) {
        return lineSchema.parse({
          description: "Ítem",
          quantity: quantities[i] || 1,
          unitPrice: unitPrices[i] || 0,
          taxRate: taxRates[i] ?? 0.18,
          productId,
        });
      }
      return lineSchema.parse({
        description: desc,
        quantity: quantities[i],
        unitPrice: unitPrices[i],
        taxRate: taxRates[i] ?? 0.18,
        productId,
      });
    })
    .filter((l): l is z.infer<typeof lineSchema> => l !== null);
  if (!lines.length) throw new Error("Agrega al menos una línea con descripción o producto");
  return lines;
}

export async function createQuote(fd: FormData) {
  const session = await requireSession();
  const customerId = String(fd.get("customerId") || "");
  if (!customerId) throw new Error("Cliente requerido");
  const notes = String(fd.get("notes") || "") || null;
  const validUntil = parseOptionalDate(String(fd.get("validUntil") || ""));
  const lines = parseLines(fd);

  const productIds = lines.map((l) => l.productId).filter(Boolean) as string[];
  const products =
    productIds.length > 0
      ? await prisma.product.findMany({ where: { id: { in: productIds } } })
      : [];
  const byId = new Map(products.map((p) => [p.id, p]));
  const resolved = lines.map((l) => {
    const p = l.productId ? byId.get(l.productId) : null;
    return {
      ...l,
      description:
        l.description && l.description !== "Ítem"
          ? l.description
          : p?.name || l.description,
      unitPrice: l.unitPrice > 0 ? l.unitPrice : (p?.price ?? 0),
      taxRate: l.taxRate || p?.taxRate || 0.18,
    };
  });

  const totals = calcInvoiceTotals(resolved);
  const number = await nextQuoteNumber();

  const quote = await prisma.quote.create({
    data: {
      number,
      customerId,
      userId: session.user.id,
      notes,
      validUntil,
      subtotal: totals.subtotal,
      tax: totals.tax,
      total: totals.total,
      status: "DRAFT",
      items: {
        create: resolved.map((l) => ({
          productId: l.productId || null,
          description: l.description,
          quantity: l.quantity,
          unitPrice: l.unitPrice,
          taxRate: l.taxRate,
          lineTotal: Math.round(l.quantity * l.unitPrice * 100) / 100,
        })),
      },
    },
  });

  await writeAudit({
    action: "CREATE",
    entity: "Quote",
    entityId: quote.id,
    summary: `Cotización ${quote.number} · total ${quote.total}`,
  });
  revalidatePath("/cotizaciones");
  redirect(`/cotizaciones/${quote.id}`);
}

export async function convertQuoteToInvoice(id: string) {
  const session = await requireSession();
  const quote = await prisma.quote.findUnique({
    where: { id },
    include: { items: true, webOrders: true },
  });
  if (!quote || quote.status === "CONVERTED" || quote.status === "REJECTED") {
    throw new Error("Cotización no convertible");
  }

  const number = await nextInvoiceNumber();
  const invoice = await prisma.$transaction(async (tx) => {
    const claimed = await tx.quote.updateMany({
      where: { id, status: { notIn: ["CONVERTED", "REJECTED"] } },
      data: { status: "CONVERTED" },
    });
    if (claimed.count === 0) {
      throw new Error("Cotización ya convertida o no convertible");
    }

    const inv = await tx.invoice.create({
      data: {
        number,
        status: "DRAFT",
        source: quote.source || "POS",
        customerId: quote.customerId,
        userId: session.user.id,
        quoteId: quote.id,
        notes: quote.notes,
        subtotal: quote.subtotal,
        tax: quote.tax,
        total: quote.total,
        items: {
          create: quote.items.map((l) => ({
            productId: l.productId,
            description: l.description,
            quantity: l.quantity,
            unitPrice: l.unitPrice,
            taxRate: l.taxRate,
            lineTotal: l.lineTotal,
          })),
        },
      },
    });

    // Si la cotización estaba vinculada a algún Pedido Web, enlazar la factura borrador
    // sin marcarlo como DONE (aún no ha sido emitida ni pagada).
    if (quote.webOrders.length > 0) {
      await tx.webOrder.updateMany({
        where: { quoteId: quote.id },
        data: { invoiceId: inv.id, status: "IN_PROGRESS" },
      });
    }

    return inv;
  });

  if (quote.webOrders.length > 0) {
    revalidatePath("/pedidos-web");
    revalidatePath("/mis-pedidos");
  }

  await writeAudit({
    action: "CONVERT",
    entity: "Quote",
    entityId: id,
    summary: `Cotización ${quote.number} → factura ${invoice.number}`,
  });
  revalidatePath("/cotizaciones");
  revalidatePath(`/cotizaciones/${id}`);
  revalidatePath("/facturas");
  revalidatePath("/panel");
  redirect(`/facturas/${invoice.id}/editar`);
}

export async function rejectQuote(id: string) {
  await requireSession();
  const quote = await prisma.quote.findUnique({
    where: { id },
    include: { webOrders: true },
  });
  if (!quote || quote.status === "CONVERTED") {
    throw new Error("No se puede rechazar una cotización ya convertida en factura");
  }

  await prisma.quote.update({
    where: { id },
    data: { status: "REJECTED" },
  });

  if (quote.webOrders.length > 0) {
    await prisma.webOrder.updateMany({
      where: {
        quoteId: quote.id,
        invoiceId: null,
      },
      data: { status: "CANCELLED" },
    });
    revalidatePath("/pedidos-web");
    revalidatePath("/mis-pedidos");
  }

  await writeAudit({
    action: "REJECT",
    entity: "Quote",
    entityId: id,
    summary: `Cotización rechazada/archivada: ${quote.number}`,
  });
  revalidatePath("/cotizaciones");
  revalidatePath(`/cotizaciones/${id}`);
}
