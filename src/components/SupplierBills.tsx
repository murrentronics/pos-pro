import { useEffect, useRef, useState } from "react";
import { Capacitor } from "@capacitor/core";
import { ChevronDown, Loader2, Pencil, Printer, Trash2, X } from "lucide-react";
import { toast } from "sonner";
import { useAuth } from "@/lib/auth";
import { supabase } from "@/integrations/supabase/client";
import { downloadPdf } from "@/lib/download";
import { listSupplierNames } from "@/lib/suppliers";
import { brandReceipt } from "@/lib/receiptSettings";
import {
  printReceipt,
  isPrinterPaired,
  pairPrinter,
  clearPrinterPairing,
  openPrinterConnectDialog,
  type ReceiptData,
} from "@/lib/receiptPrinter";

export type SupplierExpense = {
  id: string;
  amount: number;
  description: string | null;
  created_at: string;
  supplier_name?: string | null;
  is_paid?: boolean | null;
};

function fmt(n: number): string {
  return n.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

// Payment record row (green, +$X.XX paid, with download/edit/delete)
function PaymentRow({ e, ownerId, whenOf }: { e: SupplierExpense; ownerId: string; whenOf: (s: string) => string }) {
  const amt = Math.abs(Number(e.amount));
  const [deleting, setDeleting] = useState(false);
  void ownerId;

  const handleDelete = async () => {
    if (!confirm("Delete this payment record?")) return;
    setDeleting(true);
    await supabase.from("owner_expenses").delete().eq("id", e.id);
    setDeleting(false);
  };

  return (
    <div className="px-4 py-3 flex items-center gap-3" style={{ background: "rgba(21,128,61,0.06)" }}>
      <div className="flex-1 min-w-0">
        <div className="text-xs text-muted-foreground">{whenOf(e.created_at)}</div>
        <div className="text-sm font-black mt-0.5" style={{ color: "#15803d" }}>+${fmt(amt)} paid</div>
      </div>
      <div className="flex items-center gap-1.5 shrink-0">
        {/* Download */}
        <button type="button" className="h-8 w-8 rounded-full flex items-center justify-center active:scale-90 transition"
          style={{ background: "rgba(21,128,61,0.15)", color: "#15803d" }}>
          <svg viewBox="0 0 24 24" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
            <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" /><polyline points="7 10 12 15 17 10" /><line x1="12" y1="15" x2="12" y2="3" />
          </svg>
        </button>
        {/* Edit */}
        <button type="button" className="h-8 w-8 rounded-full flex items-center justify-center active:scale-90 transition"
          style={{ background: "rgba(21,128,61,0.15)", color: "#15803d" }}>
          <Pencil className="h-3.5 w-3.5" />
        </button>
        {/* Delete */}
        <button type="button" disabled={deleting} onClick={handleDelete}
          className="h-8 w-8 rounded-full flex items-center justify-center active:scale-90 transition disabled:opacity-50"
          style={{ background: "rgba(220,38,38,0.15)", color: "#dc2626" }}>
          {deleting ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Trash2 className="h-3.5 w-3.5" />}
        </button>
      </div>
    </div>
  );
}

// Purchase bill row (normal or paid, with download/delete)
function BillRow({ e, ownerId, whenOf }: { e: SupplierExpense; ownerId: string; whenOf: (s: string) => string }) {
  void ownerId;
  const amt = Number(e.amount);
  const reverted = (e.description ?? "").startsWith("Reverted Stock Expense");
  const descLines = (e.description ?? "").split("\n").filter((l) => !l.startsWith("Supplier:") && l.trim());
  const itemLines = descLines.slice(1);
  const [deleting, setDeleting] = useState(false);

  const handleDelete = async () => {
    if (!confirm("Delete this purchase record?")) return;
    setDeleting(true);
    await supabase.from("owner_expenses").delete().eq("id", e.id);
    setDeleting(false);
  };

  return (
    <div className="px-4 py-3 flex items-start gap-3">
      <div className="flex-1 min-w-0">
        <div className="text-xs text-muted-foreground">{whenOf(e.created_at)}</div>
        <div className="text-sm font-black mt-0.5">${fmt(amt)}</div>
        {itemLines.length > 0 && (
          <div className="mt-1 space-y-0.5">
            {itemLines.map((line, li) => {
              const eqIdx = line.lastIndexOf(" = ");
              const left = eqIdx !== -1 ? line.slice(0, eqIdx).trim() : line.trim();
              const right = eqIdx !== -1 ? line.slice(eqIdx + 3).trim() : null;
              if (!left || left.startsWith("[Cashier:")) return null;
              return (
                <div key={li} className="flex items-center justify-between gap-2">
                  <span className="text-xs text-muted-foreground flex-1 truncate">{left}</span>
                  {right && <span className="text-xs font-black shrink-0">{right}</span>}
                </div>
              );
            })}
          </div>
        )}
        {reverted && <span className="text-[10px] font-black px-2 py-0.5 rounded-full bg-muted text-muted-foreground">Revert</span>}
      </div>
      <div className="flex items-center gap-1.5 shrink-0 mt-0.5">
        {/* Download */}
        <button type="button" className="h-8 w-8 rounded-full flex items-center justify-center active:scale-90 transition"
          style={{ background: "rgba(37,99,235,0.12)", color: "#1d4ed8" }}>
          <svg viewBox="0 0 24 24" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
            <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" /><polyline points="7 10 12 15 17 10" /><line x1="12" y1="15" x2="12" y2="3" />
          </svg>
        </button>
        {/* Delete */}
        <button type="button" disabled={deleting} onClick={handleDelete}
          className="h-8 w-8 rounded-full flex items-center justify-center active:scale-90 transition disabled:opacity-50"
          style={{ background: "rgba(220,38,38,0.15)", color: "#dc2626" }}>
          {deleting ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Trash2 className="h-3.5 w-3.5" />}
        </button>
      </div>
    </div>
  );
}

export function SupplierBills({
  ownerId,
  expenses,
  onMarkPaid,
}: {
  ownerId: string;
  expenses: SupplierExpense[];
  onMarkPaid: (ids: string[]) => void;
}) {
  const { profile } = useAuth();
  const topRef = useRef<HTMLDivElement>(null);
  const [directory, setDirectory] = useState<string[]>([]);
  const [openSupplier, setOpenSupplier] = useState<string | null>(null);
  const [billTab, setBillTab] = useState<"unpaid" | "paid">("unpaid");
  const [showPayInput, setShowPayInput] = useState(false);
  const [payAmount, setPayAmount] = useState("");
  const [paying, setPaying] = useState(false);
  const [showPrint, setShowPrint] = useState(false);
  const payInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!ownerId) return;
    listSupplierNames(ownerId).then(setDirectory);
  }, [ownerId, expenses]);

  const fromExpenses = expenses.map((e) => (e.supplier_name ?? "").trim()).filter(Boolean);
  const names = [...new Set([...directory, ...fromExpenses])].sort((a, b) =>
    a.localeCompare(b, undefined, { sensitivity: "base" }),
  );

  const whenOf = (iso: string) =>
    new Date(iso).toLocaleString("en-GB", {
      day: "numeric", month: "short", year: "numeric",
      hour: "2-digit", minute: "2-digit", hour12: true,
      timeZone: "America/Port_of_Spain",
    });

  // For the open supplier
  const supplierExpenses = openSupplier
    ? expenses.filter((e) => (e.supplier_name ?? "").trim().toLowerCase() === openSupplier.trim().toLowerCase())
    : [];
  const records = supplierExpenses.slice().sort((a, b) => b.created_at.localeCompare(a.created_at));
  const spent = records.filter(e => Number(e.amount) > 0).reduce((s, e) => s + Number(e.amount), 0);
  // Payment records = negative amount rows with "Supplier Payment" description
  const paymentRecords = records.filter(e => Number(e.amount) < 0 || (e.description ?? "").startsWith("Supplier Payment"));
  const purchaseRecords = records.filter(e => !(e.description ?? "").startsWith("Supplier Payment"));
  const unpaidRecords = purchaseRecords.filter(
    (e) => e.is_paid === false && !((e.description ?? "").startsWith("Reverted Stock Expense"))
  );
  const paidRecords = purchaseRecords.filter(
    (e) => e.is_paid !== false || (e.description ?? "").startsWith("Reverted Stock Expense")
  );
  const totalOwed = unpaidRecords.reduce((s, e) => s + Number(e.amount), 0);
  const totalPaid = Math.abs(paymentRecords.reduce((s, e) => s + Number(e.amount), 0));

  const statementRows = purchaseRecords.map((e) => ({
    when: whenOf(e.created_at),
    note: (e.description ?? "").split("\n").filter((line) => !line.startsWith("Supplier:")).join(" ").slice(0, 48),
    amount: Number(e.amount),
    paid: e.is_paid !== false,
    reverted: (e.description ?? "").startsWith("Reverted Stock Expense"),
  }));

  // Pay: marks oldest-first unpaid bills up to the entered amount, inserts a payment record
  const handlePay = async () => {
    const entered = parseFloat(payAmount);
    if (isNaN(entered) || entered <= 0) { toast.error("Enter a valid amount"); return; }
    if (entered > totalOwed + 0.001) { toast.error(`Max payable is $${fmt(totalOwed)}`); return; }

    setPaying(true);
    // Sort unpaid oldest first
    const oldest = [...unpaidRecords].sort((a, b) => a.created_at.localeCompare(b.created_at));
    let remaining = entered;
    const toMarkPaid: string[] = [];

    for (const e of oldest) {
      if (remaining <= 0) break;
      const amt = Number(e.amount);
      if (amt <= remaining + 0.001) {
        toMarkPaid.push(e.id);
        remaining -= amt;
      }
    }

    if (toMarkPaid.length === 0) {
      toast.error(`Amount entered doesn't cover any single bill fully. Minimum: $${fmt(Number(oldest[0]?.amount ?? 0))}`);
      setPaying(false);
      return;
    }

    // Insert a payment record so it shows in the Paid tab
    const paidAmt = entered - Math.max(0, remaining);
    const today = new Date().toLocaleDateString("en-CA", { timeZone: "America/Port_of_Spain" });
    await supabase.from("owner_expenses").insert({
      owner_id: ownerId,
      amount: -paidAmt,          // negative = payment/credit
      description: `Supplier Payment\n${openSupplier}`,
      expense_date: today,
      supplier_name: openSupplier,
      is_paid: true,
    });

    onMarkPaid(toMarkPaid);
    setPayAmount("");
    setShowPayInput(false);
    setPaying(false);
    toast.success(`$${fmt(paidAmt)} payment recorded`);
  };

  return (
    <div ref={topRef} className="space-y-2">
      {names.length === 0 ? (
        <p className="text-center text-sm text-muted-foreground py-8">No suppliers yet.</p>
      ) : (
        names.map((name) => {
          const bills = expenses.filter(
            (e) => (e.supplier_name ?? "").trim().toLowerCase() === name.toLowerCase(),
          );
          const nameOwed = Math.max(
            0,
            bills.reduce((s, e) => (
              e.is_paid === false && !(e.description ?? "").startsWith("Reverted") && !(e.description ?? "").startsWith("Supplier Payment") ? s + Number(e.amount) : s
            ), 0),
          );
          const open = openSupplier?.toLowerCase() === name.toLowerCase();

          return (
            <div key={name} className="rounded-2xl border border-border overflow-hidden">
              {/* Supplier header row */}
              <button
                type="button"
                onClick={() => {
                  setShowPrint(false);
                  setShowPayInput(false);
                  setPayAmount("");
                  setBillTab("unpaid");
                  setOpenSupplier((cur) => (cur?.toLowerCase() === name.toLowerCase() ? null : name));
                }}
                className="w-full px-4 py-3 grid grid-cols-[1fr_auto_1fr] items-center gap-2 text-left"
              >
                <span className="font-black text-sm">{name}</span>
                <span
                  className="h-8 w-8 rounded-full flex items-center justify-center shrink-0"
                  style={{ background: "rgba(37,99,235,0.28)", color: "#1d4ed8", border: "1.5px solid rgba(37,99,235,0.75)" }}
                  aria-hidden
                >
                  <ChevronDown
                    className={`h-4 w-4 transition-transform duration-200 ${open ? "rotate-180" : ""}`}
                    strokeWidth={2.5}
                  />
                </span>
                <span className={`text-xs font-black text-right ${nameOwed > 0 ? "text-red-700" : "text-green-700"}`}>
                  {nameOwed > 0 ? `$${fmt(nameOwed)} owed` : "Paid up"}
                </span>
              </button>

              {open && (
                <div className="border-t border-border">
                  {/* Totals row */}
                  <div className="px-4 pt-3 pb-2 grid grid-cols-3 gap-2">
                    <div className="rounded-xl bg-muted px-3 py-2">
                      <p className="text-[10px] font-black uppercase text-muted-foreground">Total Purchased</p>
                      <p className="text-sm font-black">${fmt(spent)}</p>
                    </div>
                    <div className="rounded-xl bg-muted px-3 py-2">
                      <p className="text-[10px] font-black uppercase text-muted-foreground">Total Paid</p>
                      <p className="text-sm font-black text-green-700">${fmt(totalPaid)}</p>
                    </div>
                    <div className="rounded-xl bg-muted px-3 py-2">
                      <p className="text-[10px] font-black uppercase text-muted-foreground">Balance Owed</p>
                      <p className="text-sm font-black text-red-700">${fmt(totalOwed)}</p>
                    </div>
                  </div>

                  {/* Pay button / Pay input row */}
                  {totalOwed > 0 && (
                    <div className="px-4 pb-3">
                      {!showPayInput ? (
                        <button
                          type="button"
                          onClick={() => {
                            setShowPayInput(true);
                            setPayAmount("");
                            setTimeout(() => payInputRef.current?.focus(), 50);
                          }}
                          className="w-full h-11 rounded-2xl font-black text-sm flex items-center justify-center gap-2 active:scale-[0.98] transition"
                          style={{ background: "var(--gradient-hero)", color: "var(--primary-foreground)" }}
                        >
                          💳 Pay
                        </button>
                      ) : (
                        <div className="flex items-center gap-2 rounded-2xl border border-border overflow-hidden px-3"
                          style={{ background: "var(--card)", height: "44px" }}>
                          {/* Calculator icon */}
                          <span className="text-muted-foreground shrink-0">🖩</span>
                          {/* Amount input */}
                          <input
                            ref={payInputRef}
                            type="number"
                            inputMode="decimal"
                            min="0"
                            step="0.01"
                            value={payAmount}
                            onChange={(e) => setPayAmount(e.target.value)}
                            placeholder={`Max $${fmt(totalOwed)}`}
                            className="flex-1 bg-transparent text-sm font-black outline-none min-w-0"
                            style={{ border: "none" }}
                            onKeyDown={(e) => { if (e.key === "Enter") void handlePay(); }}
                          />
                          {/* Pay confirm button */}
                          <button
                            type="button"
                            disabled={paying}
                            onClick={() => void handlePay()}
                            className="h-8 px-4 rounded-xl font-black text-xs text-primary-foreground shrink-0 active:scale-95 transition disabled:opacity-50"
                            style={{ background: "var(--gradient-hero)" }}
                          >
                            {paying ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : "Pay"}
                          </button>
                          {/* Cancel */}
                          <button
                            type="button"
                            onClick={() => { setShowPayInput(false); setPayAmount(""); }}
                            className="h-7 w-7 rounded-full flex items-center justify-center bg-muted shrink-0 active:scale-90 transition"
                          >
                            <X className="h-3.5 w-3.5" />
                          </button>
                        </div>
                      )}
                    </div>
                  )}

                  {/* Unpaid / Paid sub-tabs */}
                  <div className="px-4 pb-2">
                    <div className="flex gap-1 rounded-xl p-1" style={{ background: "var(--muted)" }}>
                      <button
                        type="button"
                        onClick={() => setBillTab("unpaid")}
                        className={`flex-1 py-1.5 rounded-lg text-xs font-black transition ${billTab === "unpaid" ? "text-primary-foreground" : "text-muted-foreground"}`}
                        style={billTab === "unpaid" ? { background: "var(--gradient-hero)" } : {}}
                      >
                        Unpaid ({unpaidRecords.length})
                      </button>
                      <button
                        type="button"
                        onClick={() => setBillTab("paid")}
                        className={`flex-1 py-1.5 rounded-lg text-xs font-black transition ${billTab === "paid" ? "text-primary-foreground" : "text-muted-foreground"}`}
                        style={billTab === "paid" ? { background: "var(--gradient-hero)" } : {}}
                      >
                        Paid ({paidRecords.length + paymentRecords.length})
                      </button>
                    </div>
                  </div>

                  {/* Bill rows */}
                  {billTab === "unpaid" ? (
                    unpaidRecords.length === 0 ? (
                      <p className="text-center text-xs text-muted-foreground py-4 pb-5">No unpaid purchases.</p>
                    ) : (
                      <div className="divide-y divide-border/50">
                        {unpaidRecords.map((e) => (
                          <BillRow key={e.id} e={e} ownerId={ownerId} whenOf={whenOf} />
                        ))}
                      </div>
                    )
                  ) : (
                    // Paid tab: payment records first (green), then paid purchase rows
                    paymentRecords.length === 0 && paidRecords.length === 0 ? (
                      <p className="text-center text-xs text-muted-foreground py-4 pb-5">No paid purchases yet.</p>
                    ) : (
                      <div className="divide-y divide-border/50">
                        {/* Payment entries — green */}
                        {paymentRecords.map((e) => (
                          <PaymentRow key={e.id} e={e} ownerId={ownerId} whenOf={whenOf} />
                        ))}
                        {/* Original purchase bills */}
                        {paidRecords.map((e) => (
                          <BillRow key={e.id} e={e} ownerId={ownerId} whenOf={whenOf} />
                        ))}
                      </div>
                    )
                  )}

                  {/* Statement button */}
                  <div className="px-4 py-3 border-t border-border">
                    <button
                      type="button"
                      onClick={() => setShowPrint(true)}
                      disabled={records.length === 0}
                      className="h-8 px-3 rounded-xl text-[11px] font-black uppercase flex items-center gap-1 disabled:opacity-40"
                      style={{ background: "var(--gradient-hero)", color: "var(--primary-foreground)" }}
                    >
                      <Printer className="h-3.5 w-3.5" /> Statement
                    </button>
                  </div>
                </div>
              )}
            </div>
          );
        })
      )}

      {showPrint && openSupplier && (
        <SupplierStatementModal
          storeName={profile?.username || "POS Pro"}
          supplier={openSupplier}
          yearLabel="All years"
          spent={spent}
          owed={totalOwed}
          rows={statementRows}
          onClose={() => setShowPrint(false)}
        />
      )}
    </div>
  );
}

function SupplierStatementModal({
  storeName,
  supplier,
  yearLabel,
  spent,
  owed,
  rows,
  onClose,
}: {
  storeName: string;
  supplier: string;
  yearLabel: string;
  spent: number;
  owed: number;
  rows: { when: string; note: string; amount: number; paid: boolean; reverted?: boolean }[];
  onClose: () => void;
}) {
  const [busy, setBusy] = useState<"print" | "share" | null>(null);
  const [printerPaired, setPrinterPaired] = useState<boolean | null>(null);
  const [pairing, setPairing] = useState(false);
  const [logoUrl, setLogoUrl] = useState<string | null>(null);
  const [brandedName, setBrandedName] = useState(storeName);

  useEffect(() => {
    let cancelled = false;
    brandReceipt({
      storeName,
      items: [],
      subtotal: spent,
      total: spent,
      paid: spent - owed,
      change: 0,
      payMode: "cash",
      supplierStatement: { supplier, spent, owed, rows },
    }).then((next) => {
      if (cancelled) return;
      setLogoUrl(next.logoUrl ?? null);
      if (next.storeName) setBrandedName(next.storeName);
    });
    return () => { cancelled = true; };
  }, [storeName, supplier, spent, owed, rows]);

  useEffect(() => {
    const refresh = () => { isPrinterPaired().then(setPrinterPaired); };
    refresh();
    window.addEventListener("pospro-printer-changed", refresh);
    return () => window.removeEventListener("pospro-printer-changed", refresh);
  }, []);

  const receiptData = (): ReceiptData => ({
    storeName,
    items: [],
    subtotal: spent,
    total: spent,
    paid: spent - owed,
    change: 0,
    payMode: "cash",
    date: new Date().toLocaleString("en-GB", { timeZone: "America/Port_of_Spain" }),
    supplierStatement: { supplier: yearLabel === "All years" ? supplier : `${supplier} · ${yearLabel}`, spent, owed, rows },
  });

  const handlePrint = async () => {
    setBusy("print");
    try {
      if (printerPaired === false) {
        setPairing(true);
        const paired = await pairPrinter();
        setPairing(false);
        if (!paired) { setBusy(null); return; }
        setPrinterPaired(true);
      }
      const result = await printReceipt(receiptData());
      if (result.error) toast.error(result.error);
      else toast.success("Statement sent to printer");
    } catch (e: unknown) {
      toast.error("Print failed: " + ((e as { message?: string })?.message ?? "unknown"));
    }
    setBusy(null);
  };

  const handleWhatsApp = async () => {
    setBusy("share");
    try {
      const { jsPDF } = await import("jspdf");
      const doc = new jsPDF({ unit: "mm", format: "a4" });
      let y = 18;
      doc.setFont("helvetica", "bold");
      doc.setFontSize(16);
      doc.text(storeName, 14, y);
      y += 8;
      doc.setFontSize(12);
      doc.text(`Supplier statement — ${supplier}`, 14, y);
      y += 6;
      doc.setFont("helvetica", "normal");
      doc.setFontSize(10);
      doc.text(yearLabel, 14, y);
      y += 8;
      for (const row of rows) {
        if (y > 270) { doc.addPage(); y = 18; }
        doc.text(`${row.when}  ${row.reverted ? "REVERT" : row.paid ? "PAID" : "UNPAID"}  $${row.amount.toFixed(2)}`, 14, y);
        y += 5;
        if (row.note) { doc.text(row.note, 14, y); y += 5; }
      }
      y += 4;
      doc.setFont("helvetica", "bold");
      doc.text(`Total spent: $${spent.toFixed(2)}`, 14, y);
      y += 6;
      doc.text(`Balance owed: $${owed.toFixed(2)}`, 14, y);
      const filename = `supplier-${supplier.replace(/\s+/g, "-").toLowerCase()}.pdf`;
      await downloadPdf(filename, doc.output("datauristring"));
      if (!Capacitor.isNativePlatform()) {
        const text = [
          `${storeName} — ${supplier}`,
          yearLabel,
          ...rows.map((r) => `${r.when} ${r.reverted ? "REVERT" : r.paid ? "PAID" : "UNPAID"} $${r.amount.toFixed(2)}`),
          `Total spent: $${spent.toFixed(2)}`,
          `Balance owed: $${owed.toFixed(2)}`,
        ].join("\n");
        window.open(`https://wa.me/?text=${encodeURIComponent(text)}`, "_blank");
      }
      toast.success("Opening WhatsApp share");
    } catch (e: unknown) {
      const message = (e as { message?: string })?.message ?? "unknown";
      if (!message.includes("cancel")) toast.error("Share failed: " + message);
    }
    setBusy(null);
  };

  return (
    <div className="fixed inset-0 z-[70] flex items-center justify-center p-4 bg-black/70 backdrop-blur-sm" onClick={onClose}>
      <div
        className="relative w-full max-w-sm rounded-3xl overflow-hidden border border-border shadow-2xl flex flex-col max-h-[90dvh]"
        style={{ background: "var(--gradient-card)" }}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="px-5 pt-5 pb-2 flex items-center justify-between shrink-0">
          <h2 className="font-black text-lg">Supplier statement</h2>
          <button onClick={onClose} className="h-8 w-8 rounded-full flex items-center justify-center bg-muted">
            <X className="h-4 w-4" />
          </button>
        </div>
        <div className="px-5 py-2 overflow-y-auto">
          <div className="bg-white text-zinc-900 rounded-xl p-4 shadow-inner text-left font-mono text-xs leading-tight border border-zinc-300 select-none">
            {logoUrl && <img src={logoUrl} alt="" className="mx-auto mb-1 max-h-16 object-contain" />}
            <div className="text-center font-black text-zinc-950 text-base font-sans tracking-tight uppercase mb-0.5">{brandedName}</div>
            <div className="text-center text-[10px] text-zinc-600">SUPPLIER STATEMENT</div>
            <div className="text-center font-bold text-zinc-800 mt-1">{supplier}</div>
            <div className="text-center text-[10px] text-zinc-600">{yearLabel}</div>
            <div className="border-t border-dashed border-zinc-400 my-2" />
            <div className="space-y-1">
              {rows.map((row, idx) => (
                <div key={idx}>
                  <div className="flex justify-between gap-2">
                    <span className="text-zinc-700">{row.when}</span>
                    <span className="font-bold whitespace-nowrap">${row.amount.toFixed(2)}</span>
                  </div>
                  <div className="text-[10px] text-zinc-500">{row.reverted ? "REVERT" : row.paid ? "PAID" : "UNPAID"}{row.note ? ` · ${row.note}` : ""}</div>
                </div>
              ))}
            </div>
            <div className="border-t border-dashed border-zinc-400 my-2" />
            <div className="flex justify-between font-bold"><span>Total spent</span><span>${spent.toFixed(2)}</span></div>
            <div className="flex justify-between font-bold"><span>Balance owed</span><span>${owed.toFixed(2)}</span></div>
          </div>
        </div>
        <div className="px-5 pb-5 pt-2 flex flex-col gap-2 shrink-0">
          <div className="flex gap-2">
            <button
              onClick={() => void handlePrint()}
              disabled={busy === "print" || pairing}
              className="flex-1 h-12 rounded-2xl font-black text-sm flex items-center justify-center gap-2 transition active:scale-95 disabled:opacity-50 text-primary-foreground shadow-lg"
              style={{ background: "var(--gradient-hero)" }}
            >
              {busy === "print" || pairing
                ? <Loader2 className="h-4 w-4 animate-spin" />
                : printerPaired === false ? "Connect Printer" : "Print"}
            </button>
            <button
              onClick={() => void handleWhatsApp()}
              disabled={busy === "share"}
              className="flex-1 h-12 rounded-2xl font-black text-sm border border-border hover:bg-muted/30 transition active:scale-95 text-foreground/80"
            >
              {busy === "share" ? <Loader2 className="h-4 w-4 animate-spin" /> : "WhatsApp"}
            </button>
          </div>
          {printerPaired && (
            <button
              onClick={async () => {
                setPrinterPaired(false);
                clearPrinterPairing();
                const ok = await openPrinterConnectDialog();
                setPrinterPaired(ok);
              }}
              className="text-[11px] text-muted-foreground underline text-center active:opacity-70"
            >
              Change printer
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
