"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { requireAdmin, requireSession } from "@/lib/session";
import { prisma } from "@/lib/prisma";
import { writeAudit } from "@/lib/audit";
import { nextInvoiceNumber } from "@/lib/invoice-number";
import { calcInvoiceBalance, calcInvoiceTotals } from "@/lib/invoice-calc";
import { deductStock, restoreInvoiceNetStock } from "@/lib/stock";
import { canVoidInvoice, isAdmin } from "@/lib/rbac";
import { allocateNcf } from "@/lib/ncf";
import { notifyCustomerWebOrderStatus, sendInvoiceEmail } from "@/lib/mail";

const ALLOWED = new Set([
  "PENDING",
  "AWAITING_PAYMENT",
  "PAID",
  "QUOTED",
  "IN_PROGRESS",
  "DONE",
  "CANCELLED",
]);

export async function updateWebOrderStatus(id: string, fd: FormData) {
  const session = await requireSession();
  const status = String(fd.get("status") || "").trim();
  if (!ALLOWED.has(status)) throw new Error("Estado inválido");

  if (status === "PAID" && !isAdmin(session.user.role)) {
    throw new Error("Solo el administrador puede aprobar pagos de pedidos web");
  }

  // Si seleccionan CANCELLED en el desplegable, usar cancelWebOrder para anular factura y restituir stock
  if (status === "CANCELLED") {
    await cancelWebOrder(id);
    return;
  }

  const existing = await prisma.webOrder.findUnique({
    where: { id },
    include: {
      invoice: {
        include: { items: true, payments: true, creditNotes: true },
      },
    },
  });
  if (!existing) throw new Error("Pedido no encontrado");

  if (
    status === "DONE" &&
    existing.invoice &&
    existing.invoice.status !== "PAID" &&
    !isAdmin(session.user.role)
  ) {
    throw new Error(
      "Solo el administrador puede completar un pedido con factura pendiente de pago",
    );
  }

  // Si se marca como PAID y tiene factura abierta o en borrador, registrar el cobro y sincronizar factura en transacción atómica
  const order = await prisma.$transaction(async (tx) => {
    if (status === "PAID" && existing.invoiceId) {
      const inv = await tx.invoice.findUnique({
        where: { id: existing.invoiceId },
        include: { items: true },
      });
      if (inv) {
        const draftClaim = await tx.invoice.updateMany({
          where: { id: inv.id, status: "DRAFT" },
          data: { status: "ISSUED", issueDate: new Date() },
        });
        if (draftClaim.count > 0) {
          await deductStock(
            inv.items.map((l) => ({ productId: l.productId, quantity: l.quantity })),
            { refType: "Invoice", refId: inv.id },
            { allowBackorder: true, tx },
          );
          if (!inv.ncf || inv.ncf.startsWith("PENDING:")) {
            const allocatedNcf = await allocateNcf("B02", tx).catch(() => null);
            if (allocatedNcf) {
              await tx.invoice.update({
                where: { id: inv.id },
                data: { ncf: allocatedNcf },
              });
            }
          }
        }
        if (["DRAFT", "ISSUED", "PARTIAL"].includes(inv.status)) {
          const [currentPayments, currentCredits] = await Promise.all([
            tx.payment.findMany({ where: { invoiceId: inv.id } }),
            tx.creditNote.findMany({ where: { invoiceId: inv.id } }),
          ]);
          const balance = calcInvoiceBalance(
            inv.total,
            currentPayments,
            currentCredits,
          );
          if (balance > 0.001) {
            await tx.payment.create({
              data: {
                invoiceId: inv.id,
                amount: balance,
                method: existing.paymentMode === "ONLINE" ? "CARD" : "TRANSFER",
                notes: `Pago confirmado desde Pedido Web ${existing.number}`,
              },
            });
          }
          await tx.invoice.update({
            where: { id: inv.id },
            data: { status: "PAID" },
          });
        }
      }
    }

    return tx.webOrder.update({
      where: { id },
      data: { status },
    });
  });

  if (
    status === "PAID" &&
    existing.invoice &&
    ["DRAFT", "ISSUED", "PARTIAL"].includes(existing.invoice.status)
  ) {
    void sendInvoiceEmail(existing.invoice.id).catch(() => undefined);
  }

  await writeAudit({
    action: "WEB_ORDER_STATUS",
    entity: "WebOrder",
    entityId: id,
    summary: `${order.number} → ${status}`,
    userId: session.user?.id,
    userEmail: session.user?.email,
    userName: session.user?.name,
  });

  void notifyCustomerWebOrderStatus(id, status);

  revalidatePath("/pedidos-web");
  revalidatePath(`/pedidos-web/${id}`);
  revalidatePath(`/pedido/${id}`);
  revalidatePath("/mis-pedidos");
  revalidatePath("/facturas");
  revalidatePath("/pagos");
  revalidatePath("/finanzas");
  revalidatePath("/panel");
}

export async function addWebOrderStaffNote(id: string, fd: FormData) {
  const session = await requireSession();
  const note = String(fd.get("staffNote") || "").trim();
  if (!note) throw new Error("Escribe una nota");

  const order = await prisma.webOrder.findUnique({ where: { id } });
  if (!order) throw new Error("Pedido no encontrado");

  const stamp = new Date().toLocaleString("es-DO", {
    dateStyle: "short",
    timeStyle: "short",
  });
  const who = session.user?.name || session.user?.email || "Staff";
  const block = `\n\n--- Nota interna (${stamp} · ${who}) ---\n${note}`;

  await prisma.webOrder.update({
    where: { id },
    data: { notes: `${order.notes || ""}${block}` },
  });

  if (order.quoteId) {
    const quote = await prisma.quote.findUnique({
      where: { id: order.quoteId },
    });
    if (quote) {
      await prisma.quote.update({
        where: { id: quote.id },
        data: { notes: `${quote.notes || ""}${block}` },
      });
      revalidatePath(`/cotizaciones/${order.quoteId}`);
    }
  }

  await writeAudit({
    action: "WEB_ORDER_NOTE",
    entity: "WebOrder",
    entityId: id,
    summary: `Nota en ${order.number}`,
    userId: session.user?.id,
    userEmail: session.user?.email,
    userName: session.user?.name,
  });

  revalidatePath("/pedidos-web");
  revalidatePath(`/pedidos-web/${id}`);
}

export async function cancelWebOrder(id: string) {
  const session = await requireSession();
  const existing = await prisma.webOrder.findUnique({
    where: { id },
    include: {
      invoice: {
        include: { items: true },
      },
    },
  });
  if (!existing) throw new Error("Pedido no encontrado");

  const hasFiscalOrPaidInvoice = Boolean(
    existing.invoice &&
      ["ISSUED", "PARTIAL", "PAID"].includes(existing.invoice.status),
  );
  if (hasFiscalOrPaidInvoice && !canVoidInvoice(session.user.role)) {
    throw new Error(
      "Solo el administrador puede cancelar pedidos con factura emitida o pagada",
    );
  }

  // Si tenía factura emitida/pagada y dedujo stock, anular factura, pagos, stock y pedido en transacción atómica
  const order = await prisma.$transaction(async (tx) => {
    if (existing.invoice && hasFiscalOrPaidInvoice) {
      await restoreInvoiceNetStock(
        existing.invoice.id,
        existing.invoice.items,
        { refType: "WebOrderCancel", refId: id },
        { tx },
      );
      await tx.payment.deleteMany({ where: { invoiceId: existing.invoice.id } });
      await tx.invoice.update({
        where: { id: existing.invoice.id },
        data: { status: "VOIDED" },
      });
    }

    return tx.webOrder.update({
      where: { id },
      data: { status: "CANCELLED" },
    });
  });

  await writeAudit({
    action: "WEB_ORDER_CANCEL",
    entity: "WebOrder",
    entityId: id,
    summary: `Cancelado ${order.number}${existing.invoice ? ` (factura ${existing.invoice.number} anulada y stock restituido)` : ""}`,
    userId: session.user?.id,
    userEmail: session.user?.email,
    userName: session.user?.name,
  });

  void notifyCustomerWebOrderStatus(id, "CANCELLED");

  revalidatePath("/pedidos-web");
  revalidatePath(`/pedidos-web/${id}`);
  revalidatePath("/panel");
  revalidatePath("/facturas");
  revalidatePath("/inventario");
  revalidatePath("/vender");
  revalidatePath("/");
  revalidatePath("/catalogo");
  if (existing.invoiceId) {
    revalidatePath(`/facturas/${existing.invoiceId}`);
  }
}

export async function markWebOrderDone(id: string) {
  const session = await requireSession();
  const existing = await prisma.webOrder.findUnique({
    where: { id },
    include: {
      invoice: {
        include: { items: true, payments: true, creditNotes: true },
      },
    },
  });
  if (!existing) throw new Error("Pedido no encontrado");

  if (
    existing.invoice &&
    existing.invoice.status !== "PAID" &&
    !isAdmin(session.user.role)
  ) {
    throw new Error(
      "Solo el administrador puede marcar como atendido un pedido con factura pendiente de pago",
    );
  }

  const order = await prisma.$transaction(async (tx) => {
    if (existing.invoiceId) {
      const inv = await tx.invoice.findUnique({
        where: { id: existing.invoiceId },
        include: { items: true },
      });
      if (inv) {
        const draftClaim = await tx.invoice.updateMany({
          where: { id: inv.id, status: "DRAFT" },
          data: { status: "ISSUED", issueDate: new Date() },
        });
        if (draftClaim.count > 0) {
          await deductStock(
            inv.items.map((l) => ({ productId: l.productId, quantity: l.quantity })),
            { refType: "Invoice", refId: inv.id },
            { allowBackorder: true, tx },
          );
          if (!inv.ncf || inv.ncf.startsWith("PENDING:")) {
            const allocatedNcf = await allocateNcf("B02", tx).catch(() => null);
            if (allocatedNcf) {
              await tx.invoice.update({
                where: { id: inv.id },
                data: { ncf: allocatedNcf },
              });
            }
          }
        }
        if (["DRAFT", "ISSUED", "PARTIAL"].includes(inv.status)) {
          const [currentPayments, currentCredits] = await Promise.all([
            tx.payment.findMany({ where: { invoiceId: inv.id } }),
            tx.creditNote.findMany({ where: { invoiceId: inv.id } }),
          ]);
          const balance = calcInvoiceBalance(
            inv.total,
            currentPayments,
            currentCredits,
          );
          if (balance > 0.001) {
            await tx.payment.create({
              data: {
                invoiceId: inv.id,
                amount: balance,
                method:
                  existing.paymentMode === "ONLINE"
                    ? "CARD"
                    : existing.paymentMode === "LOCAL"
                      ? "CASH"
                      : "TRANSFER",
                notes: `Cobro completado al marcar atendido el Pedido Web ${existing.number}`,
              },
            });
          }
          await tx.invoice.update({
            where: { id: inv.id },
            data: { status: "PAID" },
          });
        }
      }
    }

    return tx.webOrder.update({
      where: { id },
      data: { status: "DONE" },
    });
  });
  await writeAudit({
    action: "WEB_ORDER_STATUS",
    entity: "WebOrder",
    entityId: id,
    summary: `${order.number} → DONE`,
    userId: session.user?.id,
    userEmail: session.user?.email,
    userName: session.user?.name,
  });
  void notifyCustomerWebOrderStatus(id, "DONE");
  revalidatePath("/pedidos-web");
  revalidatePath(`/pedidos-web/${id}`);
  revalidatePath(`/pedido/${id}`);
  revalidatePath("/mis-pedidos");
  revalidatePath("/facturas");
  revalidatePath("/pagos");
  revalidatePath("/finanzas");
  revalidatePath("/panel");
}

/**
 * Protocolo de 3 confirmaciones para comprobar y aprobar el pago bancario de un pedido web
 */
export async function approveReceiptPaymentAction(
  id: string,
  data?: {
    bankReference?: string;
    note?: string;
    isPartial?: boolean;
    partialAmount?: number;
    balanceCondition?: string;
  },
): Promise<{ success: boolean; message: string; error?: string }> {
  const session = await requireAdmin();
  const existing = await prisma.webOrder.findUnique({
    where: { id },
    include: {
      invoice: {
        include: { items: true, payments: true, creditNotes: true },
      },
      items: { include: { product: true } },
    },
  });
  if (!existing) {
    return { success: false, message: "", error: "Pedido no encontrado" };
  }
  if (existing.status === "PAID" || existing.status === "CANCELLED") {
    return {
      success: false,
      message: "",
      error: "Este pedido ya fue procesado o cancelado.",
    };
  }

  const preNumber = existing.invoice ? null : await nextInvoiceNumber();

  const txResult = await prisma.$transaction(async (tx) => {
    // Re-leer dentro de la transacción para evitar doble cobro por doble clic
    const currentOrder = await tx.webOrder.findUnique({
      where: { id },
      include: {
        invoice: {
          include: { items: true, payments: true, creditNotes: true },
        },
        items: { include: { product: true } },
      },
    });
    if (!currentOrder || currentOrder.status === "PAID" || currentOrder.status === "CANCELLED") {
      return { alreadyProcessed: true as const };
    }

    // 1. Asegurar factura vinculada
    let invoice = currentOrder.invoice;
    if (!invoice) {
      let customerId = currentOrder.customerId;
      if (!customerId) {
        const customer = await tx.customer.create({
          data: {
            name: currentOrder.customerName,
            email: currentOrder.customerEmail,
            phone: currentOrder.customerPhone,
            taxId: currentOrder.customerTaxId,
            address: currentOrder.customerAddress,
          },
        });
        customerId = customer.id;
      }

      const itemsData =
        currentOrder.items.length > 0
          ? currentOrder.items.map((i) => ({
              productId: i.productId,
              description:
                i.description || i.product?.name || "Artículo de catálogo web",
              quantity: i.quantity,
              unitPrice: i.unitPrice,
              taxRate: i.taxRate ?? 0.18,
              lineTotal: Math.round(i.quantity * i.unitPrice * 100) / 100,
            }))
          : [
              {
                productId: null,
                description: `Servicio / Pedido web ${currentOrder.number}`,
                quantity: 1,
                unitPrice:
                  currentOrder.subtotal > 0
                    ? currentOrder.subtotal
                    : +(currentOrder.total / 1.18).toFixed(2),
                taxRate: 0.18,
                lineTotal:
                  currentOrder.subtotal > 0
                    ? currentOrder.subtotal
                    : +(currentOrder.total / 1.18).toFixed(2),
              },
            ];

      const totals = calcInvoiceTotals(itemsData, { applyTax: true });
      invoice = await tx.invoice.create({
        data: {
          number: preNumber!,
          status: "DRAFT",
          source: "WEB",
          customerId,
          userId: session.user.id,
          notes: `Generada tras verificación de comprobante en pedido web ${currentOrder.number}`,
          subtotal: totals.subtotal,
          tax: totals.tax,
          total: totals.total,
          items: { create: itemsData },
        },
        include: { items: true, payments: true, creditNotes: true },
      });

      await tx.webOrder.update({
        where: { id },
        data: { invoiceId: invoice.id, customerId },
      });
    }

    // 2. Si la factura estaba en borrador (DRAFT), reclamarla atómicamente, emitir NCF y descontar stock
    const draftClaim = await tx.invoice.updateMany({
      where: { id: invoice.id, status: "DRAFT" },
      data: { status: "ISSUED", issueDate: new Date() },
    });
    if (draftClaim.count > 0) {
      await deductStock(
        invoice.items.map((l) => ({ productId: l.productId, quantity: l.quantity })),
        { refType: "Invoice", refId: invoice.id },
        { allowBackorder: true, tx },
      );
      if (!invoice.ncf || invoice.ncf.startsWith("PENDING:")) {
        const allocatedNcf = await allocateNcf("B02", tx).catch(() => null);
        if (allocatedNcf) {
          await tx.invoice.update({
            where: { id: invoice.id },
            data: { ncf: allocatedNcf },
          });
        }
      }
    }

    // 3. Calcular balance vivo dentro de tx y registrar pago (completo o abono parcial)
    const [livePayments, liveCredits] = await Promise.all([
      tx.payment.findMany({ where: { invoiceId: invoice.id } }),
      tx.creditNote.findMany({ where: { invoiceId: invoice.id } }),
    ]);
    const currentBalance = calcInvoiceBalance(
      invoice.total,
      livePayments,
      liveCredits,
    );

    const isPartial = Boolean(
      data?.isPartial &&
        data.partialAmount &&
        data.partialAmount > 0 &&
        data.partialAmount < currentBalance - 0.01,
    );

    const paymentAmount = isPartial
      ? Math.round(data!.partialAmount! * 100) / 100
      : currentBalance;

    const remainingBalance = Math.max(
      0,
      Math.round((currentBalance - paymentAmount) * 100) / 100,
    );

    const conditionText = data?.balanceCondition || "Contra entrega al retirar en taller";

    const verificationStamp = isPartial
      ? `[Confirmación 3 Pasos Admin: Abono parcial validado por RD$ ${paymentAmount.toFixed(
          2,
        )} | Resta balance de RD$ ${remainingBalance.toFixed(2)} (${conditionText})${
          data?.bankReference ? ` | Ref: ${data.bankReference}` : ""
        }${data?.note ? ` | Nota: ${data.note}` : ""}]`
      : `[Confirmación 3 Pasos Admin: Fondos validados en banco${
          data?.bankReference ? ` | Ref: ${data.bankReference}` : ""
        }${data?.note ? ` | Nota: ${data.note}` : ""}]`;

    if (paymentAmount > 0.001) {
      await tx.payment.create({
        data: {
          invoiceId: invoice.id,
          amount: paymentAmount,
          method: "TRANSFER",
          notes: verificationStamp,
        },
      });
    }

    const newInvoiceStatus = isPartial ? "PARTIAL" : "PAID";
    await tx.invoice.update({
      where: { id: invoice.id },
      data: { status: newInvoiceStatus },
    });

    const newOrderStatus = isPartial ? "IN_PROGRESS" : "PAID";
    const auditSummaryNote = isPartial
      ? `Abono parcial de RD$ ${paymentAmount.toFixed(
          2,
        )} validado (Resta RD$ ${remainingBalance.toFixed(2)} - ${conditionText}) por ${
          session.user.name || session.user.email
        }${data?.bankReference ? ` (Ref: ${data.bankReference})` : ""}`
      : `Comprobante verificado (3 confirmaciones) y pago completo de RD$ ${currentOrder.total.toFixed(
          2,
        )} aprobado por ${session.user.name || session.user.email}${
          data?.bankReference ? ` (Ref: ${data.bankReference})` : ""
        }`;

    const updatedNotes = [
      currentOrder.notes || "",
      `\n\n--- Verificación Bancaria (${new Date().toLocaleString(
        "es-DO",
      )}) ---\n${auditSummaryNote}`,
    ]
      .join("")
      .trim();

    await tx.webOrder.update({
      where: { id },
      data: {
        status: newOrderStatus,
        notes: updatedNotes,
      },
    });

    return {
      alreadyProcessed: false as const,
      invoiceId: invoice.id,
      isPartial,
      paymentAmount,
      remainingBalance,
      newOrderStatus,
      auditSummaryNote,
    };
  });

  if (txResult.alreadyProcessed) {
    return {
      success: false,
      message: "",
      error: "Este pedido ya fue aprobado o cancelado.",
    };
  }

  const {
    invoiceId: approvedInvoiceId,
    isPartial,
    paymentAmount,
    remainingBalance,
    newOrderStatus,
    auditSummaryNote,
  } = txResult;

  await writeAudit({
    action: isPartial ? "RECEIPT_PARTIAL_APPROVED" : "RECEIPT_VERIFIED",
    entity: "WebOrder",
    entityId: id,
    summary: auditSummaryNote,
    userId: session.user?.id,
    userEmail: session.user?.email,
    userName: session.user?.name,
  });

  void sendInvoiceEmail(approvedInvoiceId).catch(() => undefined);
  void notifyCustomerWebOrderStatus(id, newOrderStatus);

  revalidatePath("/pedidos-web");
  revalidatePath(`/pedidos-web/${id}`);
  revalidatePath(`/pedido/${id}`);
  revalidatePath("/mis-pedidos");
  revalidatePath("/facturas");
  revalidatePath(`/facturas/${approvedInvoiceId}`);
  revalidatePath("/pagos");
  revalidatePath("/finanzas");
  revalidatePath("/panel");

  return {
    success: true,
    message: isPartial
      ? `Abono de RD$ ${paymentAmount.toLocaleString("es-DO", {
          minimumFractionDigits: 2,
        })} registrado exitosamente. El pedido pasó a taller con un balance pendiente de RD$ ${remainingBalance.toLocaleString(
          "es-DO",
          { minimumFractionDigits: 2 },
        )}.`
      : "Pago bancario verificado y aprobado al 100%. Factura oficial emitida y enviada al cliente.",
  };
}

/**
 * Rechaza el comprobante bancario e instruye al cliente a subir uno nuevo
 */
export async function rejectReceiptPaymentAction(
  id: string,
  data: {
    reason: string;
  },
): Promise<{ success: boolean; message: string; error?: string }> {
  const session = await requireSession();
  const existing = await prisma.webOrder.findUnique({ where: { id } });
  if (!existing) {
    return { success: false, message: "", error: "Pedido no encontrado" };
  }

  const stamp = new Date().toLocaleString("es-DO");
  const who = session.user?.name || session.user?.email || "Administración";
  const rejectionBlock = `\n\n[COMPROBANTE_RECHAZADO: ${data.reason} (Por ${who} el ${stamp})]`;

  await prisma.webOrder.update({
    where: { id },
    data: {
      status: "AWAITING_PAYMENT",
      notes: `${existing.notes || ""}${rejectionBlock}`,
    },
  });

  await writeAudit({
    action: "RECEIPT_REJECTED",
    entity: "WebOrder",
    entityId: id,
    summary: `Comprobante de ${existing.number} rechazado: ${data.reason}`,
    userId: session.user?.id,
    userEmail: session.user?.email,
    userName: session.user?.name,
  });

  revalidatePath("/pedidos-web");
  revalidatePath(`/pedidos-web/${id}`);
  revalidatePath(`/pedido/${id}`);
  revalidatePath("/mis-pedidos");

  return {
    success: true,
    message:
      "Comprobante rechazado. El pedido se mantiene en espera de un nuevo comprobante válido del cliente.",
  };
}

export async function markWebOrderInProgress(id: string) {
  const session = await requireSession();
  const order = await prisma.webOrder.update({
    where: { id },
    data: { status: "IN_PROGRESS" },
  });
  await writeAudit({
    action: "WEB_ORDER_STATUS",
    entity: "WebOrder",
    entityId: id,
    summary: `${order.number} → IN_PROGRESS`,
    userId: session.user?.id,
    userEmail: session.user?.email,
    userName: session.user?.name,
  });
  void notifyCustomerWebOrderStatus(id, "IN_PROGRESS");
  revalidatePath("/pedidos-web");
  revalidatePath(`/pedidos-web/${id}`);
  revalidatePath(`/pedido/${id}`);
  revalidatePath("/mis-pedidos");
  revalidatePath("/panel");
}

/** Convierte la cotización del pedido web en factura borrador y enlaza */
export async function convertWebQuoteToInvoice(id: string) {
  const session = await requireSession();
  const order = await prisma.webOrder.findUnique({ where: { id } });
  if (!order?.quoteId) throw new Error("Este pedido no tiene cotización");

  const quote = await prisma.quote.findUnique({
    where: { id: order.quoteId },
    include: { items: true },
  });
  if (!quote || quote.status === "CONVERTED") {
    throw new Error("Cotización no convertible");
  }

  const number = await nextInvoiceNumber();
  const invoice = await prisma.invoice.create({
    data: {
      number,
      status: "DRAFT",
      source: "WEB",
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

  await prisma.quote.update({
    where: { id: quote.id },
    data: { status: "CONVERTED" },
  });

  await prisma.webOrder.update({
    where: { id },
    data: { invoiceId: invoice.id, status: "IN_PROGRESS" },
  });

  await writeAudit({
    action: "CONVERT",
    entity: "Quote",
    entityId: quote.id,
    summary: `Web ${order.number}: ${quote.number} → ${invoice.number}`,
    userId: session.user?.id,
    userEmail: session.user?.email,
    userName: session.user?.name,
  });

  revalidatePath("/pedidos-web");
  revalidatePath(`/pedidos-web/${id}`);
  revalidatePath("/cotizaciones");
  revalidatePath("/facturas");
  revalidatePath("/panel");
  redirect(`/facturas/${invoice.id}`);
}

/** Convierte directamente un pedido web (con o sin cotización previa) en una factura oficial del ERP */
export async function convertWebOrderDirectToInvoice(id: string) {
  const session = await requireSession();
  const order = await prisma.webOrder.findUnique({
    where: { id },
    include: {
      items: { include: { product: true } },
      invoice: true,
    },
  });
  if (!order) throw new Error("Pedido no encontrado");
  if (order.invoiceId) {
    redirect(`/facturas/${order.invoiceId}`);
  }

  // 1. Obtener o crear cliente
  let customerId = order.customerId;
  if (!customerId) {
    let customer = null;
    if (order.customerEmail) {
      customer = await prisma.customer.findFirst({
        where: { email: { equals: order.customerEmail, mode: "insensitive" } },
      });
    }
    if (!customer && order.customerTaxId) {
      customer = await prisma.customer.findFirst({
        where: { taxId: order.customerTaxId },
      });
    }
    if (!customer) {
      customer = await prisma.customer.create({
        data: {
          name: order.customerName,
          email: order.customerEmail,
          phone: order.customerPhone,
          taxId: order.customerTaxId,
          address: order.customerAddress,
        },
      });
    }
    customerId = customer.id;
    await prisma.webOrder.update({
      where: { id },
      data: { customerId },
    });
  }

  // 2. Líneas de factura con cálculo estándar de ITBIS (18% sobre subtotal neto)
  const number = await nextInvoiceNumber();
  let itemsData: {
    productId?: string | null;
    description: string;
    quantity: number;
    unitPrice: number;
    taxRate: number;
    lineTotal: number;
  }[] = [];

  if (order.items && order.items.length > 0) {
    itemsData = order.items.map((i) => {
      const rate = i.taxRate ?? 0.18;
      const lineTotal = Math.round(i.quantity * i.unitPrice * 100) / 100;
      return {
        productId: i.productId,
        description: i.description || i.product?.name || "Artículo de catálogo web",
        quantity: i.quantity,
        unitPrice: i.unitPrice,
        taxRate: rate,
        lineTotal,
      };
    });
  } else {
    const base = order.subtotal > 0 ? order.subtotal : order.total > 0 ? +(order.total / 1.18).toFixed(2) : 0;
    itemsData = [
      {
        productId: null,
        description: `Servicio / Pedido web ${order.number}${order.serviceKind ? ` (${order.serviceKind})` : ""}`,
        quantity: 1,
        unitPrice: base,
        taxRate: 0.18,
        lineTotal: base,
      },
    ];
  }

  const totals = calcInvoiceTotals(itemsData, { applyTax: true });

  const cleanOrderNotes = (order.notes || "")
    .replace(/\[COMPROBANTE_PAGO:\s*\{[\s\S]*?\}\]/g, "")
    .replace(/\[COMPROBANTE:[^\]]+\]/g, "")
    .trim();

  const invoice = await prisma.invoice.create({
    data: {
      number,
      status: "DRAFT",
      source: "WEB",
      customerId,
      userId: session.user.id,
      notes: `Generada desde pedido web ${order.number} (${order.customerEmail}).${cleanOrderNotes ? `\n${cleanOrderNotes}` : ""}`,
      subtotal: totals.subtotal,
      tax: totals.tax,
      total: totals.total,
      items: {
        create: itemsData,
      },
    },
  });

  await prisma.webOrder.update({
    where: { id },
    data: {
      invoiceId: invoice.id,
      status: order.status === "PENDING" ? "IN_PROGRESS" : order.status,
    },
  });

  await writeAudit({
    action: "GENERATE_INVOICE",
    entity: "WebOrder",
    entityId: id,
    summary: `Factura ${invoice.number} generada desde pedido web ${order.number}`,
    userId: session.user?.id,
    userEmail: session.user?.email,
    userName: session.user?.name,
  });

  revalidatePath("/pedidos-web");
  revalidatePath(`/pedidos-web/${id}`);
  revalidatePath("/facturas");
  revalidatePath("/panel");
  redirect(`/facturas/${invoice.id}`);
}
