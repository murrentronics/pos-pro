import { createFileRoute } from "@tanstack/react-router";
import { useEffect, useState, useCallback, useRef } from "react";
import { listPurchaseOrders, type PurchaseOrderTemplate } from "@/lib/purchaseOrders";
import { useNavigate } from "react-router-dom";
import { useAuth } from "@/lib/auth";
import { useChain } from "@/lib/ChainContext";
import { useTranslation } from "@/lib/i18n";
import { supabase } from "@/integrations/supabase/client";
import {
  Wallet as WalletIcon, Receipt, ChevronLeft, ChevronRight,
  ArrowDownLeft, RotateCcw, Loader2, FileText, Download, X,
  TrendingUp, TrendingDown, DollarSign, ChevronDown,
  BarChart3, List, Trash2, Pencil, Printer, ClipboardList,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { toast } from "sonner";
import { downloadPdf } from "@/lib/download";
import { drawHeader, addFootersToAllPages, LM, RM, CONTENT_BOTTOM } from "@/lib/pdfHelpers";
import { printReceipt, isPrinterPaired, pairPrinter, clearPrinterPairing, openPrinterConnectDialog, type ReceiptData } from "@/lib/receiptPrinter";
import { brandReceipt } from "@/lib/receiptSettings";
import { barPeriodSummary, barSalesTotal, fetchAllPaged, fetchOwnerBookContext, ordersSettledOnOwner, type SummaryOrder, type SummaryProductCost } from "@/lib/salesSummary";
import { ReceiptPaper } from "@/components/ReceiptPaper";
import { SupplierBills } from "@/components/SupplierBills";
import { useNumpadKeyboard, applyMoneyKey } from "@/lib/useNumpadKeyboard";

// ─── Types ────────────────────────────────────────────────────────────────────
type Order = {
  id: string;
  cashier_id?: string;
  total: number;
  paid: number;
  change_given: number;
  discount_amount?: number;
  original_total?: number;
  order_number?: number | null;
  items: { id?: string; name: string; qty: number; price: number; units_consumed?: number | null; discount?: number; original_price?: number }[];
  created_at: string;
};

function cashSaleTitle(order: { order_number?: number | null }) {
  return order.order_number != null ? `ORDER #${order.order_number} · Cash: Sale` : "Cash: Sale";
}

type WalletTx = {
  id: string;
  amount: number;
  type: string;
  note: string | null;
  order_id?: string | null;
  created_at: string;
};

type OwnerFinancials = {
  id: string;
  initial_expense: number;
  updated_at?: string;
};

type OwnerExpense = {
  id: string;
  amount: number;
  description: string | null;
  expense_date: string;
  created_at: string;
  supplier_name?: string | null;
  is_paid?: boolean | null;
};

// ─── Constants ────────────────────────────────────────────────────────────────
const TX_PAGE_SIZE = 100;
const ORDERS_PAGE_SIZE = 200;

// ─── Helpers ─────────────────────────────────────────────────────────────────
function fmt(n: number): string {
  return n.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}
function monthKey(date: string) {
  // Use Trinidad timezone so accordion grouping matches the displayed date
  const d = new Date(date);
  const tt = d.toLocaleDateString("en-CA", { timeZone: "America/Port_of_Spain" }); // YYYY-MM-DD
  return tt.slice(0, 7); // YYYY-MM
}
function monthLabel(key: string) {
  const [y, m] = key.split("-");
  return new Date(Number(y), Number(m) - 1, 1).toLocaleDateString("en-GB", {
    year: "numeric", month: "long",
  });
}
function todayISO() {
  return new Date().toISOString().slice(0, 10);
}

// ─── Pagination Bar ──────────────────────────────────────────────────────────
function PaginationBar({
  page, totalPages, total, pageCount, onPrev, onNext,
}: {
  page: number; totalPages: number; total: number; pageCount?: number; onPrev: () => void; onNext: () => void;
}) {
  if (total <= 100) return null;
  return (
    <div className="flex flex-col gap-1 rounded-xl px-3 py-2.5 border border-border"
      style={{ background: "var(--gradient-card)" }}>
      <div className="flex items-center justify-between">
        <Button variant="outline" size="sm" className="h-9 font-bold" disabled={page === 0} onClick={onPrev}>
          <ChevronLeft className="h-4 w-4 mr-1" /> Prev
        </Button>
        <span className="text-sm font-semibold text-muted-foreground">
          Page {page + 1} of {totalPages} · <span className="text-foreground font-black">{total}</span> records
        </span>
        <Button variant="outline" size="sm" className="h-9 font-bold" disabled={page >= totalPages - 1} onClick={onNext}>
          Next <ChevronRight className="h-4 w-4 ml-1" />
        </Button>
      </div>
      {pageCount !== undefined && (
        <p className="text-center text-xs text-muted-foreground">
          Showing <span className="font-black text-foreground">{pageCount}</span> records on this page
        </p>
      )}
    </div>
  );
}

// ─── Cashier Wallet ───────────────────────────────────────────────────────────
// ── ExpenseRow — shared row renderer for cashier expense history ──────────────
function ExpenseRow({ expense: e }: { expense: OwnerExpense }) {
  const raw = (e.description ?? "").replace(/\[Cashier:[^\]]+\]\s*$/, "").trim();
  const isReverted = raw.startsWith("Reverted Stock Expense");
  const isBulk = raw.startsWith("Bulk Expense") || raw.startsWith("Non-Stock Expense") || isReverted;
  const amt = Number(e.amount);
  const isRefund = amt < 0;
  const dateStr = new Date(e.created_at).toLocaleString("en-GB", {
    hour: "2-digit", minute: "2-digit", hour12: true,
    day: "numeric", month: "short", year: "numeric",
    timeZone: "America/Port_of_Spain",
  });

  if (isBulk) {
    const lines = raw.split("\n").filter(Boolean);
    const title = lines[0];
    const itemLines = lines.slice(1);
    return (
      <div className="px-4 py-3" style={isRefund ? { background: "rgba(134,239,172,0.04)" } : {}}>
        <div className="flex items-start justify-between gap-3">
          <div className="flex-1 min-w-0">
            <div className="font-black text-sm" style={isRefund ? { color: "#15803d" } : {}}>{title}</div>
            <div className="mt-1 space-y-0.5">
              {itemLines.map((line, li) => {
                const eqIdx = line.lastIndexOf(" = ");
                const left = eqIdx !== -1 ? line.slice(0, eqIdx) : line;
                const right = eqIdx !== -1 ? line.slice(eqIdx + 3) : null;
                if (left.startsWith("[Cashier:")) return null;
                return (
                  <div key={li} className="flex items-center justify-between gap-2">
                    <span className="text-xs text-muted-foreground flex-1">{left}</span>
                    {right && <span className="text-xs font-black shrink-0" style={{ color: isRefund ? "#15803d" : "#f9a8d4" }}>{right}</span>}
                  </div>
                );
              })}
            </div>
            <div className="text-xs text-muted-foreground mt-1">{dateStr}</div>
          </div>
          <div className="shrink-0 font-black text-sm" style={{ color: isRefund ? "#15803d" : "#f9a8d4" }}>
            {isRefund ? `+$${Number(Math.abs(amt)).toLocaleString("en-US",{minimumFractionDigits:2,maximumFractionDigits:2})}` : `-$${amt.toLocaleString("en-US",{minimumFractionDigits:2,maximumFractionDigits:2})}`}
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="px-4 py-3 flex items-center justify-between gap-3"
      style={isRefund ? { background: "rgba(134,239,172,0.04)" } : {}}>
      <div className="flex-1 min-w-0">
        <div className="text-sm font-bold break-words" style={isRefund ? { color: "#15803d" } : {}}>{raw || "Expense"}</div>
        <div className="text-xs text-muted-foreground mt-0.5">{dateStr}</div>
      </div>
      <div className="shrink-0 font-black text-sm" style={{ color: isRefund ? "#15803d" : "#f9a8d4" }}>
        {isRefund ? `+$${Math.abs(amt).toLocaleString("en-US",{minimumFractionDigits:2,maximumFractionDigits:2})}` : `-$${amt.toLocaleString("en-US",{minimumFractionDigits:2,maximumFractionDigits:2})}`}
      </div>
    </div>
  );
}

function saleFigures(order: { total: number; discount_amount?: number | null; original_total?: number | null; items?: { qty: number; price: number }[] }) {
  const charged = Number(order.total);
  const itemsSum = (order.items || []).reduce((s, i) => s + Number(i.price) * Number(i.qty), 0);
  const storedDisc = Number(order.discount_amount) || 0;
  // Infer when discount_amount wasn't saved but items clear a cut (e.g. $10 items → $0 total).
  const discount = storedDisc > 0
    ? storedDisc
    : (itemsSum > charged + 0.001 ? Math.round((itemsSum - charged) * 100) / 100 : 0);
  const before = discount > 0
    ? (Number(order.original_total) || (itemsSum > charged ? itemsSum : charged + discount))
    : (itemsSum > 0 ? itemsSum : charged);
  return {
    subtotal: before,
    total: charged,
    discount: discount > 0 ? discount : undefined,
    originalTotal: discount > 0 ? before : undefined,
  };
}

function orderToReceipt(order: Order, ownerName: string, serverName: string): ReceiptData {
  const items = (order.items || []).map((i) => ({
    name: i.name,
    qty: Number(i.qty),
    price: Number(i.price),
  }));
  const money = saleFigures(order);
  return {
    storeName: ownerName || "Store",
    locationName: "",
    orderNumber: order.order_number != null ? String(order.order_number) : "",
    serverName,
    items,
    subtotal: money.subtotal,
    discount: money.discount,
    originalTotal: money.originalTotal,
    total: money.total,
    paid: Number(order.paid),
    change: Number(order.change_given),
    payMode: "cash",
    date: new Date(order.created_at).toLocaleString("en-US", {
      month: "numeric", day: "numeric", year: "numeric",
      hour: "numeric", minute: "2-digit", hour12: true,
    }),
  };
}

function OrderReceiptModal({ order, ownerName, onClose }: {
  order: Order;
  ownerName: string;
  onClose: () => void;
}) {
  const [printing, setPrinting] = useState(false);
  const [printerPaired, setPrinterPaired] = useState<boolean | null>(null);
  const [pairing, setPairing] = useState(false);
  const [shown, setShown] = useState<ReceiptData | null>(null);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      let serverName = "Staff";
      if (order.cashier_id) {
        const { data } = await supabase.from("profiles").select("username, first_name").eq("id", order.cashier_id).single();
        const first = (data?.first_name ?? "").trim();
        if (first) serverName = first;
        else if (data?.username) serverName = data.username;
      }
      const branded = await brandReceipt(orderToReceipt(order, ownerName, serverName));
      if (!cancelled) setShown(branded);
    })();
    return () => { cancelled = true; };
  }, [order, ownerName]);

  useEffect(() => {
    const refresh = () => { isPrinterPaired().then(setPrinterPaired); };
    refresh();
    window.addEventListener("pospro-printer-changed", refresh);
    return () => window.removeEventListener("pospro-printer-changed", refresh);
  }, []);

  const bill = shown;

  const handlePrint = async () => {
    if (printerPaired === false) {
      setPairing(true);
      const paired = await pairPrinter();
      setPairing(false);
      if (!paired) return;
      setPrinterPaired(true);
    }
    if (!bill) return;
    setPrinting(true);
    try {
      const res = await printReceipt(bill);
      if (res.printed) toast.success("Receipt sent to printer");
      else if (res.error) toast.error(res.error);
    } catch (e: any) {
      toast.error("Print failed: " + (e?.message ?? "unknown"));
    }
    setPrinting(false);
  };

  const handlePdfShare = async () => {
    if (!bill) return;
    try {
      const { jsPDF } = await import("jspdf");
      const doc = new jsPDF({ unit: "mm", format: "a4" });
      doc.setFont("helvetica", "bold");
      doc.setFontSize(14);
      doc.text(bill.storeName || "Store", LM, 20);
      doc.setFont("helvetica", "normal");
      doc.setFontSize(10);
      doc.text(bill.date || "", LM, 26);
      doc.text("ORDER #" + bill.orderNumber, LM, 32);
      let cy = 40;
      bill.items.forEach((it) => {
        doc.text(`${it.qty}x ${it.name}   $${(it.qty * it.price).toFixed(2)}`, LM, cy);
        cy += 6;
      });
      cy += 4;
      doc.setFont("helvetica", "normal");
      doc.text(`Subtotal: $${bill.subtotal.toFixed(2)}`, LM, cy); cy += 6;
      if (bill.discount != null && bill.discount > 0) {
        doc.text(`Discount: -$${bill.discount.toFixed(2)}`, LM, cy); cy += 6;
      }
      doc.setFont("helvetica", "bold");
      doc.text(`Total: $${bill.total.toFixed(2)}`, LM, cy); cy += 6;
      doc.setFont("helvetica", "normal");
      doc.text(`Paid: $${bill.paid.toFixed(2)}`, LM, cy); cy += 6;
      doc.text(`Change: $${bill.change.toFixed(2)}`, LM, cy);
      await downloadPdf(`receipt-${bill.orderNumber}.pdf`, doc.output("datauristring"));
      const discLine = bill.discount != null && bill.discount > 0 ? `\nDiscount: -$${bill.discount.toFixed(2)}` : "";
      const text = `Receipt: ${bill.storeName}\nORDER #${bill.orderNumber}\nDate: ${bill.date}\nSubtotal: $${bill.subtotal.toFixed(2)}${discLine}\nTotal: $${bill.total.toFixed(2)}\nPaid: $${bill.paid.toFixed(2)}\nChange: $${bill.change.toFixed(2)}`;
      window.open("https://wa.me/?text=" + encodeURIComponent(text), "_blank");
      toast.success("Receipt PDF downloaded");
    } catch {
      toast.error("Failed to generate PDF");
    }
  };

  return (
    <div className="fixed inset-0 z-[70] flex items-center justify-center p-4 bg-black/70 backdrop-blur-sm">
      <div className="relative w-full max-w-sm rounded-3xl overflow-hidden border border-border shadow-2xl"
        style={{ background: "var(--gradient-card)" }}>
        <div className="px-5 pt-5 pb-2 flex justify-between items-center">
          <h2 className="font-black text-lg">Bill</h2>
          <button onClick={onClose} className="h-8 w-8 rounded-full flex items-center justify-center bg-muted">
            <X className="h-4 w-4" />
          </button>
        </div>
        <div className="px-5 py-2">
          {bill ? <ReceiptPaper sale={bill} /> : (
            <div className="bg-white rounded-xl p-6 text-center text-xs text-zinc-500">Loading receipt…</div>
          )}
        </div>
        <div className="px-6 pb-5 pt-2 flex flex-col gap-2">
          <div className="flex gap-2">
            <button
              onClick={handlePrint}
              disabled={printing || pairing}
              className="flex-1 h-12 rounded-2xl font-black text-sm flex items-center justify-center gap-2 transition active:scale-95 disabled:opacity-50 text-primary-foreground shadow-lg"
              style={{ background: "var(--gradient-hero)" }}
            >
              {printing || pairing
                ? <Loader2 className="h-4 w-4 animate-spin" />
                : printerPaired === false ? "Connect Printer" : "Print"}
            </button>
            <button
              onClick={handlePdfShare}
              className="flex-1 h-12 rounded-2xl font-black text-sm border border-border transition active:scale-95"
            >
              PDF / WhatsApp
            </button>
          </div>
          {printerPaired && (
            <button
              onClick={async () => {
                clearPrinterPairing();
                setPrinterPaired(false);
                const ok = await openPrinterConnectDialog();
                setPrinterPaired(ok);
              }}
              className="text-[11px] text-muted-foreground underline text-center"
            >
              Change printer
            </button>
          )}
        </div>
      </div>
    </div>
  );
}

function EditSaleModal({ order, onClose, onConfirm }: {
  order: Order;
  onClose: () => void;
  onConfirm: () => void;
}) {
  return (
    <div className="fixed inset-0 z-[80] flex items-end justify-center bg-black/70 backdrop-blur-sm" onClick={onClose}>
      <div
        className="w-full max-w-sm rounded-t-3xl border border-border shadow-2xl overflow-hidden"
        style={{ background: "var(--gradient-card)" }}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="px-5 pt-5 pb-3 flex items-center justify-between">
          <span className="text-base font-black">Edit Sale</span>
          <button onClick={onClose} className="h-8 w-8 rounded-full flex items-center justify-center bg-muted">
            <X className="h-4 w-4" />
          </button>
        </div>
        <div className="px-5 pb-2 text-xs text-muted-foreground space-y-1">
          <p className="font-bold text-foreground">
            {new Date(order.created_at).toLocaleString("en-GB", {
              hour: "2-digit", minute: "2-digit", hour12: true, day: "numeric", month: "short",
            })}
            {" · "}${fmt(Number(order.total))}
          </p>
          <p>{(order.items || []).map((i) => `${i.qty}× ${i.name}`).join(", ")}</p>
          <p className="text-amber-700 font-semibold pt-1">
            This will reload the sale on the register for editing. The original date and time will be preserved.
          </p>
        </div>
        <div className="px-5 pb-6 pt-3 grid grid-cols-2 gap-3">
          <button onClick={onClose} className="h-11 rounded-2xl font-black text-sm border border-border transition active:scale-95">
            Cancel
          </button>
          <button
            onClick={onConfirm}
            className="h-11 rounded-2xl font-black text-sm text-primary-foreground flex items-center justify-center gap-2 transition active:scale-95"
            style={{ background: "var(--gradient-hero)" }}
          >
            <Pencil className="h-4 w-4" /> Edit
          </button>
        </div>
      </div>
    </div>
  );
}

function CashierWallet({ profile }: { profile: { id: string; wallet_balance: number; role: string; username?: string; parent_id?: string | null } }) {
  const { t } = useTranslation();
  const { refreshProfile } = useAuth();
  const nav = useNavigate();
  const [cashierTab, setCashierTab] = useState<"sales" | "expenses">("sales");
  const [orders, setOrders] = useState<Order[]>([]);
  const [txs, setTxs] = useState<WalletTx[]>([]);
  const [page, setPage] = useState(0);
  const [totalOrders, setTotalOrders] = useState(0);
  const [totalTxs, setTotalTxs] = useState(0);
  const [loading, setLoading] = useState(true);
  const [deletingOrderId, setDeletingOrderId] = useState<string | null>(null);
  const [deletableOrderId, setDeletableOrderId] = useState<string | null>(null);
  const [receiptOrder, setReceiptOrder] = useState<Order | null>(null);
  const [editingOrder, setEditingOrder] = useState<Order | null>(null);

  // ── Float cards state ────────────────────────────────────────────────────────
  const [floatAmount, setFloatAmount] = useState<number | null>(null);
  const [floatSetAt, setFloatSetAt] = useState<string | null>(null);
  const [floatUsed, setFloatUsed] = useState<number>(0);

  const ownerId = profile.parent_id ?? profile.id;

  // ── Edit order handler — stores order in localStorage then navigates to register ──
  const handleEditOrder = (o: Order) => {
    const editPayload = {
      orderId: o.id,
      createdAt: o.created_at,
      items: o.items,
      originalTotal: o.total,
      paid: o.paid,
      changeGiven: o.change_given,
      discountAmount: o.discount_amount ?? 0,
      orderNumber: o.order_number ?? undefined,
      type: "cash" as const,
    };
    localStorage.setItem(`pospro-edit-order-${ownerId}`, JSON.stringify(editPayload));
    nav("/register");
  };

  // ── Edit credit charge handler — fetches real items from the linked order ──
  const handleEditCreditCharge = async (tx: WalletTx) => {
    if (!tx.order_id) { toast.error("This credit sale cannot be edited (no order reference)"); return; }
    const { data: order, error } = await supabase
      .from("orders")
      .select("id, items, total, paid, change_given, discount_amount, created_at")
      .eq("id", tx.order_id)
      .single();
    if (error || !order) { toast.error("Could not load order details"); return; }
    const editPayload = {
      orderId: order.id,
      createdAt: order.created_at,
      items: order.items,
      originalTotal: Number(order.total),
      paid: Number(order.paid),
      changeGiven: Number(order.change_given),
      discountAmount: Number(order.discount_amount ?? 0),
      type: "credit" as const,
      creditTxId: tx.id,
    };
    localStorage.setItem(`pospro-edit-order-${ownerId}`, JSON.stringify(editPayload));
    nav("/register");
  };

  // Load owner float + cashier_float_set_at + how much spent SINCE last reset
  const loadFloat = useCallback(async () => {
    const { data: ownerData } = await supabase.from("profiles")
      .select("cashier_float, cashier_float_set_at")
      .eq("id", ownerId)
      .single();

    const famt = Number(ownerData?.cashier_float ?? 0);
    const since: string | null = ownerData?.cashier_float_set_at ?? null;

    setFloatAmount(famt > 0 ? famt : null);
    setFloatSetAt(since);

    // Only count expenses AFTER the last float reset
    let query = supabase.from("wallet_transactions")
      .select("amount")
      .eq("profile_id", profile.id)
      .eq("type", "cashier_expense");
    if (since) query = query.gte("created_at", since);

    const { data: expTxs } = await query;
    const used = (expTxs ?? []).reduce((s: number, tx: { amount: number }) => s + Number(tx.amount), 0);
    setFloatUsed(used);
  }, [ownerId, profile.id]);

  useEffect(() => { loadFloat(); }, [loadFloat]);

  // Stable ref so realtime callbacks don't re-create the channel
  const loadFloatRef = useRef(loadFloat);
  useEffect(() => { loadFloatRef.current = loadFloat; }, [loadFloat]);

  // Realtime — watch owner profile for float changes + own expense txs
  useEffect(() => {
    const ch = supabase
      .channel(`cashier-float-${profile.id}`)
      // Owner updates cashier_float or cashier_float_set_at → reload everything
      .on("postgres_changes", { event: "UPDATE", schema: "public", table: "profiles", filter: `id=eq.${ownerId}` }, () => loadFloatRef.current())
      // Cashier logs an expense → used ticks up
      .on("postgres_changes", { event: "INSERT", schema: "public", table: "wallet_transactions", filter: `profile_id=eq.${profile.id}` }, () => loadFloatRef.current())
      .subscribe();
    return () => { supabase.removeChannel(ch); };
  }, [profile.id, ownerId]);

  const floatRemaining = floatAmount !== null ? Math.max(0, floatAmount - floatUsed) : null;

  const totalRecords = totalOrders + totalTxs;
  const totalPages = Math.max(1, Math.ceil(totalRecords / ORDERS_PAGE_SIZE));

  const handlePrev = () => { setPage((p) => p - 1); window.scrollTo({ top: 0, behavior: "smooth" }); };
  const handleNext = () => { setPage((p) => p + 1); window.scrollTo({ top: 0, behavior: "smooth" }); };

  // Resolve which order (if any) qualifies for the delete button.
  // Rules:
  //   1. Must be the most recent order for this cashier.
  //   2. Must have been created no more than 2 seconds before the last delete
  //      — if the record is older than 2s before the delete, it's a different sale, no button.
  const resolveDeletable = async (newestOrder: Order | null) => {
    if (!newestOrder) { setDeletableOrderId(null); return; }

    // Hide delete button if order is older than 1 hour
    if (Date.now() - new Date(newestOrder.created_at).getTime() > 60 * 60 * 1000) {
      setDeletableOrderId(null); return;
    }

    // Block delete if a wallet clear (transfer_out) happened after this order was created.
    // That means the sale's money already moved to the owner — deleting would cause a negative balance.
    const { data: clearData } = await supabase
      .from("wallet_transactions")
      .select("created_at")
      .eq("profile_id", profile.id)
      .eq("type", "transfer_out")
      .gt("created_at", newestOrder.created_at)
      .limit(1)
      .maybeSingle();

    if (clearData) { setDeletableOrderId(null); return; }

    const { data } = await supabase
      .from("cashier_last_delete")
      .select("deleted_at")
      .eq("cashier_id", profile.id)
      .maybeSingle();

    if ((data as any)?.deleted_at) {
      const orderTime   = new Date(newestOrder.created_at).getTime();
      const deletedTime = new Date((data as any).deleted_at).getTime();
      // Hide button if order is older than 2 seconds before the last delete
      if (orderTime < deletedTime - 2000) { setDeletableOrderId(null); return; }
    }

    setDeletableOrderId(newestOrder.id);
  };

  useEffect(() => {
    setLoading(true);
    Promise.all([
      supabase.from("orders").select("id", { count: "exact", head: true })
        .eq("cashier_id", profile.id)
        .then(({ count }) => setTotalOrders(count ?? 0)),
      supabase.from("orders").select("*")
        .eq("cashier_id", profile.id)
        .order("created_at", { ascending: false })
        .range(page * ORDERS_PAGE_SIZE, page * ORDERS_PAGE_SIZE + ORDERS_PAGE_SIZE - 1)
        .then(({ data }) => {
          const o = (data ?? []) as unknown as Order[];
          setOrders(o);
          resolveDeletable(o[0] ?? null);
        }),
      supabase.from("wallet_transactions").select("id", { count: "exact", head: true })
        .eq("profile_id", profile.id)
        .in("type", ["transfer_in", "transfer_out", "bottle_finished", "pack_finished", "credit_payment", "credit_charge"])
        .then(({ count }) => setTotalTxs(count ?? 0)),
      supabase.from("wallet_transactions").select("*")
        .eq("profile_id", profile.id)
        .in("type", ["transfer_in", "transfer_out", "bottle_finished", "pack_finished", "credit_payment", "credit_charge"])
        .order("created_at", { ascending: false })
        .range(page * ORDERS_PAGE_SIZE, page * ORDERS_PAGE_SIZE + ORDERS_PAGE_SIZE - 1)
        .then(({ data }) => setTxs((data ?? []) as WalletTx[])),
    ]).finally(() => setLoading(false));
  }, [profile.id, page]); // eslint-disable-line react-hooks/exhaustive-deps

  // Realtime — stable channel
  const fetchRef = useRef<() => void>(() => {});
  useEffect(() => {
    fetchRef.current = () => {
      setLoading(true);
      Promise.all([
        supabase.from("orders").select("id", { count: "exact", head: true }).eq("cashier_id", profile.id).then(({ count }) => setTotalOrders(count ?? 0)),
        supabase.from("orders").select("*").eq("cashier_id", profile.id).order("created_at", { ascending: false }).range(page * ORDERS_PAGE_SIZE, page * ORDERS_PAGE_SIZE + ORDERS_PAGE_SIZE - 1).then(({ data }) => {
          const o = (data ?? []) as unknown as Order[];
          setOrders(o);
          resolveDeletable(o[0] ?? null);
        }),
        supabase.from("wallet_transactions").select("id", { count: "exact", head: true }).eq("profile_id", profile.id).in("type", ["transfer_in", "transfer_out", "bottle_finished", "pack_finished", "credit_payment", "credit_charge"]).then(({ count }) => setTotalTxs(count ?? 0)),
        supabase.from("wallet_transactions").select("*").eq("profile_id", profile.id).in("type", ["transfer_in", "transfer_out", "bottle_finished", "pack_finished", "credit_payment", "credit_charge"]).order("created_at", { ascending: false }).range(page * ORDERS_PAGE_SIZE, page * ORDERS_PAGE_SIZE + ORDERS_PAGE_SIZE - 1).then(({ data }) => setTxs((data ?? []) as WalletTx[])),
      ]).finally(() => setLoading(false));
    };
  }); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    const ch = supabase
      .channel(`cashier-wallet-${profile.id}`)
      .on("postgres_changes", { event: "*", schema: "public", table: "orders", filter: `cashier_id=eq.${profile.id}` }, () => fetchRef.current())
      .on("postgres_changes", { event: "*", schema: "public", table: "wallet_transactions", filter: `profile_id=eq.${profile.id}` }, () => fetchRef.current())
      .subscribe();
    return () => { supabase.removeChannel(ch); };
  }, [profile.id]);

  const deleteLatestCashierOrder = async (order: Order) => {
    setDeletableOrderId(null);
    setDeletingOrderId(order.id);

    const items = Array.isArray(order.items) ? order.items : [];

    const hasShotOrPack = items.some((i: any) => i.id?.startsWith("shot-") || i.id?.startsWith("pack-"));
    if (hasShotOrPack) {
      await (supabase.rpc as any)("reverse_order_shot_pack", { p_items: items });
    }

    // Stock is restored by the handle_order_delete DB trigger — no separate RPC call needed.

    // Delete ALL wallet_transactions for this order (cashier 'sale' row + owner 'cashier_sale' row)
    // The DB trigger (migration 20260628000003) also does this server-side once applied.
    await supabase.from("wallet_transactions").delete().eq("order_id", order.id);

    const { error } = await supabase.from("orders").delete().eq("id", order.id);
    setDeletingOrderId(null);
    if (error) { toast.error(error.message); return; }

    // Persist delete timestamp in DB — survives refresh, prevents button jumping
    await (supabase.from("cashier_last_delete") as any).upsert(
      { cashier_id: profile.id, deleted_at: new Date().toISOString() },
      { onConflict: "cashier_id" }
    );

    toast.success("Sale deleted — stock restored");
    setTimeout(() => refreshProfile(), 800);
    fetchRef.current();
  };



  // -- Cashier Expenses state
  const [cashierExpenses, setCashierExpenses] = useState<OwnerExpense[]>([]);
  const [loadingExpenses, setLoadingExpenses] = useState(false);
  const [showAddExpense, setShowAddExpense] = useState(false);
  const [expenseLines, setExpenseLines] = useState<{ description: string; amount: string }[]>([{ description: "", amount: "" }]);
  const [savingExpense, setSavingExpense] = useState(false);
  const [confirmingExpense, setConfirmingExpense] = useState(false);
  const [openExpenseMonth, setOpenExpenseMonth] = useState<string | null>(null);
  const [openExpenseSession, setOpenExpenseSession] = useState<string | null>(null);

  // Bar sessions for expense grouping + date filter
  const [barSessions, setBarSessions] = useState<{ id: string; session_start: string; session_end: string | null }[]>([]);
  const [activeBarSession, setActiveBarSession] = useState<{ start: string; end: string | null } | null>(null);
  const [expenseDateFilter, setExpenseDateFilter] = useState<"session" | "day" | "week" | "month" | "all">("session");

  const loadBarSessions = useCallback(async () => {
    const { data: profileData } = await supabase.from("profiles")
      .select("store_session_start, store_closed_at")
      .eq("id", ownerId).single();
    const sessionStart: string | null = profileData?.store_session_start ?? null;
    const closedAt: string | null = profileData?.store_closed_at ?? null;
    setActiveBarSession(sessionStart ? { start: sessionStart, end: closedAt } : null);

    const { data: hist } = await supabase.from("store_sessions")
      .select("id, opened_at, closed_at")
      .eq("owner_id", ownerId)
      .order("opened_at", { ascending: false })
      .limit(30);
    const all: { id: string; session_start: string; session_end: string | null }[] = [];
    if (sessionStart) all.push({ id: "active", session_start: sessionStart, session_end: closedAt });
    // Exclude the currently-open session from history — it's already added above as "active"
    (hist ?? []).forEach((s: any) => {
      if (sessionStart && s.opened_at === sessionStart) return; // skip duplicate
      all.push({ id: s.id, session_start: s.opened_at, session_end: s.closed_at });
    });
    setBarSessions(all);
  }, [ownerId]);

  useEffect(() => { loadBarSessions(); }, [loadBarSessions]);

  const addExpenseLine = () => setExpenseLines(l => [...l, { description: "", amount: "" }]);
  const removeExpenseLine = (i: number) => setExpenseLines(l => l.filter((_, idx) => idx !== i));
  const updateExpenseLine = (i: number, field: "description" | "amount", val: string) =>
    setExpenseLines(l => l.map((line, idx) => idx === i ? { ...line, [field]: val } : line));

  const loadCashierExpenses = useCallback(async () => {
    setLoadingExpenses(true);
    const { data } = await supabase.from("owner_expenses")
      .select("*")
      .eq("owner_id", ownerId)
      .ilike("description", `%[Cashier: ${profile.username ?? profile.id}]%`)
      .order("created_at", { ascending: false });
    setCashierExpenses((data ?? []) as OwnerExpense[]);
    setLoadingExpenses(false);
  }, [ownerId, profile.id, profile.username]);

  useEffect(() => {
    if (cashierTab === "expenses") loadCashierExpenses();
  }, [cashierTab, loadCashierExpenses]);

  const handleSaveCashierExpense = async () => {
    const valid = expenseLines.filter(l => l.description.trim() && parseFloat(l.amount) > 0);
    if (!valid.length) { toast.error("Add at least one item with a description and amount"); return; }
    const total = valid.reduce((s, l) => s + parseFloat(l.amount), 0);

    // Load current owner float
    const { data: ownerProfile } = await supabase.from("profiles")
      .select("cashier_float, wallet_balance")
      .eq("id", ownerId)
      .single();

    const currentFloat = Number(ownerProfile?.cashier_float ?? 0);
    const cashierWallet = Number(profile.wallet_balance);

    // Wallet covers first — float only kicks in when wallet hits 0
    const walletCovers = Math.min(cashierWallet, total);       // how much wallet pays
    const floatCovers = total - walletCovers;                  // remainder from float

    if (floatCovers > currentFloat) {
      const shortfall = floatCovers - currentFloat;
      toast.error(
        cashierWallet > 0
          ? `Insufficient funds. Wallet covers $${fmt(walletCovers)}, float covers $${fmt(currentFloat)} — short $${fmt(shortfall)}`
          : `Insufficient funds. Float: $${fmt(currentFloat)} · Expense: $${fmt(total)}`
      );
      return;
    }

    setSavingExpense(true);
    const cashierName = profile.username ?? profile.id;
    const today = new Date().toLocaleDateString("en-CA", { timeZone: "America/Port_of_Spain" });

    try {
      let description: string;
      if (valid.length === 1) {
        description = `Non-Stock Expense\n${valid[0].description.trim()} = $${parseFloat(valid[0].amount).toFixed(2)} [Cashier: ${cashierName}]`;
      } else {
        description = "Non-Stock Expense\n" + valid.map(l => `${l.description.trim()} = $${parseFloat(l.amount).toFixed(2)}`).join("\n") + `\n[Cashier: ${cashierName}]`;
      }

      const { error: expError } = await supabase.from("owner_expenses").insert({
        owner_id: ownerId,
        amount: total,
        description,
        expense_date: today,
      });
      if (expError) { toast.error(expError.message); return; }

      const expenseNote = valid.length === 1
        ? `Expense: ${valid[0].description.trim()}`
        : `Bulk Expense (${valid.length} items)`;

      // Deduct from wallet first
      if (walletCovers > 0) {
        const { error: txError } = await supabase.from("wallet_transactions").insert({
          profile_id: profile.id,
          amount: walletCovers,
          type: "cashier_expense",
          note: expenseNote,
        });
        if (txError) { toast.error(txError.message); return; }

        const { error: balError } = await supabase.from("profiles")
          .update({ wallet_balance: cashierWallet - walletCovers })
          .eq("id", profile.id);
        if (balError) { toast.error(balError.message); return; }
      }

      // Deduct remainder from float
      if (floatCovers > 0) {
        const newFloat = currentFloat - floatCovers;
        const { error: floatErr } = await supabase.from("profiles")
          .update({ cashier_float: newFloat })
          .eq("id", ownerId);
        if (floatErr) { toast.error(floatErr.message); return; }
        if (walletCovers === 0) {
          // Wallet was $0 — record the transaction as from float for history
          const { error: txError } = await supabase.from("wallet_transactions").insert({
            profile_id: profile.id,
            amount: total,
            type: "cashier_expense",
            note: expenseNote + " [from float]",
          });
          if (txError) { toast.error(txError.message); return; }
        }
      }

      toast.success(
        walletCovers > 0 && floatCovers === 0
          ? `Expense saved — deducted $${fmt(total)} from wallet`
          : walletCovers > 0
          ? `Expense saved — $${fmt(walletCovers)} from wallet, $${fmt(floatCovers)} from float`
          : `Expense saved — deducted $${fmt(total)} from float`
      );
      setExpenseLines([{ description: "", amount: "" }]);
      setShowAddExpense(false);
      setConfirmingExpense(false);
      loadCashierExpenses();
      setTimeout(() => refreshProfile(), 500);
      // Refresh float display
      const { data: updatedOwner } = await supabase.from("profiles").select("cashier_float").eq("id", ownerId).single();
      const { data: updatedTxs } = await supabase.from("wallet_transactions").select("amount").eq("profile_id", profile.id).eq("type", "cashier_expense");
      setFloatAmount(Number(updatedOwner?.cashier_float ?? 0) > 0 ? Number(updatedOwner?.cashier_float ?? 0) : null);
      setFloatUsed((updatedTxs ?? []).reduce((s: number, tx: { amount: number }) => s + Number(tx.amount), 0));
    } finally {
      setSavingExpense(false);
    }
  };

  // Apply date filter to cashier expenses
  const tzNow = () => new Date(new Date().toLocaleString("en-US", { timeZone: "America/Port_of_Spain" }));
  const todayTT = tzNow().toLocaleDateString("en-CA");

  const filteredCashierExpenses = (() => {
    if (expenseDateFilter === "all") return cashierExpenses;
    if (expenseDateFilter === "day") {
      return cashierExpenses.filter(e => new Date(e.created_at).toLocaleDateString("en-CA", { timeZone: "America/Port_of_Spain" }) === todayTT);
    }
    if (expenseDateFilter === "week") {
      const weekAgo = new Date(tzNow()); weekAgo.setDate(weekAgo.getDate() - 7);
      return cashierExpenses.filter(e => new Date(e.created_at) >= weekAgo);
    }
    if (expenseDateFilter === "month") {
      const monthAgo = new Date(tzNow()); monthAgo.setMonth(monthAgo.getMonth() - 1);
      return cashierExpenses.filter(e => new Date(e.created_at) >= monthAgo);
    }
    if (expenseDateFilter === "session") {
      // Group into bar sessions — each session = session_start to session_end (or now if active)
      return cashierExpenses; // full list — we group by session below
    }
    return cashierExpenses;
  })();

  // Group filtered expenses into bar sessions
  const fmtSessionTs = (iso: string) => {
    const d = new Date(iso);
    return d.toLocaleDateString("en-GB", { day: "numeric", month: "short", timeZone: "America/Port_of_Spain" })
      + " · " + d.toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit", hour12: true, timeZone: "America/Port_of_Spain" });
  };

  // Build session buckets: each bar session is a time window
  type ExpenseSession = { id: string; start: string; end: string | null; expenses: OwnerExpense[] };
  const expenseSessions: ExpenseSession[] = (() => {
    if (expenseDateFilter !== "session" || barSessions.length === 0) return [];
    return barSessions.map(s => {
      const startMs = new Date(s.session_start).getTime();
      const endMs = s.session_end ? new Date(s.session_end).getTime() : Date.now();
      const inSession = filteredCashierExpenses.filter(e => {
        const t = new Date(e.created_at).getTime();
        return t >= startMs && t <= endMs;
      });
      return { id: s.id, start: s.session_start, end: s.session_end, expenses: inSession };
    }).filter(s => s.expenses.length > 0);
  })();

  // For non-session filters: still group by month for display
  const cashierExpensesByMonth: Record<string, OwnerExpense[]> = {};
  filteredCashierExpenses.forEach((e) => {
    const key = monthKey(e.expense_date);
    if (!cashierExpensesByMonth[key]) cashierExpensesByMonth[key] = [];
    cashierExpensesByMonth[key].push(e);
  });
  const cashierExpenseMonths = Object.keys(cashierExpensesByMonth).sort((a, b) => b.localeCompare(a));
  // Merge orders and txs into flat list sorted by date, capped at page size
  const flatRecords: Array<{ kind: "order"; data: Order; ts: number } | { kind: "tx"; data: WalletTx; ts: number }> = [
    ...orders.map((o) => ({ kind: "order" as const, data: o, ts: new Date(o.created_at).getTime() })),
    ...txs.map((tx) => ({ kind: "tx" as const, data: tx, ts: new Date(tx.created_at).getTime() })),
  ].sort((a, b) => b.ts - a.ts).slice(0, ORDERS_PAGE_SIZE);

  return (
    <div className="space-y-5">
      <div className="sticky top-0 z-20 -mx-3 px-3 pt-2 pb-2 bg-background/95 backdrop-blur border-b border-border">
        <h1 className="text-xl font-black leading-tight">{t("wallet", "Wallet")}</h1>
      </div>
      <section className="rounded-3xl p-6 relative overflow-hidden"
        style={{ background: "var(--gradient-hero)", boxShadow: "var(--shadow-glow)" }}>
        <div className="absolute -right-10 -top-10 h-40 w-40 rounded-full bg-white/10 blur-2xl" />
        <div className="relative">
          <div className="flex items-center gap-2 text-primary-foreground/80 text-sm font-medium">
            <WalletIcon className="h-4 w-4" /> Wallet Balance
          </div>
          <div className="text-4xl sm:text-6xl font-black text-primary-foreground mt-2 tracking-tight">
            ${fmt(Number(profile.wallet_balance))}
          </div>
          <div className="mt-3 text-primary-foreground/80 text-sm">{profile.role === "manager" || (profile as any).job_title === "manager" ? "Manager — clears to owner" : "Cashier — clears to owner"}</div>

          {/* Float cards — only shown when owner has set a float */}
          {floatAmount !== null && (
            <div className="grid grid-cols-3 gap-2 mt-4">
              <div className="rounded-xl px-2 py-2 flex flex-col gap-0.5 text-center"
                style={{ background: "#ffffff" }}>
                <div className="text-[9px] sm:text-[11px] font-semibold uppercase tracking-wider" style={{ color: "rgba(60,60,60,0.65)" }}>Float</div>
                <div className="font-black text-xs" style={{ color: "#a16207" }}>${fmt(floatAmount)}</div>
              </div>
              <div className="rounded-xl px-2 py-2 flex flex-col gap-0.5 text-center"
                style={{ background: "#ffffff" }}>
                <div className="text-[9px] sm:text-[11px] font-semibold uppercase tracking-wider" style={{ color: "rgba(60,60,60,0.65)" }}>Used</div>
                <div className="font-black text-xs" style={{ color: floatUsed > 0 ? "#0ea5e9" : "rgba(15,40,80,0.35)" }}>
                  {floatUsed > 0 ? `$${fmt(floatUsed)}` : "—"}
                </div>
              </div>
              <div className="rounded-xl px-2 py-2 flex flex-col gap-0.5 text-center"
                style={{ background: "#ffffff" }}>
                <div className="text-[9px] sm:text-[11px] font-semibold uppercase tracking-wider" style={{ color: "rgba(60,60,60,0.65)" }}>Restante</div>
                <div className="font-black text-xs" style={{
                  color: floatRemaining !== null && floatRemaining > 0 ? "#0ea5e9" : "rgba(15,40,80,0.35)"
                }}>
                  {floatRemaining !== null && floatRemaining > 0 ? `$${fmt(floatRemaining)}` : "—"}
                </div>
              </div>
            </div>
          )}
        </div>
      </section>
      {/* ── Sales / Expenses Tabs ── */}
      <div className="rounded-2xl border border-border overflow-hidden">
        <div className="grid grid-cols-2">
          <button
            onClick={() => setCashierTab("sales")}
            className={`flex items-center justify-center gap-2 py-3 text-sm font-black transition ${
              cashierTab === "sales" ? "bg-primary text-primary-foreground" : "text-muted-foreground hover:text-foreground"
            }`}>
            <Receipt className="h-4 w-4" /> Sales
          </button>
          <button
            onClick={() => setCashierTab("expenses")}
            className={`flex items-center justify-center gap-2 py-3 text-sm font-black transition ${
              cashierTab === "expenses" ? "bg-primary text-primary-foreground" : "text-muted-foreground hover:text-foreground"
            }`}>
            <TrendingDown className="h-4 w-4" /> Expenses
          </button>
        </div>
      </div>

      {cashierTab === "sales" && (
      <section className="space-y-3 pb-24">
        <div className="flex items-center justify-between">
          <h2 className="font-black text-xl">{t("records", "Records")}</h2>
          <span className="text-sm text-muted-foreground">{totalRecords} records</span>
        </div>
        <PaginationBar page={page} totalPages={totalPages} total={totalRecords} onPrev={handlePrev} onNext={handleNext} />
        {loading ? (
          <div className="space-y-2">{Array.from({ length: 6 }).map((_, i) => <div key={i} className="rounded-xl h-20 bg-muted/30 animate-pulse" />)}</div>
        ) : flatRecords.length === 0 ? (
          <div className="text-muted-foreground text-sm py-8 text-center">No records yet.</div>
        ) : (
          <div className="space-y-2">
            {flatRecords.map((rec) => {
              if (rec.kind === "tx") {
                const tx = rec.data;
                const isTransferIn = tx.type === "transfer_in";
                const isTransferOut = tx.type === "transfer_out";
                const isBottlePack = tx.type === "bottle_finished" || tx.type === "pack_finished";
                const isCreditPay  = tx.type === "credit_payment";
                const isCreditCharge = tx.type === "credit_charge";
                const isCashierExpense = tx.type === "cashier_expense";

                if (isCashierExpense) {
                  return (
                    <div key={tx.id} className="rounded-xl p-4 border border-pink-500/30 flex items-center gap-3"
                      style={{ background: "#ffffff" }}>
                      <div className="h-9 w-9 rounded-full flex items-center justify-center shrink-0 border bg-pink-500/20 border-pink-500/30">
                        <TrendingDown className="h-4 w-4 text-pink-400" />
                      </div>
                      <div className="flex-1 min-w-0">
                        <div className="text-xs text-muted-foreground">{new Date(tx.created_at).toLocaleString("en-GB", { hour: "2-digit", minute: "2-digit", hour12: true, day: "numeric", month: "short", year: "numeric" })}</div>
                        <div className="text-sm font-semibold text-pink-300 break-words whitespace-normal">{tx.note ?? "Expense"}</div>
                      </div>
                      <div className="font-black text-lg shrink-0 text-pink-400">-${fmt(Math.abs(Number(tx.amount)))}</div>
                    </div>
                  );
                }

                if (isTransferOut) {
                  return (
                    <div key={tx.id} className="rounded-xl p-4 border border-red-500/30 flex items-center gap-3"
                      style={{ background: "#ffffff" }}>
                      <div className="h-9 w-9 rounded-full flex items-center justify-center shrink-0 border bg-red-500/20 border-red-500/30">
                        <ArrowDownLeft className="h-4 w-4 text-red-700 rotate-180" />
                      </div>
                      <div className="flex-1 min-w-0">
                        <div className="text-xs text-muted-foreground">{new Date(tx.created_at).toLocaleString("en-GB", { hour: "2-digit", minute: "2-digit", hour12: true, day: "numeric", month: "short", year: "numeric" })}</div>
                        <div className="text-sm font-semibold text-red-700 break-words whitespace-normal">{tx.note ?? "Cleared to owner"}</div>
                      </div>
                      <div className="font-black text-lg shrink-0 text-red-700">${fmt(Math.abs(Number(tx.amount)))}</div>
                    </div>
                  );
                }

                if (isTransferIn) {
                  return (
                    <div key={tx.id} className="rounded-xl p-4 border border-green-500/30 flex items-center gap-3"
                      style={{ background: "#ffffff" }}>
                      <div className="h-9 w-9 rounded-full flex items-center justify-center shrink-0 border bg-green-500/20 border-green-500/30">
                        <ArrowDownLeft className="h-4 w-4 text-green-700" />
                      </div>
                      <div className="flex-1 min-w-0">
                        <div className="text-xs text-muted-foreground">{new Date(tx.created_at).toLocaleString("en-GB", { hour: "2-digit", minute: "2-digit", hour12: true, day: "numeric", month: "short", year: "numeric" })}</div>
                        <div className="text-sm font-semibold text-green-700 break-words whitespace-normal">{tx.note ?? "Cleared from cashier"}</div>
                      </div>
                      <div className="font-black text-lg shrink-0 text-green-700">+${fmt(Number(tx.amount))}</div>
                    </div>
                  );
                }
                if (isBottlePack) {
                  const isPack = tx.type === "pack_finished";
                  const bpParts = (tx.note ?? "").split(" | ");
                  const bpTitle = bpParts[0] ?? (isPack ? "Pack sold out" : "Bottle closed");
                  const bpSub1  = bpParts[1] ?? ""; // price
                  const bpSub2  = bpParts[2] ?? ""; // units/shots sold
                  const bpSub3  = bpParts[3] ?? ""; // revenue
                  const bpGainLoss = bpParts[4] ?? ""; // Gain/Loss
                  const bpPrice   = parseFloat((bpSub1.match(/\$([\d.]+)/) ?? [])[1] ?? "0");
                  const bpRev     = parseFloat((bpSub3.match(/\$([\d.]+)/) ?? [])[1] ?? "0");
                  const bpDiff    = bpRev - bpPrice;
                  const bpHasNums = !isNaN(bpPrice) && !isNaN(bpRev) && (bpPrice > 0 || bpRev > 0);
                  return (
                    <div key={tx.id} className={`rounded-xl p-4 border flex items-start gap-3 ${isPack ? "border-green-500/30" : "border-amber-500/30"}`}
                      style={{ background: isPack ? "#e0f2fe" : "#e0f2fe" }}>
                      <div className={`h-9 w-9 rounded-full flex items-center justify-center shrink-0 border text-lg ${isPack ? "bg-green-500/20 border-green-500/30" : "bg-amber-500/20 border-amber-500/30"}`}>
                        {isPack ? "🚬" : "🍾"}
                      </div>
                      <div className="flex-1 min-w-0">
                        <div className="text-xs text-muted-foreground">{new Date(tx.created_at).toLocaleString("en-GB", { hour: "2-digit", minute: "2-digit", hour12: true, day: "numeric", month: "short", year: "numeric" })}</div>
                        <div className={`text-sm font-black mt-0.5 ${isPack ? "text-green-700" : "text-amber-700"}`}>{bpTitle}</div>
                        {bpSub1 && <div className="text-xs text-muted-foreground mt-0.5">{bpSub1}</div>}
                        {bpSub2 && <div className="text-xs text-muted-foreground mt-0.5">{bpSub2}</div>}
                        {bpSub3 && <div className={`text-xs font-semibold mt-0.5 ${isPack ? "text-green-700" : "text-amber-400"}`}>{bpSub3}</div>}
                        {bpHasNums && (
                          <div className="text-xs font-black mt-1" style={{ color: bpDiff >= 0 ? "#15803d" : "#b91c1c" }}>
                            {bpDiff >= 0 ? `Gain: +$${bpDiff.toFixed(2)}` : `Loss: -$${Math.abs(bpDiff).toFixed(2)}`}
                          </div>
                        )}
                      </div>
                    </div>
                  );
                }
                if (isCreditPay) {
                  const cpParts     = (tx.note ?? "").split(" | ");
                  const cpTitle     = cpParts[0] ?? "Credit payment";
                  const cpPaid      = cpParts.find(p => p.startsWith("Paid:")) ?? "";
                  const cpRemain    = cpParts.find(p => p.startsWith("Remaining:") || p.startsWith("Balance remaining:")) ?? "";
                  return (
                    <div key={tx.id} className="rounded-xl p-4 border border-green-500/30 flex items-start gap-3"
                      style={{ background: "#ffffff" }}>
                      <div className="h-9 w-9 rounded-full flex items-center justify-center shrink-0 border bg-green-500/15 border-green-500/30 text-lg">💳</div>
                      <div className="flex-1 min-w-0">
                        <div className="text-xs text-muted-foreground">{new Date(tx.created_at).toLocaleString("en-GB", { hour: "2-digit", minute: "2-digit", hour12: true, day: "numeric", month: "short", year: "numeric" })}</div>
                        <div className="text-sm font-black text-green-700 mt-0.5">{cpTitle}</div>
                        {(cpPaid || cpRemain) && (
                          <div className="text-xs text-muted-foreground mt-0.5">
                            {[cpPaid, cpRemain].filter(Boolean).join(" · ")}
                          </div>
                        )}
                      </div>
                      {Number(tx.amount) > 0 && (
                        <div className="font-black text-lg shrink-0 text-green-700 mt-1">+${fmt(Number(tx.amount))}</div>
                      )}
                    </div>
                  );
                }
                if (isCreditCharge) {
                  const ccParts    = (tx.note ?? "").split(" | ");
                  const ccTitle    = ccParts[0] ?? "Credit charge";
                  const ccAmount   = ccParts.find(p => p.startsWith("$")) ?? "";
                  const ccBal      = ccParts.find(p => p.startsWith("Balance owed:")) ?? "";
                  const ccItems    = ccParts.find(p => p.startsWith("Items:"))?.replace("Items: ", "") ?? "";
                  const ccDiscRaw  = ccParts.find(p => p.startsWith("Disc:")) ?? "";
                  // parse "Disc: -$X.XX (orig $Y.YY)"
                  const ccDiscMatch = ccDiscRaw.match(/Disc:\s*-\$?([\d.]+)(?:\s*\(orig\s*\$?([\d.]+)\))?/);
                  const ccDiscAmt  = ccDiscMatch ? Number(ccDiscMatch[1]) : 0;
                  const ccDiscOrig = ccDiscMatch?.[2] ? Number(ccDiscMatch[2]) : null;
                  return (
                    <div key={tx.id} className="rounded-xl p-4 border border-orange-500/30 flex items-start gap-3"
                      style={{ background: "#ffffff" }}>
                      <div className="h-9 w-9 rounded-full flex items-center justify-center shrink-0 border bg-orange-500/15 border-orange-500/30 text-lg">🪙</div>
                      <div className="flex-1 min-w-0">
                        <div className="text-xs text-muted-foreground">{new Date(tx.created_at).toLocaleString("en-GB", { hour: "2-digit", minute: "2-digit", hour12: true, day: "numeric", month: "short", year: "numeric" })}</div>
                        <div className="text-sm font-black mt-0.5" style={{ color: "var(--primary)" }}>{ccTitle}</div>
                        {ccItems && <div className="text-xs text-muted-foreground mt-0.5 leading-relaxed break-words whitespace-normal">{ccItems}</div>}
                        {ccAmount && <div className="text-sm font-black text-green-700 mt-0.5">{ccAmount}</div>}
                        {ccDiscAmt > 0 && (
                          <div className="mt-0.5 flex items-center gap-1.5 flex-wrap">
                            {ccDiscOrig != null && (
                              <span className="text-[9px] text-muted-foreground line-through">${fmt(ccDiscOrig)}</span>
                            )}
                            <span className="inline-flex items-center px-1.5 py-0.5 rounded-full text-[9px] font-black leading-tight"
                              style={{ background: "rgba(251,191,36,0.2)", color: "#a16207", border: "1px solid rgba(251,191,36,0.4)" }}>
                              -{fmt(ccDiscAmt)} off
                            </span>
                          </div>
                        )}
                        {ccBal && <div className="text-xs font-semibold mt-0.5" style={{ color: "var(--primary)" }}>{ccBal}</div>}
                      </div>
                      {tx.order_id && (
                        <div className="flex flex-col items-end gap-2 shrink-0 ml-1">
                          <button
                            onClick={() => handleEditCreditCharge(tx)}
                            className="h-8 w-8 rounded-full flex items-center justify-center active:scale-95 transition"
                            style={{ background: "rgba(251,146,60,0.15)", border: "1px solid rgba(251,146,60,0.4)" }}
                            title="Edit this sale"
                          >
                            <Pencil className="h-3.5 w-3.5" style={{ color: "var(--primary)" }} />
                          </button>
                        </div>
                      )}
                    </div>
                  );
                }
                return null;
              }
              const o = rec.data as Order;
              return (
                <div key={o.id} className="rounded-xl p-4 border border-green-500/20 flex items-start gap-3"
                  style={{ background: "#ffffff" }}>
                  <div className="h-9 w-9 rounded-full flex items-center justify-center shrink-0 border bg-green-500/15 border-green-500/25 text-base">💵</div>
                  <div className="flex-1 min-w-0">
                    <div className="text-xs text-muted-foreground">{new Date(o.created_at).toLocaleString("en-GB", { hour: "2-digit", minute: "2-digit", hour12: true, day: "numeric", month: "short", year: "numeric" })}</div>
                    <div className="text-sm font-black mt-0.5" style={{ color: "var(--primary)" }}>{cashSaleTitle(o)}</div>
                    <div className="text-xs text-muted-foreground mt-0.5 leading-relaxed break-words whitespace-normal">
                      {(o.items || []).map((i, idx) => (
                        <span key={idx} className="inline-flex items-center gap-1 mr-1.5 flex-wrap">
                          <span>{i.qty}× {i.name}</span>
                          {i.discount && Number(i.discount) > 0 ? (
                            <>
                              {i.original_price != null && (
                                <span className="text-[9px] text-muted-foreground line-through">${fmt(Number(i.original_price))}</span>
                              )}
                              <span className="inline-flex items-center px-1 py-0 rounded-full text-[9px] font-black leading-tight"
                                style={{ background: "rgba(251,191,36,0.2)", color: "#a16207", border: "1px solid rgba(251,191,36,0.4)" }}>
                                -{fmt(Number(i.discount))} off
                              </span>
                            </>
                          ) : null}
                        </span>
                      ))}
                    </div>
                    {o.discount_amount != null && Number(o.discount_amount) > 0 && (
                      <div className="mt-0.5 flex items-center gap-1.5 flex-wrap">
                        {o.original_total != null && (
                          <span className="text-[9px] text-muted-foreground line-through">${fmt(Number(o.original_total))}</span>
                        )}
                        <span className="inline-flex items-center px-1.5 py-0.5 rounded-full text-[9px] font-black leading-tight"
                          style={{ background: "rgba(251,191,36,0.2)", color: "#a16207", border: "1px solid rgba(251,191,36,0.4)" }}>
                          -{fmt(Number(o.discount_amount))} off
                        </span>
                      </div>
                    )}
                    <div className="text-xs text-muted-foreground mt-0.5">
                      Paid ${fmt(Number(o.paid))} · Change ${fmt(Number(o.change_given))}
                    </div>
                  </div>
                  <div className="flex flex-col items-end gap-1 shrink-0">
                    <span className="font-black text-sm text-green-700">+${fmt(Number(o.total))}</span>
                    <div className="flex items-center gap-1">
                      <button
                        onClick={() => setReceiptOrder(o)}
                        className="h-8 w-8 rounded-full flex items-center justify-center active:scale-95 transition"
                        style={{ background: "rgba(59,130,246,0.15)", border: "1px solid rgba(59,130,246,0.4)" }}
                        title="Print receipt"
                      >
                        <Printer className="h-3.5 w-3.5 text-blue-400" />
                      </button>
                      <button
                        onClick={() => setEditingOrder(o)}
                        className="h-8 w-8 rounded-full flex items-center justify-center active:scale-95 transition"
                        style={{ background: "rgba(251,146,60,0.15)", border: "1px solid rgba(251,146,60,0.4)" }}
                        title="Edit this sale"
                      >
                        <Pencil className="h-3.5 w-3.5" style={{ color: "var(--primary)" }} />
                      </button>
                      {o.id === deletableOrderId && (
                        <button
                          onClick={() => deleteLatestCashierOrder(o)}
                          disabled={deletingOrderId === o.id}
                          className="h-8 w-8 rounded-full flex items-center justify-center bg-red-600 active:scale-95 transition disabled:opacity-50"
                          title="Delete this sale"
                        >
                          {deletingOrderId === o.id
                            ? <Loader2 className="h-3.5 w-3.5 text-white animate-spin" />
                            : <Trash2 className="h-3.5 w-3.5 text-white" />}
                        </button>
                      )}
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        )}
        <PaginationBar page={page} totalPages={totalPages} total={totalRecords} onPrev={handlePrev} onNext={handleNext} />
      </section>
      )}

      {cashierTab === "expenses" && (
      <section className="space-y-3 pb-24">
        {/* Add Expense form */}
        <div className="space-y-2">
          <button
            onClick={() => setShowAddExpense(v => !v)}
            className="w-full h-11 rounded-2xl font-black text-sm flex items-center justify-center gap-2 transition active:scale-[0.98] border"
            style={showAddExpense
              ? { background: "var(--gradient-hero)", color: "var(--primary-foreground)", borderColor: "transparent" }
              : { background: "var(--gradient-card)", borderColor: "var(--border)", color: "var(--primary)" }}>
            {showAddExpense ? "✕ Cancel" : "+ Add Expense"}
          </button>

          {showAddExpense && (
            <div className="rounded-2xl border border-border p-4 space-y-3" style={{ background: "var(--gradient-card)" }}>
              <p className="text-xs font-black text-muted-foreground uppercase tracking-widest">Expense Lines</p>
              {expenseLines.map((line, i) => (
                <div key={i} className="space-y-1.5">
                  <input
                    value={line.description}
                    onChange={e => updateExpenseLine(i, "description", e.target.value)}
                    placeholder="Description (e.g. Staff Salary)"
                    className="w-full h-10 rounded-xl border border-border bg-muted px-3 text-sm font-bold outline-none focus:ring-1 focus:ring-primary"
                  />
                  <div className="flex gap-2 items-center">
                    <input
                      value={line.amount}
                      onChange={e => updateExpenseLine(i, "amount", e.target.value)}
                      placeholder="$0.00"
                      type="number"
                      min="0"
                      step="0.01"
                      className="flex-1 h-10 rounded-xl border border-border bg-muted px-3 text-sm font-bold outline-none focus:ring-1 focus:ring-primary"
                    />
                    {expenseLines.length > 1 && (
                      <button onClick={() => removeExpenseLine(i)}
                        className="h-10 w-10 rounded-xl flex items-center justify-center bg-destructive/15 text-destructive active:scale-90 transition shrink-0">
                        <X className="h-4 w-4" />
                      </button>
                    )}
                  </div>
                </div>
              ))}
              <button onClick={addExpenseLine}
                className="w-full h-9 rounded-xl border border-dashed border-border text-xs font-black text-muted-foreground hover:text-foreground transition active:scale-[0.98]">
                + Add Line
              </button>
              <div className="pt-1 space-y-2">
                <div className="flex items-center justify-between">
                  <span className="text-xs text-muted-foreground font-semibold">
                    Total: <span className="font-black text-foreground">
                      ${expenseLines.reduce((s, l) => s + (parseFloat(l.amount) || 0), 0).toFixed(2)}
                    </span>
                  </span>
                </div>
                {!confirmingExpense ? (
                  <button
                    onClick={() => {
                      const valid = expenseLines.filter(l => l.description.trim() && parseFloat(l.amount) > 0);
                      if (!valid.length) { toast.error("Add at least one item with a description and amount"); return; }
                      setConfirmingExpense(true);
                    }}
                    className="w-full h-10 rounded-xl font-black text-sm text-primary-foreground flex items-center justify-center gap-2 transition active:scale-95"
                    style={{ background: "var(--gradient-hero)" }}>
                    Save Expense
                  </button>
                ) : (
                  <div className="space-y-2">
                    <p className="text-xs font-black text-center text-muted-foreground">Confirm save this expense?</p>
                    <div className="grid grid-cols-2 gap-2">
                      <button
                        onClick={() => setConfirmingExpense(false)}
                        className="h-10 rounded-xl font-black text-sm border border-border transition active:scale-95"
                        style={{ background: "var(--gradient-card)" }}>
                        ← Go Back
                      </button>
                      <button
                        onClick={handleSaveCashierExpense}
                        disabled={savingExpense}
                        className="h-10 rounded-xl font-black text-sm text-primary-foreground disabled:opacity-50 flex items-center justify-center gap-2 transition active:scale-95"
                        style={{ background: "var(--gradient-hero)" }}>
                        {savingExpense ? <Loader2 className="h-4 w-4 animate-spin" /> : null}
                        Confirm Save
                      </button>
                    </div>
                  </div>
                )}
              </div>
            </div>
          )}
        </div>

        {/* Date filter tabs — hidden, always show session view */}

        {/* Expense history */}
        {loadingExpenses ? (
          <div className="space-y-2">{Array.from({ length: 3 }).map((_, i) => <div key={i} className="rounded-xl h-16 bg-muted/30 animate-pulse" />)}</div>
        ) : expenseDateFilter === "session" ? (
          expenseSessions.length === 0 ? (
            <div className="text-muted-foreground text-sm py-8 text-center">No expenses yet.</div>
          ) : (
            <div className="space-y-2">
              <h3 className="font-black text-sm text-muted-foreground px-1">Expense History</h3>
              {expenseSessions.map((sess) => {
                const sTotal = sess.expenses.reduce((s, e) => s + Number(e.amount), 0);
                const isOpen = openExpenseSession === sess.id;
                const isActive = !sess.end;
                return (
                  <div key={sess.id} className="rounded-2xl border border-border overflow-hidden">
                    <button
                      className="w-full flex items-center justify-between px-4 py-3 hover:bg-muted/30 transition"
                      onClick={() => setOpenExpenseSession(isOpen ? null : sess.id)}>
                      <div className="flex flex-col items-start gap-0.5">
                        <div className="flex items-center gap-2">
                          <span className="text-xs">{isActive ? "🟢" : "🔴"}</span>
                          <span className="font-black text-sm">{fmtSessionTs(sess.start)}</span>
                        </div>
                        {sess.end && (
                          <span className="text-[10px] text-muted-foreground pl-5">→ {fmtSessionTs(sess.end)}</span>
                        )}
                        <span className="text-[10px] text-muted-foreground pl-5">{sess.expenses.length} {sess.expenses.length === 1 ? "entry" : "entries"}</span>
                      </div>
                      <div className="flex items-center gap-3 shrink-0">
                        <span className="text-sm font-black text-pink-400">-${fmt(sTotal)}</span>
                        <ChevronDown className={`h-4 w-4 text-muted-foreground transition-transform ${isOpen ? "rotate-180" : ""}`} />
                      </div>
                    </button>
                    {isOpen && (
                      <div className="border-t border-border divide-y divide-border/50">
                        {sess.expenses.map((e) => <ExpenseRow key={e.id} expense={e} />)}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )
        ) : cashierExpenseMonths.length === 0 ? (
          <div className="text-muted-foreground text-sm py-8 text-center">No expenses for this period.</div>
        ) : (
          <div className="space-y-2">
            <h3 className="font-black text-sm text-muted-foreground px-1">Expense History</h3>
            {cashierExpenseMonths.map((mk) => {
              const mExpenses = cashierExpensesByMonth[mk];
              const mTotal = mExpenses.reduce((s, e) => s + Number(e.amount), 0);
              const isOpen = openExpenseMonth === mk;
              return (
                <div key={mk} className="rounded-2xl border border-border overflow-hidden">
                  <button
                    className="w-full flex items-center justify-between px-4 py-3 hover:bg-muted/30 transition"
                    onClick={() => setOpenExpenseMonth(isOpen ? null : mk)}>
                    <div className="flex items-center gap-3">
                      <span className="font-black text-sm">{monthLabel(mk)}</span>
                      <span className="text-xs text-muted-foreground">{mExpenses.length} {mExpenses.length === 1 ? "entry" : "entries"}</span>
                    </div>
                    <div className="flex items-center gap-3">
                      <span className="text-sm font-black text-pink-400">-${fmt(mTotal)}</span>
                      <ChevronDown className={`h-4 w-4 text-muted-foreground transition-transform ${isOpen ? "rotate-180" : ""}`} />
                    </div>
                  </button>
                  {isOpen && (
                    <div className="border-t border-border divide-y divide-border/50">
                      {mExpenses.map((e) => <ExpenseRow key={e.id} expense={e} />)}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </section>
      )}
      {editingOrder && (
        <EditSaleModal
          order={editingOrder}
          onClose={() => setEditingOrder(null)}
          onConfirm={() => { const o = editingOrder; setEditingOrder(null); handleEditOrder(o); }}
        />
      )}
      {receiptOrder && (
        <OrderReceiptModal
          order={receiptOrder}
          ownerName={profile.username ?? "Store"}
          onClose={() => setReceiptOrder(null)}
        />
      )}
    </div>
  );
}
type OwnerFlatRecord =
  | { kind: "order"; data: Order; ts: number }
  | { kind: "tx"; data: WalletTx; ts: number };

function OwnerStatement({ profile, onClose, chainBarIds }: { profile: { id: string; username?: string }; onClose: () => void; chainBarIds?: string[] }) {
  const { t } = useTranslation();
  const nav = useNavigate();
  const [orders, setOrders] = useState<Order[]>([]);
  const [txs, setTxs] = useState<WalletTx[]>([]);
  const [loading, setLoading] = useState(true);
  const [selectedMonth, setSelectedMonth] = useState<string | null>(null);
  const [downloadingMonth, setDownloadingMonth] = useState<string | null>(null);
  const [downloadedMonth, setDownloadedMonth] = useState<string | null>(null);

  useEffect(() => {
    setLoading(true);
    // Same sales as the wallet Total Sales card. A staff sale counts only after that person is cleared.
    // A clear is not added again as a second sale.
    const allOwnerIds = [...new Set([profile.id, ...(chainBarIds ?? [])])];
    Promise.all([
      Promise.all(allOwnerIds.map(async (ownerId) => {
        const [rows, book] = await Promise.all([
          fetchAllPaged<Order>((from, to) =>
            supabase.from("orders").select("*").eq("owner_id", ownerId)
              .order("created_at", { ascending: false }).range(from, to),
          ),
          fetchOwnerBookContext(ownerId),
        ]);
        return ordersSettledOnOwner(rows, book.staffIds, book.staffNames, book.staffRoles, book.clears);
      })),
      fetchAllPaged<WalletTx>((from, to) =>
        supabase.from("wallet_transactions").select("*").eq("profile_id", profile.id)
          .in("type", ["bottle_finished", "pack_finished", "credit_payment", "credit_charge"])
          .order("created_at", { ascending: false }).range(from, to),
      ),
    ]).then(([orderGroups, txRows]) => {
      setOrders(orderGroups.flat());
      setTxs(txRows);
    }).finally(() => setLoading(false));
  }, [profile.id, chainBarIds?.join(",")]);

  const orderIds = new Set(orders.map((o) => o.id));

  const allRecords: OwnerFlatRecord[] = [
    ...orders.map((o): OwnerFlatRecord => ({ kind: "order", data: o, ts: new Date(o.created_at).getTime() })),
    // Exclude cashier_sale txs that are already represented by a fetched order row (avoid duplicates)
    ...txs
      .filter((tx) => !(tx.type === "cashier_sale" && tx.order_id && orderIds.has(tx.order_id)))
      .map((tx): OwnerFlatRecord => ({ kind: "tx", data: tx, ts: new Date(tx.created_at).getTime() })),
  ].sort((a, b) => b.ts - a.ts);

  const months = Array.from(new Set(allRecords.map((r) =>
    new Date(r.data.created_at).toLocaleDateString("en-GB", { year: "numeric", month: "long", timeZone: "America/Port_of_Spain" })
  )));

  const getRecordsForMonth = (month: string) =>
    allRecords.filter((r) =>
      new Date(r.data.created_at).toLocaleDateString("en-GB", { year: "numeric", month: "long", timeZone: "America/Port_of_Spain" }) === month
    );

  const handleDownload = async (month: string) => {
    if (downloadingMonth) return;
    setDownloadingMonth(month);
    try {
      const monthRecords = getRecordsForMonth(month);
      const { jsPDF } = await import("jspdf");
      const doc = new jsPDF({ unit: "mm", format: "a4" });
      const businessName = profile.username ?? "Owner";
      const generated = new Date().toLocaleString("en-GB", { hour: "2-digit", minute: "2-digit", hour12: true, day: "numeric", month: "short", year: "numeric" });
      const ordersR = monthRecords.filter((r) => r.kind === "order");
      const totalSales = barSalesTotal(ordersR.map((r) => r.data as Order));
      const openingBalance = 0;
      const closingBalance = totalSales;
      let y = await drawHeader(doc, businessName, "Wallet Statement", month, generated);
      const boxX = LM; const boxW = RM - LM; const boxH = 28;
      doc.setFillColor(245, 240, 230);
      doc.roundedRect(boxX, y, boxW, boxH, 2, 2, "F");
      doc.setDrawColor(232, 146, 42); doc.setLineWidth(0.4);
      doc.roundedRect(boxX, y, boxW, boxH, 2, 2, "S");
      doc.setFont("helvetica", "bold"); doc.setFontSize(7.5); doc.setTextColor(100, 70, 10);
      doc.text("PERIOD SUMMARY", boxX + 3, y + 5);
      const cols = [
        { label: "Opening Balance", value: "$" + fmt(openingBalance) },
        { label: "Closing Balance", value: "$" + fmt(closingBalance) },
      ];
      const colW = boxW / cols.length;
      cols.forEach((col, i) => {
        const cx = boxX + i * colW + colW / 2;
        doc.setFont("helvetica", "normal"); doc.setFontSize(6.5); doc.setTextColor(100, 100, 100);
        doc.text(col.label, cx, y + 13, { align: "center" });
        doc.setFont("helvetica", "bold"); doc.setFontSize(9);
        if (col.label === "Closing Balance") {
          doc.setTextColor(closingBalance >= 0 ? 40 : 180, closingBalance >= 0 ? 140 : 40, 40);
        } else { doc.setTextColor(30, 30, 30); }
        doc.text(col.value, cx, y + 21, { align: "center" });
      });
      doc.setTextColor(0, 0, 0); y += boxH + 5;
      doc.setFont("helvetica", "bold"); doc.setFontSize(7.5); doc.setTextColor(130, 130, 130);
      doc.text("DATE / ITEMS", LM, y); doc.text("AMOUNT", RM, y, { align: "right" }); y += 3;
      doc.setDrawColor(200, 200, 200); doc.setLineWidth(0.2); doc.line(LM, y, RM, y); y += 4;
      doc.setFontSize(9); doc.setFont("helvetica", "normal"); doc.setTextColor(0, 0, 0);
      monthRecords.forEach((rec) => {
        if (y > CONTENT_BOTTOM) { doc.addPage(); y = 20; }
        if (rec.kind === "order") {
          const o = rec.data as Order;
          doc.setFont("helvetica", "bold");
          doc.text(new Date(o.created_at).toLocaleString("en-GB", { hour: "2-digit", minute: "2-digit", hour12: true, day: "numeric", month: "short", year: "numeric" }), LM, y);
          doc.text("$" + Number(o.total).toFixed(2), RM, y, { align: "right" }); y += 5;
          doc.setFont("helvetica", "normal");
          const items = (o.items || []).slice().sort((a, b) => a.name.localeCompare(b.name)).map((i) => {
            const discountNote = i.discount && Number(i.discount) > 0
              ? ` [was $${Number(i.original_price ?? i.price).toFixed(2)}, -$${Number(i.discount).toFixed(2)} off]`
              : "";
            return i.qty + "x " + i.name + discountNote;
          }).join(", ");
          const wrapped = doc.splitTextToSize("  " + items, 155);
          doc.text(wrapped, LM, y); y += wrapped.length * 4.5 + 1;
          doc.setTextColor(100, 100, 100);
          doc.text("  Paid $" + Number(o.paid).toFixed(2) + "   Change $" + Number(o.change_given).toFixed(2), LM, y);
          if (o.discount_amount && Number(o.discount_amount) > 0) {
            y += 4;
            doc.setTextColor(180, 130, 10);
            doc.text(
              "  Order discount: -$" + Number(o.discount_amount).toFixed(2) +
              (o.original_total ? "  (was $" + Number(o.original_total).toFixed(2) + ")" : ""),
              LM, y
            );
          }
          doc.setTextColor(0, 0, 0); y += 4;
          doc.setDrawColor(220, 220, 220); doc.setLineWidth(0.1); doc.line(LM, y, RM, y); y += 4;
        } else {
          const tx = rec.data as WalletTx;
          const isCashierSale = tx.type === "cashier_sale";
          const isTransferIn  = tx.type === "transfer_in";
          const isBottlePack  = tx.type === "bottle_finished" || tx.type === "pack_finished";

          doc.setFont("helvetica", "bold");
          if (isCashierSale) {
            // Blue read-only — show inline, no amount column
            doc.setTextColor(60, 100, 200);
            const parts = (tx.note ?? "").split(" | ");
            const cashierLabel = parts[0] ?? "Cashier sale";
            const totalStr     = parts[1] ?? "";
            const itemsStr     = parts.slice(2).join(", ");
            doc.text(new Date(tx.created_at).toLocaleString("en-GB", { hour: "2-digit", minute: "2-digit", hour12: true, day: "numeric", month: "short", year: "numeric" }), LM, y);
            doc.text(cashierLabel + (totalStr ? " — " + totalStr : ""), LM + 45, y);
            doc.setTextColor(0, 0, 0); doc.setFont("helvetica", "normal");
            if (itemsStr) {
              y += 4;
              doc.setFontSize(8); doc.setTextColor(100, 100, 100);
              const wrapped = doc.splitTextToSize("  " + itemsStr, 155);
              doc.text(wrapped, LM, y); y += wrapped.length * 3.5;
              doc.setFontSize(9); doc.setTextColor(0, 0, 0);
            }
          } else if (isTransferIn) {
            doc.setTextColor(40, 140, 40);
            const label = tx.note ?? "Cleared from cashier";
            doc.text(new Date(tx.created_at).toLocaleString("en-GB", { hour: "2-digit", minute: "2-digit", hour12: true, day: "numeric", month: "short", year: "numeric" }), LM, y);
            doc.text(label, LM + 45, y);
            doc.text("+$" + Number(tx.amount).toFixed(2), RM, y, { align: "right" });
            doc.setTextColor(0, 0, 0); doc.setFont("helvetica", "normal");
          } else if (isBottlePack) {
            doc.setTextColor(180, 120, 30);
            const label = tx.note ?? "Pack/Bottle closed";
            doc.text(new Date(tx.created_at).toLocaleString("en-GB", { hour: "2-digit", minute: "2-digit", hour12: true, day: "numeric", month: "short", year: "numeric" }), LM, y);
            const wrapped = doc.splitTextToSize(label, 140);
            doc.text(wrapped, LM + 45, y);
            doc.setTextColor(0, 0, 0); doc.setFont("helvetica", "normal");
            y += (wrapped.length - 1) * 4.5;
          } else {
            doc.setTextColor(100, 100, 100);
            const label = tx.note ?? tx.type;
            doc.text(new Date(tx.created_at).toLocaleString("en-GB", { hour: "2-digit", minute: "2-digit", hour12: true, day: "numeric", month: "short", year: "numeric" }), LM, y);
            doc.text(label, LM + 45, y);
            if (Number(tx.amount) !== 0) doc.text("$" + Math.abs(Number(tx.amount)).toFixed(2), RM, y, { align: "right" });
            doc.setTextColor(0, 0, 0); doc.setFont("helvetica", "normal");
          }
          y += 4;
          doc.setDrawColor(220, 220, 220); doc.setLineWidth(0.1); doc.line(LM, y, RM, y); y += 4;
        }
      });
      addFootersToAllPages(doc);
      const filename = "wallet-statement-" + businessName + "-" + month.replace(/\s/g, "-") + ".pdf";
      await downloadPdf(filename, doc.output("datauristring"));
      toast.success("PDF saved to Downloads folder");
      setDownloadedMonth(month);
      setTimeout(() => setDownloadedMonth(null), 5000);
    } catch (err: any) {
      console.error("PDF download error:", err);
      toast.error("Download failed: " + (err?.message ?? "unknown error"));
    } finally {
      setDownloadingMonth(null);
    }
  };

  const handleStatementEditOrder = (o: Order) => {
    const editPayload = {
      orderId: o.id,
      items: o.items,
      originalTotal: o.total,
      paid: o.paid,
      changeGiven: o.change_given,
      discountAmount: o.discount_amount ?? 0,
      orderNumber: o.order_number ?? undefined,
      type: "cash" as const,
    };
    localStorage.setItem(`pospro-edit-order-${profile.id}`, JSON.stringify(editPayload));
    onClose();
    nav("/register");
  };

  return (
    <div className="fixed inset-0 z-50 flex items-start justify-center p-4 bg-black/70 backdrop-blur-sm overflow-y-auto">
      <div className="relative w-full max-w-lg rounded-3xl border border-border shadow-2xl mt-4 mb-8"
        style={{ background: "var(--gradient-card)" }}>
        <div className="flex items-center justify-between px-5 pt-5 pb-3 border-b border-border">
          <div>
            <h2 className="text-xl font-black">{t("statement", "Owner Statement")}</h2>
            <p className="text-sm text-muted-foreground">Your wallet records</p>
          </div>
          <button onClick={onClose}
            className="h-9 w-9 rounded-full flex items-center justify-center bg-muted hover:bg-muted/80 transition">
            <X className="h-4 w-4" />
          </button>
        </div>
        <div className="p-5 space-y-4">
          {loading ? (
            <div className="space-y-2">{Array.from({ length: 4 }).map((_, i) => <div key={i} className="rounded-xl h-16 bg-muted/30 animate-pulse" />)}</div>
          ) : months.length === 0 ? (
            <div className="text-muted-foreground text-sm py-8 text-center">No records yet.</div>
          ) : (
            <div className="space-y-4">
              {months.map((month) => {
                const monthRecords = getRecordsForMonth(month);
                const monthTotal = barSalesTotal(
                  monthRecords.filter((r) => r.kind === "order").map((r) => r.data as Order),
                );
                const isOpen = selectedMonth === month;
                return (
                  <div key={month} className="rounded-2xl border border-border overflow-hidden">
                    <button className="w-full flex items-center justify-between px-4 py-3 hover:bg-muted/30 transition"
                      onClick={() => setSelectedMonth(isOpen ? null : month)}>
                      <span className="font-black text-sm sm:text-base lg:text-lg">{month}</span>
                      <div className="flex items-center gap-3">
                        <span className="font-black text-primary">${fmt(monthTotal)}</span>
                        <Button size="sm" variant="outline" className="h-7 text-xs gap-1" type="button"
                          disabled={downloadingMonth === month}
                          onClick={(e) => { e.stopPropagation(); handleDownload(month); }}
                          style={downloadedMonth === month ? { background: "#16a34a", color: "#fff", borderColor: "#16a34a" } : {}}>
                          {downloadingMonth === month
                            ? <Loader2 className="h-3 w-3 animate-spin" />
                            : downloadedMonth === month
                            ? <svg className="h-3 w-3 sm:h-4 sm:w-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round"><polyline points="20 6 9 17 4 12" /></svg>
                            : <Download className="h-3 w-3 sm:h-4 sm:w-4" />}
                          {downloadingMonth === month ? "…" : downloadedMonth === month ? "Done" : "PDF"}
                        </Button>
                        <ChevronRight className={`h-4 w-4 text-muted-foreground transition-transform ${isOpen ? "rotate-90" : ""}`} />
                      </div>
                    </button>
                    {isOpen && (
                      <div className="border-t border-border divide-y divide-border/50">
                        {monthRecords.map((rec) => {
                          if (rec.kind === "tx") {
                            const tx = rec.data;
                            const isCashierSale = tx.type === "cashier_sale";
                            const isTransferIn  = tx.type === "transfer_in";
                            const isBottlePack  = tx.type === "bottle_finished" || tx.type === "pack_finished";
                            const isCreditTx    = tx.type === "credit_payment" || tx.type === "credit_charge";

                            if (isCashierSale) {
                              const parts = (tx.note ?? "").split(" | ");
                              const cashierLabel = parts[0] ?? "Cashier sale";
                              const totalStr     = parts[1] ?? "";
                              const rawItems = parts.slice(2).join(", ");
                              const itemsStr = rawItems.replace(/├ù/g, "x").replace(/\u00d7/g, "x").replace(/Shot \(extras\)/g, "Drink (extras)").replace(/\bShot\b/g, "Drink");
                              return (
                                <div key={tx.id} className="px-4 py-3 bg-blue-500/5 flex items-start gap-3">
                                  <div className="h-3.5 w-3.5 mt-0.5 shrink-0 text-blue-400">🧾</div>
                                  <div className="flex-1 min-w-0">
                                    <div className="text-xs text-blue-400 font-bold">{(() => {
                                      const linked = tx.order_id
                                        ? monthRecords.find((r) => r.kind === "order" && r.data.id === tx.order_id)
                                        : undefined;
                                      const num = linked && linked.kind === "order" ? linked.data.order_number : null;
                                      const title = num != null ? `ORDER #${num} · ${cashierLabel}` : cashierLabel;
                                      return title + (totalStr ? " — " + totalStr : "");
                                    })()}</div>
                                    {itemsStr && <div className="text-xs text-muted-foreground mt-0.5 break-words whitespace-normal">{itemsStr}</div>}
                                    <div className="text-xs text-muted-foreground mt-0.5">{new Date(tx.created_at).toLocaleString("en-GB", { hour: "2-digit", minute: "2-digit", hour12: true, day: "numeric", month: "short", year: "numeric" })}</div>
                                  </div>
                                </div>
                              );
                            }
                            if (isTransferIn) {
                              return (
                                <div key={tx.id} className="px-4 py-3 flex items-center gap-3 bg-green-500/5">
                                  <ArrowDownLeft className="h-3.5 w-3.5 text-green-700 shrink-0" />
                                  <div className="flex-1 min-w-0">
                                    <div className="text-xs text-green-700 font-bold break-words whitespace-normal">{tx.note ?? "Cleared from cashier"}</div>
                                    <div className="text-xs text-muted-foreground mt-0.5">{new Date(tx.created_at).toLocaleString("en-GB", { hour: "2-digit", minute: "2-digit", hour12: true, day: "numeric", month: "short", year: "numeric" })}</div>
                                  </div>
                                  <span className="font-black text-sm text-green-700">
                                    +${Number(tx.amount).toFixed(2)}
                                  </span>
                                </div>
                              );
                            }
                            if (isBottlePack) {
                              const isPack = tx.type === "pack_finished";
                              return (
                                <div key={tx.id} className={`px-4 py-3 flex items-start gap-3 ${isPack ? "bg-green-500/5" : "bg-amber-500/5"}`}>
                                  <span className="text-base shrink-0">{isPack ? "🚬" : "🍾"}</span>
                                  <div className="flex-1 min-w-0">
                                    <div className={`text-xs font-bold break-words whitespace-normal ${isPack ? "text-green-700" : "text-amber-400"}`}>{tx.note}</div>
                                    <div className="text-xs text-muted-foreground mt-0.5">{new Date(tx.created_at).toLocaleString("en-GB", { hour: "2-digit", minute: "2-digit", hour12: true, day: "numeric", month: "short", year: "numeric" })}</div>
                                  </div>
                                </div>
                              );
                            }
                            if (isCreditTx) {
                              const isPayment   = tx.type === "credit_payment";
                              const isReadOnly  = isPayment && Number(tx.amount) === 0;
                              const noteParts   = (tx.note ?? "").split(" | ");
                              const titlePart   = noteParts[0] ?? (isPayment ? "Credit payment" : "Credit charge");
                              const paidPart    = noteParts.find(p => p.startsWith("Paid:")) ?? "";
                              const remainPart  = noteParts.find(p => p.startsWith("Remaining:") || p.startsWith("Balance remaining:")) ?? "";
                              const cashierPart = noteParts.find(p => p.startsWith("Cashier:")) ?? "";
                              const amountPart  = !isPayment ? (noteParts.find(p => p.startsWith("$")) ?? "") : "";
                              const itemsPart   = noteParts.find(p => p.startsWith("Items:"))?.replace("Items: ", "") ?? "";
                              const discRaw     = noteParts.find(p => p.startsWith("Disc:")) ?? "";
                              const discMatch   = discRaw.match(/Disc:\s*-\$?([\d.]+)(?:\s*\(orig\s*\$?([\d.]+)\))?/);
                              const discAmt     = discMatch ? Number(discMatch[1]) : 0;
                              const discOrig    = discMatch?.[2] ? Number(discMatch[2]) : null;
                              return (
                                <div key={tx.id} className="px-4 py-3 flex items-start gap-3 bg-white">
                                  <span className="text-base shrink-0">{isPayment ? "💳" : "🪙"}</span>
                                  <div className="flex-1 min-w-0">
                                    <div className={`text-xs font-bold leading-snug ${isPayment ? "text-green-700" : "text-primary"}`}>
                                      {titlePart}
                                    </div>
                                    {(paidPart || remainPart) && (
                                      <div className="text-xs text-muted-foreground mt-0.5">
                                        {[paidPart, remainPart].filter(Boolean).join(" · ")}
                                      </div>
                                    )}
                                    {itemsPart && (
                                      <div className="text-xs text-muted-foreground mt-0.5 leading-relaxed break-words whitespace-normal">{itemsPart}</div>
                                    )}
                                    {discAmt > 0 && (
                                      <div className="mt-0.5 flex items-center gap-1.5 flex-wrap">
                                        {discOrig != null && (
                                          <span className="text-[9px] text-muted-foreground line-through">${fmt(discOrig)}</span>
                                        )}
                                        <span className="inline-flex items-center px-1.5 py-0.5 rounded-full text-[9px] font-black leading-tight"
                                          style={{ background: "rgba(251,191,36,0.2)", color: "#a16207", border: "1px solid rgba(251,191,36,0.4)" }}>
                                          -{fmt(discAmt)} off
                                        </span>
                                      </div>
                                    )}
                                    {cashierPart && (
                                      <div className="text-xs text-muted-foreground mt-0.5">{cashierPart}</div>
                                    )}
                                    <div className="text-xs text-muted-foreground mt-0.5">{new Date(tx.created_at).toLocaleString("en-GB", { hour: "2-digit", minute: "2-digit", hour12: true, day: "numeric", month: "short", year: "numeric" })}</div>
                                  </div>
                                  {isPayment && (
                                    !isReadOnly ? (
                                      <span className="font-black text-lg shrink-0 text-green-700">
                                        +${Number(tx.amount).toFixed(2)}
                                      </span>
                                    ) : cashierPart ? (
                                      <span className="text-xs shrink-0 px-1.5 py-0.5 rounded-full font-semibold"
                                        style={{ background: "rgba(34,197,94,0.12)", color: "#15803d" }}>
                                        with cashier
                                      </span>
                                    ) : null
                                  )}
                                  {!isPayment && tx.order_id && (
                                    <button
                                      onClick={() => {
                                        const parts2 = (tx.note ?? "").split(" | ");
                                        const ip = parts2.find(p => p.startsWith("Items:"))?.replace("Items: ", "") ?? "";
                                        const items2 = ip.split(", ").map((s) => { const m = s.match(/^(\d+)[×x]\s*(.+)$/); if (!m) return null; return { name: m[2].trim(), qty: Number(m[1]), price: 0 }; }).filter(Boolean) as { name: string; qty: number; price: number }[];
                                        const amtStr2 = parts2.find(p => p.startsWith("$")) ?? "";
                                        const totalAmt2 = parseFloat(amtStr2.replace("$", "")) || Number(tx.amount) || 0;
                                        const ep = { orderId: tx.order_id!, items: items2, originalTotal: totalAmt2, paid: 0, changeGiven: 0, discountAmount: 0, type: "credit" as const, creditTxId: tx.id };
                                        localStorage.setItem(`pospro-edit-order-${profile.id}`, JSON.stringify(ep));
                                        onClose(); nav("/register");
                                      }}
                                      className="h-7 w-7 rounded-full flex items-center justify-center active:scale-95 transition shrink-0"
                                      style={{ background: "rgba(251,146,60,0.15)", border: "1px solid rgba(251,146,60,0.4)" }}
                                      title="Edit this sale"
                                    >
                                      <Pencil className="h-3 w-3" style={{ color: "var(--primary)" }} />
                                    </button>
                                  )}
                                </div>
                              );
                            }
                            return null;
                          }
                          const o = rec.data as Order;
                          return (
                            <div key={o.id} className="px-4 py-3">
                              <div className="flex items-center justify-between">
                                <div className="flex items-center gap-2 min-w-0">
                                  <Receipt className="h-3.5 w-3.5 text-primary shrink-0" />
                                  <span className="text-xs text-muted-foreground">{new Date(o.created_at).toLocaleString("en-GB", { hour: "2-digit", minute: "2-digit", hour12: true, day: "numeric", month: "short", year: "numeric" })}</span>
                                </div>
                                <span className="font-black text-primary text-sm ml-2">${fmt(Number(o.total))}</span>
                              </div>
                              <div className="mt-1 text-xs text-muted-foreground break-words whitespace-normal">
                                {(o.items || []).slice().sort((a, b) => a.name.localeCompare(b.name)).map((i, idx) => (
                                  <span key={idx} className="inline-flex items-center gap-1 mr-1.5 flex-wrap">
                                    <span>{i.qty}× {i.name}</span>
                                    {i.discount && Number(i.discount) > 0 ? (
                                      <>
                                        {i.original_price != null && (
                                          <span className="text-[9px] text-muted-foreground line-through">${fmt(Number(i.original_price))}</span>
                                        )}
                                        <span className="inline-flex items-center px-1 py-0 rounded-full text-[9px] font-black leading-tight"
                                          style={{ background: "rgba(251,191,36,0.2)", color: "#a16207", border: "1px solid rgba(251,191,36,0.4)" }}>
                                          -{fmt(Number(i.discount))} off
                                        </span>
                                      </>
                                    ) : null}
                                  </span>
                                ))}
                              </div>
                              {o.discount_amount != null && Number(o.discount_amount) > 0 && (
                                <div className="mt-0.5 flex items-center gap-1.5 flex-wrap">
                                  {o.original_total != null && (
                                    <span className="text-[9px] text-muted-foreground line-through">${fmt(Number(o.original_total))}</span>
                                  )}
                                  <span className="inline-flex items-center px-1.5 py-0.5 rounded-full text-[9px] font-black leading-tight"
                                    style={{ background: "rgba(251,191,36,0.2)", color: "#a16207", border: "1px solid rgba(251,191,36,0.4)" }}>
                                    -{fmt(Number(o.discount_amount))} off
                                  </span>
                                </div>
                              )}
                              <div className="mt-0.5 text-xs text-muted-foreground">
                                Paid ${fmt(Number(o.paid))} · Change ${fmt(Number(o.change_given))}
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

// ─── In-App Number Pad ────────────────────────────────────────────────────────
function NumPad({
  value,
  onChange,
  onDone,
  onCancel,
  label,
  confirmLabel,
  sessionType,
  onSessionChange,
}: {
  value: string;
  onChange: (v: string) => void;
  onDone: () => void;
  onCancel: () => void;
  label?: string;
  confirmLabel?: string;
  sessionType?: "same" | "new";
  onSessionChange?: (mode: "same" | "new") => void;
}) {
  const press = (key: string) => {
    if (key === "⌫") {
      onChange(value.slice(0, -1));
    } else if (key === ".") {
      if (!value.includes(".")) onChange(value + ".");
    } else {
      // Prevent more than 2 decimal places
      const parts = value.split(".");
      if (parts[1] !== undefined && parts[1].length >= 2) return;
      onChange(value + key);
    }
  };

  useNumpadKeyboard({
    enabled: true,
    onKey: press,
    onEnter: onDone,
  });

  const display = value === "" ? "0" : value;

  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/60 backdrop-blur-sm"
      onClick={onCancel}>
      <div
        className="w-full max-w-sm rounded-t-3xl pb-8 pt-4 px-4 space-y-3"
        style={{ background: "oklch(0.13 0.03 60)", border: "1px solid oklch(0.3 0.08 60)" }}
        onClick={e => e.stopPropagation()}
      >
        {/* Label */}
        {label && (
          <p className="text-center text-xs font-semibold" style={{ color: "oklch(0.65 0.15 65)" }}>{label}</p>
        )}

        {/* Session selector — only shown when onSessionChange is provided */}
        {onSessionChange && sessionType && (
          <div className="grid grid-cols-2 gap-2">
            <button
              type="button"
              onClick={() => onSessionChange("same")}
              className="h-12 rounded-2xl font-black text-sm transition active:scale-95"
              style={sessionType === "same"
                ? { background: "oklch(0.60 0.18 65)", color: "#000" }
                : { background: "oklch(0.20 0.05 60)", color: "oklch(0.65 0.15 65)", border: "1.5px solid oklch(0.35 0.10 60)" }}>
              Same Session
            </button>
            <button
              type="button"
              onClick={() => onSessionChange("new")}
              className="h-12 rounded-2xl font-black text-sm transition active:scale-95"
              style={sessionType === "new"
                ? { background: "oklch(0.60 0.18 65)", color: "#000" }
                : { background: "oklch(0.20 0.05 60)", color: "oklch(0.65 0.15 65)", border: "1.5px solid oklch(0.35 0.10 60)" }}>
              New Session
            </button>
          </div>
        )}

        {/* Session hint */}
        {onSessionChange && sessionType && (
          <p className="text-center text-[11px]" style={{ color: "oklch(0.55 0.10 65)" }}>
            {sessionType === "same"
              ? "Adds to current float — used amount unchanged"
              : "Starts fresh — used amount resets to $0"}
          </p>
        )}

        {/* Display */}
        <div className="rounded-2xl px-5 py-4 text-right"
          style={{ background: "oklch(0.18 0.04 60)", border: "1px solid oklch(0.28 0.08 60)" }}>
          <span className="font-black text-4xl" style={{ color: "oklch(0.82 0.18 65)" }}>
            ${display}
          </span>
        </div>

        {/* Keys */}
        <div className="grid grid-cols-3 gap-2">
          {["7","8","9","4","5","6","1","2","3"].map(k => (
            <button key={k} onClick={() => press(k)}
              className="rounded-2xl py-4 text-xl font-black active:scale-95 transition"
              style={{ background: "oklch(0.20 0.05 60)", color: "#fff" }}>
              {k}
            </button>
          ))}
          <button onClick={() => press(".")}
            className="rounded-2xl py-4 text-xl font-black active:scale-95 transition"
            style={{ background: "oklch(0.20 0.05 60)", color: "#fff" }}>
            .
          </button>
          <button onClick={() => press("0")}
            className="rounded-2xl py-4 text-xl font-black active:scale-95 transition"
            style={{ background: "oklch(0.20 0.05 60)", color: "#fff" }}>
            0
          </button>
          <button onClick={() => press("⌫")}
            className="rounded-2xl py-4 text-xl font-black active:scale-95 transition"
            style={{ background: "oklch(0.20 0.05 60)", color: "oklch(0.75 0.15 65)" }}>
            ⌫
          </button>
        </div>

        {/* Done */}
        <button onClick={onDone}
          className="w-full py-4 rounded-2xl text-base font-black active:scale-95 transition"
          style={{ background: "oklch(0.60 0.18 65)", color: "#000" }}>
          {confirmLabel ?? "Done"}
        </button>
      </div>
    </div>
  );
}

// ─── Financials Tab ───────────────────────────────────────────────────────────
function FinancialsTab({ ownerId, ownerWalletBalance, totalIncome, onDataChange, barSessionStart, barClosedAt }: { ownerId: string; ownerWalletBalance: number; totalIncome: number; onDataChange?: () => void; barSessionStart?: string | null; barClosedAt?: string | null }) {
  const [expenses, setExpenses] = useState<OwnerExpense[]>([]);
  const [expenseView, setExpenseView] = useState<"history" | "suppliers" | "templates">("history");
  const [poTemplates, setPoTemplates] = useState<PurchaseOrderTemplate[]>([]);
  const [loadingTemplates, setLoadingTemplates] = useState(false);
  const [openTemplate, setOpenTemplate] = useState<string | null>(null);
  const [productNames, setProductNames] = useState<Record<string, string>>({});
  const [monthlyIncome, setMonthlyIncome] = useState<Record<string, number>>({});
  const [loadingData, setLoadingData] = useState(true);
  const [downloadingMonth, setDownloadingMonth] = useState<string | null>(null);
  const [downloadedMonth, setDownloadedMonth] = useState<string | null>(null);

  // ── Add Expense form state ────────────────────────────────────────────────
  const [showAddExpense, setShowAddExpense] = useState(false);
  const [expenseLines, setExpenseLines] = useState<{ description: string; amount: string }[]>([{ description: "", amount: "" }]);
  const [savingExpense, setSavingExpense] = useState(false);
  const [confirmingExpense, setConfirmingExpense] = useState(false);
  // Session picker — shown after confirm when bar is closed
  const [pickingSession, setPickingSession] = useState(false);
  const [pendingExpenseTotal, setPendingExpenseTotal] = useState(0);
  const [pendingExpenseDesc, setPendingExpenseDesc] = useState("");
  const [pendingExpenseDate, setPendingExpenseDate] = useState("");

  const barIsOpen = !!barSessionStart && !barClosedAt;

  const navToProducts = useNavigate();

  // Load templates when switching to that tab
  useEffect(() => {
    if (expenseView !== "templates") return;
    setLoadingTemplates(true);
    Promise.all([
      listPurchaseOrders(ownerId),
      supabase.from("products").select("id, name").eq("owner_id", ownerId),
    ]).then(([tmpls, { data: prods }]) => {
      setPoTemplates(tmpls);
      const map: Record<string, string> = {};
      (prods ?? []).forEach((p: { id: string; name: string }) => { map[p.id] = p.name; });
      setProductNames(map);
    }).catch(() => {
      setPoTemplates([]);
    }).finally(() => setLoadingTemplates(false));
  }, [expenseView, ownerId]);

  // Sessions from bar_sessions table for the picker
  const [availableSessions, setAvailableSessions] = useState<{ id: string; session_start: string; session_end: string | null }[]>([]);
  useEffect(() => {
    if (!ownerId) return;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    supabase.from("store_sessions").select("id, opened_at, closed_at")
      .eq("owner_id", ownerId).order("opened_at", { ascending: false }).limit(10)
      .then(({ data }: { data: { id: string; opened_at: string; closed_at: string | null }[] | null }) => {
        // Map to the shape the rest of this component expects (session_start/session_end)
        setAvailableSessions((data ?? []).map(s => ({ id: s.id, session_start: s.opened_at, session_end: s.closed_at })));
      });
  }, [ownerId]);

  const fmtSessionTs = (iso: string) => {
    const d = new Date(iso);
    return d.toLocaleDateString("en-GB", { day: "numeric", month: "short", timeZone: "America/Port_of_Spain" })
      + " · " + d.toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit", hour12: true, timeZone: "America/Port_of_Spain" });
  };

  const addExpenseLine = () => setExpenseLines(l => [...l, { description: "", amount: "" }]);
  const removeExpenseLine = (i: number) => setExpenseLines(l => l.filter((_, idx) => idx !== i));
  const updateLine = (i: number, field: "description" | "amount", val: string) =>
    setExpenseLines(l => l.map((line, idx) => idx === i ? { ...line, [field]: val } : line));

  const handleSaveExpense = async (overrideCreatedAt?: string) => {
    const valid = expenseLines.filter(l => l.description.trim() && parseFloat(l.amount) > 0);
    if (!valid.length) { toast.error("Add at least one item with a description and amount"); return; }
    setSavingExpense(true);
    const today = new Date().toLocaleDateString("en-CA", { timeZone: "America/Port_of_Spain" });
    try {
      const total = valid.reduce((s, l) => s + parseFloat(l.amount), 0);
      const description = "Non-Stock Expense\n" + valid.map(l => `${l.description.trim()} = $${parseFloat(l.amount).toFixed(2)}`).join("\n");
      const insertData: { owner_id: string; amount: number; description: string; expense_date: string; created_at?: string } = {
        owner_id: ownerId,
        amount: total,
        description,
        expense_date: today,
      };
      // If a session override timestamp is provided, use it so the expense lands in that session
      if (overrideCreatedAt) insertData.created_at = overrideCreatedAt;
      const { error } = await supabase.from("owner_expenses").insert(insertData);
      if (error) { toast.error(error.message); return; }
      toast.success("Expense saved");
      setExpenseLines([{ description: "", amount: "" }]);
      setShowAddExpense(false);
      setConfirmingExpense(false);
      setPickingSession(false);
      setPendingExpenseTotal(0);
      setPendingExpenseDesc("");
      setPendingExpenseDate("");
      loadData();
      onDataChange?.();
    } finally {
      setSavingExpense(false);
    }
  };

  // Called from the first "Save Expense" button — intercepts if bar is closed to ask which session
  const handleExpenseSubmit = () => {
    const valid = expenseLines.filter(l => l.description.trim() && parseFloat(l.amount) > 0);
    if (!valid.length) { toast.error("Add at least one item with a description and amount"); return; }

    if (!barIsOpen) {
      // Bar is closed — need to pick which session this expense belongs to
      const total = valid.reduce((s, l) => s + parseFloat(l.amount), 0);
      const desc = "Non-Stock Expense\n" + valid.map(l => `${l.description.trim()} = $${parseFloat(l.amount).toFixed(2)}`).join("\n");
      setPendingExpenseTotal(total);
      setPendingExpenseDesc(desc);
      setPendingExpenseDate(new Date().toLocaleDateString("en-CA", { timeZone: "America/Port_of_Spain" }));
      setConfirmingExpense(false);
      setPickingSession(true);
    } else {
      setConfirmingExpense(true);
    }
  };

  // Accordion
  const [openMonth, setOpenMonth] = useState<string | null>(null);

  const markExpensePaid = async (ids: string[]) => {
    if (!ids.length) return;
    const { error } = await supabase.from("owner_expenses").update({ is_paid: true }).in("id", ids);
    if (error) { toast.error(error.message); return; }
    setExpenses((prev) => prev.map((row) => ids.includes(row.id) ? { ...row, is_paid: true } : row));
    toast.success("Supplier payment recorded");
  };

  const loadData = useCallback(async () => {
    setLoadingData(true);
    const [expRes, orders, ownerBook] = await Promise.all([
      supabase.from("owner_expenses").select("*").eq("owner_id", ownerId).order("created_at", { ascending: false }),
      fetchAllPaged<{ total: number; created_at: string; cashier_id?: string | null }>((from, to) =>
        supabase.from("orders").select("total, created_at, cashier_id").eq("owner_id", ownerId).range(from, to),
      ),
      fetchOwnerBookContext(ownerId),
    ]);
    setExpenses((expRes.data ?? []) as OwnerExpense[]);
    const incomeMap: Record<string, number> = {};
    // Same gate as All Time. Uncleared manager and cashier sales stay out until cleared.
    const countedOrders = ordersSettledOnOwner(
      orders,
      ownerBook.staffIds,
      ownerBook.staffNames,
      ownerBook.staffRoles,
      ownerBook.clears,
    );
    for (const o of countedOrders) {
      const mk = monthKey(o.created_at ?? "");
      incomeMap[mk] = (incomeMap[mk] ?? 0) + Number(o.total);
    }
    setMonthlyIncome(incomeMap);
    setLoadingData(false);
  }, [ownerId]);

  useEffect(() => { loadData(); }, [loadData]);

  // Realtime — refresh financials when orders or expenses change
  useEffect(() => {
    const ch = supabase
      .channel(`wallet-financials-${ownerId}`)
      // All orders for this owner (cashier + direct)
      .on("postgres_changes", { event: "*", schema: "public", table: "orders", filter: `owner_id=eq.${ownerId}` }, () => loadData())
      .on("postgres_changes", { event: "*", schema: "public", table: "owner_expenses", filter: `owner_id=eq.${ownerId}` }, () => loadData())
      .on("postgres_changes", { event: "*", schema: "public", table: "wallet_transactions", filter: `profile_id=eq.${ownerId}` }, () => loadData())
      .subscribe();
    return () => { supabase.removeChannel(ch); };
  }, [ownerId, loadData]);

  // ── Derived totals ────────────────────────────────────────────────────────
  const totalExpenses = expenses.reduce((s, e) => s + Number(e.amount), 0);
  const netProfit = totalIncome - totalExpenses;

  // ── Group expenses by month ───────────────────────────────────────────────
  const expensesByMonth: Record<string, OwnerExpense[]> = {};
  expenses.forEach((e) => {
    const key = monthKey(e.expense_date);
    if (!expensesByMonth[key]) expensesByMonth[key] = [];
    expensesByMonth[key].push(e);
  });
  const expenseMonths = Object.keys(expensesByMonth).sort((a, b) => b.localeCompare(a));

  const handleDownloadExpenseSheet = async (mk: string) => {
    if (downloadingMonth) return;
    setDownloadingMonth(mk);
    try {
      const { jsPDF } = await import("jspdf");
      const doc = new jsPDF({ unit: "mm", format: "a4" });
      const label = monthLabel(mk);
      const generated = new Date().toLocaleString("en-GB", { hour: "2-digit", minute: "2-digit", hour12: true, day: "numeric", month: "short", year: "numeric" });

      const mExpenses = expensesByMonth[mk] ?? [];
      const mExpTotal = mExpenses.reduce((s, e) => s + Number(e.amount), 0);
      const mIncome   = monthlyIncome[mk] ?? 0;
      // All-time totals for net profit
      const allTimeIncome   = Object.values(monthlyIncome).reduce((s, v) => s + v, 0);
      const allTimeExpenses = expenses.reduce((s, e) => s + Number(e.amount), 0);
      const allTimeNet      = allTimeIncome - allTimeExpenses;

      let y = await drawHeader(doc, "Owner Financials", "Expense Report", label, generated);

      // ── Generated timestamp ───────────────────────────────────────────────
      doc.setFont("helvetica", "italic"); doc.setFontSize(7); doc.setTextColor(150, 100, 30);
      doc.text("Generated: " + generated + "  |  This document is system-generated and tamper-evident.", LM, y);
      doc.setTextColor(0, 0, 0); y += 5;

      // ── Summary box ──────────────────────────────────────────────────────
      const boxX = LM; const boxW = RM - LM; const boxH = 28;
      doc.setFillColor(245, 240, 230);
      doc.roundedRect(boxX, y, boxW, boxH, 2, 2, "F");
      doc.setDrawColor(232, 146, 42); doc.setLineWidth(0.4);
      doc.roundedRect(boxX, y, boxW, boxH, 2, 2, "S");
      doc.setFont("helvetica", "bold"); doc.setFontSize(7.5); doc.setTextColor(100, 70, 10);
      doc.text("SUMMARY (ALL TIME TO " + label.toUpperCase() + ")", boxX + 3, y + 5);

      const cols = [
        { label: "This Month Income",  value: "$" + fmt(mIncome),        color: [40, 140, 40]  as [number,number,number] },
        { label: "Total Expenses",     value: "$" + fmt(allTimeExpenses), color: [180, 40, 40]  as [number,number,number] },
        { label: "Net Profit",         value: (allTimeNet >= 0 ? "+" : "") + "$" + fmt(allTimeNet), color: (allTimeNet >= 0 ? [40,140,40] : [180,40,40]) as [number,number,number] },
      ];
      const colW = boxW / cols.length;
      cols.forEach((col, i) => {
        const cx = boxX + i * colW + colW / 2;
        doc.setFont("helvetica", "normal"); doc.setFontSize(6.5); doc.setTextColor(100, 100, 100);
        doc.text(col.label, cx, y + 13, { align: "center" });
        doc.setFont("helvetica", "bold"); doc.setFontSize(9);
        doc.setTextColor(col.color[0], col.color[1], col.color[2]);
        doc.text(col.value, cx, y + 21, { align: "center" });
      });
      doc.setTextColor(0, 0, 0); y += boxH + 5;

      // ── Column headers ────────────────────────────────────────────────────
      doc.setFont("helvetica", "bold"); doc.setFontSize(7.5); doc.setTextColor(130, 130, 130);
      doc.text("DATE / DESCRIPTION", LM, y);
      doc.text("AMOUNT", RM, y, { align: "right" }); y += 3;
      doc.setDrawColor(200, 200, 200); doc.setLineWidth(0.2); doc.line(LM, y, RM, y); y += 5;
      doc.setFontSize(9); doc.setFont("helvetica", "normal"); doc.setTextColor(0, 0, 0);

      // ── Rows — grouped by date ────────────────────────────────────────────
      // Sort by date descending then group
      const byDate: Record<string, typeof mExpenses> = {};
      mExpenses.forEach((e) => {
        const dk = e.expense_date; // "YYYY-MM-DD"
        if (!byDate[dk]) byDate[dk] = [];
        byDate[dk].push(e);
      });
      const dateKeys = Object.keys(byDate).sort((a, b) => b.localeCompare(a));

      dateKeys.forEach((dk) => {
        if (y > CONTENT_BOTTOM) { doc.addPage(); y = 20; }

        // Date header row
        const dateStr = new Date(dk + "T00:00:00").toLocaleDateString("en-GB", {
          day: "numeric", month: "short", year: "numeric",
        });
        doc.setFont("helvetica", "bold"); doc.setFontSize(9); doc.setTextColor(80, 50, 10);
        doc.text(dateStr, LM, y);
        y += 5;

        // Items under this date
        byDate[dk].forEach((e) => {
          if (y > CONTENT_BOTTOM) { doc.addPage(); y = 20; }

          // Description line
          const desc = e.description?.trim() || "Expense";
          doc.setFont("helvetica", "normal"); doc.setFontSize(8.5); doc.setTextColor(40, 40, 40);
          // Wrap long descriptions
          const maxW = RM - LM - 30;
          const lines = doc.splitTextToSize("  " + desc, maxW);
          lines.forEach((line: string, li: number) => {
            if (y > CONTENT_BOTTOM) { doc.addPage(); y = 20; }
            if (li === 0) {
              // First line — print amount on same row
              doc.text(line, LM, y);
              doc.setFont("helvetica", "bold"); doc.setFontSize(8.5); doc.setTextColor(180, 40, 40);
              doc.text("$" + Number(e.amount).toFixed(2), RM, y, { align: "right" });
              doc.setTextColor(40, 40, 40); doc.setFont("helvetica", "normal");
            } else {
              doc.text(line, LM, y);
            }
            y += 4.5;
          });

          // Thin separator between items
          doc.setDrawColor(230, 230, 230); doc.setLineWidth(0.1); doc.line(LM + 4, y, RM, y);
          y += 3;
        });

        // Slightly thicker separator between date groups
        doc.setDrawColor(200, 200, 200); doc.setLineWidth(0.2); doc.line(LM, y, RM, y);
        y += 4;
      });

      // ── This month subtotal ───────────────────────────────────────────────
      if (mExpenses.length > 0) {
        if (y > CONTENT_BOTTOM) { doc.addPage(); y = 20; }
        doc.setFont("helvetica", "bold"); doc.setFontSize(9);
        doc.setDrawColor(232, 146, 42); doc.setLineWidth(0.4); doc.line(LM, y, RM, y); y += 4;
        doc.setTextColor(100, 70, 10);
        doc.text("THIS MONTH'S EXPENSES", LM, y);
        doc.setTextColor(180, 40, 40);
        doc.text("$" + fmt(mExpTotal), RM, y, { align: "right" });
        doc.setTextColor(0, 0, 0); y += 4;
      }

      addFootersToAllPages(doc);
      const filename = `expense-report-${label.replace(/\s/g, "-")}.pdf`;
      await downloadPdf(filename, doc.output("datauristring"));
      toast.success("PDF saved to Downloads folder");
      setDownloadedMonth(mk);
      setTimeout(() => setDownloadedMonth(null), 5000);
    } catch (err: any) {
      console.error("Expense PDF error:", err);
      toast.error("Download failed: " + (err?.message ?? "unknown error"));
    } finally {
      setDownloadingMonth(null);
    }
  };

  if (loadingData) {
    return (
      <div className="space-y-3 pt-2">
        {Array.from({ length: 4 }).map((_, i) => <div key={i} className="rounded-xl h-16 bg-muted/30 animate-pulse" />)}
      </div>
    );
  }

  return (
    <div className="space-y-5 pt-2 pb-32">

      {/* ── Expense History by Month ──────────────────────────────────────── */}
      {/* Add Expense button + form */}
      <div className="space-y-2">
        <button
          onClick={() => setShowAddExpense(v => !v)}
          className="w-full h-11 rounded-2xl font-black text-sm flex items-center justify-center gap-2 transition active:scale-[0.98] border"
          style={showAddExpense
            ? { background: "var(--gradient-hero)", color: "var(--primary-foreground)", borderColor: "transparent" }
            : { background: "var(--gradient-card)", borderColor: "var(--border)", color: "var(--primary)" }}>
          {showAddExpense ? "✕ Cancel" : "+ Add Expense"}
        </button>

        {showAddExpense && (
          <div className="rounded-2xl border border-border p-4 space-y-3" style={{ background: "var(--gradient-card)" }}>
            <p className="text-xs font-black text-muted-foreground uppercase tracking-widest">Expense Lines</p>
            {expenseLines.map((line, i) => (
              <div key={i} className="space-y-1.5">
                <input
                  value={line.description}
                  onChange={e => updateLine(i, "description", e.target.value)}
                  placeholder="Description (e.g. Staff Salary)"
                  className="w-full h-10 rounded-xl border border-border bg-muted px-3 text-sm font-bold outline-none focus:ring-1 focus:ring-primary"
                />
                <div className="flex gap-2 items-center">
                  <input
                    value={line.amount}
                    onChange={e => updateLine(i, "amount", e.target.value)}
                    placeholder="$0.00"
                    type="number"
                    min="0"
                    step="0.01"
                    className="flex-1 h-10 rounded-xl border border-border bg-muted px-3 text-sm font-bold outline-none focus:ring-1 focus:ring-primary"
                  />
                  {expenseLines.length > 1 && (
                    <button onClick={() => removeExpenseLine(i)}
                      className="h-10 w-10 rounded-xl flex items-center justify-center bg-destructive/15 text-destructive active:scale-90 transition shrink-0">
                      <X className="h-4 w-4" />
                    </button>
                  )}
                </div>
              </div>
            ))}
            <button onClick={addExpenseLine}
              className="w-full h-9 rounded-xl border border-dashed border-border text-xs font-black text-muted-foreground hover:text-foreground transition active:scale-[0.98]">
              + Add Line
            </button>
            <div className="pt-1 space-y-2">
              <div className="flex items-center justify-between">
                <span className="text-xs text-muted-foreground font-semibold">
                  Total: <span className="font-black text-foreground">
                    ${expenseLines.reduce((s, l) => s + (parseFloat(l.amount) || 0), 0).toFixed(2)}
                  </span>
                </span>
              </div>
              {!confirmingExpense ? (
                <button
                  onClick={handleExpenseSubmit}
                  className="w-full h-10 rounded-xl font-black text-sm text-primary-foreground flex items-center justify-center gap-2 transition active:scale-95"
                  style={{ background: "var(--gradient-hero)" }}>
                  Save Expense
                </button>
              ) : pickingSession ? (
                <div className="space-y-3">
                  <p className="text-xs font-black text-center" style={{ color: "var(--primary)" }}>Store is closed — which session is this expense for?</p>
                  <p className="text-xs text-center text-muted-foreground">${pendingExpenseTotal.toFixed(2)} expense</p>
                  {/* Previous session — most recent closed session */}
                  {availableSessions.length > 0 ? (
                    <div className="space-y-2">
                      {availableSessions.slice(0, 3).map((s) => (
                        <button key={s.id} type="button"
                          disabled={savingExpense}
                          onClick={() => {
                            // Use a timestamp just before session_end so it lands inside that session
                            const ts = s.session_end
                              ? new Date(new Date(s.session_end).getTime() - 1000).toISOString()
                              : new Date().toISOString();
                            handleSaveExpense(ts);
                          }}
                          className="w-full rounded-xl px-3 py-2.5 text-left transition active:scale-[0.98] disabled:opacity-50"
                          style={{ background: "rgba(255,255,255,0.04)", border: "1px solid var(--border)" }}>
                          <p className="text-xs font-black text-foreground">
                            {s.session_end ? "Closed session" : "🟢 Current session"}
                          </p>
                          <p className="text-[10px] text-muted-foreground mt-0.5">
                            {fmtSessionTs(s.session_start)}
                            {s.session_end && ` → ${fmtSessionTs(s.session_end)}`}
                          </p>
                        </button>
                      ))}
                    </div>
                  ) : (
                    <button type="button" disabled={savingExpense}
                      onClick={() => handleSaveExpense()}
                      className="w-full h-10 rounded-xl font-black text-sm text-primary-foreground disabled:opacity-50 flex items-center justify-center transition active:scale-95"
                      style={{ background: "var(--gradient-hero)" }}>
                      {savingExpense ? <Loader2 className="h-4 w-4 animate-spin" /> : "Save to Previous Session"}
                    </button>
                  )}
                  <button type="button" onClick={() => setPickingSession(false)}
                    className="w-full h-9 rounded-xl font-black text-sm border border-border transition active:scale-95"
                    style={{ background: "var(--gradient-card)" }}>
                    ← Go Back
                  </button>
                </div>
              ) : (
                <div className="space-y-2">
                  <p className="text-xs font-black text-center text-muted-foreground">Confirm save this expense?</p>
                  <div className="grid grid-cols-2 gap-2">
                    <button
                      onClick={() => setConfirmingExpense(false)}
                      className="h-10 rounded-xl font-black text-sm border border-border transition active:scale-95"
                      style={{ background: "var(--gradient-card)" }}>
                      ← Go Back
                    </button>
                    <button
                      onClick={() => handleSaveExpense()}
                      disabled={savingExpense}
                      className="h-10 rounded-xl font-black text-sm text-primary-foreground disabled:opacity-50 flex items-center justify-center gap-2 transition active:scale-95"
                      style={{ background: "var(--gradient-hero)" }}>
                      {savingExpense ? <Loader2 className="h-4 w-4 animate-spin" /> : null}
                      Confirm Save
                    </button>
                  </div>
                </div>
              )}
            </div>
          </div>
        )}
      </div>

      {/* Expense history / suppliers / templates */}
      <div className="flex gap-1 rounded-2xl p-1" style={{ background: "var(--gradient-card)" }}>
        {(["history", "suppliers", "templates"] as const).map((tab) => (
          <button
            key={tab}
            type="button"
            onClick={() => setExpenseView(tab)}
            className={`flex-1 py-2 rounded-xl text-xs font-black transition ${expenseView === tab ? "text-primary-foreground" : "text-muted-foreground"}`}
            style={expenseView === tab ? { background: "var(--gradient-hero)" } : {}}
          >
            {tab === "history" ? "History" : tab === "suppliers" ? "Suppliers" : "Templates"}
          </button>
        ))}
      </div>
      {expenseView === "suppliers" ? (
        <SupplierBills ownerId={ownerId} expenses={expenses} onMarkPaid={markExpensePaid} />
      ) : expenseView === "templates" ? (
        <div className="space-y-2">
          {loadingTemplates ? (
            <div className="space-y-2">{[0,1,2].map(i => <div key={i} className="rounded-2xl h-16 bg-muted/30 animate-pulse" />)}</div>
          ) : poTemplates.length === 0 ? (
            <p className="text-center text-sm text-muted-foreground py-8">
              No templates yet. Add stock in bulk and save as a template.
            </p>
          ) : (
            poTemplates.map((tmpl) => {
              const isOpen = openTemplate === tmpl.id;
              const totalCost = tmpl.lines.reduce((s, l) => s + (l.batchCost || 0), 0);
              return (
                <div key={tmpl.id} className="rounded-2xl border border-border overflow-hidden">
                  <div className="flex items-center justify-between px-4 py-3 gap-3">
                    <button
                      type="button"
                      className="flex-1 text-left min-w-0"
                      onClick={() => setOpenTemplate(isOpen ? null : tmpl.id)}
                    >
                      <div className="font-black text-sm truncate">{tmpl.name}</div>
                      {tmpl.supplierName && (
                        <div className="text-xs text-muted-foreground truncate">{tmpl.supplierName}</div>
                      )}
                      <div className="text-xs text-muted-foreground mt-0.5">
                        {tmpl.lines.length} item{tmpl.lines.length !== 1 ? "s" : ""} · ${(totalCost).toFixed(2)}
                      </div>
                    </button>
                    <div className="flex items-center gap-2 shrink-0">
                      <button
                        type="button"
                        onClick={() => {
                          localStorage.setItem(`pospro-po-seed-${ownerId}`, JSON.stringify({ lines: tmpl.lines, supplierName: tmpl.supplierName }));
                          navToProducts("/products#po-use");
                        }}
                        className="h-8 px-3 rounded-xl text-xs font-black text-primary-foreground active:scale-95 transition"
                        style={{ background: "var(--gradient-hero)" }}
                      >
                        Use
                      </button>
                      <ChevronDown className={`h-4 w-4 text-muted-foreground transition-transform ${isOpen ? "rotate-180" : ""}`} />
                    </div>
                  </div>
                  {isOpen && (
                    <div className="border-t border-border divide-y divide-border/50">
                      {tmpl.lines.map((line, idx) => (
                        <div key={idx} className="px-4 py-2 flex items-center justify-between gap-3">
                          <span className="text-sm font-semibold flex-1 min-w-0 truncate">
                            {productNames[line.productId] ?? line.productId}
                          </span>
                          <div className="flex items-center gap-3 shrink-0 text-xs text-muted-foreground">
                            <span>×{line.qty}</span>
                            {line.batchCost > 0 && <span className="font-black text-foreground">${line.batchCost.toFixed(2)}</span>}
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              );
            })
          )}
        </div>
      ) : expenseMonths.length > 0 ? (
        <div className="space-y-2">
          <h3 className="font-black text-sm text-muted-foreground uppercase tracking-wider px-1">Expense History</h3>
          {expenseMonths.map((mk) => {
            const mExpenses = expensesByMonth[mk];
            const mTotal = mExpenses.reduce((s, e) => s + Number(e.amount), 0);
            const mIncome = monthlyIncome[mk] ?? 0;
            // All-time income up to and including this month
            const allIncomeToMonth = Object.entries(monthlyIncome)
              .filter(([k]) => k <= mk)
              .reduce((s, [, v]) => s + v, 0);
            const allExpenses = totalExpenses;
            const runningNet = allIncomeToMonth - allExpenses;
            const isOpen = openMonth === mk;
            return (
              <div key={mk} className="rounded-2xl border border-border overflow-hidden">
                <button
                  className="w-full flex items-center justify-between px-4 py-3 hover:bg-muted/30 transition"
                  onClick={() => setOpenMonth(isOpen ? null : mk)}>
                  <div className="flex items-center gap-3">
                    <span className="font-black text-sm sm:text-base lg:text-lg">{monthLabel(mk)}</span>
                    <span className="text-xs text-muted-foreground">{mExpenses.length} {mExpenses.length === 1 ? "entry" : "entries"}</span>
                  </div>
                  <div className="flex items-center gap-3">
                    <div className="text-right">
                      <div className="text-xs text-red-700 font-bold">${fmt(mTotal)}</div>
                    </div>
                    <Button
                      size="sm" variant="outline"
                      className="h-7 text-xs gap-1"
                      type="button"
                      disabled={downloadingMonth === mk}
                      onClick={(e) => { e.stopPropagation(); handleDownloadExpenseSheet(mk); }}
                      style={downloadedMonth === mk ? { background: "#16a34a", color: "#fff", borderColor: "#16a34a" } : {}}>
                      {downloadingMonth === mk
                        ? <Loader2 className="h-3 w-3 animate-spin" />
                        : downloadedMonth === mk
                        ? <svg className="h-3 w-3 sm:h-4 sm:w-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round"><polyline points="20 6 9 17 4 12" /></svg>
                        : <Download className="h-3 w-3 sm:h-4 sm:w-4" />}
                      {downloadingMonth === mk ? "…" : downloadedMonth === mk ? "Done" : "PDF"}
                    </Button>
                    <ChevronDown className={`h-4 w-4 text-muted-foreground transition-transform ${isOpen ? "rotate-180" : ""}`} />
                  </div>
                </button>
                {isOpen && (
                  <div className="border-t border-border divide-y divide-border/50">
                    {mExpenses.map((e) => {
                      const raw = e.description ?? "Stock expense";
                      const isReverted = raw.startsWith("Reverted Stock Expense");
                      const isBulk = raw.startsWith("Bulk Stock Update\n") || raw.startsWith("Bulk Expense\n") || raw.startsWith("Non-Stock Expense\n") || isReverted;

                      if (isBulk) {
                        const lines = raw.split("\n").filter(Boolean);
                        const title = lines[0];
                        const itemLines = lines.slice(1).filter((line) => !line.startsWith("Supplier:"));
                        const amt = Number(e.amount);
                        const isRefund = amt < 0;
                        return (
                          <div key={e.id} className="px-4 py-3 flex items-start justify-between gap-3"
                            style={isRefund ? { background: "rgba(134,239,172,0.04)" } : {}}>
                            <div className="flex-1 min-w-0">
                              <div className="font-black text-sm sm:text-base lg:text-lg"
                                style={isRefund ? { color: "#15803d" } : {}}>{title}</div>
                              {e.supplier_name && (
                                <div className="text-[11px] font-black text-muted-foreground">{e.supplier_name}</div>
                              )}
                              <div className="mt-1 space-y-0.5">
                                {itemLines.map((line, i) => {
                                  const eqIdx = line.lastIndexOf(" = ");
                                  const left = eqIdx !== -1 ? line.slice(0, eqIdx) : line;
                                  const right = eqIdx !== -1 ? line.slice(eqIdx + 3) : null;
                                  const cleanLeft = left.replace(/\s*\[Cashier:[^\]]+\]/, "").trim();
                                  if (cleanLeft.startsWith("[Cashier:")) return null;
                                  return (
                                    <div key={i} className="flex items-center justify-between gap-2">
                                      <span className="text-xs text-muted-foreground flex-1">{cleanLeft}</span>
                                      {right && <span className="text-xs font-black shrink-0" style={{ color: isRefund ? "#15803d" : "#b91c1c" }}>{right}</span>}
                                    </div>
                                  );
                                })}
                              </div>
                              <div className="text-xs text-muted-foreground mt-1.5">
                                {new Date(e.created_at).toLocaleString("en-GB", {
                                  day: "numeric", month: "short", year: "numeric",
                                  hour: "2-digit", minute: "2-digit", hour12: true,
                                })}
                              </div>
                            </div>
                            <span className="font-black text-sm shrink-0" style={{ color: isRefund ? "#15803d" : "#b91c1c" }}>
                              {isRefund ? `+$${fmt(Math.abs(amt))}` : `-$${fmt(amt)}`}
                            </span>
                          </div>
                        );
                      }

                      // Single-item expense: "Name ×12 @ $5.00 each"
                      const atIdx = raw.indexOf(" ×");
                      const hasDetail = atIdx !== -1;
                      const title = hasDetail ? raw.slice(0, atIdx).trim() : raw;
                      const detail = hasDetail ? raw.slice(atIdx + 1).trim() : null;
                      const amt = Number(e.amount);
                      const isRefund = amt < 0;

                      return (
                        <div key={e.id} className="px-4 py-3 flex items-start justify-between gap-3"
                          style={isRefund ? { background: "rgba(134,239,172,0.04)" } : {}}>
                          <div className="flex-1 min-w-0">
                            <div className="font-black text-sm sm:text-base lg:text-lg"
                              style={isRefund ? { color: "#15803d" } : {}}>{title}</div>
                            {detail && (
                              <div className="text-xs text-muted-foreground mt-0.5 break-words whitespace-normal">
                                {detail}
                              </div>
                            )}
                            <div className="text-xs text-muted-foreground mt-0.5">
                              {new Date(e.created_at).toLocaleString("en-GB", {
                                day: "numeric", month: "short", year: "numeric",
                                hour: "2-digit", minute: "2-digit", hour12: true,
                              })}
                            </div>
                          </div>
                          <span className="font-black text-sm shrink-0" style={{ color: isRefund ? "#15803d" : "#b91c1c" }}>
                            {isRefund ? `+$${fmt(Math.abs(amt))}` : `-$${fmt(amt)}`}
                          </span>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      ) : (
        <p className="text-center text-sm text-muted-foreground py-8">
          No expenses yet. Expenses are auto-generated when you add stock to items with a Cost Price set.
        </p>
      )}

      {/* empty bottom spacer */}
    </div>
  );
}

// ─── Transactions Tab ─────────────────────────────────────────────────────────
type FlatRecord =
  | { kind: "order"; data: Order; ts: number }
  | { kind: "tx"; data: WalletTx; ts: number };

function StaffBadge({ label = "Cashier" }: { label?: string }) {
  return (
    <span className="text-xs shrink-0 px-2 py-0.5 rounded-full font-semibold self-start mt-0.5"
      style={{ background: "rgba(99,102,241,0.15)", color: "#a5b4fc", border: "1px solid rgba(99,102,241,0.3)" }}>
      {label}
    </span>
  );
}

function TransactionsTab({ profile, ownerName, onDeleted, onEditOrder, onEditCreditCharge }: {
  profile: { id: string };
  ownerName: string;
  onDeleted?: () => void;
  onEditOrder?: (o: Order) => void;
  onEditCreditCharge?: (tx: WalletTx) => void;
}) {
  const { refreshProfile } = useAuth();
  const [allOrders, setAllOrders] = useState<Order[]>([]);
  const [allTxs, setAllTxs] = useState<WalletTx[]>([]);
  const [page, setPage] = useState(0);
  const [loading, setLoading] = useState(true);
  const [deletingOrderId, setDeletingOrderId] = useState<string | null>(null);
  // The id of the owner-direct order that qualifies for the delete button
  const [deletableOrderId, setDeletableOrderId] = useState<string | null>(null);
  const [receiptOrder, setReceiptOrder] = useState<Order | null>(null);

  // Resolve which owner-direct order (if any) shows the delete button.
  // Same rules as cashier: newest, within 10 seconds, after last delete timestamp.
  const resolveDeletable = async (ownerOrders: Order[]) => {
    if (ownerOrders.length === 0) { setDeletableOrderId(null); return; }
    const newest = ownerOrders.reduce((a, b) =>
      new Date(a.created_at) > new Date(b.created_at) ? a : b
    );

    // Hide delete button if order is older than 1 hour
    if (Date.now() - new Date(newest.created_at).getTime() > 60 * 60 * 1000) {
      setDeletableOrderId(null); return;
    }

    const { data } = await supabase
      .from("cashier_last_delete")
      .select("deleted_at")
      .eq("cashier_id", profile.id)
      .maybeSingle();

    if ((data as any)?.deleted_at) {
      const orderTime   = new Date(newest.created_at).getTime();
      const deletedTime = new Date((data as any).deleted_at).getTime();
      // Hide button if order is older than 2 seconds before the last delete
      if (orderTime < deletedTime - 2000) { setDeletableOrderId(null); return; }
    }
    setDeletableOrderId(newest.id);
  };

  const fetchData = useCallback(() => {
    setLoading(true);
    Promise.all([
      supabase.from("orders").select("*")
        .eq("owner_id", profile.id)
        .order("created_at", { ascending: false })
        .then(({ data }) => {
          const orders = (data ?? []) as unknown as Order[];
          const ownerOrders = orders.filter((o: any) => o.cashier_id === profile.id || o.owner_id === profile.id);
          setAllOrders(orders);
          resolveDeletable(ownerOrders);
        }),
      // Fetch ALL wallet txs (no range limit)
      supabase.from("wallet_transactions").select("*")
        .eq("profile_id", profile.id)
        .in("type", ["transfer_in", "bottle_finished", "cashier_sale", "pack_finished", "credit_payment", "credit_charge"])
        .order("created_at", { ascending: false })
        .then(({ data }) => setAllTxs((data ?? []) as WalletTx[])),
    ]).finally(() => setLoading(false));
  }, [profile.id]);

  // Keep a stable ref to fetchData so the realtime channel never needs to be recreated
  const fetchDataRef = useRef(fetchData);
  useEffect(() => { fetchDataRef.current = fetchData; }, [fetchData]);

  useEffect(() => { fetchData(); }, [fetchData]);

  // Clear stale data immediately when switching bars
  useEffect(() => {
    setAllOrders([]);
    setAllTxs([]);
    setLoading(true);
  }, [profile.id]);

  // Realtime — one stable channel per owner, never torn down on data refresh
  useEffect(() => {
    const ch = supabase
      .channel(`wallet-tx-${profile.id}`)
      .on("postgres_changes", { event: "*", schema: "public", table: "orders", filter: `owner_id=eq.${profile.id}` }, () => fetchDataRef.current())
      .on("postgres_changes", { event: "*", schema: "public", table: "wallet_transactions", filter: `profile_id=eq.${profile.id}` }, () => fetchDataRef.current())
      .subscribe();
    return () => { supabase.removeChannel(ch); };
  }, [profile.id]);

  // Merge ALL records sorted by date, then paginate client-side
  const allFlat: FlatRecord[] = [
    ...allOrders.map((o): FlatRecord => ({ kind: "order", data: o, ts: new Date(o.created_at).getTime() })),
    ...allTxs.map((tx): FlatRecord => ({ kind: "tx", data: tx, ts: new Date(tx.created_at).getTime() })),
  ].sort((a, b) => b.ts - a.ts);

  // Show orders where: cashier_id = profile.id (regular owner/cashier)
  // OR owner_id = profile.id and no cashier_sale tx exists for same order_id
  // (chain master acting as bar — cashier_id = master, but bar wallet should show it)
  const cashierSaleTxOrderIds = new Set(
    allTxs
      .filter((tx: any) => tx.type === "cashier_sale" && tx.order_id)
      .map((tx: any) => tx.order_id)
  );
  const allFlatVisible = allFlat.filter((rec) => {
    if (rec.kind === "order") {
      const o = rec.data as any;
      if (o.cashier_id === profile.id) return true;
      // Show if owner_id matches and no cashier_sale tx covers it (avoid double-count)
      if (o.owner_id === profile.id && !cashierSaleTxOrderIds.has(o.id)) return true;
      return false;
    }
    return true;
  });

  const total = allFlatVisible.length;
  const totalPages = Math.max(1, Math.ceil(total / TX_PAGE_SIZE));
  const safePage = Math.min(page, totalPages - 1);
  const flatRecords = allFlatVisible.slice(safePage * TX_PAGE_SIZE, safePage * TX_PAGE_SIZE + TX_PAGE_SIZE);
  const pageRecordCount = flatRecords.length;

  const deleteLatestOrder = async (order: Order) => {
    setDeletingOrderId(order.id);

    const items = Array.isArray(order.items) ? (order.items as any[]) as { id: string; qty: number; price?: number }[] : [];

    // 1. Reverse shots_sold / units_sold / revenue on any opened bottles or packs.
    const hasShotOrPack = items.some(i => i.id?.startsWith("shot-") || i.id?.startsWith("pack-"));
    if (hasShotOrPack) {
      await (supabase.rpc as any)("reverse_order_shot_pack", { p_items: items });
    }

    // 2. Stock is restored by the handle_order_delete DB trigger — no separate RPC call needed.

    // 3. DB trigger on_order_delete handles deleting ALL wallet_transactions
    //    for this order (owner + cashier rows) and deducting wallet_balance.

    // 4. Delete the order itself
    const { error } = await supabase.from("orders").delete().eq("id", order.id);
    if (error) { toast.error(error.message); setDeletingOrderId(null); return; }

    toast.success("Sale removed — stock restored");
    setDeletingOrderId(null);
    setDeletableOrderId(null);

    // Persist delete timestamp so button never reappears on refresh
    await (supabase.from("cashier_last_delete") as any).upsert(
      { cashier_id: profile.id, deleted_at: new Date().toISOString() },
      { onConflict: "cashier_id" }
    );

    setTimeout(() => refreshProfile(), 800);
    fetchData();
    onDeleted?.();
  };

  const handlePrev = () => { setPage((p) => Math.max(0, p - 1)); window.scrollTo({ top: 0, behavior: "smooth" }); };
  const handleNext = () => { setPage((p) => Math.min(totalPages - 1, p + 1)); window.scrollTo({ top: 0, behavior: "smooth" }); };

  // Use the locked snapshot — never moves after first load
  const newestOrderId = deletableOrderId;

  return (
    <div className="space-y-3 pt-2 pb-32">
      <div className="flex items-center justify-between">
        <span className="text-sm text-muted-foreground">{total} total records</span>
      </div>

      <PaginationBar page={safePage} totalPages={totalPages} total={total} pageCount={pageRecordCount} onPrev={handlePrev} onNext={handleNext} />

      {loading ? (
        <div className="space-y-2">{Array.from({ length: 4 }).map((_, i) => <div key={i} className="rounded-xl h-16 bg-muted/30 animate-pulse" />)}</div>
      ) : flatRecords.length === 0 ? (
        <div className="text-muted-foreground text-sm py-8 text-center">No records yet.</div>
      ) : (
        <div className="space-y-2">
          {flatRecords.map((rec) => {
            if (rec.kind === "tx") {
              const tx = rec.data;
              const isBottle = tx.type === "bottle_finished";
              const isCashierSale = tx.type === "cashier_sale";

              if (isCashierSale) {
                const parts = (tx.note ?? "").split(" | ");
                const cashierLabel = parts[0] ?? "Cashier";
                const totalStr     = parts[1] ?? "";
                // Clean up garbled × characters from old stored records
                const rawItems = parts.slice(2).join(", ") ?? "";
                const itemsStr = rawItems.replace(/├ù/g, "x").replace(/\u00d7/g, "x");
                // Parse paid/change from totalStr e.g. "Total: $X · Paid: $Y · Change: $Z"
                const paidMatch   = totalStr.match(/Paid:\s*\$([\d.]+)/);
                const changeMatch = totalStr.match(/Change:\s*\$([\d.]+)/);
                const totalMatch  = totalStr.match(/Total:\s*\$([\d.]+)/);
                const paidStr     = paidMatch   ? `Paid $${fmt(parseFloat(paidMatch[1]))}` : "";
                const changeStr   = changeMatch ? `Change $${fmt(parseFloat(changeMatch[1]))}` : "";
                const saleTotal   = totalMatch  ? `+$${fmt(parseFloat(totalMatch[1]))}` : "";
                return (
                  <div key={tx.id} className="rounded-xl p-4 border border-blue-500/20 flex items-start gap-3"
                    style={{ background: "#ffffff" }}>
                    <div className="h-9 w-9 rounded-full flex items-center justify-center shrink-0 border bg-blue-500/15 border-blue-500/25 text-base">🧾</div>
                    <div className="flex-1 min-w-0">
                      <div className="text-xs text-muted-foreground">{new Date(tx.created_at).toLocaleString("en-GB", { hour: "2-digit", minute: "2-digit", hour12: true, day: "numeric", month: "short", year: "numeric" })}</div>
                      <div className="text-sm font-black text-blue-700 mt-0.5">{(() => {
                        const linked = tx.order_id ? allOrders.find((o) => o.id === tx.order_id) : undefined;
                        return linked?.order_number != null ? `ORDER #${linked.order_number} · ${cashierLabel}` : cashierLabel;
                      })()}</div>
                      {saleTotal && <div className="text-sm font-black text-green-700 mt-0.5">{saleTotal}</div>}
                      {itemsStr && <div className="text-xs text-muted-foreground mt-0.5 leading-relaxed">{itemsStr}</div>}
                      {(paidStr || changeStr) && (
                        <div className="text-xs text-muted-foreground mt-0.5">
                          {[paidStr, changeStr].filter(Boolean).join(" · ")}
                        </div>
                      )}
                    </div>
                    <StaffBadge />
                  </div>
                );
              }

              // ── Credit payment / credit charge card ─────────────────────
              const isCreditTx = tx.type === "credit_payment" || tx.type === "credit_charge";
              if (isCreditTx) {
                const isPayment  = tx.type === "credit_payment";
                const isReadOnly = isPayment && Number(tx.amount) === 0;
                const noteParts  = (tx.note ?? "").split(" | ");
                const titlePart   = noteParts[0] ?? (isPayment ? "Credit payment" : "Credit charge");
                const paidPart    = noteParts.find(p => p.startsWith("Paid:")) ?? "";
                const remainPart  = noteParts.find(p => p.startsWith("Remaining:") || p.startsWith("Balance remaining:")) ?? "";
                const cashierPart = noteParts.find(p => p.startsWith("Cashier:")) ?? "";
                // Charge records: amount shown as "$X" part, items listed after "Items:"
                const amountPart  = !isPayment ? (noteParts.find(p => p.startsWith("$")) ?? "") : "";
                const itemsPart   = noteParts.find(p => p.startsWith("Items:"))?.replace("Items: ", "") ?? "";
                const balOwedPart = noteParts.find(p => p.startsWith("Balance owed:")) ?? "";
                const discRaw     = noteParts.find(p => p.startsWith("Disc:")) ?? "";
                const discMatch   = discRaw.match(/Disc:\s*-\$?([\d.]+)(?:\s*\(orig\s*\$?([\d.]+)\))?/);
                const discAmt     = discMatch ? Number(discMatch[1]) : 0;
                const discOrig    = discMatch?.[2] ? Number(discMatch[2]) : null;
                return (
                  <div key={tx.id} className="rounded-xl p-4 border flex items-start gap-3"
                    style={{
                      borderColor: isPayment ? "rgba(34,197,94,0.3)" : "rgba(251,146,60,0.25)",
                      background: "#ffffff",
                    }}>
                    <div className="h-9 w-9 rounded-full flex items-center justify-center shrink-0 border text-base"
                      style={{
                        background: isPayment ? "rgba(34,197,94,0.15)" : "rgba(251,146,60,0.12)",
                        borderColor: isPayment ? "rgba(34,197,94,0.3)" : "rgba(251,146,60,0.25)",
                      }}>
                      {isPayment ? "💳" : "🪙"}
                    </div>
                    <div className="flex-1 min-w-0">
                      <div className="text-xs text-muted-foreground">{new Date(tx.created_at).toLocaleString("en-GB", { hour: "2-digit", minute: "2-digit", hour12: true, day: "numeric", month: "short", year: "numeric" })}</div>
                      <div className="text-sm font-black mt-0.5" style={{ color: isPayment ? "#15803d" : "var(--primary)" }}>
                        {titlePart}
                      </div>
                      {/* Payment sub-lines */}
                      {(paidPart || remainPart) && (
                        <div className="text-xs text-muted-foreground mt-0.5">
                          {[paidPart, remainPart].filter(Boolean).join(" · ")}
                        </div>
                      )}
                      {/* Charge: items list + order cost in green + balance owed */}
                      {itemsPart && (
                        <div className="text-xs text-muted-foreground mt-0.5 leading-relaxed">{itemsPart}</div>
                      )}
                      {!isPayment && amountPart && (
                        <div className="text-sm font-black text-green-700 mt-0.5">{amountPart}</div>
                      )}
                      {discAmt > 0 && (
                        <div className="mt-0.5 flex items-center gap-1.5 flex-wrap">
                          {discOrig != null && (
                            <span className="text-[9px] text-muted-foreground line-through">${fmt(discOrig)}</span>
                          )}
                          <span className="inline-flex items-center px-1.5 py-0.5 rounded-full text-[9px] font-black leading-tight"
                            style={{ background: "rgba(251,191,36,0.2)", color: "#a16207", border: "1px solid rgba(251,191,36,0.4)" }}>
                            -{fmt(discAmt)} off
                          </span>
                        </div>
                      )}
                      {balOwedPart && (
                        <div className="text-xs mt-0.5 font-semibold" style={{ color: "var(--primary)" }}>{balOwedPart}</div>
                      )}
                      {cashierPart && (
                        <div className="text-xs text-muted-foreground mt-0.5">{cashierPart}</div>
                      )}
                    </div>
                    {/* Credit payment: +$X if owner collected, Staff/Manager badge if staff collected */}
                    {/* Credit charge: only show Staff badge if a cashier/manager did it */}
                    {!isPayment ? (
                      <div className="flex flex-col items-end gap-1.5 shrink-0">
                        {tx.order_id && onEditCreditCharge && (
                          <button
                            onClick={() => onEditCreditCharge(tx)}
                            className="h-8 w-8 rounded-full flex items-center justify-center active:scale-95 transition"
                            style={{ background: "rgba(251,146,60,0.15)", border: "1px solid rgba(251,146,60,0.4)" }}
                            title="Edit this sale"
                          >
                            <Pencil className="h-3.5 w-3.5" style={{ color: "var(--primary)" }} />
                          </button>
                        )}
                        {cashierPart && <StaffBadge label={(tx.note ?? "").includes("[Manager:") ? "Manager" : "Staff"} />}
                      </div>
                    ) : isReadOnly && cashierPart ? (
                      <StaffBadge label={(tx.note ?? "").includes("[Manager:") ? "Manager" : "Staff"} />
                    ) : !isReadOnly ? (
                      <span className="font-black text-lg shrink-0" style={{ color: "#15803d" }}>
                        +${fmt(Number(tx.amount))}
                      </span>
                    ) : null}
                  </div>
                );
              }

              const isTransferIn = tx.type === "transfer_in";
              if (isTransferIn) {
                // Check if this is a chain bar owner's direct sale (has order_id)
                const linkedOrder = (tx as any).order_id
                  ? allOrders.find((o: any) => o.id === (tx as any).order_id)
                  : null;
                if (linkedOrder) {
                  // Render exactly like a cash sale order card
                  const o = linkedOrder as any;
                  const isLatest = o.id === deletableOrderId;
                  return (
                    <div key={tx.id} className="rounded-xl p-4 border border-green-500/20 flex items-start gap-3"
                      style={{ background: "#ffffff" }}>
                      <div className="h-9 w-9 rounded-full flex items-center justify-center shrink-0 border bg-green-500/15 border-green-500/25 text-base">💵</div>
                      <div className="flex-1 min-w-0">
                        <div className="text-xs text-muted-foreground">{new Date(o.created_at).toLocaleString("en-GB", { hour: "2-digit", minute: "2-digit", hour12: true, day: "numeric", month: "short", year: "numeric" })}</div>
                        <div className="text-sm font-black mt-0.5" style={{ color: "var(--primary)" }}>{cashSaleTitle(o)}</div>
                        <div className="text-xs text-muted-foreground mt-0.5 leading-relaxed break-words whitespace-normal">
                          {(o.items || []).map((i: any, idx: number) => (
                            <span key={idx} className="inline-flex items-center gap-1 mr-1.5 flex-wrap">
                              <span>{i.qty}× {i.name}</span>
                              {i.discount && Number(i.discount) > 0 ? (
                                <>
                                  {i.original_price != null && (
                                    <span className="text-[9px] text-muted-foreground line-through">${fmt(Number(i.original_price))}</span>
                                  )}
                                  <span className="inline-flex items-center px-1 py-0 rounded-full text-[9px] font-black leading-tight"
                                    style={{ background: "rgba(251,191,36,0.2)", color: "#a16207", border: "1px solid rgba(251,191,36,0.4)" }}>
                                    -{fmt(Number(i.discount))} off
                                  </span>
                                </>
                              ) : null}
                            </span>
                          ))}
                        </div>
                        {o.discount_amount != null && Number(o.discount_amount) > 0 && (
                          <div className="mt-0.5 flex items-center gap-1.5 flex-wrap">
                            {o.original_total != null && (
                              <span className="text-[9px] text-muted-foreground line-through">${fmt(Number(o.original_total))}</span>
                            )}
                            <span className="inline-flex items-center px-1.5 py-0.5 rounded-full text-[9px] font-black leading-tight"
                              style={{ background: "rgba(251,191,36,0.2)", color: "#a16207", border: "1px solid rgba(251,191,36,0.4)" }}>
                              -{fmt(Number(o.discount_amount))} off
                            </span>
                          </div>
                        )}
                        <div className="text-xs text-muted-foreground mt-0.5">
                          Paid ${fmt(Number(o.paid))} · Change ${fmt(Number(o.change_given))}
                        </div>
                      </div>
                      <div className="flex flex-col items-end gap-1 shrink-0">
                        <span className="font-black text-sm text-green-700">+${fmt(Number(o.total))}</span>
                        <div className="flex items-center gap-1">
                          <button
                            onClick={() => setReceiptOrder(o)}
                            className="h-8 w-8 rounded-full flex items-center justify-center active:scale-95 transition"
                            style={{ background: "rgba(59,130,246,0.15)", border: "1px solid rgba(59,130,246,0.4)" }}
                            title="Print receipt"
                          >
                            <Printer className="h-3.5 w-3.5 text-blue-400" />
                          </button>
                          <button
                            onClick={() => onEditOrder && onEditOrder(o)}
                            className="h-8 w-8 rounded-full flex items-center justify-center active:scale-95 transition"
                            style={{ background: "rgba(251,146,60,0.15)", border: "1px solid rgba(251,146,60,0.4)" }}
                            title="Edit this sale"
                          >
                            <Pencil className="h-3.5 w-3.5" style={{ color: "var(--primary)" }} />
                          </button>
                          {isLatest && (
                            <button
                              onClick={() => deleteLatestOrder(o)}
                              disabled={deletingOrderId === o.id}
                              className="h-8 w-8 rounded-full flex items-center justify-center bg-red-600 active:scale-95 transition disabled:opacity-50"
                              title="Delete this sale"
                            >
                              {deletingOrderId === o.id
                                ? <Loader2 className="h-3.5 w-3.5 text-white animate-spin" />
                                : <Trash2 className="h-3.5 w-3.5 text-white" />}
                            </button>
                          )}
                        </div>
                      </div>
                    </div>
                  );
                }
                return (
                  <div key={tx.id} className="rounded-xl p-4 border border-green-500/30 flex items-center gap-3"
                    style={{ background: "#ffffff" }}>
                    <div className="h-9 w-9 rounded-full flex items-center justify-center shrink-0 border bg-green-500/20 border-green-500/30">
                      <ArrowDownLeft className="h-4 w-4 text-green-700" />
                    </div>
                    <div className="flex-1 min-w-0">
                      <div className="text-xs text-muted-foreground">{new Date(tx.created_at).toLocaleString("en-GB", { hour: "2-digit", minute: "2-digit", hour12: true, day: "numeric", month: "short", year: "numeric" })}</div>
                      <div className="text-sm font-semibold text-green-700">
                        {tx.note ?? "Cleared from cashier"}
                      </div>
                    </div>
                    <div className="font-black text-lg shrink-0 text-green-700">
                      +${fmt(Number(tx.amount))}
                    </div>
                  </div>
                );
              }

              if (isBottle) {
                const noteParts = (tx.note ?? "").split(" | ");
                const title = noteParts[0] ?? tx.note ?? "Bottle closed";
                const sub1 = noteParts[1] ?? ""; // "Bottle price: $X"
                const sub2 = noteParts[2] ?? ""; // "Shots revenue: $X"
                const bottlePrice = parseFloat((sub1.match(/\$([\d.]+)/) ?? [])[1] ?? "0");
                const shotsRevenue = parseFloat((sub2.match(/\$([\d.]+)/) ?? [])[1] ?? "0");
                const diff = shotsRevenue - bottlePrice;
                const hasNumbers = !isNaN(bottlePrice) && !isNaN(shotsRevenue) && (bottlePrice > 0 || shotsRevenue > 0);
                const bottleByPart = noteParts.find(p => p.startsWith("By:") || p.startsWith("Cashier:")) ?? "";
                const bottleCashierName = bottleByPart.replace(/^(By:|Cashier:)\s*/, "").trim();
                const sub2Display = sub2.replace(/^Shots revenue/, "Drinks revenue");
                return (
                  <div key={tx.id} className="rounded-xl p-4 border border-amber-500/30 flex items-start gap-3"
                    style={{ background: "#ffffff" }}>
                    <div className="h-9 w-9 rounded-full flex items-center justify-center shrink-0 border bg-amber-500/20 border-amber-500/30 text-lg">🍾</div>
                    <div className="flex-1 min-w-0">
                      <div className="text-xs text-muted-foreground">{new Date(tx.created_at).toLocaleString("en-GB", { hour: "2-digit", minute: "2-digit", hour12: true, day: "numeric", month: "short", year: "numeric" })}</div>
                      <div className="text-sm font-black text-amber-700 mt-0.5">{title}</div>
                      {sub1 && <div className="text-xs text-muted-foreground mt-0.5">{sub1}</div>}
                      {sub2 && <div className="text-xs text-amber-400 font-semibold mt-0.5">{sub2Display}</div>}
                      {hasNumbers && (
                        <div className="text-xs font-black mt-1" style={{ color: diff >= 0 ? "#15803d" : "#b91c1c" }}>
                          {diff >= 0 ? `Gain: +$${fmt(diff)}` : `Loss: -$${Math.abs(diff).toFixed(2)}`}
                        </div>
                      )}
                      {bottleCashierName && (
                        <div className="text-[10px] text-muted-foreground mt-0.5">Closed by: {bottleCashierName}</div>
                      )}
                    </div>
                    {bottleCashierName && <StaffBadge />}
                  </div>
                );
              }

              const isPack = tx.type === "pack_finished";
              if (isPack) {
                const noteParts = (tx.note ?? "").split(" | ");
                const title      = noteParts[0] ?? "Pack sold out";
                const sub1       = noteParts[1] ?? "";
                const sub2       = noteParts[2] ?? "";
                const sub3       = noteParts[3] ?? "";
                const packPrice    = parseFloat((sub1.match(/\$([\d.]+)/) ?? [])[1] ?? "0");
                const packRevenue  = parseFloat((sub3.match(/\$([\d.]+)/) ?? [])[1] ?? "0");
                const diff       = packRevenue - packPrice;
                const hasNumbers = !isNaN(packPrice) && !isNaN(packRevenue) && (packPrice > 0 || packRevenue > 0);
                const packCashierPart = noteParts.find(p => p.startsWith("By:") || p.startsWith("Cashier:")) ?? "";
                const packCashierName = packCashierPart.replace(/^(By:|Cashier:)\s*/, "").trim();
                return (
                  <div key={tx.id} className="rounded-xl p-4 border border-green-500/30 flex items-start gap-3"
                    style={{ background: "#ffffff" }}>
                    <div className="h-9 w-9 rounded-full flex items-center justify-center shrink-0 border bg-green-500/20 border-green-500/30 text-lg">🚬</div>
                    <div className="flex-1 min-w-0">
                      <div className="text-xs text-muted-foreground">{new Date(tx.created_at).toLocaleString("en-GB", { hour: "2-digit", minute: "2-digit", hour12: true, day: "numeric", month: "short", year: "numeric" })}</div>
                      <div className="text-sm font-black text-green-700 mt-0.5">{title}</div>
                      {sub1 && <div className="text-xs text-muted-foreground mt-0.5">{sub1}</div>}
                      {sub2 && <div className="text-xs text-muted-foreground mt-0.5">{sub2}</div>}
                      {sub3 && <div className="text-xs text-green-700 font-semibold mt-0.5">{sub3}</div>}
                      {hasNumbers && (
                        <div className="text-xs font-black mt-1" style={{ color: diff >= 0 ? "#15803d" : "#b91c1c" }}>
                          {diff >= 0 ? `Gain: +$${fmt(diff)}` : `Loss: -$${Math.abs(diff).toFixed(2)}`}
                        </div>
                      )}
                      {packCashierName && (
                        <div className="text-[10px] text-muted-foreground mt-0.5">Closed by: {packCashierName}</div>
                      )}
                    </div>
                    {packCashierName && <StaffBadge />}
                  </div>
                );
              }

              const isReset = tx.type === "wallet_reset";
              return (
                <div key={tx.id}
                  className={`rounded-xl p-4 border flex items-center gap-3 ${isReset ? "border-orange-500/30" : "border-green-500/30"}`}
                  style={{ background: isReset ? "#e0f2fe" : "#e0f2fe" }}>
                  <div className={`h-9 w-9 rounded-full flex items-center justify-center shrink-0 border ${isReset ? "bg-orange-500/20 border-orange-500/30" : "bg-green-500/20 border-green-500/30"}`}>
                    {isReset ? <RotateCcw className="h-4 w-4 text-orange-700" /> : <ArrowDownLeft className="h-4 w-4 text-green-700" />}
                  </div>
                  <div className="flex-1 min-w-0">
                    <div className="text-xs text-muted-foreground">{new Date(tx.created_at).toLocaleString("en-GB", { hour: "2-digit", minute: "2-digit", hour12: true, day: "numeric", month: "short", year: "numeric" })}</div>
                    <div className={`text-sm font-semibold ${isReset ? "text-orange-700" : "text-green-700"}`}>
                      {tx.note ?? (isReset ? "Wallet reset" : "Cleared from cashier")}
                    </div>
                  </div>
                  <div className={`font-black text-lg shrink-0 ${isReset ? "text-orange-700" : "text-green-700"}`}>
                    {isReset ? `-$${Math.abs(Number(tx.amount)).toFixed(2)}` : `+$${fmt(Number(tx.amount))}`}
                  </div>
                </div>
              );
            }
            const o = rec.data as Order;
            // Cashier orders are already shown via cashier_sale wallet_transaction — skip them here
            if ((o as any).cashier_id !== profile.id) return null;
            const isNewest = o.id === newestOrderId;
            return (
              <div key={o.id} className="rounded-xl p-4 border border-green-500/20 flex items-start gap-3"
                style={{ background: "#ffffff" }}>
                <div className="h-9 w-9 rounded-full flex items-center justify-center shrink-0 border bg-green-500/15 border-green-500/25 text-base">💵</div>
                <div className="flex-1 min-w-0">
                  <div className="text-xs text-muted-foreground">{new Date(o.created_at).toLocaleString("en-GB", { hour: "2-digit", minute: "2-digit", hour12: true, day: "numeric", month: "short", year: "numeric" })}</div>
                        <div className="text-sm font-black mt-0.5" style={{ color: "var(--primary)" }}>{cashSaleTitle(o)}</div>
                  <div className="text-xs text-muted-foreground mt-0.5 leading-relaxed">
                    {(o.items || []).map((i, idx) => (
                      <span key={idx} className="inline-flex items-center gap-1 mr-1.5 flex-wrap">
                        <span>{i.qty}× {i.name}</span>
                        {i.discount && Number(i.discount) > 0 ? (
                          <>
                            {i.original_price != null && (
                              <span className="text-[9px] text-muted-foreground line-through">${fmt(Number(i.original_price))}</span>
                            )}
                            <span className="inline-flex items-center px-1 py-0 rounded-full text-[9px] font-black leading-tight"
                              style={{ background: "rgba(251,191,36,0.2)", color: "#a16207", border: "1px solid rgba(251,191,36,0.4)" }}>
                              -{fmt(Number(i.discount))} off
                            </span>
                          </>
                        ) : null}
                      </span>
                    ))}
                  </div>
                  {o.discount_amount != null && Number(o.discount_amount) > 0 && (
                    <div className="mt-0.5 flex items-center gap-1.5 flex-wrap">
                      {o.original_total != null && (
                        <span className="text-[9px] text-muted-foreground line-through">${fmt(Number(o.original_total))}</span>
                      )}
                      <span className="inline-flex items-center px-1.5 py-0.5 rounded-full text-[9px] font-black leading-tight"
                        style={{ background: "rgba(251,191,36,0.2)", color: "#a16207", border: "1px solid rgba(251,191,36,0.4)" }}>
                        -{fmt(Number(o.discount_amount))} off
                      </span>
                    </div>
                  )}
                  <div className="text-xs text-muted-foreground mt-0.5">
                    Paid ${fmt(Number(o.paid))} · Change ${fmt(Number(o.change_given))}
                  </div>
                </div>
                <div className="flex flex-col items-end gap-1 shrink-0">
                  <span className="font-black text-lg text-green-700">+${fmt(Number(o.total))}</span>
                  <div className="flex items-center gap-1">
                    <button
                      onClick={() => setReceiptOrder(o)}
                      className="h-8 w-8 rounded-full flex items-center justify-center active:scale-95 transition"
                      style={{ background: "rgba(59,130,246,0.15)", border: "1px solid rgba(59,130,246,0.4)" }}
                      title="Print receipt"
                    >
                      <Printer className="h-3.5 w-3.5 text-blue-400" />
                    </button>
                    <button
                      onClick={() => onEditOrder && onEditOrder(o)}
                      className="h-8 w-8 rounded-full flex items-center justify-center active:scale-95 transition"
                      style={{ background: "rgba(251,146,60,0.15)", border: "1px solid rgba(251,146,60,0.4)" }}
                      title="Edit this sale"
                    >
                      <Pencil className="h-3.5 w-3.5" style={{ color: "var(--primary)" }} />
                    </button>
                    {isNewest && (
                      <button
                        onClick={() => deleteLatestOrder(o)}
                        disabled={deletingOrderId === o.id}
                        className="h-8 w-8 rounded-full flex items-center justify-center bg-red-600 active:scale-95 transition disabled:opacity-50"
                        title="Delete this sale"
                      >
                        {deletingOrderId === o.id
                          ? <Loader2 className="h-3.5 w-3.5 text-white animate-spin" />
                          : <Trash2 className="h-3.5 w-3.5 text-white" />}
                      </button>
                    )}
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}

      <PaginationBar page={safePage} totalPages={totalPages} total={total} pageCount={pageRecordCount} onPrev={handlePrev} onNext={handleNext} />
      {receiptOrder && (
        <OrderReceiptModal
          order={receiptOrder}
          ownerName={ownerName}
          onClose={() => setReceiptOrder(null)}
        />
      )}
    </div>
  );
}

// ─── Owner Wallet ─────────────────────────────────────────────────────────────
function OwnerWallet({ profile }: { profile: { id: string; wallet_balance: number; cashier_float?: number; role: string; username?: string } }) {
  const { t } = useTranslation();
  const { chainBars } = useChain();
  const chainBarIds = chainBars.map((b) => b.id);
  const { refreshProfile } = useAuth();
  const nav = useNavigate();
  const [activeTab, setActiveTab] = useState<"transactions" | "financials">("transactions");
  const [showStatement, setShowStatement] = useState(false);
  // Derive balance directly from the prop so it updates when refreshProfile() runs
  const balance = Number(profile.wallet_balance);

  // ── Cashier Float ───────────────────────────────────────────────────────────
  const [cashierFloat, setCashierFloat] = useState<number>(Number(profile.cashier_float ?? 0));
  const [floatSetAt, setFloatSetAt] = useState<string | null>((profile as { cashier_float_set_at?: string | null }).cashier_float_set_at ?? null);
  const [showSetFloat, setShowSetFloat] = useState(false);
  const [floatInput, setFloatInput] = useState("");
  const [savingFloat, setSavingFloat] = useState(false);

  // Keep local float in sync when profile refreshes
  useEffect(() => {
    setCashierFloat(Number(profile.cashier_float ?? 0));
    setFloatSetAt((profile as { cashier_float_set_at?: string | null }).cashier_float_set_at ?? null);
  }, [profile.cashier_float, (profile as { cashier_float_set_at?: string | null }).cashier_float_set_at]);

  // ── Float used: sum of cashier_expense txs AFTER the last float reset ──────
  const [floatUsed, setFloatUsed] = useState<number>(0);
  const [receiptOrder, setReceiptOrder] = useState<Order | null>(null);

  const loadFloatUsed = useCallback(async () => {
    // Get all cashier profiles under this owner
    const { data: ownerRow } = await supabase.from("profiles")
      .select("cashier_float_set_at")
      .eq("id", profile.id)
      .single();
    const since: string | null = ownerRow?.cashier_float_set_at ?? null;

    const { data: cashiers } = await supabase.from("profiles").select("id").eq("parent_id", profile.id);
    if (!cashiers || cashiers.length === 0) { setFloatUsed(0); return; }
    const cashierIds = cashiers.map((c: { id: string }) => c.id);

    let query = supabase.from("wallet_transactions")
      .select("amount")
      .in("profile_id", cashierIds)
      .eq("type", "cashier_expense");
    // Only count expenses recorded after the last float reset
    if (since) query = query.gte("created_at", since);

    const { data: expTxs } = await query;
    const used = (expTxs ?? []).reduce((s: number, tx: { amount: number }) => s + Number(tx.amount), 0);
    setFloatUsed(used);
  }, [profile.id]);

  useEffect(() => { loadFloatUsed(); }, [loadFloatUsed]);

  const floatRemaining = cashierFloat > 0 ? Math.max(0, cashierFloat - floatUsed) : 0;

  // Session mode for float update — set before opening numpad
  const [floatSessionMode, setFloatSessionMode] = useState<"same" | "new">("new");

  const handleSetFloat = async () => {
    const val = parseFloat(floatInput);
    if (isNaN(val) || val < 0) { toast.error("Enter a valid amount"); return; }
    setSavingFloat(true);
    const now = new Date().toISOString();

    if (floatSessionMode === "same") {
      // Same Session — add the entered amount to the current float total
      // Does NOT reset float_set_at so the used calculation window stays the same
      const newTotal = cashierFloat + val;
      const { error } = await supabase.from("profiles")
        .update({ cashier_float: newTotal })
        .eq("id", profile.id);
      setSavingFloat(false);
      if (error) { toast.error(error.message); return; }
      setCashierFloat(newTotal);
      setFloatInput("");
      setShowSetFloat(false);
      toast.success(`Float topped up by $${val.toFixed(2)} — total now $${newTotal.toFixed(2)}`);
      setTimeout(() => refreshProfile(), 300);
    } else {
      // New Session (cashier change) — close the current open sub-session and create a new one.
      // This does NOT touch store_session_start — the bar parent session stays open.
      // Reset the cashier float to the new value and stamp a new cashier_float_set_at anchor.

      // Find the current open bar_session to attach the new sub-session to
      const { data: openBarSession } = await supabase.from("store_sessions")
        .select("id").eq("owner_id", profile.id).is("closed_at", null)
        .order("opened_at", { ascending: false }).limit(1).maybeSingle();

      // Close the current open sub-session
      if (openBarSession?.id) {
        await supabase.from("store_sub_sessions")
          .update({ closed_at: now })
          .eq("owner_id", profile.id)
          .eq("store_session_id", openBarSession.id)
          .is("closed_at", null);
        // Insert new sub-session
        await supabase.from("store_sub_sessions").insert({
          owner_id: profile.id,
          store_session_id: openBarSession.id,
          opened_at: now,
          cashier_float: val,
        });
      }

      const { error } = await supabase.from("profiles")
        .update({ cashier_float: val, cashier_float_set_at: now })
        .eq("id", profile.id);
      setSavingFloat(false);
      if (error) { toast.error(error.message); return; }
      setCashierFloat(val);
      setFloatSetAt(now);
      setFloatUsed(0);
      setFloatInput("");
      setShowSetFloat(false);
      toast.success(val === 0 ? "Float cleared" : "New cashier session started — float set to $" + val.toFixed(2));
      setTimeout(() => refreshProfile(), 300);
    }
  };

  // Financial summary state (loaded for hero display)
  const [financialSummary, setFinancialSummary] = useState<{
    initialExpense: number;
    monthlyExpenses: number;
    totalIncome: number;
    totalStockSoldCost: number;
    sessionIncome: number;
    sessionExpense: number;
    sessionStockCost: number;
    stockResaleValue: number;
    stockExpectedProfit: number;
    stockCost: number;
    todayIncome: number;
    todayProfit: number;
    todayStockCost: number;
    todayExpenses: number;
  } | null>(null);
  const [loadingSummary, setLoadingSummary] = useState(true);

  const loadSummary = useCallback(async () => {
    setLoadingSummary(true);

    const barSessionStart: string | null = (profile as any).store_session_start ?? null;
    const barClosedAt: string | null = (profile as any).store_closed_at ?? null;
    const barIsOpen = !!barSessionStart && !barClosedAt;
    const floatSessionStart: string | null = (profile as any).cashier_float_set_at ?? null;

    // Today is the whole time this bar stay is open. It can cross midnight.
    // Close freezes it at store_closed_at. It goes back to zero only when the
    // bar is opened again, which writes a new store_session_start.
    const todayStart: string | null = barSessionStart;
    const todayEnd: string | null = barIsOpen ? null : barClosedAt;

    // Session is the cashier float window, and only while the bar is open.
    // A stale float time from before this open cannot pull older sales in.
    // Close shows $0. Reopen writes a new float time, so the session starts over.
    const sessionStart: string | null = barIsOpen && floatSessionStart
      ? (barSessionStart && floatSessionStart < barSessionStart ? barSessionStart : floatSessionStart)
      : null;

    const [finRes, expRes, productsRes, openBottlesRes, todayOrdersRes, todayNonStockExpRes, sessionOrdersRes, sessionExpenseRes, allOrdersRes, ownerBook] = await Promise.all([
      supabase.from("owner_financials").select("initial_expense").eq("owner_id", profile.id).maybeSingle(),
      supabase.from("owner_expenses").select("amount, description").eq("owner_id", profile.id),
      supabase.from("products").select("id, name, price, cost_price, units_per_item, stock_qty, category").eq("owner_id", profile.id),
      supabase.from("opened_bottles").select("revenue, product_id, products(price)").eq("owner_id", profile.id).eq("status", "open"),
      todayStart
        ? fetchAllPaged<SummaryOrder & { cashier_id?: string | null; created_at?: string }>((from, to) => {
            let q = supabase.from("orders").select("total, items, discount_amount, cashier_id, created_at").eq("owner_id", profile.id)
              .gte("created_at", todayStart);
            if (todayEnd) q = q.lte("created_at", todayEnd);
            return q.range(from, to);
          })
        : Promise.resolve([] as (SummaryOrder & { cashier_id?: string | null; created_at?: string })[]),
      todayStart
        ? fetchAllPaged<{ amount: number; description: string | null }>((from, to) => {
            let q = supabase.from("owner_expenses").select("amount, description").eq("owner_id", profile.id)
              .gt("amount", 0).gte("created_at", todayStart);
            if (todayEnd) q = q.lte("created_at", todayEnd);
            return q.range(from, to);
          })
        : Promise.resolve([] as { amount: number; description: string | null }[]),
      sessionStart
        ? fetchAllPaged<SummaryOrder>((from, to) =>
            supabase.from("orders").select("total, items, discount_amount").eq("owner_id", profile.id)
              .gte("created_at", sessionStart).range(from, to),
          )
        : Promise.resolve([] as SummaryOrder[]),
      sessionStart
        ? fetchAllPaged<{ amount: number; description: string | null }>((from, to) =>
            supabase.from("owner_expenses").select("amount, description").eq("owner_id", profile.id)
              .gt("amount", 0).gte("created_at", sessionStart).range(from, to),
          )
        : Promise.resolve([] as { amount: number; description: string | null }[]),
      fetchAllPaged<SummaryOrder & { cashier_id?: string | null; created_at?: string }>((from, to) =>
        supabase.from("orders").select("total, items, discount_amount, original_total, cashier_id, created_at")
          .eq("owner_id", profile.id).range(from, to),
      ),
      fetchOwnerBookContext(profile.id),
    ]);

    const initialExpense = finRes.data ? Number(finRes.data.initial_expense) : 0;
    const productsForCost = (productsRes.data ?? []) as SummaryProductCost[];
    // Session and Today include manager and cashier sales as soon as they are rung.
    // All Time takes those sales only after the owner clears that person.
    const settled = ordersSettledOnOwner(
      allOrdersRes,
      ownerBook.staffIds,
      ownerBook.staffNames,
      ownerBook.staffRoles,
      ownerBook.clears,
    );
    const allTime = barPeriodSummary(
      settled,
      (expRes.data ?? []) as { amount: number; description: string | null }[],
      productsForCost,
    );
    const totalIncome = allTime.sales;
    const monthlyExpenses = allTime.expenses;
    const totalStockSoldCost = allTime.stockCost;

    const closedStockValue = (productsRes.data ?? []).reduce(
      (s: number, p: { price: number; cost_price: number; stock_qty: number }) => s + Number(p.price) * Number(p.stock_qty), 0
    );
    const closedStockCost = (productsRes.data ?? []).reduce(
      (s: number, p: { price: number; cost_price: number; stock_qty: number }) => s + Number(p.cost_price) * Number(p.stock_qty), 0
    );
    const openBottles = (openBottlesRes.data ?? []) as { revenue: number; products: { price: number } | null }[];
    const openedBottlesNetValue = openBottles.reduce((s, b) => {
      const bottlePrice = b.products ? Number(b.products.price) : 0;
      return s + bottlePrice - Number(b.revenue);
    }, 0);
    const stockResaleValue = closedStockValue + openedBottlesNetValue;
    const stockExpectedProfit = stockResaleValue - closedStockCost;

    const todayPeriod = barPeriodSummary(todayOrdersRes, todayNonStockExpRes, productsForCost);
    const todayIncome = todayPeriod.sales;
    const todayCostFromItems = todayPeriod.stockCost;
    const todayNonStock = todayPeriod.expenses;
    const todayProfit = todayPeriod.net;

    const sessionPeriod = barSessionStart
      ? barPeriodSummary(sessionOrdersRes, sessionExpenseRes, productsForCost)
      : { sales: 0, expenses: 0, stockCost: 0, net: 0, gross: 0, items: [] };
    const sessionIncome = sessionPeriod.sales;
    const sessionExpense = sessionPeriod.expenses;
    const sessionStockCost = sessionPeriod.stockCost;

    setFinancialSummary({ initialExpense, monthlyExpenses, totalIncome, totalStockSoldCost, sessionIncome, sessionExpense, sessionStockCost, stockResaleValue, stockExpectedProfit, stockCost: closedStockCost, todayIncome, todayProfit, todayStockCost: todayCostFromItems, todayExpenses: todayNonStock });
    setLoadingSummary(false);
  }, [profile.id, (profile as any).cashier_float_set_at, (profile as any).store_session_start, (profile as any).store_closed_at]);

  useEffect(() => { loadSummary(); }, [loadSummary]);

  // Clear stale data immediately when switching bars so old bar's data doesn't flash
  useEffect(() => {
    setFinancialSummary(null);
    setLoadingSummary(true);
  }, [profile.id]);

  // Stable ref so the realtime channel never needs to be recreated when loadSummary re-runs
  const loadSummaryRef = useRef(loadSummary);
  useEffect(() => { loadSummaryRef.current = loadSummary; }, [loadSummary]);

  // Stable ref for loadFloatUsed
  const loadFloatUsedRef = useRef(loadFloatUsed);
  useEffect(() => { loadFloatUsedRef.current = loadFloatUsed; }, [loadFloatUsed]);

  // Realtime — one stable channel, never torn down on data refresh
  useEffect(() => {
    const ch = supabase
      .channel(`wallet-summary-${profile.id}`)
      // Any order (owner or cashier sale) → income + stock changes
      .on("postgres_changes", { event: "*", schema: "public", table: "orders", filter: `owner_id=eq.${profile.id}` }, () => loadSummaryRef.current())
      // Wallet transactions: transfers_in, credit_payments → income changes
      .on("postgres_changes", { event: "*", schema: "public", table: "wallet_transactions", filter: `profile_id=eq.${profile.id}` }, () => loadSummaryRef.current())
      // Expenses added/removed → expenses + net profit cards
      .on("postgres_changes", { event: "*", schema: "public", table: "owner_expenses", filter: `owner_id=eq.${profile.id}` }, () => loadSummaryRef.current())
      // Stock added/removed/updated → stock resale + expected profit cards
      .on("postgres_changes", { event: "*", schema: "public", table: "products", filter: `owner_id=eq.${profile.id}` }, () => loadSummaryRef.current())
      // Opened/finished bottles → stock resale value changes
      .on("postgres_changes", { event: "*", schema: "public", table: "opened_bottles", filter: `owner_id=eq.${profile.id}` }, () => loadSummaryRef.current())
      // Profile updates (store_session_start, cashier_float_set_at) → session/today cards re-calculate
      .on("postgres_changes", { event: "UPDATE", schema: "public", table: "profiles", filter: `id=eq.${profile.id}` }, () => loadSummaryRef.current())
      .subscribe();
    return () => { supabase.removeChannel(ch); };
  }, [profile.id]);

  // Realtime — watch all wallet_transactions for cashier_expense type to update float remaining
  useEffect(() => {
    const ch = supabase
      .channel(`float-used-${profile.id}`)
      .on("postgres_changes", { event: "*", schema: "public", table: "wallet_transactions" }, () => loadFloatUsedRef.current())
      .subscribe();
    return () => { supabase.removeChannel(ch); };
  }, [profile.id]);

  const totalExpenses = financialSummary ? financialSummary.monthlyExpenses : 0;
  const totalIncome = financialSummary ? financialSummary.totalIncome : balance;
  const totalStockSoldCost = financialSummary ? financialSummary.totalStockSoldCost : 0;
  const sessionIncome = financialSummary ? financialSummary.sessionIncome : 0;
  const sessionExpense = financialSummary ? financialSummary.sessionExpense : 0;
  const sessionStockCost = financialSummary ? financialSummary.sessionStockCost : 0;
  const barSessionStart: string | null = (profile as any).store_session_start ?? null;
  const barIsOpenWallet = !!barSessionStart && !((profile as any).store_closed_at);
  const todayIncome = financialSummary ? financialSummary.todayIncome : 0;
  const todayProfit = financialSummary ? financialSummary.todayProfit : 0;
  const netProfit = totalIncome - totalExpenses;
  const stockResaleValue = financialSummary ? financialSummary.stockResaleValue : 0;
  const stockExpectedProfit = financialSummary ? financialSummary.stockExpectedProfit : 0;
  const stockCost = financialSummary ? financialSummary.stockCost : 0;
  const todayStockCost = financialSummary ? financialSummary.todayStockCost : 0;
  const todayExpenses = financialSummary ? financialSummary.todayExpenses : 0;
  const hasFinancials = financialSummary !== null && financialSummary.monthlyExpenses > 0;

  // ── Edit order handler — stores order in localStorage then navigates to register ──
  const [editingOrder, setEditingOrder] = useState<Order | null>(null);

  const handleOwnerEditOrder = (o: Order) => {
    const editPayload = {
      orderId: o.id,
      createdAt: o.created_at,
      items: o.items,
      originalTotal: o.total,
      paid: o.paid,
      changeGiven: o.change_given,
      discountAmount: o.discount_amount ?? 0,
      orderNumber: o.order_number ?? undefined,
      type: "cash" as const,
    };
    localStorage.setItem(`pospro-edit-order-${profile.id}`, JSON.stringify(editPayload));
    nav("/register");
  };

  // ── Edit credit charge handler for owner wallet ──
  const handleOwnerEditCreditCharge = async (tx: WalletTx) => {
    if (!tx.order_id) { toast.error("This credit sale cannot be edited (no order reference)"); return; }
    const { data: order, error } = await supabase
      .from("orders")
      .select("id, items, total, paid, change_given, discount_amount, created_at")
      .eq("id", tx.order_id)
      .single();
    if (error || !order) { toast.error("Could not load order details"); return; }
    const editPayload = {
      orderId: order.id,
      createdAt: order.created_at,
      items: order.items,
      originalTotal: Number(order.total),
      paid: Number(order.paid),
      changeGiven: Number(order.change_given),
      discountAmount: Number(order.discount_amount ?? 0),
      type: "credit" as const,
      creditTxId: tx.id,
    };
    localStorage.setItem(`pospro-edit-order-${profile.id}`, JSON.stringify(editPayload));
    nav("/register");
  };

  return (
    <div className="space-y-5 pt-3" style={{ background: "#ffffff", minHeight: "100%" }}>

      {/* ── Hero 1: Today’s stats ──────────────────────────────────────────────────────────── */}
      {/* ── Hero 3: Float ─────────────────────────────────────── */}
      <section className="rounded-3xl px-4 py-3 relative overflow-hidden"
        style={{ background: "var(--gradient-hero)", boxShadow: "var(--shadow-glow)" }}>
        <div className="absolute -right-8 -bottom-8 h-36 w-36 rounded-full bg-white/10 blur-2xl" />
        <div className="relative space-y-3">
          <div className="flex gap-3 items-stretch">
            <button
              onClick={() => { setFloatInput(""); setShowSetFloat(true); }}
              className="shrink-0 w-24 rounded-2xl font-black text-[11px] leading-tight active:scale-95 transition flex items-center justify-center text-center px-2 py-3"
              style={{ background: "rgba(255,255,255,0.18)", color: "#ffffff", border: "2px solid #3b82f6", backdropFilter: "blur(4px)" }}>
              {cashierFloat > 0 ? "Update\nFloat" : "Set\nFloat"}
            </button>
            <div className="flex-1 flex flex-col justify-center gap-0.5 rounded-2xl px-4 py-2"
              style={{ background: "#e0f2fe", border: cashierFloat > 0 ? "1px solid #7dd3fc" : "1px solid #bae6fd" }}>
              {cashierFloat > 0 ? (
                <>
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[10px] sm:text-xs font-semibold" style={{ color: "rgba(60,60,60,0.65)" }}>{t("established", "Set")}</span>
                    <span className="font-black text-sm sm:text-base" style={{ color: "#a16207" }}>${fmt(cashierFloat)}</span>
                  </div>
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[10px] sm:text-xs font-semibold" style={{ color: "rgba(60,60,60,0.65)" }}>{t("remain", "Remain")}</span>
                    <span className="font-black text-sm sm:text-base" style={{ color: floatRemaining > 0 ? "#15803d" : "#b91c1c" }}>${fmt(floatRemaining)}</span>
                  </div>
                </>
              ) : (
                <span className="font-black text-sm" style={{ color: "rgba(15,40,80,0.35)" }}>—</span>
              )}
            </div>
          </div>
        </div>
      </section>

      {/* ── Hero 1: Session stats ──────────────────────────────────────────── */}
      <section className="rounded-3xl p-4 relative overflow-hidden space-y-3"
        style={{ background: "var(--gradient-hero)", boxShadow: "var(--shadow-glow)" }}>
        <div className="absolute -right-10 -top-10 h-40 w-40 rounded-full bg-white/10 blur-2xl" />
        <div className="relative">
          <div className="flex items-center justify-between mb-3">
            <div className="flex items-center gap-2 text-sm font-medium" style={{ color: "rgba(0,0,0,0.75)" }}>
              <WalletIcon className="h-4 w-4" /> {t("period_session", "Session")}
            </div>
          </div>
          {loadingSummary ? (
            <div className="grid grid-cols-2 gap-2">{[0,1,2,3].map(i=><div key={i} className="rounded-2xl h-16 bg-white/10 animate-pulse"/>)}</div>
          ) : (
            <div className="space-y-2">
              {/* Row 1 — Session Sales / Session Stock Cost / Session Gross Profit */}
              <div className="grid grid-cols-3 gap-2">
                <div className="rounded-2xl p-2.5 flex flex-col gap-0.5 text-center" style={{ background: "#ffffff" }}>
                  <div className="text-[9px] font-semibold leading-tight" style={{ color: "rgba(60,60,60,0.65)" }}>{t("session_sales", "Session\nSales")}</div>
                  <div className="font-black text-xs" style={{ color: barIsOpenWallet ? "#0ea5e9" : "rgba(15,40,80,0.35)" }}>
                    {barIsOpenWallet ? `$${fmt(sessionIncome)}` : "$0.00"}
                  </div>
                </div>
                <div className="rounded-2xl p-2.5 flex flex-col gap-0.5 text-center" style={{ background: "#ffffff" }}>
                  <div className="text-[9px] font-semibold leading-tight" style={{ color: "rgba(60,60,60,0.65)" }}>{t("session_stock_cost", "Session\nStock Cost")}</div>
                  <div className="font-black text-xs" style={{ color: barIsOpenWallet ? "#b91c1c" : "rgba(15,40,80,0.35)" }}>
                    {barIsOpenWallet ? `$${fmt(sessionStockCost)}` : "$0.00"}
                  </div>
                </div>
                <div className="rounded-2xl p-2.5 flex flex-col gap-0.5 text-center" style={{ background: "#ffffff" }}>
                  <div className="text-[9px] font-semibold leading-tight" style={{ color: "rgba(60,60,60,0.65)" }}>{t("session_gross", "Session\nProfit")}</div>
                  {(() => {
                    const sgp = sessionIncome - sessionStockCost;
                    return (
                      <div className="font-black text-xs" style={{ color: !barIsOpenWallet ? "rgba(15,40,80,0.35)" : sgp >= 0 ? "#0ea5e9" : "#e11d48" }}>
                        {barIsOpenWallet ? `${sgp >= 0 ? "+" : ""}$${fmt(sgp)}` : "$0.00"}
                      </div>
                    );
                  })()}
                </div>
              </div>
              {/* Row 2 — Session Expenses / Session Net Profit */}
              <div className="grid grid-cols-2 gap-2">
                <div className="rounded-2xl p-2.5 flex flex-col gap-0.5 text-center" style={{ background: "#ffffff" }}>
                  <div className="text-[9px] font-semibold leading-tight" style={{ color: "rgba(60,60,60,0.65)" }}>{t("session_expenses", "Session\nExpenses")}</div>
                  <div className="font-black text-xs" style={{ color: "#b45309" }}>
                    {barIsOpenWallet ? `$${fmt(sessionExpense)}` : "$0.00"}
                  </div>
                </div>
                <div className="rounded-2xl p-2.5 flex flex-col gap-0.5 text-center" style={{ background: "#ffffff" }}>
                  <div className="text-[9px] font-semibold leading-tight" style={{ color: "rgba(60,60,60,0.65)" }}>{t("session_net", "Session\nNet Profit")}</div>
                  {(() => {
                    const sgp = sessionIncome - sessionStockCost;
                    const snp = sgp - sessionExpense;
                    return (
                      <div className="font-black text-xs" style={{ color: !barIsOpenWallet ? "rgba(15,40,80,0.35)" : snp >= 0 ? "#0ea5e9" : "#e11d48" }}>
                        {barIsOpenWallet ? `${snp >= 0 ? "+" : ""}$${fmt(snp)}` : "$0.00"}
                      </div>
                    );
                  })()}
                </div>
              </div>
            </div>
          )}
        </div>
      </section>

      {/* ── Hero 2: Today ── */}
      <section className="rounded-3xl p-4 relative overflow-hidden space-y-3"
        style={{ background: "var(--gradient-hero)", boxShadow: "var(--shadow-glow)" }}>
        <div className="absolute -left-10 -bottom-10 h-40 w-40 rounded-full bg-white/10 blur-2xl" />
        <div className="relative">
          <div className="flex items-center gap-2 text-sm font-medium mb-3" style={{ color: "rgba(0,0,0,0.75)" }}>
            <WalletIcon className="h-4 w-4" /> {t("period_today", "Today")}
          </div>
          {loadingSummary ? (
            <div className="grid grid-cols-2 gap-2">{[0,1,2,3].map(i=><div key={i} className="rounded-2xl h-16 bg-white/10 animate-pulse"/>)}</div>
          ) : (
            <div className="space-y-2">
              {/* Row 1 — Today's Sales / Today's Stock Cost / Today's Gross Profit */}
              <div className="grid grid-cols-3 gap-2">
                <div className="rounded-2xl p-2.5 flex flex-col gap-0.5 text-center" style={{ background: "#ffffff" }}>
                  <div className="text-[9px] font-semibold leading-tight" style={{ color: "rgba(60,60,60,0.65)" }}>{t("today_sales", "Today's\nSales")}</div>
                  <div className="font-black text-xs" style={{ color: "#15803d" }}>${fmt(todayIncome)}</div>
                </div>
                <div className="rounded-2xl p-2.5 flex flex-col gap-0.5 text-center" style={{ background: "#ffffff" }}>
                  <div className="text-[9px] font-semibold leading-tight" style={{ color: "rgba(60,60,60,0.65)" }}>{t("today_stock_cost", "Today's\nStock Cost")}</div>
                  <div className="font-black text-xs" style={{ color: "#b91c1c" }}>
                    {todayStockCost > 0 ? `$${fmt(todayStockCost)}` : "$0.00"}
                  </div>
                </div>
                <div className="rounded-2xl p-2.5 flex flex-col gap-0.5 text-center" style={{ background: "#ffffff" }}>
                  <div className="text-[9px] font-semibold leading-tight" style={{ color: "rgba(60,60,60,0.65)" }}>{t("today_gross", "Today's\nProfit")}</div>
                  {(() => {
                    const tgp = todayIncome - todayStockCost;
                    return (
                      <div className="font-black text-xs" style={{ color: tgp >= 0 ? "#15803d" : "#b91c1c" }}>
                        {tgp >= 0 ? "+" : ""}${fmt(tgp)}
                      </div>
                    );
                  })()}
                </div>
              </div>
              {/* Row 2 — Today's Expenses / Today's Net Profit */}
              <div className="grid grid-cols-2 gap-2">
                <div className="rounded-2xl p-2.5 flex flex-col gap-0.5 text-center" style={{ background: "#ffffff" }}>
                  <div className="text-[9px] font-semibold leading-tight" style={{ color: "rgba(60,60,60,0.65)" }}>{t("today_expenses", "Today's\nExpenses")}</div>
                  <div className="font-black text-xs" style={{ color: "#b45309" }}>
                    {todayExpenses > 0 ? `$${fmt(todayExpenses)}` : "$0.00"}
                  </div>
                </div>
                <div className="rounded-2xl p-2.5 flex flex-col gap-0.5 text-center" style={{ background: "#ffffff" }}>
                  <div className="text-[9px] font-semibold leading-tight" style={{ color: "rgba(60,60,60,0.65)" }}>{t("today_net", "Today's\nNet Profit")}</div>
                  {(() => {
                    const tgp = todayIncome - todayStockCost;
                    const tnp = tgp - todayExpenses;
                    return (
                      <div className="font-black text-xs" style={{ color: tnp >= 0 ? "#15803d" : "#b91c1c" }}>
                        {tnp >= 0 ? "+" : ""}${fmt(tnp)}
                      </div>
                    );
                  })()}
                </div>
              </div>
            </div>
          )}
        </div>
      </section>

      {/* ── Hero 2: Running totals + stock ──────────────────────────────────────── */}
      <section className="rounded-3xl p-4 relative overflow-hidden"
        style={{ background: "var(--gradient-hero)", boxShadow: "var(--shadow-glow)" }}>
        <div className="absolute -left-8 -bottom-8 h-36 w-36 rounded-full bg-white/10 blur-2xl" />
        <div className="relative">
          <div className="flex items-center justify-between gap-2 text-sm font-medium mb-3" style={{ color: "rgba(0,0,0,0.75)" }}>
            <div className="flex items-center gap-2">
              <WalletIcon className="h-4 w-4" /> {t("period_all_time", "All Time")}
            </div>
            <button onClick={() => setShowStatement(true)}
              className="flex items-center gap-1.5 px-3 py-1.5 rounded-xl active:scale-95 transition text-xs font-black"
              style={{ background: "#bae6fd", color: "#0c4a6e" }}>
              <FileText className="h-3.5 w-3.5" /> {t("statement", "Statement")}
            </button>
          </div>
          {loadingSummary ? (
            <div className="grid grid-cols-2 gap-2">{[0,1,2,3].map(i=><div key={i} className="rounded-2xl h-16 bg-white/10 animate-pulse"/>)}</div>
          ) : (
            <div className="space-y-2">
              {/* Row 1 — Total Cash Sales / Total Stock Cost / Gross Sales Profit */}
              <div className="grid grid-cols-3 gap-2">
                <div className="rounded-2xl p-2.5 flex flex-col gap-0.5 text-center" style={{ background: "#ffffff" }}>
                  <div className="text-[9px] font-semibold leading-tight" style={{ color: "rgba(60,60,60,0.65)" }}>{t("alltime_sales", "Total\nSales")}</div>
                  <div className="font-black text-xs" style={{ color: "#15803d" }}>${fmt(totalIncome)}</div>
                </div>
                <div className="rounded-2xl p-2.5 flex flex-col gap-0.5 text-center" style={{ background: "#ffffff" }}>
                  <div className="text-[9px] font-semibold leading-tight" style={{ color: "rgba(60,60,60,0.65)" }}>{t("alltime_stock_cost", "Total\nStock Cost")}</div>
                  <div className="font-black text-xs" style={{ color: "#b91c1c" }}>
                    ${fmt(totalStockSoldCost)}
                  </div>
                </div>
                <div className="rounded-2xl p-2.5 flex flex-col gap-0.5 text-center" style={{ background: "#ffffff" }}>
                  <div className="text-[9px] font-semibold leading-tight" style={{ color: "rgba(60,60,60,0.65)" }}>{t("alltime_gross", "Total\nProfit")}</div>
                  {(() => {
                    const gsp = totalIncome - totalStockSoldCost;
                    return (
                      <div className="font-black text-xs" style={{ color: gsp >= 0 ? "#15803d" : "#b91c1c" }}>
                        {gsp >= 0 ? "+" : ""}${fmt(gsp)}
                      </div>
                    );
                  })()}
                </div>
              </div>
              {/* Row 2 — Total Expense / Total Net Profit */}
              <div className="grid grid-cols-2 gap-2">
                <div className="rounded-2xl p-2.5 flex flex-col gap-0.5 text-center" style={{ background: "#ffffff" }}>
                  <div className="text-[9px] font-semibold leading-tight" style={{ color: "rgba(60,60,60,0.65)" }}>{t("alltime_expenses", "Total\nExpenses")}</div>
                  <div className="font-black text-xs" style={{ color: "#b45309" }}>
                    ${fmt(totalExpenses)}
                  </div>
                </div>
                <div className="rounded-2xl p-2.5 flex flex-col gap-0.5 text-center" style={{ background: "#ffffff" }}>
                  <div className="text-[9px] font-semibold leading-tight" style={{ color: "rgba(60,60,60,0.65)" }}>{t("alltime_net", "Total\nNet Profit")}</div>
                  {(() => {
                    const tnp = totalIncome - totalStockSoldCost - totalExpenses;
                    return (
                      <div className="font-black text-xs" style={{ color: tnp >= 0 ? "#15803d" : "#b91c1c" }}>
                        {tnp >= 0 ? "+" : ""}${fmt(tnp)}
                      </div>
                    );
                  })()}
                </div>
              </div>
              {/* Row 3 — Total Stock Value / Total Stock Cost / Total Stock Profit */}
              <div className="grid grid-cols-3 gap-2">
                <div className="rounded-2xl p-2.5 flex flex-col gap-0.5 text-center" style={{ background: "#ffffff" }}>
                  <div className="text-[9px] font-semibold leading-tight" style={{ color: "rgba(60,60,60,0.65)" }}>{t("stock_value", "Current\nStock Value")}</div>
                  <div className="font-black text-xs" style={{ color: "#15803d" }}>
                    ${fmt(stockResaleValue)}
                  </div>
                </div>
                <div className="rounded-2xl p-2.5 flex flex-col gap-0.5 text-center" style={{ background: "#ffffff" }}>
                  <div className="text-[9px] font-semibold leading-tight" style={{ color: "rgba(60,60,60,0.65)" }}>{t("stock_cost_current", "Current\nStock Cost")}</div>
                  <div className="font-black text-xs" style={{ color: "#b91c1c" }}>
                    ${fmt(stockCost)}
                  </div>
                </div>
                <div className="rounded-2xl p-2.5 flex flex-col gap-0.5 text-center" style={{ background: "#ffffff" }}>
                  <div className="text-[9px] font-semibold leading-tight" style={{ color: "rgba(60,60,60,0.65)" }}>{t("stock_profit", "Current\nStock Profit")}</div>
                  <div className="font-black text-xs" style={{ color: stockExpectedProfit >= 0 ? "#15803d" : "#b91c1c" }}>
                    {stockExpectedProfit >= 0 ? "+" : ""}${fmt(Math.abs(stockExpectedProfit))}
                  </div>
                </div>
              </div>
            </div>
          )}
        </div>
      </section>

      {/* ── Tabs ─────────────────────────────────────────────────────────── */}
      <div className="flex rounded-2xl border border-border overflow-hidden" style={{ background: "var(--gradient-card)" }}>
        <button
          onClick={() => setActiveTab("transactions")}
          className={`flex-1 flex items-center justify-center gap-2 py-3 text-sm font-black transition ${
            activeTab === "transactions"
              ? "bg-primary text-primary-foreground"
              : "text-muted-foreground hover:text-foreground"
          }`}>
          <List className="h-4 w-4" /> {t("transactions_tab", "Transactions")}
        </button>
        <button
          onClick={() => setActiveTab("financials")}
          className={`flex-1 flex items-center justify-center gap-2 py-3 text-sm font-black transition ${
            activeTab === "financials"
              ? "bg-primary text-primary-foreground"
              : "text-muted-foreground hover:text-foreground"
          }`}>
          <BarChart3 className="h-4 w-4" /> {t("finances_tab", "Finances")}
        </button>
      </div>

      {/* ── Tab content ──────────────────────────────────────────────────── */}
      {activeTab === "transactions" ? (
        <TransactionsTab profile={profile} ownerName={profile.username ?? "Store"} onDeleted={loadSummary} onEditOrder={(o) => setEditingOrder(o)} onEditCreditCharge={handleOwnerEditCreditCharge} />
      ) : (
        <FinancialsTab
          ownerId={profile.id}
          ownerWalletBalance={profile.wallet_balance}
          totalIncome={totalIncome}
          onDataChange={() => { loadSummary(); loadFloatUsed(); refreshProfile(); }}
          barSessionStart={(profile as any).store_session_start ?? null}
          barClosedAt={(profile as any).store_closed_at ?? null}
        />
      )}

      {showStatement && (
        <OwnerStatement profile={profile} onClose={() => setShowStatement(false)} chainBarIds={chainBarIds} />
      )}

      {/* Set / Update Float numpad */}
      {showSetFloat && (
        <NumPad
          label={cashierFloat > 0 ? "Update Cashier Float" : "Set Cashier Float"}
          value={floatInput}
          onChange={setFloatInput}
          onCancel={() => { setShowSetFloat(false); setFloatInput(""); setFloatSessionMode("new"); }}
          onDone={handleSetFloat}
          confirmLabel={savingFloat ? "Saving…" : cashierFloat > 0 ? "Update Float" : "Set Float"}
          sessionType={cashierFloat > 0 ? floatSessionMode : undefined}
          onSessionChange={cashierFloat > 0 ? setFloatSessionMode : undefined}
        />
      )}
      {editingOrder && (
        <EditSaleModal
          order={editingOrder}
          onClose={() => setEditingOrder(null)}
          onConfirm={() => { const o = editingOrder; setEditingOrder(null); handleOwnerEditOrder(o); }}
        />
      )}
      {receiptOrder && (
        <OrderReceiptModal
          order={receiptOrder}
          ownerName={profile.username ?? "Store"}
          onClose={() => setReceiptOrder(null)}
        />
      )}
    </div>
  );
}

// ─── Page Entry Point ─────────────────────────────────────────────────────────
export default function WalletPage() {
  const { profile } = useAuth();
  const { effectiveOwnerId, activeBar } = useChain();
  if (!profile) return null;
  // For chain owners, use the active bar's id AND bar name so PDFs/queries are scoped to that bar
  const walletProfile = profile.role === "owner"
    ? { ...profile, id: effectiveOwnerId(profile.id), username: activeBar?.bar_name ?? profile.username }
    : profile;
  if (walletProfile.role === "owner") return <OwnerWallet profile={walletProfile} />;
  return <CashierWallet profile={walletProfile} />;
}






