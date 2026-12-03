export interface Invoice {
  id: string;
  customer: string;
  amountEur: number;
  status: 'paid' | 'refunded';
}

export const tickets = [
  { id: 'T-301', customer: 'Acme', subject: 'Cannot log in after password reset' },
  { id: 'T-302', customer: 'Globex', subject: 'Invoice INV-1002 charged twice' },
];

export const invoices: Invoice[] = [
  { id: 'INV-1001', customer: 'Acme', amountEur: 120, status: 'paid' },
  { id: 'INV-1002', customer: 'Globex', amountEur: 480, status: 'paid' },
  { id: 'INV-1003', customer: 'Initech', amountEur: 75, status: 'paid' },
  { id: 'INV-1004', customer: 'Umbrella', amountEur: 990, status: 'paid' },
];

export function refund(invoiceId: string): { ok: true; invoice: Invoice } | { ok: false; error: string } {
  const invoice = invoices.find((i) => i.id === invoiceId);
  if (!invoice) return { ok: false, error: `No invoice ${invoiceId}` };
  if (invoice.status === 'refunded') return { ok: false, error: `${invoiceId} is already refunded` };
  invoice.status = 'refunded';
  return { ok: true, invoice };
}
