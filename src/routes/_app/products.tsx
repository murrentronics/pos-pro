import { createFileRoute } from "@tanstack/react-router";
import React, { useCallback, useEffect, useRef, useState } from "react";
import { Camera, Download, FileUp, ImagePlus, Plus, Trash2, Loader2, X, ChevronLeft, Pencil, ListChecks, CheckCircle2 } from "lucide-react";
import { useAuth } from "@/lib/auth";
import { useChain } from "@/lib/ChainContext";
import { useTranslation } from "@/lib/i18n";
import { supabase } from "@/integrations/supabase/client";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useImageCache } from "@/lib/useImageCache";
import { productImageUrl } from "@/lib/imageUrl";
import { Label } from "@/components/ui/label";
import { toast } from "sonner";
import { categoryIcon } from "@/lib/categories";
import { useConfirm } from "@/components/ui/confirm-dialog";
import { SupplierNameField } from "@/components/SupplierNameField";
import { rememberSupplier } from "@/lib/suppliers";
import { listPurchaseOrders, savePurchaseOrder, type PurchaseOrderLine, type PurchaseOrderTemplate } from "@/lib/purchaseOrders";
import { buildProductsExportCsv, csvBatchTotal, extractProductsFromCsv } from "@/lib/csvProductImport";
import { downloadText } from "@/lib/download";

/** Money to the cent. Unit cost stays at 6 decimals so qty × cost rounds back to the amount paid. */
function money(n: number): number {
  return Math.round((n + Number.EPSILON) * 100) / 100;
}
function unitCost(n: number): number {
  return Math.round((n + Number.EPSILON) * 1e6) / 1e6;
}
import { playBeep } from "@/lib/playBeep";
import { useNumpadKeyboard } from "@/lib/useNumpadKeyboard";
import {
  Dialog, DialogContent, DialogHeader, DialogTitle,
} from "@/components/ui/dialog";
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent,
  AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle, AlertDialogTrigger,
} from "@/components/ui/alert-dialog";

// Keep BottleVariation for backward-compat with existing DB rows
type BottleVariation = {
  key: string;
  label: string;
  units_consumed: number;
  price: number;
};

type Product = {
  id: string;
  name: string;
  price: number;
  cost_price: number;
  units_per_item: number;
  bottle_variations: BottleVariation[] | null;
  image_url: string | null;
  category?: string;
  stock_qty: number;
  sort_order: number;
  stock_qty_undo: number | null;
  stock_qty_undo_saved: number | null;
  stock_last_expense_id: string | null;
  barcode?: string | null;
  supplier_name?: string | null;
};

/** Negative stock expense. Unpaid source bills stay on the supplier list and this credit reduces amount owing. */
async function insertRevertedStockExpense(opts: {
  ownerId: string;
  productName: string;
  qty: number;
  amount: number;
  supplierName?: string | null;
  expenseId?: string | null;
  expenseDate: string;
}): Promise<string | null> {
  const amount = money(opts.amount);
  if (opts.qty <= 0 || amount <= 0) return null;

  let supplier = (opts.supplierName ?? "").trim();
  let unpaid = false;
  if (opts.expenseId) {
    const { data } = await supabase
      .from("owner_expenses")
      .select("supplier_name, is_paid")
      .eq("id", opts.expenseId)
      .maybeSingle();
    if (data) {
      const fromBill = (data.supplier_name ?? "").trim();
      if (fromBill) supplier = fromBill;
      unpaid = data.is_paid === false;
    }
  }

  const { error } = await supabase.from("owner_expenses").insert({
    owner_id: opts.ownerId,
    amount: -amount,
    description: `Reverted Stock Expense\n${opts.productName} ×${opts.qty} reverted`,
    expense_date: opts.expenseDate,
    supplier_name: supplier || null,
    is_paid: !unpaid,
  });
  return error ? error.message : null;
}

// ─── Revert Stock Modal ───────────────────────────────────────────────────────
function RevertStockModal({
  productName,
  productId,
  ownerId,
  currentQty,
  costPrice,
  supplierName,
  expenseId,
  onClose,
  onSaved,
}: {
  productName: string;
  productId: string;
  ownerId: string;
  currentQty: number;
  costPrice: number;
  supplierName?: string | null;
  expenseId?: string | null;
  onClose: () => void;
  onSaved: (newQty: number) => void;
}) {
  const [inputVal, setInputVal] = useState("");
  const [busy, setBusy] = useState(false);
  const [batchPaid, setBatchPaid] = useState<{ added: number; total: number } | null>(null);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      const { data: prod } = await supabase
        .from("products")
        .select("stock_qty_undo, stock_last_expense_id")
        .eq("id", productId)
        .maybeSingle();
      const beforeQty = Number((prod as { stock_qty_undo?: number | null } | null)?.stock_qty_undo ?? NaN);
      const lastExpenseId = (prod as { stock_last_expense_id?: string | null } | null)?.stock_last_expense_id;
      if (!lastExpenseId) return;
      const { data: exp } = await supabase
        .from("owner_expenses")
        .select("description")
        .eq("id", lastExpenseId)
        .maybeSingle();
      const line = String((exp as { description?: string | null } | null)?.description ?? "")
        .split("\n")
        .find((l) => l.startsWith(`${productName} ×`) || l.startsWith(`${productName}×`));
      const match = line?.match(/×(\d+).*?total\s*\$([0-9]+(?:\.[0-9]+)?)/);
      const added = match ? Number(match[1]) : 0;
      const total = match ? Number(match[2]) : 0;
      const fromThatBatch = beforeQty === 0 || (!Number.isFinite(beforeQty) && currentQty <= added) || currentQty === added;
      if (!cancelled && added > 0 && total > 0 && fromThatBatch) setBatchPaid({ added, total });
    })();
    return () => { cancelled = true; };
  }, [productId, productName, currentQty]);

  const parsed   = parseInt(inputVal, 10);
  const removeQty = isNaN(parsed) ? 0 : Math.min(Math.max(parsed, 0), currentQty);
  const newQty    = currentQty - removeQty;
  const isValid   = !isNaN(parsed) && parsed > 0 && parsed <= currentQty;

  const NUMPAD_KEYS = ["1","2","3","4","5","6","7","8","9","","0","⌫"];

  const handleKey = (k: string) => {
    if (k === "⌫") { setInputVal((v) => v.slice(0, -1)); return; }
    const next = inputVal + k;
    const n = parseInt(next, 10);
    if (n > currentQty) return; // can't exceed current
    setInputVal(next);
  };

  useNumpadKeyboard({
    enabled: true,
    allowDecimal: false,
    onKey: handleKey,
    onEnter: () => { void handleConfirm(); },
  });

  const handleConfirm = async () => {
    if (!isValid) return;
    setBusy(true);

    const today = new Date().toISOString().split("T")[0];
    // Prefer the exact dollars paid on the last batch. A 2-decimal unit cost
    // ($20 / 48 stored as $0.42) refunds $20.16 and leaves the totals a few cents off.
    const refundAmount = batchPaid
      ? money((batchPaid.total * removeQty) / batchPaid.added)
      : money(costPrice * removeQty);

    if (refundAmount > 0) {
      const expErr = await insertRevertedStockExpense({
        ownerId,
        productName,
        qty: removeQty,
        amount: refundAmount,
        supplierName,
        expenseId,
        expenseDate: today,
      });
      if (expErr) { toast.error(expErr); setBusy(false); return; }
    }

    // Update the product stock_qty via RPC — does NOT sync stock_check_actuals
    // because this is a manual correction, not a real stock movement
    const { error } = await supabase.rpc("revert_stock_qty", {
      p_product_id: productId,
      p_new_qty: newQty,
      p_owner_id: ownerId,
    });

    setBusy(false);
    if (error) { toast.error(error.message); return; }

    toast.success(`Reverted ${removeQty}× ${productName} — stock now ${newQty}`);
    onSaved(newQty);
  };

  return (
    <div
      className="fixed inset-0 z-[70] flex items-end justify-center bg-black/70 backdrop-blur-sm"
      onClick={onClose}
    >
      <div
        className="w-full max-w-sm rounded-t-3xl border border-border shadow-2xl overflow-hidden"
        style={{ background: "var(--gradient-card)" }}
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="flex items-center justify-between px-5 pt-5 pb-3">
          <div>
            <span className="text-base font-black">Revert Stock</span>
            <p className="text-xs text-muted-foreground mt-0.5 truncate max-w-[220px]">{productName}</p>
          </div>
          <button
            onClick={onClose}
            className="h-8 w-8 rounded-full flex items-center justify-center bg-muted hover:bg-muted/80 transition"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Stats row */}
        <div className="mx-5 mb-4 grid grid-cols-3 gap-2">
          <div className="px-3 py-2 rounded-xl bg-muted/30 text-center">
            <div className="text-xs text-muted-foreground">Current</div>
            <div className="text-xl font-black">{currentQty}</div>
          </div>
          <div className="px-3 py-2 rounded-xl bg-muted/30 text-center border border-red-500/30">
            <div className="text-xs text-muted-foreground">Remove</div>
            <div className="text-xl font-black text-red-700">−{removeQty}</div>
          </div>
          <div className="px-3 py-2 rounded-xl bg-muted/30 text-center">
            <div className="text-xs text-muted-foreground">New Total</div>
            <div className="text-xl font-black text-green-700">{newQty}</div>
          </div>
        </div>

        {/* Display */}
        <div className="mx-5 mb-3 h-14 rounded-2xl flex items-center justify-center border border-border bg-background/60">
          {inputVal
            ? <span className="text-3xl font-black text-red-700">−{inputVal}</span>
            : <span className="text-base text-muted-foreground font-semibold">Enter qty to remove</span>
          }
        </div>

        {/* Info line */}
        <p className="text-center text-xs text-muted-foreground mb-3 px-5">
          Max removable: <span className="font-black text-foreground">{currentQty}</span>
          {costPrice > 0 && removeQty > 0 && (
            <> · Refund: <span className="font-black" style={{ color: "#15803d" }}>+${(batchPaid ? money((batchPaid.total * removeQty) / batchPaid.added) : money(costPrice * removeQty)).toFixed(2)}</span></>
          )}
        </p>

        {/* Numpad */}
        <div className="px-5 pb-2">
          <div className="grid grid-cols-3 gap-2">
            {NUMPAD_KEYS.map((k, i) => (
              k === "" ? (
                <div key={i} />
              ) : (
                <button
                  key={i}
                  type="button"
                  onClick={() => handleKey(k)}
                  className="h-14 rounded-2xl flex items-center justify-center font-black text-xl transition active:scale-95"
                  style={{
                    background: k === "⌫" ? "rgba(220,38,38,0.15)" : "rgba(255,255,255,0.06)",
                    border: "1px solid rgba(255,255,255,0.08)",
                    color: k === "⌫" ? "#b91c1c" : "var(--foreground)",
                  }}
                >
                  {k === "⌫" ? "⌫" : k}
                </button>
              )
            ))}
          </div>
        </div>

        {/* Confirm button */}
        <div className="px-5 pb-6 pt-3">
          <button
            onClick={handleConfirm}
            disabled={busy || !isValid}
            className="w-full rounded-2xl font-black text-base text-white transition active:scale-[0.98] disabled:opacity-40 flex items-center justify-center gap-2 py-4"
            style={{ background: isValid ? "linear-gradient(135deg,#dc2626,#b91c1c)" : "rgba(220,38,38,0.3)" }}
          >
            {busy
              ? <Loader2 className="h-4 w-4 animate-spin" />
              : `Revert ${removeQty > 0 ? removeQty + "×" : ""} → ${newQty} remaining`}
          </button>
        </div>
      </div>
    </div>
  );
}

// ─── Stock Qty Numberpad Modal ────────────────────────────────────────────────
// ── Stock button definitions ─────────────────────────────────────────────────
const STOCK_BTNS = [
  { qty: 30 }, { qty: 24 }, { qty: 12 },
  { qty: 10 }, { qty: 6  }, { qty: 1  },
];

function StockNumpad({ productId, productName, supplierName: initialSupplier, ownerId, currentQty, costPrice, stockQtyUndo, stockQtyUndoSaved, lastExpenseId, unit, onClose, onBack, onSaved }: {
  productId: string;
  productName: string;
  supplierName?: string | null;
  ownerId: string;
  currentQty: number;
  costPrice: number;
  stockQtyUndo: number | null;
  stockQtyUndoSaved: number | null;
  lastExpenseId: string | null;
  unit?: string;
  onClose: () => void;
  onBack?: () => void;
  onSaved: (patch: Partial<Pick<Product, "stock_qty" | "stock_qty_undo" | "stock_qty_undo_saved" | "stock_last_expense_id" | "cost_price" | "supplier_name">>) => void;
}) {
  // counts[i] = how many times button i has been tapped
  const [counts, setCounts]   = useState([0, 0, 0, 0, 0, 0]);
  const [totalCost, setTotalCost] = useState("");
  const [supplierName, setSupplierName] = useState(initialSupplier ?? "");
  const [markUnpaid, setMarkUnpaid] = useState(false);
  const [busy, setBusy]       = useState(false);
  const [revertOpen, setRevertOpen] = useState(false);
  const confirmDialog = useConfirm();

  const addAmount = STOCK_BTNS.reduce((s, b, i) => s + b.qty * counts[i], 0);
  const newTotal  = currentQty + addAmount;
  const unitLabel = unit && unit !== "each" ? unit : "";
  const batchTotal   = parseFloat(totalCost) || 0;
  const perItemCost  = addAmount > 0 && batchTotal > 0 ? batchTotal / addAmount : 0;

  const costNumpadKeys = ["1","2","3","4","5","6","7","8","9",".","0","⌫"];
  const totalCostRef = React.useRef(totalCost);
  totalCostRef.current = totalCost;

  const handleCostNumpad = (k: string) => {
    if (k === "⌫") { setTotalCost((v) => v.slice(0, -1)); return; }
    if (k === ".") { if (!totalCost.includes(".")) setTotalCost((v) => v + "."); return; }
    const dotIdx = totalCost.indexOf(".");
    if (dotIdx !== -1 && totalCost.length - dotIdx > 2) return;
    setTotalCost((v) => (v === "0" ? k : v + k));
  };

  useNumpadKeyboard({
    enabled: !revertOpen,
    onKey: handleCostNumpad,
    onEnter: () => { if (addAmount > 0) void save(); },
  });

  const tap   = (i: number) => setCounts((c) => c.map((v, j) => j === i ? v + 1 : v));
  const untap = (i: number) => setCounts((c) => c.map((v, j) => j === i ? Math.max(0, v - 1) : v));
  const reset = () => setCounts([0, 0, 0, 0, 0, 0]);

  const canUndo = stockQtyUndo !== null && stockQtyUndoSaved !== null && currentQty === stockQtyUndoSaved;

  const save = async () => {
    if (addAmount <= 0) return;
    const supplier = supplierName.trim();
    if (batchTotal > 0 && !supplier) {
      toast.error("Enter the supplier name for this stock add");
      return;
    }
    setBusy(true);

    // Derive per-item cost from batch total entered by user
    const newCpPerItem = addAmount > 0 && batchTotal > 0 ? batchTotal / addAmount : costPrice;

    // Weighted average cost: blend existing inventory value with new batch value
    const oldValue   = currentQty * costPrice;
    const newValue   = addAmount * newCpPerItem;
    const totalValue = oldValue + newValue;
    const totalQty   = currentQty + addAmount;
    const finalCp    = unitCost(totalQty > 0 ? totalValue / totalQty : newCpPerItem);

    let newExpenseId: string | null = null;
    if (batchTotal > 0) {
      const today = new Date().toISOString().split("T")[0];
      const { data: expData, error: expErr } = await supabase
        .from("owner_expenses")
        .insert({
          owner_id: ownerId,
          amount: batchTotal,
          description: `${productName} ×${addAmount}${unitLabel ? " " + unitLabel : ""} total $${batchTotal.toFixed(2)} ($${finalCp.toFixed(2)} each)`,
          expense_date: today,
          supplier_name: supplier,
          is_paid: !markUnpaid,
        })
        .select("id")
        .single();
      if (expErr) { toast.error(expErr.message); setBusy(false); return; }
      newExpenseId = expData?.id ?? null;
    }

    const { error } = await supabase
      .from("products")
      .update({
        stock_qty: newTotal,
        stock_qty_undo: currentQty,
        stock_qty_undo_saved: newTotal,
        stock_last_expense_id: newExpenseId,
        cost_price: finalCp,
        ...(supplier ? { supplier_name: supplier } : {}),
      })
      .eq("id", productId);
    setBusy(false);
    if (error) { toast.error(error.message); return; }
    if (supplier) void rememberSupplier(ownerId, supplier);
    onSaved({ stock_qty: newTotal, stock_qty_undo: currentQty, stock_qty_undo_saved: newTotal, stock_last_expense_id: newExpenseId, cost_price: finalCp, ...(supplier ? { supplier_name: supplier } : {}) });
    reset();
    setTotalCost("");
    onClose();
  };

  const doUndo = async () => {
    if (stockQtyUndo === null) return;
    const ok = await confirmDialog({
      title: "Undo Last Stock Edit?",
      description: `This will revert the quantity back to ${stockQtyUndo}${unitLabel ? " " + unitLabel : ""} (currently ${currentQty}${unitLabel ? " " + unitLabel : ""}).`,
      confirmLabel: "Yes, Undo",
      cancelLabel: "Cancel",
      destructive: true,
    });
    if (!ok) return;
    setBusy(true);
    if (lastExpenseId) {
      await supabase.from("owner_expenses").delete().eq("id", lastExpenseId);
    }
    const { error } = await supabase
      .from("products")
      .update({ stock_qty: stockQtyUndo, stock_qty_undo: null, stock_qty_undo_saved: null, stock_last_expense_id: null })
      .eq("id", productId);
    setBusy(false);
    if (error) { toast.error(error.message); return; }
    onSaved({ stock_qty: stockQtyUndo, stock_qty_undo: null, stock_qty_undo_saved: null, stock_last_expense_id: null });
    toast.success("Last stock edit undone");
    onClose();
  };

  return (
    <div className="fixed inset-0 z-[60] flex items-end justify-center bg-black/70 backdrop-blur-sm" onClick={onClose}>
      <div
        className="w-full max-w-sm rounded-t-3xl border border-border shadow-2xl flex flex-col"
        style={{ background: "var(--gradient-card)", maxHeight: "90svh" }}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="relative flex items-center justify-center px-5 pt-5 pb-3 shrink-0">
          <button onClick={onBack ?? onClose} className="absolute left-5 flex items-center gap-1 text-sm font-bold text-muted-foreground hover:text-foreground transition">
            <ChevronLeft className="h-4 w-4" /> Back
          </button>
          <span className="text-base font-black">Add Stock</span>
        </div>

        <div className="overflow-y-auto flex-1 min-h-0">
          {/* Stats row */}
          <div className="mx-5 mb-4 grid grid-cols-3 gap-2">
            <div className="px-3 py-2 rounded-xl bg-muted/30 text-center">
              <div className="text-xs text-muted-foreground">Current</div>
              <div className="text-xl font-black">{currentQty}</div>
            </div>
            <div className="px-3 py-2 rounded-xl bg-muted/30 text-center border border-primary/30">
              <div className="text-xs text-muted-foreground">Adding</div>
              <div className="text-xl font-black text-primary">+{addAmount}</div>
            </div>
            <div className="px-3 py-2 rounded-xl bg-muted/30 text-center relative">
              <div className="text-xs text-muted-foreground">Total</div>
              <div className="text-xl font-black text-green-700">{newTotal}</div>
              <button
                type="button"
                disabled={addAmount !== 0 || currentQty === 0}
                onClick={() => setRevertOpen(true)}
                className="absolute -bottom-2 -right-2 h-7 w-7 rounded-full flex items-center justify-center shadow-lg transition active:scale-90 disabled:opacity-30"
                style={{ background: addAmount === 0 && currentQty > 0 ? "var(--gradient-hero)" : "rgba(255,255,255,0.08)" }}
                title="Revert stock quantity"
              >
                <Pencil className="h-3 w-3 text-black" />
              </button>
            </div>
          </div>

          {/* Total Cost Paid input + numpad */}
          <div className="px-5 pb-3">
            <label className="text-xs font-black text-muted-foreground uppercase tracking-widest mb-1 block">
              Total Cost Paid
            </label>
            <div className="h-12 rounded-xl border border-border bg-muted/30 flex items-center px-4">
              <span className="text-lg font-black text-muted-foreground">
                ${batchTotal > 0 ? batchTotal.toFixed(2) : "0.00"}
              </span>
            </div>
            {addAmount > 0 && batchTotal > 0 && (
              <p className="text-xs mt-1 font-bold" style={{ color: "var(--primary)" }}>
                Per item: ${perItemCost.toFixed(2)}
                {currentQty > 0 && (
                  <span className="text-muted-foreground font-normal ml-2">
                    · New avg CP: ${(((currentQty * costPrice) + (addAmount * perItemCost)) / (currentQty + addAmount)).toFixed(2)}
                  </span>
                )}
              </p>
            )}
            {/* Cost numpad */}
            <div className="grid grid-cols-3 gap-1.5 mt-2">
              {costNumpadKeys.map((k) => (
                <button
                  key={k}
                  type="button"
                  onClick={() => handleCostNumpad(k)}
                  className={`h-10 rounded-xl font-black text-sm transition active:scale-95 ${
                    k === "⌫" ? "bg-destructive/20 text-destructive hover:bg-destructive/30" : "bg-muted hover:bg-muted/70 text-foreground"
                  }`}
                >
                  {k}
                </button>
              ))}
            </div>
          </div>

          {/* Qty tap-buttons — 3×2 grid */}
          <div className="px-5 pb-5">
            <p className="text-sm font-black text-center mb-3" style={{ color: "var(--primary)" }}>
              Select qty by Case / Pack / Single
            </p>
            <div className="grid grid-cols-3 gap-3">
              {STOCK_BTNS.map((b, i) => {
                const count = counts[i];
                const active = count > 0;
                return (
                  <button
                    key={i}
                    type="button"
                    onClick={() => tap(i)}
                    className="relative flex items-center justify-center rounded-2xl border-2 overflow-hidden transition active:scale-95"
                    style={{
                      height: "110px",
                      background: active ? "#1e293b" : "#e0f2fe",
                      borderColor: active ? "var(--primary)" : "#7dd3fc",
                      boxShadow: active ? "0 4px 18px rgba(14,165,233,0.35)" : "none",
                      paddingBottom: active ? "36px" : "0",
                    }}
                  >
                    {active && (
                      <button
                        type="button"
                        onClick={(e) => { e.stopPropagation(); setCounts((c) => c.map((v, j) => j === i ? 0 : v)); }}
                        className="absolute top-1.5 right-1.5 h-7 w-7 rounded-full flex items-center justify-center text-white shadow z-10 active:scale-90 transition"
                        style={{ background: "#dc2626" }}
                      >
                        <span className="text-xs font-black">×</span>
                      </button>
                    )}
                    <span
                      className="text-3xl font-black leading-none"
                      style={{ color: active ? "#ffffff" : "#0c4a6e" }}
                    >
                      {b.qty}
                    </span>
                    {active && (
                      <div
                        className="absolute bottom-0 left-0 right-0 flex items-center justify-center gap-3 py-1.5"
                        style={{ background: "rgba(0,0,0,0.80)" }}
                      >
                        <button
                          type="button"
                          onClick={(e) => { e.stopPropagation(); untap(i); }}
                          className="h-7 w-7 rounded-full flex items-center justify-center active:scale-90 transition"
                          style={{ background: "#ef4444" }}
                        >
                          <span className="text-xs font-black text-black leading-none">−</span>
                        </button>
                        <div
                          className="h-7 w-7 rounded-full flex items-center justify-center text-sm font-black text-black"
                          style={{ background: "var(--gradient-hero)" }}
                        >
                          {count}
                        </div>
                      </div>
                    )}
                  </button>
                );
              })}
            </div>

            {/* Undo + Add buttons */}
            <div className="flex gap-2 pt-4">
              <button
                onClick={doUndo}
                disabled={busy || !canUndo}
                className="flex-[2] rounded-2xl font-black text-sm py-4 active:scale-95 transition disabled:opacity-40 flex items-center justify-center gap-1.5"
                style={{
                  background: canUndo ? "rgba(220,38,38,0.15)" : "rgba(255,255,255,0.05)",
                  border: `2px solid ${canUndo ? "#dc2626" : "rgba(255,255,255,0.08)"}`,
                  color: canUndo ? "#b91c1c" : "var(--muted-foreground)",
                }}
              >
                <span className="text-base leading-none">↩</span> Undo Last Edit
              </button>
              <button
                onClick={reset}
                disabled={addAmount === 0}
                className="flex-1 rounded-2xl font-black text-sm py-4 bg-muted/60 text-muted-foreground active:scale-95 transition disabled:opacity-40"
              >Clear</button>
            </div>

            <div className="mt-4 space-y-2">
              <label className="text-[10px] font-black uppercase tracking-widest text-muted-foreground">Supplier Name</label>
              <SupplierNameField ownerId={ownerId} value={supplierName} onChange={setSupplierName} />
              {batchTotal > 0 && (
                <button
                  type="button"
                  onClick={() => setMarkUnpaid((v) => !v)}
                  aria-pressed={markUnpaid}
                  className="w-full rounded-2xl font-black text-base py-4 flex items-center justify-center gap-3 transition active:scale-[0.98]"
                  style={{
                    background: markUnpaid ? "rgba(220,38,38,0.12)" : "var(--muted)",
                    border: `2px solid ${markUnpaid ? "#b91c1c" : "var(--border)"}`,
                    color: markUnpaid ? "#b91c1c" : "inherit",
                  }}
                >
                  <span
                    className="h-6 w-6 rounded-md border-2 flex items-center justify-center text-sm font-black text-white shrink-0"
                    style={{
                      borderColor: markUnpaid ? "#b91c1c" : "var(--border)",
                      background: markUnpaid ? "#b91c1c" : "transparent",
                    }}
                  >
                    {markUnpaid ? "✓" : ""}
                  </span>
                  Mark this record as unpaid
                </button>
              )}
            </div>
            <button
              onClick={save}
              disabled={busy || addAmount <= 0 || batchTotal <= 0}
              className="w-full mt-3 rounded-2xl font-black text-base text-primary-foreground transition active:scale-[0.98] disabled:opacity-50 flex items-center justify-center gap-2 py-4"
              style={{ background: "var(--gradient-hero)" }}
            >
              {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : `Add ${addAmount}${unitLabel ? " " + unitLabel : ""} → ${newTotal}${unitLabel ? " " + unitLabel : ""}`}
            </button>
            {addAmount > 0 && batchTotal <= 0 && (
              <p className="text-center text-xs text-muted-foreground mt-2">Enter total cost paid above to confirm</p>
            )}
          </div>
        </div>
      </div>

      {revertOpen && (
        <RevertStockModal
          productName={productName}
          productId={productId}
          ownerId={ownerId}
          currentQty={currentQty}
          costPrice={costPrice}
          supplierName={initialSupplier}
          expenseId={lastExpenseId}
          onClose={() => setRevertOpen(false)}
          onSaved={(newQty) => {
            onSaved({ stock_qty: newQty });
            setRevertOpen(false);
          }}
        />
      )}
    </div>
  );
}

// ─── Bulk Edit Modal ──────────────────────────────────────────────────────────
function BulkEditModal({ items, ownerId, storeCategories, onClose, onSaved, seedLines, initialSupplier, askSaveTemplate, onSaveTemplate, skipToPreview }: {
  items: Product[];
  ownerId: string;
  storeCategories: { id: string; name: string }[];
  onClose: () => void;
  onSaved: (patches: { id: string; stock_qty: number; stock_last_expense_id: string | null; cost_price?: number; price?: number; barcode?: string | null; supplier_name?: string | null }[]) => void;
  seedLines?: PurchaseOrderLine[] | null;
  initialSupplier?: string;
  askSaveTemplate?: boolean;
  onSaveTemplate?: (name: string, supplierName: string, lines: PurchaseOrderLine[]) => Promise<void>;
  skipToPreview?: boolean;
}) {
  const { t } = useTranslation();
  // newQty keyed by product id — only items with a value > 0 will be processed
  const [newQtys, setNewQtys] = useState<Record<string, string>>(() =>
    Object.fromEntries((seedLines ?? []).map((l) => [l.productId, l.qty > 0 ? String(l.qty) : ""])),
  );
  // costPrices stores TOTAL batch cost for added qty — starts empty until user enters it
  const [costPrices, setCostPrices] = useState<Record<string, string>>(() => {
    const base = Object.fromEntries(items.map((p) => [p.id, ""]));
    for (const l of seedLines ?? []) base[l.productId] = l.batchCost > 0 ? String(l.batchCost) : "";
    return base;
  });
  const [sellPrices, setSellPrices] = useState<Record<string, string>>(() => {
    const base = Object.fromEntries(items.map((p) => [p.id, String(p.price ?? "")]));
    for (const l of seedLines ?? []) {
      if (l.sellPrice > 0) base[l.productId] = String(l.sellPrice);
    }
    return base;
  });
  const [supplierName, setSupplierName] = useState(() => {
    if (initialSupplier) return initialSupplier;
    const names = [...new Set(items.map((p) => (p.supplier_name ?? "").trim()).filter(Boolean))];
    return names.length === 1 ? names[0] : "";
  });
  const [markUnpaid, setMarkUnpaid] = useState(false);
  const [namingTemplate, setNamingTemplate] = useState(false);
  const [templateName, setTemplateName] = useState("");
  const [savingTemplate, setSavingTemplate] = useState(false);
  const [unitsPerItems, setUnitsPerItems] = useState<Record<string, string>>(() =>
    Object.fromEntries(items.map((p) => [p.id, p.units_per_item > 0 ? String(p.units_per_item) : ""]))
  );
  // Variation prices: keyed by `${productId}__${varKey}`
  const [varPrices, setVarPrices] = useState<Record<string, string>>(() => {
    const entries: [string, string][] = [];
    items.forEach((p) => {
      (p.bottle_variations ?? []).forEach((v) => {
        entries.push([`${p.id}__${v.key}`, String(v.price ?? "")]);
      });
    });
    return Object.fromEntries(entries);
  });
  const [busy, setBusy] = useState(false);
  const [showPreview, setShowPreview] = useState(!!skipToPreview);
  const [showItemPicker, setShowItemPicker] = useState(false);
  const [pickerSelected, setPickerSelected] = useState<Set<string>>(new Set());
  // Checkboxes on the preview screen — start with all seed items checked
  const [checkedItems, setCheckedItems] = useState<Set<string>>(() =>
    new Set((seedLines ?? []).filter((l) => l.qty > 0).map((l) => l.productId))
  );
  const backToEdit = (e: React.SyntheticEvent) => {
    e.preventDefault();
    e.stopPropagation();
    setShowPreview(false);
    // A touch can fire a second click after this screen unmounts, on Exit underneath.
    const shield = (ev: Event) => {
      ev.stopPropagation();
      ev.preventDefault();
    };
    document.addEventListener("click", shield, true);
    window.setTimeout(() => document.removeEventListener("click", shield, true), 500);
  };
  // id + field for active numpad in the table
  const [activeNumpad, setActiveNumpad] = useState<{ id: string; field: "cp" | "sp" | "qty" | "units" | "vp" | "vu" } | null>(null);
  // Product id whose qty is being reverted via the pencil
  const [revertItem, setRevertItem] = useState<Product | null>(null);
  // Live qty map so pencil shows updated qty after a revert without needing parent reload
  const [liveQtys, setLiveQtys] = useState<Record<string, number>>(() =>
    Object.fromEntries(items.map((p) => [p.id, p.stock_qty ?? 0]))
  );
  // Draft variations added inline in the table (keyed by product id)
  const [localVars, setLocalVars] = useState<Record<string, BottleVariation[]>>({});
  const [barcodes, setBarcodes] = useState<Record<string, string>>(() =>
    Object.fromEntries(items.map((p) => [p.id, p.barcode ?? ""])),
  );
  const [scannedIds, setScannedIds] = useState<string[]>([]);
  const itemsRef = useRef(items);
  itemsRef.current = items;
  const barcodesRef = useRef(barcodes);
  barcodesRef.current = barcodes;

  useEffect(() => {
    let buf = "";
    let last = 0;
    const onKey = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.isContentEditable)) return;
      const now = Date.now();
      if (now - last > 60) buf = "";
      last = now;
      if (e.key === "Enter") {
        const code = buf.trim();
        buf = "";
        if (code.length < 3) return;
        e.preventDefault();
        const match = itemsRef.current.find(
          (p) => (barcodesRef.current[p.id] ?? p.barcode ?? "").trim() === code,
        );
        if (!match) {
          toast.error(`No item with barcode ${code}`);
          return;
        }
        setScannedIds((prev) => (prev.includes(match.id) ? prev : [match.id, ...prev]));
        playBeep();
        toast.success(`${match.name} added to the list`);
        requestAnimationFrame(() => {
          document.getElementById(`bulk-row-${match.id}`)?.scrollIntoView({ block: "center" });
        });
        return;
      }
      if (e.key.length === 1) buf += e.key;
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
  const handleNumpad = (k: string) => {
    if (!activeNumpad) return;
    const { id, field } = activeNumpad;
    const isDecimal = field === "cp" || field === "sp" || field === "vp";

    // ── "vu" = variation units (integer), id = "${productId}__${varIdx}" ──
    if (field === "vu") {
      const [productId, varIdxStr] = id.split("__varIdx__");
      const varIdx = parseInt(varIdxStr, 10);
      if (isNaN(varIdx)) return;
      setLocalVars((prev) => {
        const arr = [...(prev[productId] ?? [])];
        if (!arr[varIdx]) return prev;
        const cur = String(arr[varIdx].units_consumed || "");
        let next: string;
        if (k === "⌫") { next = cur.slice(0, -1); }
        else if (k === ".") { return prev; } // integer only
        else { next = cur === "0" ? k : cur + k; }
        arr[varIdx] = { ...arr[varIdx], units_consumed: parseInt(next) || 0 };
        return { ...prev, [productId]: arr };
      });
      return;
    }

    const current = field === "cp" ? (costPrices[id] ?? "") : field === "sp" ? (sellPrices[id] ?? "") : field === "units" ? (unitsPerItems[id] ?? "") : field === "vp" ? (varPrices[id] ?? "") : (newQtys[id] ?? "");
    const setter = field === "cp"
      ? (v: string) => setCostPrices((p) => ({ ...p, [id]: v }))
      : field === "sp"
      ? (v: string) => setSellPrices((p) => ({ ...p, [id]: v }))
      : field === "units"
      ? (v: string) => setUnitsPerItems((p) => ({ ...p, [id]: v }))
      : field === "vp"
      ? (v: string) => setVarPrices((p) => ({ ...p, [id]: v }))
      : (v: string) => setNewQtys((p) => ({ ...p, [id]: v }));
    if (k === "⌫") { setter(current.slice(0, -1)); return; }
    if (k === ".") { if (isDecimal && !current.includes(".")) setter(current + "."); return; }
    if (!isDecimal && k === ".") return; // no decimals for qty/units
    const dotIdx = current.indexOf(".");
    if (dotIdx !== -1 && current.length - dotIdx > 2) return;
    setter(current === "0" ? k : current + k);
  };

  useNumpadKeyboard({
    enabled: !!activeNumpad,
    allowDecimal: activeNumpad?.field !== "qty" && activeNumpad?.field !== "vu" && activeNumpad?.field !== "units",
    onKey: handleNumpad,
    onEnter: () => setActiveNumpad(null),
  });

  // Sort all items alphabetically, group by category.
  // Scanned items are pulled to a section at the top.
  const sorted = [...items].sort((a, b) => a.name.localeCompare(b.name));
  const scannedSet = new Set(scannedIds);
  const scannedProducts = scannedIds
    .map((id) => sorted.find((p) => p.id === id))
    .filter((p): p is Product => !!p);
  const grouped = [
    ...(scannedProducts.length
      ? [{ cat: { value: "__scanned__", label: "Scanned" }, products: scannedProducts }]
      : []),
    ...storeCategories
      .map((cat) => ({
        cat: { value: cat.id, label: cat.name },
        products: sorted.filter((p) => p.category === cat.id && !scannedSet.has(p.id)),
      }))
      .filter((g) => g.products.length > 0),
  ];

  // Items with a new qty entered
  const updates = items.filter((p) => {
    const v = parseInt(newQtys[p.id] ?? "", 10);
    return !isNaN(v) && v > 0;
  });

  // Items with price-only changes (no qty added)
  const priceOnlyChanges = items.filter((p) => {
    const v = parseInt(newQtys[p.id] ?? "", 10);
    if (!isNaN(v) && v > 0) return false;
    // Cost price is no longer directly editable — it's derived via WAC when adding qty
    const newSp = parseFloat(sellPrices[p.id] ?? "");
    const newUnits = parseInt(unitsPerItems[p.id] ?? "", 10);
    const spChanged = !isNaN(newSp) && newSp !== Number(p.price ?? 0);
    const unitsChanged = !isNaN(newUnits) && newUnits !== Number(p.units_per_item ?? 0);
    const varChanged = (p.bottle_variations ?? []).some((bv) => {
      const nv = parseFloat(varPrices[`${p.id}__${bv.key}`] ?? "");
      return !isNaN(nv) && nv !== Number(bv.price ?? 0);
    });
    const hasNewLocalVars = (localVars[p.id] ?? []).some((lv, idx) => {
      const price = parseFloat(varPrices[`${p.id}__localVar__${idx}`] ?? "") || lv.price;
      return lv.units_consumed > 0 && price > 0;
    });
    const barcodeChanged = (barcodes[p.id] ?? "").trim() !== (p.barcode ?? "");
    return spChanged || unitsChanged || varChanged || hasNewLocalVars || barcodeChanged;
  });

  // All items with any change — shown in preview
  const allChanged = [...updates, ...priceOnlyChanges];

  // Use the edited cost price for the expense calc
  // totalCost = sum of batch totals entered by user across all items with qty > 0
  const totalCost = updates.reduce((sum, p) => {
    const batchTotal = parseFloat(costPrices[p.id] ?? "") || 0;
    return sum + batchTotal;
  }, 0);

  const linesForTemplate = () => {
    // In skipToPreview mode, only include checked items in the template
    const source = skipToPreview ? updates.filter((p) => checkedItems.has(p.id)) : updates;
    return source.map((p) => ({
      productId: p.id,
      qty: parseInt(newQtys[p.id], 10),
      batchCost: parseFloat(costPrices[p.id] ?? "") || 0,
      sellPrice: parseFloat(sellPrices[p.id] ?? "") || Number(p.price ?? 0),
    }));
  };

  // Template prompt only when the product+qty list changed — ignore cost/price-only diffs.
  const templateListChanged = (() => {
    const current = updates
      .map((p) => ({ id: p.id, qty: parseInt(newQtys[p.id], 10) }))
      .sort((a, b) => a.id.localeCompare(b.id));
    const seed = (seedLines ?? [])
      .filter((l) => l.qty > 0)
      .map((l) => ({ id: l.productId, qty: l.qty }))
      .sort((a, b) => a.id.localeCompare(b.id));
    if (seed.length === 0) return current.length > 0;
    if (seed.length !== current.length) return true;
    return seed.some((l, i) => l.id !== current[i].id || l.qty !== current[i].qty);
  })();

  const save = async (opts?: { requireSupplier?: boolean }) => {
    if (allChanged.length === 0) return;
    setBusy(true);

    // In skipToPreview mode, only process items the user left checked
    const activeUpdates = skipToPreview ? updates.filter((p) => checkedItems.has(p.id)) : updates;
    const activePriceOnlyChanges = skipToPreview ? priceOnlyChanges.filter((p) => checkedItems.has(p.id)) : priceOnlyChanges;
    const activeTotalCost = activeUpdates.reduce((sum, p) => sum + (parseFloat(costPrices[p.id] ?? "") || 0), 0);

    const today = new Date().toISOString().split("T")[0];

    // Build description — title then one item per line, no total (shown separately)
    const lines = activeUpdates.map((p) => {
      const addQty = parseInt(newQtys[p.id], 10);
      const batchTotal = parseFloat(costPrices[p.id] ?? "") || 0;
      const perItem = addQty > 0 ? batchTotal / addQty : 0;
      return `${p.name} ×${addQty} total $${batchTotal.toFixed(2)} ($${perItem.toFixed(2)} each)`;
    });
    const supplier = supplierName.trim();
    if (opts?.requireSupplier !== false && activeTotalCost > 0 && !supplier) {
      toast.error("Enter the supplier name for this stock add");
      setBusy(false);
      return;
    }
    const description = supplier
      ? `Bulk Stock Update\nSupplier: ${supplier}\n${lines.join("\n")}`
      : `Bulk Stock Update\n${lines.join("\n")}`;

    // Insert one combined expense record (only if there's a cost)
    let expenseId: string | null = null;
    if (activeTotalCost > 0) {
      const { data: expData, error: expErr } = await supabase
        .from("owner_expenses")
        .insert({
          owner_id: ownerId,
          amount: activeTotalCost,
          description,
          expense_date: today,
          supplier_name: supplier,
          is_paid: !markUnpaid,
        })
        .select("id")
        .single();
      if (expErr) { toast.error("Could not create expense record: " + expErr.message); setBusy(false); return; }
      expenseId = expData?.id ?? null;
      if (supplier) void rememberSupplier(ownerId, supplier);
    }

    // Update each product — stock qty + WAC cost_price + any edited sell/units prices
    const patches: { id: string; stock_qty: number; stock_last_expense_id: string | null; cost_price?: number; price?: number; units_per_item?: number; barcode?: string | null; supplier_name?: string | null }[] = [];
    for (const p of activeUpdates) {
      const addQty = parseInt(newQtys[p.id], 10);
      const newStockTotal = (p.stock_qty ?? 0) + addQty;
      const batchTotalCost = parseFloat(costPrices[p.id] ?? "") || 0;
      const newSp = parseFloat(sellPrices[p.id] ?? "");
      const newUnits = parseInt(unitsPerItems[p.id] ?? "", 10);
      const spChanged = !isNaN(newSp) && newSp !== Number(p.price ?? 0);
      const unitsChanged = !isNaN(newUnits) && newUnits !== Number(p.units_per_item ?? 0);
      const nextBarcode = (barcodes[p.id] ?? "").trim();
      const barcodeChanged = nextBarcode !== (p.barcode ?? "");

      // Derive per-item cost from the batch total the user entered
      const newCpPerItem = addQty > 0 && batchTotalCost > 0 ? batchTotalCost / addQty : Number(p.cost_price ?? 0);

      // Weighted average: blend old inventory value with new batch value
      const oldQty   = p.stock_qty ?? 0;
      const oldValue = oldQty * Number(p.cost_price ?? 0);
      const newValue = addQty * newCpPerItem;
      const totalQty = oldQty + addQty;
      const finalCp  = unitCost(totalQty > 0 ? (oldValue + newValue) / totalQty : 0);

      const { error } = await supabase
        .from("products")
        .update({
          stock_qty: newStockTotal,
          stock_qty_undo: p.stock_qty ?? 0,
          stock_qty_undo_saved: newStockTotal,
          stock_last_expense_id: expenseId,
          cost_price: finalCp,
          ...(supplier ? { supplier_name: supplier } : {}),
          ...(spChanged ? { price: newSp } : {}),
          ...(unitsChanged ? { units_per_item: newUnits } : {}),
          ...(barcodeChanged ? { barcode: nextBarcode || null } : {}),
        } as never)
        .eq("id", p.id);
      if (error) { toast.error(`Failed to update ${p.name}: ${error.message}`); }
      else {
        patches.push({
          id: p.id,
          stock_qty: newStockTotal,
          stock_last_expense_id: expenseId,
          cost_price: finalCp,
          ...(supplier ? { supplier_name: supplier } : {}),
          ...(spChanged ? { price: newSp } : {}),
          ...(unitsChanged ? { units_per_item: newUnits } : {}),
          ...(barcodeChanged ? { barcode: nextBarcode || null } : {}),
        });
      }
    }

    // Also save price-only changes for items where no qty was added
    for (const p of activePriceOnlyChanges) {
      // Cost price is NOT directly editable here — only updated via WAC when adding qty
      const newSp = parseFloat(sellPrices[p.id] ?? "");
      const newUnits = parseInt(unitsPerItems[p.id] ?? "", 10);
      const spChanged = !isNaN(newSp) && newSp !== Number(p.price ?? 0);
      const unitsChanged = !isNaN(newUnits) && newUnits !== Number(p.units_per_item ?? 0);
      const nextBarcode = (barcodes[p.id] ?? "").trim();
      const barcodeChanged = nextBarcode !== (p.barcode ?? "");
      // Check variation price changes
      const varUpdates = (p.bottle_variations ?? []).map((bv) => {
        const nv = parseFloat(varPrices[`${p.id}__${bv.key}`] ?? "");
        const priceChanged = !isNaN(nv) && nv !== Number(bv.price ?? 0);
        const newPrice = priceChanged ? nv : bv.price;
        // Regenerate the label for "special" variations so "3 for $5" stays in sync
        const newLabel = bv.key === "special" && priceChanged
          ? `${bv.units_consumed} for $${newPrice.toFixed(2)}`
          : bv.label;
        return { ...bv, price: newPrice, label: newLabel, changed: priceChanged };
      });
      const anyVarChanged = varUpdates.some((v) => v.changed);
      // Merge new local variations — resolve price from varPrices (numpad stores it there)
      const newLocalVars = (localVars[p.id] ?? [])
        .map((lv, idx) => ({
          ...lv,
          price: parseFloat(varPrices[`${p.id}__localVar__${idx}`] ?? "") || lv.price,
        }))
        .filter((lv) => lv.units_consumed > 0 && lv.price > 0);
      const hasNewLocalVars = newLocalVars.length > 0;
      if (!spChanged && !unitsChanged && !anyVarChanged && !hasNewLocalVars && !barcodeChanged) continue;
      const mergedVars = (anyVarChanged || hasNewLocalVars)
        ? [...varUpdates.map(({ changed: _c, ...rest }) => rest), ...newLocalVars]
        : undefined;
      const updatePayload: Record<string, unknown> = {};
      if (spChanged) updatePayload.price = newSp;
      if (unitsChanged) updatePayload.units_per_item = newUnits;
      if (mergedVars) updatePayload.bottle_variations = mergedVars;
      if (barcodeChanged) updatePayload.barcode = nextBarcode || null;
      const { error } = await supabase.from("products").update(updatePayload as any).eq("id", p.id);
      if (!error) {
        patches.push({
          id: p.id,
          stock_qty: p.stock_qty,
          stock_last_expense_id: p.stock_last_expense_id,
          ...(spChanged ? { price: newSp } : {}),
          ...(unitsChanged ? { units_per_item: newUnits } : {}),
          ...(barcodeChanged ? { barcode: nextBarcode || null } : {}),
        });
      }
    }
    // Save variation price changes (+ new local vars) for items that DID have qty updates too
    for (const p of updates) {
      const varUpdates = (p.bottle_variations ?? []).map((bv) => {
        const nv = parseFloat(varPrices[`${p.id}__${bv.key}`] ?? "");
        const priceChanged = !isNaN(nv) && nv !== Number(bv.price ?? 0);
        const newPrice = priceChanged ? nv : bv.price;
        const newLabel = bv.key === "special" && priceChanged
          ? `${bv.units_consumed} for $${newPrice.toFixed(2)}`
          : bv.label;
        return { ...bv, price: newPrice, label: newLabel, changed: priceChanged };
      });
      const newLocalVars = (localVars[p.id] ?? [])
        .map((lv, idx) => ({
          ...lv,
          price: parseFloat(varPrices[`${p.id}__localVar__${idx}`] ?? "") || lv.price,
        }))
        .filter((lv) => lv.units_consumed > 0 && lv.price > 0);
      if (!varUpdates.some((v) => v.changed) && newLocalVars.length === 0) continue;
      const merged = [...varUpdates.map(({ changed: _c, ...rest }) => rest), ...newLocalVars];
      await supabase.from("products").update({ bottle_variations: merged }).eq("id", p.id);
    }

    setBusy(false);
    toast.success(`${patches.length} item${patches.length !== 1 ? "s" : ""} updated`);
    onSaved(patches);
    onClose();
  };

  const commitNamedTemplate = async () => {
    const name = templateName.trim();
    if (!name) { toast.error("Enter a template name"); return; }
    const lines = linesForTemplate();
    if (lines.length === 0) { toast.error("Add a quantity before saving a template"); return; }
    if (!supplierName.trim()) { toast.error("Enter the supplier name"); return; }
    setSavingTemplate(true);
    try {
      await onSaveTemplate?.(name, supplierName.trim(), lines);
      toast.success("Template saved");
      setNamingTemplate(false);
      await save();
    } catch (e: unknown) {
      toast.error(e instanceof Error ? e.message : "Could not save template");
    } finally {
      setSavingTemplate(false);
    }
  };

  const SaveBar = () => (
    <div className="flex items-center justify-between gap-3 px-4 py-3 border-b border-border bg-background/95 shrink-0">
      <div className="text-sm font-black">
        {allChanged.length > 0 ? (
          <span style={{ color: "var(--primary)" }}>
            {allChanged.length} item{allChanged.length !== 1 ? "s" : ""}
            {updates.length > 0 && <span className="text-green-700"> · ${totalCost.toFixed(2)}</span>}
          </span>
        ) : (
          <span className="text-amber-700">Scan a barcode to add that item to the top</span>
        )}
      </div>
      <div className="flex items-center gap-2">
      <button
        type="button"
        onMouseDown={(e) => {
          // Use mousedown so the active numpad blur cannot swallow the click.
          e.preventDefault();
          const invalid = updates.find((p) => {
            const sp = parseFloat(sellPrices[p.id] ?? "") || Number(p.price ?? 0);
            return sp === 0;
          });
          if (invalid) {
            toast.error(`"${invalid.name}" has qty > 0 but Sell Price is $0.00 — set the sell price first.`);
            return;
          }
          if (allChanged.length > 0) setShowPreview(true);
        }}
        disabled={busy || allChanged.length === 0}
        className="h-10 px-5 rounded-xl font-black text-sm text-primary-foreground transition active:scale-95 disabled:opacity-40 flex items-center gap-2"
        style={{ background: "var(--gradient-hero)" }}
      >
        {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : "Save Bulk"}
      </button>
      </div>
    </div>
  );

  // shared input style
  const numInputCls = "w-full h-8 rounded-lg border text-right pr-2 text-xs font-black bg-muted/50 outline-none focus:ring-1 focus:ring-primary transition";

  return (
    <>
    <div className="fixed inset-0 z-[70] flex flex-col bg-background">
      <div className="flex flex-col h-full max-w-6xl mx-auto w-full" onClick={(e) => e.stopPropagation()}>
        {/* Header */}
        <div className="flex items-center justify-between px-4 pb-3 border-b border-border shrink-0"
          style={{ paddingTop: "calc(44px + env(safe-area-inset-top, 0px) + 0.75rem)" }}>
          <div className="flex items-center gap-2">
            <ListChecks className="h-5 w-5" style={{ color: "var(--primary)" }} />
            <span className="text-lg font-black">Bulk Edit Stock</span>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => { setPickerSelected(new Set()); setShowItemPicker(true); }}
              className="h-10 px-4 rounded-xl font-black text-sm flex items-center gap-2 text-primary-foreground transition active:scale-95"
              style={{ background: "var(--gradient-hero)" }}
            >
              + Add Items
            </button>
            <button onClick={onClose} className="h-10 px-5 rounded-xl font-black text-sm flex items-center gap-2 bg-muted hover:bg-muted/80 transition active:scale-95">
              <X className="h-4 w-4" /> Exit
            </button>
          </div>
        </div>

        {/* Save bar — top */}
        <SaveBar />

        {/* Scrollable table */}
        <div className="flex-1 overflow-y-auto" style={{ scrollbarWidth: "thin" }}>
          <table className="w-full border-collapse text-sm">
            <thead className="sticky top-0 z-10 bg-background border-b border-border">
              <tr>
                <th className="text-left pl-3 pr-2 py-2 font-black text-xs text-muted-foreground w-10 sm:w-14"></th>
                <th className="text-left px-2 py-2 font-black text-xs text-muted-foreground">Name</th>
                <th className="text-right px-2 py-2 font-black text-xs text-muted-foreground w-[72px] sm:w-[88px] leading-tight">Cost<br/>Price</th>
                <th className="text-right px-2 py-2 font-black text-xs text-muted-foreground w-[76px] sm:w-[96px]">Sell</th>
                <th className="text-right px-2 py-2 font-black text-xs text-muted-foreground w-[56px] leading-tight">Drink/<br/>Retail</th>
                <th className="text-right px-2 py-2 font-black text-xs text-muted-foreground w-[46px] sm:w-[60px]">Qty</th>
                <th className="text-right pr-2 pl-2 py-2 font-black text-xs w-[76px] sm:w-[96px]" style={{ color: "var(--primary)" }}>+ Add</th>
                <th className="text-right pr-4 pl-2 py-2 font-black text-xs text-muted-foreground w-[76px] sm:w-[96px]">Total Cost</th>
                <th className="text-left px-2 py-2 font-black text-xs text-muted-foreground w-[130px]">Barcode</th>
              </tr>
            </thead>
            <tbody>
              {grouped.map(({ cat, products }) => (
                <>
                  {/* Category section header */}
                  <tr key={`hdr-${cat.value}`}>
                    <td colSpan={9} className="pl-3 pt-4 pb-1">
                      <div className="flex items-center gap-1.5">
                        <span className="text-xs font-black uppercase tracking-widest" style={{ color: "var(--primary)" }}>{cat.label}</span>
                      </div>
                    </td>
                  </tr>
                  {products.map((p) => {
                    const addVal = newQtys[p.id] ?? "";
                    const hasAdd = parseInt(addVal, 10) > 0;
                    const cpVal = costPrices[p.id] ?? "";
                    const spVal = sellPrices[p.id] ?? "";
                    const unitsVal = unitsPerItems[p.id] ?? "";
                    const isBottleOrPack = p.category === "liquor";
                    const spIsZero = hasAdd && (parseFloat(spVal) || 0) === 0;
                    return (
                      <React.Fragment key={p.id}>
                      <tr
                        id={`bulk-row-${p.id}`}
                        className="border-t border-border/40 transition"
                        style={hasAdd ? { background: "rgba(251,146,60,0.07)" } : scannedSet.has(p.id) ? { background: "rgba(251,146,60,0.12)" } : {}}
                      >
                        {/* Thumbnail */}
                        <td className="pl-3 pr-2 py-1.5 w-10 sm:w-14">
                          <div className="h-8 w-8 sm:h-12 sm:w-12 rounded-lg overflow-hidden border border-border shrink-0 flex items-center justify-center text-base sm:text-xl" style={{ background: "var(--gradient-card)" }}>
                            {p.image_url
                    ? <img src={productImageUrl(p.image_url)!} alt="" className="h-full w-full object-cover" onError={(e) => { (e.currentTarget as HTMLImageElement).style.display = "none"; }} />
                              : categoryIcon(p.category ?? "drinks")}
                          </div>
                        </td>
                        {/* Name */}
                        <td className="px-2 py-1.5 min-w-[110px]">
                          <span className="font-bold text-xs leading-tight line-clamp-2">{p.name}</span>
                        </td>
                        {/* Cost Price — read-only, shows WAC preview when qty + total cost entered */}
                        {(() => {
                          const addQtyNum = parseInt(addVal, 10);
                          const batchTotal = parseFloat(cpVal);
                          const hasQtyNum = !isNaN(addQtyNum) && addQtyNum > 0;
                          const hasBatch = !isNaN(batchTotal) && batchTotal > 0;
                          let displayCp: string;
                          if (hasQtyNum && hasBatch) {
                            const newCpPerItem = batchTotal / addQtyNum;
                            const oldQty = p.stock_qty ?? 0;
                            const oldValue = oldQty * Number(p.cost_price ?? 0);
                            const newValue = addQtyNum * newCpPerItem;
                            const totalQty = oldQty + addQtyNum;
                            const wac = totalQty > 0 ? (oldValue + newValue) / totalQty : newCpPerItem;
                            displayCp = wac.toFixed(2);
                          } else {
                            displayCp = Number(p.cost_price ?? 0) > 0 ? Number(p.cost_price ?? 0).toFixed(2) : "";
                          }
                          return (
                            <td className="px-2 py-1.5 w-[72px] sm:w-[88px]">
                              <div
                                className="h-8 sm:h-11 rounded-lg border text-right pr-2 text-xs sm:text-sm font-black bg-muted/20 flex items-center justify-end select-none"
                                style={{
                                  borderColor: (hasQtyNum && hasBatch) ? "var(--primary)" : "var(--border)",
                                  borderStyle: "dashed",
                                  color: (hasQtyNum && hasBatch) ? "var(--primary)" : "var(--muted-foreground)",
                                  opacity: displayCp ? 1 : 0.45,
                                }}
                                title="Weighted avg cost price — auto-calculated (read-only)"
                              >
                                {displayCp || <span className="text-[10px] font-normal">—</span>}
                              </div>
                            </td>
                          );
                        })()}
                        {/* Sell price — editable */}
                        <td className="px-2 py-1.5 w-[76px] sm:w-[96px]">
                          <div
                            onClick={() => setActiveNumpad(activeNumpad?.id === p.id && activeNumpad.field === "sp" ? null : { id: p.id, field: "sp" })}
                            className="h-8 sm:h-11 rounded-lg border text-right pr-2 text-xs sm:text-sm font-black bg-muted/50 flex items-center justify-end cursor-pointer active:bg-muted/70 transition"
                            style={{ borderColor: activeNumpad?.id === p.id && activeNumpad.field === "sp" ? "var(--primary)" : spIsZero ? "#ef4444" : "var(--border)", color: "var(--foreground)" }}
                          >
                            {spVal || "0.00"}
                          </div>
                        </td>
                        {/* Units per item — editable for liquor only */}
                        <td className="px-2 py-1.5 w-[56px]">
                          {isBottleOrPack ? (
                            <div
                              onClick={() => setActiveNumpad(activeNumpad?.id === p.id && activeNumpad.field === "units" ? null : { id: p.id, field: "units" })}
                              className="h-8 sm:h-11 rounded-lg border text-right pr-2 text-xs sm:text-sm font-black bg-muted/50 flex items-center justify-end cursor-pointer active:bg-muted/70 transition"
                              style={{ borderColor: activeNumpad?.id === p.id && activeNumpad.field === "units" ? "var(--primary)" : "var(--border)", color: "var(--muted-foreground)" }}
                            >
                              {unitsVal || "0"}
                            </div>
                          ) : (
                            <span className="text-xs text-muted-foreground flex justify-end pr-2">—</span>
                          )}
                        </td>
                        {/* Current qty — read only, with revert pencil */}
                        <td className="px-2 py-1.5 text-right w-[46px] sm:w-[60px]">
                          <div className="flex items-center justify-end gap-1">
                            <span className={`font-black text-xs sm:text-sm ${(liveQtys[p.id] ?? 0) === 0 ? "text-red-700" : (liveQtys[p.id] ?? 0) <= 5 ? "text-amber-700" : "text-green-700"}`}>
                              {liveQtys[p.id] ?? 0}
                            </span>
                            {/* Pencil — revert existing qty (reduce only) */}
                            <button
                              type="button"
                              disabled={(liveQtys[p.id] ?? 0) === 0}
                              onClick={() => setRevertItem({ ...p, stock_qty: liveQtys[p.id] ?? p.stock_qty })}
                              className="h-5 w-5 rounded-full flex items-center justify-center flex-shrink-0 transition active:scale-90 disabled:opacity-25"
                              style={{ background: (liveQtys[p.id] ?? 0) > 0 ? "#2563eb" : "rgba(255,255,255,0.06)" }}
                              title="Edit (reduce) existing qty"
                            >
                              <Pencil className="h-2.5 w-2.5 text-white" />
                            </button>
                          </div>
                        </td>
                        {/* New qty input — + Add */}
                        <td className="pr-2 pl-2 py-1.5 text-right w-[76px] sm:w-[96px]">
                          <div
                            onClick={() => setActiveNumpad(activeNumpad?.id === p.id && activeNumpad.field === "qty" ? null : { id: p.id, field: "qty" })}
                            className="h-8 sm:h-11 rounded-lg border text-right pr-2 text-xs sm:text-sm font-black bg-muted/50 flex items-center justify-end cursor-pointer active:bg-muted/70 transition"
                            style={{
                              borderColor: activeNumpad?.id === p.id && activeNumpad.field === "qty" ? "var(--primary)" : hasAdd ? "var(--primary)" : "var(--border)",
                              color: hasAdd ? "var(--primary)" : "var(--muted-foreground)",
                            }}
                          >
                            {addVal || "0"}
                          </div>
                        </td>
                        {/* Total Cost — editable, batch cost for WAC */}
                        <td className="pr-4 pl-2 py-1.5 w-[76px] sm:w-[96px]">
                          <div
                            onClick={() => setActiveNumpad(activeNumpad?.id === p.id && activeNumpad.field === "cp" ? null : { id: p.id, field: "cp" })}
                            className="h-8 sm:h-11 rounded-lg border text-right pr-2 text-xs sm:text-sm font-black bg-muted/50 flex items-center justify-end cursor-pointer active:bg-muted/70 transition"
                            style={{ borderColor: activeNumpad?.id === p.id && activeNumpad.field === "cp" ? "var(--primary)" : "var(--border)", color: cpVal ? "var(--foreground)" : "var(--muted-foreground)" }}
                          >
                            {cpVal || <span className="text-[10px] font-normal opacity-50">total $</span>}
                          </div>
                        </td>
                        <td className="px-2 py-1.5 w-[130px]">
                          <input
                            value={barcodes[p.id] ?? ""}
                            onChange={(e) => setBarcodes((prev) => ({ ...prev, [p.id]: e.target.value }))}
                            placeholder="tap + scan"
                            className="w-full h-8 sm:h-11 rounded-lg border px-2 text-[11px] sm:text-xs font-mono bg-muted/50 outline-none focus:ring-1 focus:ring-primary"
                            style={{ borderColor: "var(--border)" }}
                          />
                        </td>
                      </tr>
                      {/* Existing variation rows — price editable */}
                      {(p.bottle_variations ?? []).map((bv) => {
                        const varKey = `${p.id}__${bv.key}`;
                        const vPrice = varPrices[varKey] ?? "";
                        const isActive = activeNumpad?.id === varKey && activeNumpad.field === "vp";
                        return (
                          <tr key={varKey} className="border-t border-border/20" style={{ background: "rgba(255,255,255,0.02)" }}>
                            <td className="pl-3 pr-2 py-1" />
                            <td className="px-2 py-1">
                              <span className="text-[10px] font-semibold text-muted-foreground pl-3">↳ {bv.key === "shot" ? "Drink" : bv.label}</span>
                              <span className="text-[9px] text-muted-foreground/50 ml-1">({bv.units_consumed}u)</span>
                            </td>
                            <td className="px-2 py-1" colSpan={2}>
                              <div
                                onClick={() => setActiveNumpad(isActive ? null : { id: varKey, field: "vp" })}
                                className="h-7 rounded-lg border text-right pr-2 text-xs font-black bg-muted/50 flex items-center justify-end cursor-pointer active:bg-muted/70 transition"
                                style={{ borderColor: isActive ? "var(--primary)" : "var(--border)", color: "var(--foreground)" }}
                              >
                                {vPrice || "0.00"}
                              </div>
                            </td>
                            <td colSpan={5} />
                          </tr>
                        );
                      })}

                      {/* Local draft variation rows (newly added) */}
                      {p.category === "liquor" && (localVars[p.id] ?? []).map((lv, lvIdx) => {
                        const vuKey = `${p.id}__varIdx__${lvIdx}`;
                        const vpKey = `${p.id}__localVar__${lvIdx}`;
                        const isVuActive = activeNumpad?.id === vuKey && activeNumpad.field === "vu";
                        const isVpActive = activeNumpad?.id === vpKey && activeNumpad.field === "vp";
                        const vpVal = varPrices[vpKey] ?? "";
                        return (
                          <tr key={vuKey} className="border-t border-border/20" style={{ background: "rgba(251,146,60,0.04)" }}>
                            <td className="pl-3 pr-1 py-1">
                              {/* remove button */}
                              <button
                                type="button"
                                onClick={() => setLocalVars((prev) => {
                                  const arr = (prev[p.id] ?? []).filter((_, i) => i !== lvIdx);
                                  return { ...prev, [p.id]: arr };
                                })}
                                className="h-5 w-5 rounded-full flex items-center justify-center"
                                style={{ background: "rgba(220,38,38,0.25)", color: "#b91c1c" }}
                              >
                                <X className="h-2.5 w-2.5" />
                              </button>
                            </td>
                            {/* Label editable via native input */}
                            <td className="px-1 py-1">
                              <input
                                type="text"
                                value={lv.label}
                                onChange={(e) => setLocalVars((prev) => {
                                  const arr = [...(prev[p.id] ?? [])];
                                  arr[lvIdx] = { ...arr[lvIdx], label: e.target.value };
                                  return { ...prev, [p.id]: arr };
                                })}
                                placeholder="Label"
                                className="w-full h-7 rounded-md border border-border bg-muted/40 px-2 text-[10px] font-bold outline-none focus:ring-1 focus:ring-primary"
                              />
                            </td>
                            {/* Units used — numpad */}
                            <td className="px-1 py-1">
                              <div
                                onClick={() => setActiveNumpad(isVuActive ? null : { id: vuKey, field: "vu" })}
                                className="h-7 rounded-lg border text-right pr-2 text-xs font-black bg-muted/50 flex items-center justify-end cursor-pointer active:bg-muted/70 transition"
                                style={{ borderColor: isVuActive ? "var(--primary)" : "var(--border)", color: "var(--muted-foreground)" }}
                                title="Drinks used from bottle"
                              >
                                {lv.units_consumed || "0"}
                              </div>
                            </td>
                            {/* Price — numpad */}
                            <td className="px-1 py-1">
                              <div
                                onClick={() => setActiveNumpad(isVpActive ? null : { id: vpKey, field: "vp" })}
                                className="h-7 rounded-lg border text-right pr-2 text-xs font-black bg-muted/50 flex items-center justify-end cursor-pointer active:bg-muted/70 transition"
                                style={{ borderColor: isVpActive ? "var(--primary)" : "var(--border)", color: "var(--foreground)" }}
                                title="Drink price"
                              >
                                {vpVal || "0.00"}
                              </div>
                            </td>
                            <td colSpan={5} />
                          </tr>
                        );
                      })}

                      {/* Add Variation row — liquor only */}
                      {p.category === "liquor" && (
                        <tr className="border-t border-border/10">
                          <td colSpan={9} className="pl-8 py-1.5">
                            <button
                              type="button"
                              onClick={() => setLocalVars((prev) => {
                                const existing = prev[p.id] ?? [];
                                // Default: Drink / shot with 18 drinks used
                                const isFirst = (p.bottle_variations ?? []).length === 0 && existing.length === 0;
                                const newVar: BottleVariation = isFirst
                                  ? { key: "shot", label: "Drink", units_consumed: 18, price: 0 }
                                  : { key: `var_${Date.now()}`, label: "", units_consumed: 1, price: 0 };
                                return { ...prev, [p.id]: [...existing, newVar] };
                              })}
                              className="flex items-center gap-1 text-[10px] font-black transition active:scale-95"
                              style={{ color: "var(--primary)" }}
                            >
                              <span className="h-4 w-4 rounded-full flex items-center justify-center text-black text-[10px] font-black" style={{ background: "var(--gradient-hero)" }}>+</span>
                              Add Variation
                            </button>
                          </td>
                        </tr>
                      )}

                      </React.Fragment>
                    );
                  })}
                </>
              ))}

            </tbody>
          </table>
        </div>

        {/* Numpad — shown above bottom save bar when a cell is active */}
        {activeNumpad && (
          <div className="shrink-0 border-t border-border px-4 pt-3 pb-2" style={{ background: "var(--background)" }}>
            <div className="flex items-center justify-between mb-2">
              <span className="text-xs font-black text-muted-foreground uppercase tracking-widest">
                {activeNumpad.field === "cp" ? t("numpad_cost", "Total Cost") : activeNumpad.field === "sp" ? t("numpad_sell", "Sell Price") : activeNumpad.field === "units" ? t("numpad_units", "Units per Item") : activeNumpad.field === "vp" ? t("numpad_var_price", "Variation Price") : activeNumpad.field === "vu" ? t("numpad_drinks_used", "Drinks Used") : t("numpad_add_qty", "Add Qty")}
              </span>
              <button onClick={() => setActiveNumpad(null)}
                className="h-10 px-5 rounded-xl font-black text-sm flex items-center gap-2 active:scale-95 transition"
                style={{ background: "var(--gradient-hero)", color: "var(--primary-foreground)" }}>
                Done ✓
              </button>
            </div>
            <div className="grid grid-cols-3 gap-1.5">
              {["1","2","3","4","5","6","7","8","9", (activeNumpad.field !== "qty" && activeNumpad.field !== "vu") ? "." : "", "0","⌫"].map((k, i) => (
                k === "" ? <div key={i} /> :
                <button
                  key={i}
                  type="button"
                  onClick={() => handleNumpad(k)}
                  className={`h-11 sm:h-14 rounded-xl font-black text-lg sm:text-xl transition active:scale-95 ${
                    k === "⌫" ? "bg-destructive/20 text-destructive hover:bg-destructive/30" : "bg-muted hover:bg-muted/70 text-foreground"
                  }`}
                >{k}</button>
              ))}
            </div>
          </div>
        )}

        {/* Save bar — bottom */}
        <SaveBar />
      </div>
    </div>

    {/* ── Preview / Confirm modal ── */}
    {showPreview && (() => {
      // In skipToPreview mode, only show items that are in allChanged AND have a checked state
      // checkedItems gates what gets included in the save
      const checkedCount = allChanged.filter((p) => checkedItems.has(p.id)).length;
      const someUnchecked = checkedCount < allChanged.length;
      // Cost total respects checkboxes
      const previewTotalCost = updates
        .filter((p) => checkedItems.has(p.id))
        .reduce((sum, p) => sum + (parseFloat(costPrices[p.id] ?? "") || 0), 0);

      return (
      <div className="fixed inset-0 z-[80] flex flex-col items-center bg-background">
        <div className="flex flex-col h-full w-full max-w-2xl">
        {/* Header */}
        <div className="flex items-center justify-between px-4 pt-5 pb-3 border-b border-border shrink-0">
          <div>
            <h2 className="text-lg font-black">Confirm Changes</h2>
            <p className="text-xs text-muted-foreground mt-0.5">
              {skipToPreview
                ? `${checkedCount} of ${allChanged.length} included`
                : `${allChanged.length} item${allChanged.length !== 1 ? "s" : ""} will be updated`}
            </p>
          </div>
          <div className="flex items-center gap-2">
            {skipToPreview && (
              <button
                type="button"
                onClick={backToEdit}
                className="h-8 px-3 rounded-xl text-xs font-black text-primary-foreground flex items-center gap-1.5 transition active:scale-95"
                style={{ background: "var(--gradient-hero)" }}
              >
                <span className="text-base leading-none">+</span> Add Items
              </button>
            )}
            <button type="button" onClick={skipToPreview ? onClose : backToEdit} className="h-9 w-9 rounded-full flex items-center justify-center bg-muted hover:bg-muted/80 transition">
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>

        {/* Preview list */}
        <div className="flex-1 overflow-y-auto px-4 py-3 space-y-2">
          {allChanged.map((p) => {
            const addQty = parseInt(newQtys[p.id] ?? "", 10);
            const hasQty = !isNaN(addQty) && addQty > 0;
            const batchTotalCost = parseFloat(costPrices[p.id] ?? "") || 0;
            const newSp = parseFloat(sellPrices[p.id] ?? "");
            const spChanged = !isNaN(newSp) && newSp !== Number(p.price ?? 0);
            // Compute WAC for preview
            const newCpPerItem = hasQty && batchTotalCost > 0 ? batchTotalCost / addQty : Number(p.cost_price ?? 0);
            const oldValue = (p.stock_qty ?? 0) * Number(p.cost_price ?? 0);
            const newValue = addQty * newCpPerItem;
            const totalQty = (p.stock_qty ?? 0) + addQty;
            const finalCp = totalQty > 0 ? (oldValue + newValue) / totalQty : 0;
            const isChecked = checkedItems.has(p.id);
            return (
              <div key={p.id}
                className={`rounded-2xl border p-3 flex items-start gap-3 transition ${isChecked ? "border-border" : "border-border/40 opacity-50"}`}
                style={{ background: "var(--gradient-card)" }}>
                {/* Checkbox (only shown in skipToPreview mode) */}
                {skipToPreview && (
                  <button
                    type="button"
                    onClick={() => setCheckedItems((prev) => {
                      const next = new Set(prev);
                      if (next.has(p.id)) next.delete(p.id);
                      else next.add(p.id);
                      return next;
                    })}
                    className="mt-0.5 h-5 w-5 rounded-md border-2 flex items-center justify-center shrink-0 transition"
                    style={{
                      borderColor: isChecked ? "var(--primary)" : "var(--border)",
                      background: isChecked ? "var(--primary)" : "transparent",
                    }}
                    aria-pressed={isChecked}
                  >
                    {isChecked && <span className="text-[10px] font-black text-primary-foreground leading-none">✓</span>}
                  </button>
                )}
                {/* Thumbnail */}
                <div className="h-10 w-10 rounded-xl overflow-hidden border border-border shrink-0 flex items-center justify-center text-lg"
                  style={{ background: "var(--gradient-card)" }}>
                  {p.image_url
                    ? <img src={productImageUrl(p.image_url)!} alt="" className="h-full w-full object-cover" onError={(e) => { (e.currentTarget as HTMLImageElement).style.display = "none"; }} />
                    : categoryIcon(p.category ?? "drinks")}
                </div>
                {/* Details */}
                <div className="flex-1 min-w-0 space-y-1">
                  <div className="font-black text-sm truncate">{p.name}</div>
                  {hasQty && (
                    <div className="text-xs font-bold" style={{ color: "var(--primary)" }}>
                      Stock: {p.stock_qty ?? 0} → <span className="text-green-700">{(p.stock_qty ?? 0) + addQty}</span>
                      {batchTotalCost > 0 && (
                        <span className="text-muted-foreground ml-2">
                          (total ${batchTotalCost.toFixed(2)})
                        </span>
                      )}
                    </div>
                  )}
                  {hasQty && (
                    <div className="text-xs text-muted-foreground">
                      Avg CP: <span className="line-through">${Number(p.cost_price ?? 0).toFixed(2)}</span>
                      <span className="text-amber-700 font-black ml-1"> → ${finalCp.toFixed(2)}</span>
                      {batchTotalCost > 0 && <span className="text-muted-foreground ml-1">(avg of {p.stock_qty ?? 0} @ ${Number(p.cost_price ?? 0).toFixed(2)} + {addQty} total ${batchTotalCost.toFixed(2)})</span>}
                    </div>
                  )}
                  {spChanged && (
                    <div className="text-xs text-muted-foreground">
                      Sell: <span className="line-through">${Number(p.price ?? 0).toFixed(2)}</span>
                      <span className="text-amber-700 font-black ml-1"> → ${newSp.toFixed(2)}</span>
                    </div>
                  )}
                  {(barcodes[p.id] ?? "").trim() !== (p.barcode ?? "") && (
                    <div className="text-xs text-muted-foreground">
                      Barcode: <span className="font-mono text-amber-700">{(barcodes[p.id] ?? "").trim() || "cleared"}</span>
                    </div>
                  )}
                </div>
              </div>
            );
          })}

          {/* Expense total summary */}
          {previewTotalCost > 0 && (
            <div className="rounded-2xl border border-green-500/30 px-4 py-3 flex items-center justify-between mt-2"
              style={{ background: "rgba(34,197,94,0.06)" }}>
              <span className="text-sm font-black text-muted-foreground">Stock expense total</span>
              <span className="text-lg font-black text-green-700">${previewTotalCost.toFixed(2)}</span>
            </div>
          )}
        </div>

        {/* Action buttons */}
        <div className="px-4 pb-6 pt-3 border-t border-border shrink-0 space-y-3">
          {(!askSaveTemplate || skipToPreview) && (
            <div>
              <label className="text-[10px] font-black uppercase tracking-widest text-muted-foreground">Supplier Name</label>
              <div className="mt-1">
                <SupplierNameField ownerId={ownerId} value={supplierName} onChange={setSupplierName} placeholder="Supplier for this stock add" />
              </div>
            </div>
          )}

          {/* Save as new — only shown when user has unchecked some items (subset of original template) */}
          {skipToPreview && someUnchecked && checkedCount > 0 && (
            <button
              type="button"
              onMouseDown={(e) => {
                e.preventDefault();
                setTemplateName("");
                setNamingTemplate(true);
              }}
              className="w-full h-12 rounded-2xl font-black text-sm border border-border transition active:scale-[0.98]"
              style={{ background: "var(--gradient-card)" }}
            >
              Save as new
            </button>
          )}

          {previewTotalCost > 0 && (
            <button
              type="button"
              onClick={() => setMarkUnpaid((v) => !v)}
              aria-pressed={markUnpaid}
              className="w-full min-h-12 rounded-2xl font-black text-sm py-4 flex items-center justify-center gap-3 text-center transition active:scale-[0.98]"
              style={{
                background: markUnpaid ? "rgba(220,38,38,0.12)" : "var(--muted)",
                border: `2px solid ${markUnpaid ? "#b91c1c" : "var(--border)"}`,
                color: markUnpaid ? "#b91c1c" : "inherit",
              }}
            >
              <span
                className="h-6 w-6 rounded-md border-2 flex items-center justify-center text-sm font-black text-white shrink-0"
                style={{
                  borderColor: markUnpaid ? "#b91c1c" : "var(--border)",
                  background: markUnpaid ? "#b91c1c" : "transparent",
                }}
              >
                {markUnpaid ? "✓" : ""}
              </span>
              <span>
                Mark this record as unpaid
                <span className="block text-xs font-semibold text-muted-foreground">
                  {supplierName.trim() ? `${supplierName.trim()} still needs to be paid.` : "Leave unchecked if this supplier is already paid."}
                </span>
              </span>
            </button>
          )}
          <div className="flex gap-3">
          <button
            type="button"
            onClick={skipToPreview ? onClose : backToEdit}
            className="flex-1 h-12 rounded-2xl font-black text-sm border border-border transition active:scale-[0.98]"
            style={{ background: "rgba(255,255,255,0.04)" }}
          >
            ← Back
          </button>
          <button
            type="button"
            onMouseDown={(e) => {
              e.preventDefault();
              if (!skipToPreview && askSaveTemplate && templateListChanged) {
                setTemplateName("");
                setNamingTemplate(true);
                return;
              }
              void save();
            }}
            disabled={busy || savingTemplate || checkedCount === 0}
            className="flex-[2] h-12 rounded-2xl font-black text-sm text-primary-foreground disabled:opacity-40 flex items-center justify-center gap-2 transition active:scale-[0.98]"
            style={{ background: "var(--gradient-hero)" }}
          >
            {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : "Confirm Save"}
          </button>
          </div>
        </div>
        </div>{/* end max-w-2xl wrapper */}
      </div>
      );
    })()}

    {namingTemplate && (
      <div className="fixed inset-0 z-[90] flex items-center justify-center p-4 bg-black/70" onClick={() => { if (!savingTemplate) setNamingTemplate(false); }}>
        <div className="w-full max-w-sm rounded-3xl border border-border p-5 space-y-4" style={{ background: "var(--gradient-card)" }} onClick={(e) => e.stopPropagation()}>
          <div className="flex items-start justify-between gap-3">
            <h3 className="font-black text-lg">Save as a purchase order template?</h3>
            <button type="button" disabled={savingTemplate} onClick={() => setNamingTemplate(false)} className="h-9 w-9 shrink-0 rounded-full flex items-center justify-center bg-muted hover:bg-muted/80 transition disabled:opacity-40" aria-label="Back">
              <X className="h-4 w-4" />
            </button>
          </div>
          <p className="text-sm text-muted-foreground">Enter a template name and supplier name, then continue. Or continue without saving a template.</p>
          <input value={templateName} onChange={(e) => setTemplateName(e.target.value)} placeholder="Template name" className="w-full h-11 rounded-xl px-3 text-sm font-bold border border-border bg-muted" autoFocus />
          <div>
            <label className="text-[10px] font-black uppercase tracking-widest text-muted-foreground">Supplier Name</label>
            <div className="mt-1">
              <SupplierNameField ownerId={ownerId} value={supplierName} onChange={setSupplierName} placeholder="Supplier for this stock add" />
            </div>
          </div>
          <div className="flex flex-col gap-2">
            <button type="button" disabled={savingTemplate || busy || !templateName.trim() || !supplierName.trim()} onClick={() => void commitNamedTemplate()} className="w-full h-12 rounded-2xl font-black text-sm text-primary-foreground disabled:opacity-40 flex items-center justify-center gap-2" style={{ background: "var(--gradient-hero)" }}>
              {savingTemplate ? <Loader2 className="h-4 w-4 animate-spin" /> : "Save and continue"}
            </button>
            <button type="button" disabled={savingTemplate || busy} onClick={() => { setNamingTemplate(false); void save({ requireSupplier: false }); }} className="w-full h-12 rounded-2xl font-black text-sm border border-border" style={{ background: "rgba(255,255,255,0.04)" }}>
              Continue without saving
            </button>
          </div>
        </div>
      </div>
    )}

    {/* ── Revert qty modal from pencil in table ── */}
    {revertItem && (
      <RevertStockModal
        productName={revertItem.name}
        productId={revertItem.id}
        ownerId={ownerId}
        currentQty={liveQtys[revertItem.id] ?? revertItem.stock_qty ?? 0}
        costPrice={parseFloat(costPrices[revertItem.id] ?? "") || Number(revertItem.cost_price ?? 0)}
        supplierName={revertItem.supplier_name}
        expenseId={revertItem.stock_last_expense_id}
        onClose={() => setRevertItem(null)}
        onSaved={(newQty) => {
          setLiveQtys((prev) => ({ ...prev, [revertItem.id]: newQty }));
          setRevertItem(null);
        }}
      />
    )}

    {/* ── Add Items picker ── */}
    {showItemPicker && (
      <div className="fixed inset-0 z-[95] flex items-center justify-center p-4 bg-black/70" onClick={() => setShowItemPicker(false)}>
        <div
          className="w-full max-w-sm max-h-[80dvh] rounded-3xl border border-border flex flex-col overflow-hidden"
          style={{ background: "var(--gradient-card)" }}
          onClick={(e) => e.stopPropagation()}
        >
          <div className="flex items-center justify-between px-5 pt-5 pb-3 border-b border-border shrink-0">
            <h2 className="font-black text-lg">Add Items</h2>
            <button type="button" onClick={() => setShowItemPicker(false)} className="h-8 w-8 rounded-full flex items-center justify-center bg-muted">
              <X className="h-4 w-4" />
            </button>
          </div>
          <div className="flex-1 overflow-y-auto divide-y divide-border/50">
            {items.filter((p) => {
              const v = parseInt(newQtys[p.id] ?? "", 10);
              return isNaN(v) || v === 0;
            }).length === 0 ? (
              <p className="text-center text-sm text-muted-foreground py-8">All items are already in this order.</p>
            ) : (
              items
                .filter((p) => { const v = parseInt(newQtys[p.id] ?? "", 10); return isNaN(v) || v === 0; })
                .map((p) => (
                  <button
                    key={p.id}
                    type="button"
                    onClick={() => setPickerSelected((s) => {
                      const n = new Set(s);
                      n.has(p.id) ? n.delete(p.id) : n.add(p.id);
                      return n;
                    })}
                    className="w-full px-4 py-3 flex items-center gap-3 text-left active:bg-muted/40 transition"
                  >
                    <div
                      className="h-5 w-5 rounded border-2 shrink-0 flex items-center justify-center transition"
                      style={pickerSelected.has(p.id)
                        ? { background: "var(--primary)", borderColor: "var(--primary)" }
                        : { borderColor: "var(--border)" }}
                    >
                      {pickerSelected.has(p.id) && (
                        <svg viewBox="0 0 12 12" className="h-3 w-3 text-primary-foreground" fill="none" stroke="currentColor" strokeWidth="2.5">
                          <polyline points="1.5 6 4.5 9 10.5 3" />
                        </svg>
                      )}
                    </div>
                    <div className="flex-1 min-w-0">
                      <div className="text-sm font-black truncate">{p.name}</div>
                      <div className="text-xs text-muted-foreground">
                        Cost ${(p.cost_price ?? 0).toFixed(2)} · Sell ${(p.price ?? 0).toFixed(2)}
                      </div>
                    </div>
                  </button>
                ))
            )}
          </div>
          <div className="px-5 py-4 border-t border-border shrink-0">
            <button
              type="button"
              disabled={pickerSelected.size === 0}
              onClick={() => {
                // Add selected items to newQtys with qty 1 so they appear in the table
                setNewQtys((prev) => {
                  const next = { ...prev };
                  pickerSelected.forEach((id) => { next[id] = "1"; });
                  return next;
                });
                setShowItemPicker(false);
              }}
              className="w-full h-12 rounded-2xl font-black text-sm text-primary-foreground disabled:opacity-40 flex items-center justify-center gap-2 transition active:scale-95"
              style={{ background: "var(--gradient-hero)" }}
            >
              Add {pickerSelected.size > 0 ? `${pickerSelected.size} Item${pickerSelected.size !== 1 ? "s" : ""}` : "Items"}
            </button>
          </div>
        </div>
      </div>
    )}
    </>
  );
}

// ─── Products Page ────────────────────────────────────────────────────────────
export default function ProductsPage() {
  const { profile } = useAuth();
  const { effectiveOwnerId } = useChain();
  const { t } = useTranslation();
  const [items, setItems] = useState<Product[]>([]);
  const [loading, setLoading] = useState(true);
  const [open, setOpen] = useState(false);
  const [editItem, setEditItem] = useState<Product | null>(null);
  const [category, setCategory] = useState("");
  const [categoriesReady, setCategoriesReady] = useState(false);
  // DB categories loaded from store_categories
  const [storeCategories, setStoreCategories] = useState<{ id: string; name: string }[]>([]);
  const [stockNumpadId, setStockNumpadId] = useState<string | null>(null);
  // Tracks the source that opened StockNumpad so Back can return to it:
  // "addDialog" = came from the "+ Add Items" dialog (reopen it)
  // "editDialog" = came from editing an existing item (reopen it)
  // null = opened directly from product list card
  const [stockNumpadSource, setStockNumpadSource] = useState<"addDialog" | "editDialog" | null>(null);
  // Holds the product that was being edited when we navigated to StockNumpad,
  // so Back can reliably restore the Edit Item dialog regardless of Radix state.
  const editItemForBackRef = useRef<Product | null>(null);
  const [showBulkEdit, setShowBulkEdit] = useState(false);
  const [showExportConfirm, setShowExportConfirm] = useState(false);
  const [exportBusy, setExportBusy] = useState(false);
  const [bulkSeed, setBulkSeed] = useState<{ lines: PurchaseOrderLine[]; supplierName: string; products?: Product[]; skipToPreview?: boolean } | null>(null);
  const [addChooser, setAddChooser] = useState(false);
  const [poListOpen, setPoListOpen] = useState(false);
  const [poLoading, setPoLoading] = useState(false);
  const [poTemplates, setPoTemplates] = useState<PurchaseOrderTemplate[]>([]);

  // ── Detect wallet "Use template" navigation ─────────────────────────────────
  useEffect(() => {
    if (window.location.hash !== "#po-use") return;
    window.history.replaceState(null, "", window.location.pathname);
    const ownerKey = ownerIdForQuery;
    const raw = localStorage.getItem(`pospro-po-seed-${ownerKey}`);
    if (!raw) return;
    try {
      const seed = JSON.parse(raw) as { lines: PurchaseOrderLine[]; supplierName: string };
      localStorage.removeItem(`pospro-po-seed-${ownerKey}`);
      setBulkSeed({ ...seed, skipToPreview: true });
      setShowBulkEdit(true);
    } catch { /* ignore */ }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  // Preload product images so the grid renders instantly and works offline
  useImageCache(items.map((p) => productImageUrl(p.image_url)));

  // ── Scanner panel state ──────────────────────────────────────────────────────
  const [showScannerPanel, setShowScannerPanel] = useState(false);
  const [scannerExternalDetected, setScannerExternalDetected] = useState(false);
  const [scannerLastScanned, setScannerLastScanned] = useState<string | null>(null);
  const scannerKeyboardBuffer = useRef<string>("");

  useEffect(() => {
    const toggleHandler = () => setShowScannerPanel((prev) => !prev);
    window.addEventListener("pospro-toggle-scanner-panel", toggleHandler);
    return () => window.removeEventListener("pospro-toggle-scanner-panel", toggleHandler);
  }, []);

  const tryExternalScanner = async (): Promise<boolean> => {
    try {
      if ("hid" in navigator) {
        const devices = await (navigator as any).hid.getDevices();
        if (devices && devices.length > 0) {
          setScannerExternalDetected(true);
          return true;
        }
      }
    } catch (e) {
      console.warn("WebHID not available:", e);
    }
    return false;
  };

  const requestHidPermission = async (): Promise<boolean> => {
    try {
      if ("hid" in navigator) {
        const devices = await (navigator as any).hid.requestDevice({ filters: [] });
        if (devices && devices.length > 0) {
          setScannerExternalDetected(true);
          return true;
        }
      }
    } catch (e) {
      console.warn("HID permission denied:", e);
    }
    return false;
  };

  useEffect(() => {
    if (!showScannerPanel) return;
    const initScanner = async () => {
      const hasExternal = await tryExternalScanner();
      if (!hasExternal) {
        await requestHidPermission();
      }
    };
    initScanner();

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Enter") {
        const code = scannerKeyboardBuffer.current.trim();
        if (code) {
          setScannerLastScanned(code);
          playBeep();
          window.dispatchEvent(new CustomEvent("pospro-raw-barcode", { detail: code }));
          setTimeout(() => setScannerLastScanned(null), 1500);
          scannerKeyboardBuffer.current = "";
        }
        return;
      }
      if (e.key.length === 1) {
        scannerKeyboardBuffer.current += e.key;
      }
    };

    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [showScannerPanel]);

  const handleChangeScannerDevice = async () => {
    setScannerExternalDetected(false);
    const granted = await requestHidPermission();
    if (!granted) {
      toast.error("No scanner selected. Please connect a POS scanner.");
    }
  };

  const profileRef = useRef(profile);
  useEffect(() => { profileRef.current = profile; }, [profile]);

  const load = useCallback(async () => {
    const p = profileRef.current;
    if (!p) return;
    const ownerIdForQuery = effectiveOwnerId((p.role === "manager" || p.job_title === "manager") ? (p.parent_id ?? p.id) : p.id);
    const [{ data }, { data: varRows }] = await Promise.all([
      supabase.from("products").select("*").eq("owner_id", ownerIdForQuery).order("name", { ascending: true }),
      supabase.from("product_variations").select("id, product_id, name, price, sort_order").eq("owner_id", ownerIdForQuery).order("sort_order", { ascending: true }),
    ]);
    const varsByProduct: Record<string, any[]> = {};
    for (const v of varRows ?? []) {
      (varsByProduct[v.product_id] ??= []).push(v);
    }
    const products = (data ?? []).map((p: any) => ({ ...p, product_variations: varsByProduct[p.id] ?? null }));
    setItems(products as Product[]);
    setLoading(false);
  }, [effectiveOwnerId]);

  useEffect(() => {
    if (!profile?.id) return;
    load();
    const ownerIdForQuery = effectiveOwnerId((profile.role === "manager" || profile.job_title === "manager") ? (profile.parent_id ?? profile.id) : profile.id);
    const ch = supabase
      .channel(`products-mgmt-${ownerIdForQuery}`)
      .on("postgres_changes", { event: "*", schema: "public", table: "products", filter: `owner_id=eq.${ownerIdForQuery}` }, () => load())
      .subscribe();
    return () => { supabase.removeChannel(ch); };
  }, [profile?.id, load, effectiveOwnerId]);

  // Load store categories
  useEffect(() => {
    if (!profile?.id) return;
    const ownerIdForQuery = effectiveOwnerId((profile.role === "manager" || profile.job_title === "manager") ? (profile.parent_id ?? profile.id) : profile.id);
    supabase
      .from("store_categories")
      .select("id, name")
      .eq("owner_id", ownerIdForQuery)
      .order("sort_order", { ascending: true })
      .then(({ data }) => {
        const cats = data ?? [];
        setStoreCategories(cats);
        setCategory((prev) => (prev && cats.some((c) => c.id === prev) ? prev : (cats[0]?.id ?? "")));
        setCategoriesReady(true);
      });
  }, [profile?.id, effectiveOwnerId]);

  if (profile?.role !== "owner" && profile?.role !== "manager" && profile?.job_title !== "manager") {
    return <div className="text-center text-muted-foreground py-20">Only owners and managers can manage items.</div>;
  }

  const ownerIdForQuery = effectiveOwnerId(
    (profile.role === "manager" || (profile as any).job_title === "manager")
      ? (profile.parent_id ?? profile.id)
      : profile.id
  );
  const filtered = category ? items.filter((p) => p.category === category) : [];
  const gridReady = !loading && categoriesReady;

  const updateStock = async (id: string, delta: number) => {
    const item = items.find((p) => p.id === id);
    if (!item) return;
    const newQty = Math.max(0, (item.stock_qty ?? 0) + delta);
    setItems((prev) => prev.map((p) => p.id === id ? { ...p, stock_qty: newQty } : p));
    const { error } = await supabase.from("products").update({ stock_qty: newQty }).eq("id", id);
    if (error) {
      toast.error(error.message);
      setItems((prev) => prev.map((p) => p.id === id ? { ...p, stock_qty: item.stock_qty } : p));
    }
  };

  const stockNumpadProduct = stockNumpadId ? items.find((p) => p.id === stockNumpadId) : null;

  return (
    <div className={showScannerPanel ? "md:ml-72" : ""}>
      {/* Left scanner panel - fixed on desktop, hidden on mobile */}
      {showScannerPanel && (
        <div className="hidden md:flex fixed left-0 top-14 w-72 h-[calc(100vh-3.5rem)] bg-background/95 backdrop-blur border-r border-border z-30 flex-col">
          <div className="px-4 py-3 border-b border-border flex items-center justify-between">
            <h2 className="font-black text-sm">Scanner</h2>
            <button onClick={() => setShowScannerPanel(false)} className="h-7 w-7 rounded-md bg-white/10 flex items-center justify-center text-white hover:bg-white/20 transition">
              <X className="h-4 w-4" />
            </button>
          </div>
          <div className="flex-1 overflow-y-auto px-3 py-3 space-y-3">
            {scannerExternalDetected ? (
              <div className="text-center space-y-2">
                <div className="h-12 w-12 rounded-full bg-green-500/20 border-2 border-green-500/40 flex items-center justify-center mx-auto">
                  <CheckCircle2 className="h-6 w-6 text-green-700" />
                </div>
                <p className="text-xs font-black text-green-700">Scanner Connected</p>
                <p className="text-[10px] text-muted-foreground">Scan barcodes to auto-fill item forms</p>
              </div>
            ) : (
              <div className="text-center space-y-2">
                <div className="h-12 w-12 rounded-full bg-amber-500/20 border-2 border-amber-500/40 flex items-center justify-center mx-auto">
                  <Loader2 className="h-6 w-6 text-amber-400 animate-spin" />
                </div>
                <p className="text-xs font-black text-amber-400">No Scanner</p>
                <p className="text-[10px] text-muted-foreground">Connect external scanner or scan barcode to auto-connect</p>
              </div>
            )}

            {scannerLastScanned && (
              <div className="bg-green-500 text-white px-3 py-2 rounded-xl font-black text-xs shadow-lg text-center">
                Scanned: {scannerLastScanned}
              </div>
            )}

            <div className="text-center pt-2">
              <p className="text-[10px] text-muted-foreground">Scanned barcodes will auto-fill the barcode field in the item form</p>
            </div>
          </div>
          <div className="p-3 border-t border-border space-y-2">
            {scannerExternalDetected && (
              <button
                onClick={handleChangeScannerDevice}
                className="w-full h-9 rounded-xl text-[11px] font-black border border-border hover:bg-muted/30 transition"
              >
                Change Device
              </button>
            )}
            <button
              onClick={() => setShowScannerPanel(false)}
              className="w-full h-10 rounded-xl font-black text-xs text-primary-foreground shadow-lg active:scale-[0.98] transition"
              style={{ background: "var(--gradient-hero)" }}
            >
              Done
            </button>
          </div>
        </div>
      )}

      {/* Sticky sub-header — sits below the app header */}
      <div className="sticky top-0 z-30 -mx-3 px-3 py-2 bg-background/95 backdrop-blur border-b border-border space-y-2">
        <div className="flex items-center justify-between">
          <div>
            <h1 className="text-xl font-black leading-tight">{t("products_title", "Items")}</h1>
            <p className="text-muted-foreground text-xs">{items.length} {items.length === 1 ? t("item_1", "item") : t("items_n", "items")}</p>
          </div>
          <div className="flex items-center gap-2">
            <Button
              size="sm"
              type="button"
              onClick={() => setShowExportConfirm(true)}
              disabled={items.length === 0}
              className="hidden sm:inline-flex font-bold h-8 w-8 p-0"
              variant="outline"
              style={{ borderColor: "var(--primary)", color: "var(--primary)" }}
              title={t("export_items", "Export items")}
              aria-label={t("export_items", "Export items")}
            >
              <Download className="h-3.5 w-3.5" />
            </Button>
            <Button
              size="sm"
              onClick={() => setShowBulkEdit(true)}
              className="font-bold h-8 px-3"
              variant="outline"
              style={{ borderColor: "var(--primary)", color: "var(--primary)" }}
            >
              <Pencil className="h-3.5 w-3.5 mr-1" /> {t("bulk_edit", "Bulk Edit")}
            </Button>
            <Button
              size="sm"
              className="font-bold h-8"
              style={{ background: "var(--gradient-hero)", color: "var(--primary-foreground)" }}
              onClick={() => setAddChooser(true)}
            >
              + {t("add_items", "Add Items")}
            </Button>
          <Dialog open={open} onOpenChange={setOpen}>
            <AddItemDialog
                key={open ? "open" : "closed"}
                ownerId={ownerIdForQuery}
                defaultCategory={category}
                onDone={() => { setOpen(false); load(); }}
                onSaved={(product) => {
                  setItems((prev) => [...prev, product]);
                  // Save new product so Back from stock step reopens it in edit mode (preserves form data)
                  editItemForBackRef.current = product;
                  setStockNumpadSource("addDialog");
                  setStockNumpadId(product.id);
                }}
                onImportBulk={(products, lines) => {
                  setItems((prev) => {
                    const ids = new Set(prev.map((p) => p.id));
                    return [...prev, ...products.filter((p) => !ids.has(p.id))];
                  });
                  setOpen(false);
                  setBulkSeed({
                    lines,
                    supplierName: "",
                    products,
                  });
                  setShowBulkEdit(true);
                }}
              />
          </Dialog>
          </div>
        </div>
        {/* Mobile: horizontal scroll; sm+: fixed grid */}
        <div className="sm:hidden flex gap-1.5 overflow-x-auto scrollbar-none pb-0.5">
          {storeCategories.map((cat) => (
            <button
              key={cat.id}
              onClick={() => setCategory(cat.id)}
              className={`h-10 shrink-0 rounded-xl font-black transition flex items-center justify-center px-4 ${
                category === cat.id ? "text-primary-foreground" : "bg-muted text-muted-foreground"
              }`}
              style={category === cat.id ? { background: "var(--gradient-hero)" } : {}}
            >
              <span className="text-xs leading-none whitespace-nowrap">{cat.name}</span>
            </button>
          ))}
        </div>
        <div className="hidden sm:flex flex-wrap gap-1.5">
          {storeCategories.map((cat) => (
            <button
              key={cat.id}
              onClick={() => setCategory(cat.id)}
              className={`h-10 rounded-xl font-black transition flex items-center justify-center px-4 ${
                category === cat.id ? "text-primary-foreground" : "bg-muted text-muted-foreground hover:text-foreground"
              }`}
              style={category === cat.id ? { background: "var(--gradient-hero)" } : {}}
            >
              <span className="text-xs leading-none whitespace-nowrap">{cat.name}</span>
            </button>
          ))}
        </div>
      </div>

      <div className="pt-3">
        {!gridReady ? (
          <div className="flex justify-center py-20"><Loader2 className="h-8 w-8 animate-spin text-primary" /></div>
        ) : filtered.length === 0 ? (
          <div className="text-center py-20 text-muted-foreground">No {storeCategories.find(c => c.id === category)?.name ?? "items"} yet — tap Add Item.</div>
        ) : (
          <div className="grid grid-cols-4 min-[500px]:grid-cols-5 min-[640px]:grid-cols-6 min-[780px]:grid-cols-7 gap-2">
            {filtered.map((p) => (
              <div key={p.id} className="flex flex-col rounded-2xl overflow-hidden border border-border" style={{ background: "var(--gradient-card)" }}>
                <div className="aspect-[3/4] relative w-full">
                  {p.image_url ? (
                    <img
                      src={productImageUrl(p.image_url)!}
                      alt=""
                      className="absolute inset-0 w-full h-full object-cover"
                      onError={(e) => {
                        const img = e.currentTarget as HTMLImageElement;
                        img.style.display = "none";
                        const fallback = img.nextElementSibling as HTMLElement | null;
                        if (fallback) fallback.style.display = "flex";
                      }}
                    />
                  ) : null}
                  <div
                    className="absolute inset-0 items-center justify-center text-4xl"
                    style={{ display: p.image_url ? "none" : "flex" }}
                  >
                    {categoryIcon(p.category ?? "drinks")}
                  </div>

                  {/* Out-of-stock overlay — tappable to open qty editor */}
                  {(p.stock_qty ?? 0) === 0 && (
                    <div
                      onClick={(e) => { e.stopPropagation(); setEditItem(p); }}
                      className="absolute inset-0 z-[5] flex items-center justify-center bg-red-950/75 backdrop-blur-[1px] cursor-pointer active:bg-red-950/90 transition"
                    >
                      <div className="bg-red-600 rounded-xl px-2 py-1 shadow-lg">
                        <span className="text-white text-[10px] font-black uppercase tracking-wider leading-none">Out of Stock</span>
                      </div>
                    </div>
                  )}

                  {/* Stock qty — top-left, display only */}
                  <div
                    className="absolute top-1.5 left-1.5 h-10 min-w-[2.5rem] px-2 rounded-full flex items-center justify-center bg-black/70 shadow z-10"
                  >
                    <span className="text-base font-black text-white leading-none">{p.stock_qty ?? 0}</span>
                  </div>

                  {/* Edit button — bottom-left orange circle */}
                  <button
                    onClick={(e) => { e.stopPropagation(); setEditItem(p); }}
                    className="absolute bottom-1.5 left-1.5 h-10 w-10 rounded-full flex items-center justify-center active:scale-95 transition shadow z-20"
                    style={{ background: "var(--gradient-hero)" }}
                    title="Edit item"
                  >
                    <Pencil className="h-4 w-4 text-black" />
                  </button>

                  {/* LOW stock badge — top-right */}
                  {(p.stock_qty ?? 0) > 0 && (p.stock_qty ?? 0) <= 5 && (
                    <div className="absolute top-1.5 right-1.5 z-10 bg-red-600 rounded-md px-1.5 py-0.5 shadow">
                      <span className="text-white text-[9px] font-black uppercase tracking-wider leading-none">LOW</span>
                    </div>
                  )}

                  {/* Delete button — bottom-right red circle, same size as edit */}
                  <div className="absolute bottom-1.5 right-1.5 z-20">
                    <AlertDialog>
                      <AlertDialogTrigger asChild>
                        <button
                          onClick={(e) => e.stopPropagation()}
                          className="h-10 w-10 rounded-full flex items-center justify-center bg-red-600 active:scale-95 transition shadow"
                        >
                          <Trash2 className="h-4 w-4 text-white" />
                        </button>
                      </AlertDialogTrigger>
                      <AlertDialogContent>
                        <AlertDialogHeader>
                          <AlertDialogTitle>Delete {p.name}?</AlertDialogTitle>
                          <AlertDialogDescription>
                            Remaining stock is reversed at cost price. Units already sold stay on the books. If that purchase is still unpaid, the supplier amount owing drops by the same amount.
                          </AlertDialogDescription>
                        </AlertDialogHeader>
                        <AlertDialogFooter className="flex-row gap-3 mt-2">
                          <AlertDialogCancel className="flex-1 h-14 text-base font-black m-0">Cancel</AlertDialogCancel>
                          <AlertDialogAction
                            className="flex-1 h-14 text-base font-black bg-destructive hover:bg-destructive/90"
                            onClick={async () => {
                              const expErr = await insertRevertedStockExpense({
                                ownerId: ownerIdForQuery,
                                productName: p.name,
                                qty: p.stock_qty ?? 0,
                                amount: money(Number(p.cost_price ?? 0) * (p.stock_qty ?? 0)),
                                supplierName: p.supplier_name,
                                expenseId: p.stock_last_expense_id,
                                expenseDate: new Date().toISOString().split("T")[0],
                              });
                              if (expErr) { toast.error(expErr); return; }
                              const { error } = await supabase.from("products").delete().eq("id", p.id);
                              if (error) { toast.error(error.message); return; }
                              load();
                            }}
                          >Delete</AlertDialogAction>
                        </AlertDialogFooter>
                      </AlertDialogContent>
                    </AlertDialog>
                  </div>
                </div>

                {/* ── Title + CP / SP below image ── */}
                {(() => {
                  const cp = Number(p.cost_price ?? 0);
                  const sp = Number(p.price ?? 0);
                  const cpMissing = cp === 0;
                  const spMissing = sp === 0;
                  return (
                    <div className="px-1.5 py-1.5 pointer-events-none select-none" style={{ background: "rgba(var(--primary-rgb, 251 146 60) / 0.10)", borderTop: "1px solid rgba(var(--primary-rgb, 251 146 60) / 0.35)" }}>
                      <div className="font-bold text-[11px] truncate leading-tight" style={{ color: "var(--primary)" }}>{p.name}</div>
                      <div className="font-black text-[10px] leading-tight mt-0.5" style={{ color: cpMissing ? "#b91c1c" : "var(--primary)" }}>
                        {t("cp_short", "CP")}: ${cp.toFixed(2)}
                      </div>
                      <div className="font-black text-[10px] leading-tight" style={{ color: spMissing ? "#b91c1c" : "var(--primary)" }}>
                        {t("sp_short", "SP")}: ${sp.toFixed(2)}
                      </div>
                    </div>
                  );
                })()}

              </div>
            ))}
          </div>
        )}
      </div>

      {stockNumpadId && stockNumpadProduct && (
        <StockNumpad
          productId={stockNumpadId}
          productName={stockNumpadProduct.name}
          supplierName={stockNumpadProduct.supplier_name}
          ownerId={ownerIdForQuery}
          currentQty={stockNumpadProduct.stock_qty ?? 0}
          costPrice={stockNumpadProduct.cost_price ?? 0}
          stockQtyUndo={stockNumpadProduct.stock_qty_undo ?? null}
          stockQtyUndoSaved={stockNumpadProduct.stock_qty_undo_saved ?? null}
          lastExpenseId={stockNumpadProduct.stock_last_expense_id ?? null}
          unit={(() => {
            const unitRow = (stockNumpadProduct as any).product_variations?.find?.((v: any) => v.name?.startsWith("_unit:"));
            return unitRow ? unitRow.name.slice(6) : "each";
          })()}
          onClose={() => { setStockNumpadId(null); setStockNumpadSource(null); }}
          onBack={
            stockNumpadSource === "addDialog"
              ? () => {
                  setStockNumpadId(null);
                  setStockNumpadSource(null);
                  // Reopen as edit mode so all saved fields are populated — not a blank form
                  if (editItemForBackRef.current) {
                    setEditItem(editItemForBackRef.current);
                    editItemForBackRef.current = null;
                  }
                }
              : stockNumpadSource === "editDialog"
              ? () => {
                  setStockNumpadId(null);
                  setStockNumpadSource(null);
                  // Restore the edit dialog with the product that was being edited
                  if (editItemForBackRef.current) {
                    setEditItem(editItemForBackRef.current);
                    editItemForBackRef.current = null;
                  }
                }
              : undefined
          }
          onSaved={(patch) => {
            setItems((prev) => prev.map((p) => p.id === stockNumpadId ? { ...p, ...patch } : p));
          }}

        />
      )}

      {/* Edit Item Dialog */}
      {editItem && (
        <Dialog open={!!editItem} onOpenChange={(o) => { if (!o) setEditItem(null); }}>
          <AddItemDialog
            key={`edit-${editItem.id}`}
            ownerId={ownerIdForQuery}
            editProduct={editItem}
            onDone={() => { setEditItem(null); load(); }}
            onSaved={(updated) => {
              setItems((prev) => prev.map((p) => p.id === updated.id ? { ...p, ...updated } : p));
              // Save the updated product so Back can restore the edit dialog
              editItemForBackRef.current = { ...updated };
              setEditItem(null); // close the dialog cleanly before opening numpad
              setStockNumpadSource("editDialog");
              // Open the stock numpad so the user can add new stock at the updated cost price
              setStockNumpadId(updated.id);
            }}
          />
        </Dialog>
      )}

      {/* Bulk Edit Modal — regular */}
      {showBulkEdit && (
        <BulkEditModal
          items={bulkSeed
            ? (bulkSeed.products
              ?? bulkSeed.lines.map((l) => items.find((p) => p.id === l.productId)).filter((p): p is Product => !!p))
            : items}
          ownerId={ownerIdForQuery}
          storeCategories={storeCategories}
          askSaveTemplate
          seedLines={bulkSeed?.lines}
          initialSupplier={bulkSeed?.supplierName}
          skipToPreview={bulkSeed?.skipToPreview}
          onSaveTemplate={(name, supplier, lines) => savePurchaseOrder(ownerIdForQuery, name, supplier, lines)}
          onClose={() => { setShowBulkEdit(false); setBulkSeed(null); }}
          onSaved={(patches) => {
            setItems((prev) => prev.map((p) => {
              const patch = patches.find((x) => x.id === p.id);
              return patch ? {
                ...p,
                stock_qty: patch.stock_qty,
                stock_last_expense_id: patch.stock_last_expense_id,
                ...(patch.cost_price !== undefined ? { cost_price: patch.cost_price } : {}),
                ...(patch.price !== undefined ? { price: patch.price } : {}),
                ...(patch.barcode !== undefined ? { barcode: patch.barcode } : {}),
                ...(patch.supplier_name !== undefined ? { supplier_name: patch.supplier_name } : {}),
              } : p;
            }));
            setBulkSeed(null);
          }}
        />
      )}

      {showExportConfirm && (
        <div className="fixed inset-0 z-[70] flex items-center justify-center p-4 bg-black/70" onClick={() => { if (!exportBusy) setShowExportConfirm(false); }}>
          <div
            className="w-full max-w-sm rounded-3xl border border-border p-5 flex flex-col gap-4"
            style={{ background: "var(--gradient-card)" }}
            onClick={(e) => e.stopPropagation()}
          >
            <h2 className="font-black text-lg text-center">
              {t("export_all_confirm", "Do you want to export all items?")}
            </h2>
            <p className="text-[11px] text-muted-foreground text-center leading-relaxed">
              {t(
                "export_all_hint",
                "Downloads a CSV with all item details. You can re-upload it later with Import to get back up quickly.",
              )}
            </p>
            <div className="grid grid-cols-2 gap-2">
              <button
                type="button"
                disabled={exportBusy}
                onClick={() => setShowExportConfirm(false)}
                className="h-12 rounded-2xl font-black text-sm border border-border"
              >
                {t("no", "No")}
              </button>
              <button
                type="button"
                disabled={exportBusy}
                onClick={async () => {
                  setExportBusy(true);
                  try {
                    const catMap = Object.fromEntries(storeCategories.map((c) => [c.id, c.name]));
                    const csv = buildProductsExportCsv(items, catMap);
                    const stamp = new Date().toISOString().slice(0, 10);
                    await downloadText(`pos-pro-items-${stamp}.csv`, csv);
                    toast.success(`Exported ${items.length} item${items.length === 1 ? "" : "s"}`);
                    setShowExportConfirm(false);
                  } catch (e: unknown) {
                    toast.error(e instanceof Error ? e.message : "Export failed");
                  } finally {
                    setExportBusy(false);
                  }
                }}
                className="h-12 rounded-2xl font-black text-sm text-primary-foreground"
                style={{ background: "var(--gradient-hero)" }}
              >
                {exportBusy ? <Loader2 className="h-4 w-4 animate-spin mx-auto" /> : t("yes", "Yes")}
              </button>
            </div>
          </div>
        </div>
      )}

      {addChooser && (
        <div className="fixed inset-0 z-[70] flex items-center justify-center p-4 bg-black/70" onClick={() => setAddChooser(false)}>
          <div
            className="w-full max-w-sm rounded-3xl border border-border p-5 flex flex-col gap-3"
            style={{ background: "var(--gradient-card)" }}
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between">
              <h2 className="font-black text-lg">To add from where?</h2>
              <button type="button" onClick={() => setAddChooser(false)} className="h-8 w-8 rounded-full flex items-center justify-center bg-muted">
                <X className="h-4 w-4" />
              </button>
            </div>
            <button
              type="button"
              onClick={async () => {
                setAddChooser(false);
                setPoListOpen(true);
                setPoLoading(true);
                try {
                  setPoTemplates(await listPurchaseOrders(ownerIdForQuery));
                } catch (e: unknown) {
                  toast.error(e instanceof Error ? e.message : "Could not load purchase orders");
                  setPoTemplates([]);
                } finally {
                  setPoLoading(false);
                }
              }}
              className="w-full h-14 rounded-2xl font-black text-sm text-primary-foreground"
              style={{ background: "var(--gradient-hero)" }}
            >
              Purchase Order List
            </button>
            <button
              type="button"
              onClick={() => {
                setAddChooser(false);
                setOpen(true);
              }}
              className="w-full h-14 rounded-2xl font-black text-sm border border-border"
              style={{ background: "#e0f2fe", color: "#0c4a6e" }}
            >
              New List
            </button>
          </div>
        </div>
      )}

      {poListOpen && (
        <div className="fixed inset-0 z-[70] flex items-center justify-center p-4 bg-black/70" onClick={() => setPoListOpen(false)}>
          <div className="w-full max-w-sm max-h-[80dvh] rounded-3xl border border-border p-5 flex flex-col gap-3" style={{ background: "var(--gradient-card)" }} onClick={(e) => e.stopPropagation()}>
            <div className="flex items-center justify-between shrink-0">
              <h2 className="font-black text-lg">Purchase Order List</h2>
              <button type="button" onClick={() => setPoListOpen(false)} className="h-8 w-8 rounded-full flex items-center justify-center bg-muted">
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="flex-1 overflow-y-auto space-y-2">
              {poLoading ? (
                <div className="flex justify-center py-8"><Loader2 className="h-6 w-6 animate-spin text-primary" /></div>
              ) : poTemplates.length === 0 ? (
                <p className="text-sm text-muted-foreground text-center py-8">No templates yet. Start a bulk edit and save it as a template.</p>
              ) : (
                poTemplates.map((t) => (
                  <button
                    key={t.id}
                    type="button"
                    onClick={() => {
                      const lines = t.lines.filter((l) => items.some((p) => p.id === l.productId));
                      if (lines.length === 0) {
                        toast.error("None of the items in this list are still in the store");
                        return;
                      }
                      if (lines.length < t.lines.length) toast.error("Some items from this list are no longer in the store");
                      setPoListOpen(false);
                      setBulkSeed({ lines, supplierName: t.supplierName });
                      setShowBulkEdit(true);
                    }}
                    className="w-full rounded-2xl px-4 py-3 flex items-center justify-between gap-3 text-left text-primary-foreground"
                    style={{ background: "var(--gradient-hero)" }}
                  >
                    <div className="min-w-0">
                      <div className="font-black text-sm truncate">{t.name}</div>
                      {t.supplierName && <div className="text-[11px] font-bold opacity-80 truncate">{t.supplierName}</div>}
                    </div>
                    <div className="text-xs font-black shrink-0">{t.lines.length} item{t.lines.length !== 1 ? "s" : ""}</div>
                  </button>
                ))
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

// ─── ProdVarsBlock — eBay-style variation rows ────────────────────────────────
const PV_UNITS = ["each","lb","lbs","oz","kg","g","bag","bunch","bundle","lot","box","pack","case","dozen","pallet"];
type ProdVar = { id?: string; name: string; price: string; qty: string };

function ProdVarsBlock({ prodVars, setProdVars, activeNumpad, setActiveNumpad, numpadRef }: {
  prodVars: ProdVar[];
  setProdVars: React.Dispatch<React.SetStateAction<ProdVar[]>>;
  activeNumpad: string | null;
  setActiveNumpad: (v: string | null) => void;
  numpadRef: React.RefObject<HTMLDivElement | null>;
}) {
  const pvNumpad    = (i: number) => `pv_${i}`;
  const pvQtyNumpad = (i: number) => `pvq_${i}`;
  const NUMPAD_KEYS = ["1","2","3","4","5","6","7","8","9",".","0","⌫"];

  useNumpadKeyboard({
    enabled: !!activeNumpad,
    onKey: (k) => {
      if (!activeNumpad) return;
      if (activeNumpad.startsWith("pvq_")) {
        const i = parseInt(activeNumpad.slice(4), 10);
        setProdVars((pv) => pv.map((x, j) => {
          if (j !== i) return x;
          const cur = x.qty ?? "";
          if (k === "⌫") return { ...x, qty: cur.slice(0, -1) };
          if (k === ".") return cur.includes(".") ? x : { ...x, qty: cur + "." };
          const dotIdx = cur.indexOf(".");
          if (dotIdx !== -1 && cur.length - dotIdx > 2) return x;
          return { ...x, qty: cur === "0" ? k : cur + k };
        }));
        return;
      }
      if (activeNumpad.startsWith("pv_")) {
        const i = parseInt(activeNumpad.slice(3), 10);
        setProdVars((pv) => pv.map((x, j) => {
          if (j !== i) return x;
          if (k === "⌫") return { ...x, price: x.price.slice(0, -1) };
          if (k === ".") return x.price.includes(".") ? x : { ...x, price: x.price + "." };
          const dotIdx = x.price.indexOf(".");
          if (dotIdx !== -1 && x.price.length - dotIdx > 2) return x;
          return { ...x, price: x.price === "0" ? k : x.price + k };
        }));
      }
    },
    onEnter: () => setActiveNumpad(null),
  });

  return (
    <div className="space-y-2">
      <div className="flex items-center justify-between">
        <Label className="text-xs">🏷️ Variations <span className="text-muted-foreground font-normal">(optional)</span></Label>
        <span className="text-[10px] text-muted-foreground">e.g. 1 lb · $1 | 100 lbs · $50</span>
      </div>
      {prodVars.length === 0 ? (
        <button type="button"
          onClick={() => setProdVars([{ name: "each", price: "", qty: "1" }])}
          className="w-full h-9 rounded-lg border border-dashed border-border text-xs font-bold text-muted-foreground hover:bg-muted/20 transition">
          + Add a variation
        </button>
      ) : (
        <div className="space-y-3">
          {prodVars.map((v, i) => (
            <div key={i} className="rounded-xl border border-border p-3 space-y-2" style={{ background: "var(--gradient-card)" }}>
              <div className="flex items-center gap-2">
                <div className="flex flex-col flex-1">
                  <span className="text-[10px] text-muted-foreground mb-1">Quantity</span>
                  <div
                    className={`h-9 rounded-lg border flex items-center px-3 cursor-pointer transition ${activeNumpad === pvQtyNumpad(i) ? "border-primary bg-muted/50" : "border-border bg-muted/30"}`}
                    onClick={() => {
                      if (activeNumpad !== pvQtyNumpad(i)) {
                        setProdVars(pv => pv.map((x, j) => j === i ? { ...x, qty: "" } : x));
                      }
                      setActiveNumpad(activeNumpad === pvQtyNumpad(i) ? null : pvQtyNumpad(i));
                    }}
                  >
                    <span className={`text-sm font-black ${activeNumpad === pvQtyNumpad(i) ? "text-primary" : v.qty ? "text-muted-foreground" : "text-muted-foreground/40"}`}>
                      {activeNumpad === pvQtyNumpad(i) ? (v.qty || "") : (v.qty || "1")}
                    </span>
                  </div>
                </div>
                <div className="flex flex-col flex-[2]">
                  <span className="text-[10px] text-muted-foreground mb-1">Unit</span>
                  <select
                    value={v.name}
                    onChange={(e) => setProdVars(pv => pv.map((x, j) => j === i ? { ...x, name: e.target.value } : x))}
                    className="h-9 rounded-lg border border-border bg-muted px-2 text-sm font-bold outline-none cursor-pointer"
                  >
                    {PV_UNITS.map((u) => <option key={u} value={u}>{u}</option>)}
                  </select>
                </div>
                <div className="flex flex-col flex-[2]">
                  <span className="text-[10px] text-muted-foreground mb-1">Price</span>
                  <div
                    className={`h-9 rounded-lg border flex items-center px-3 cursor-pointer transition ${activeNumpad === pvNumpad(i) ? "border-primary bg-muted/50" : "border-border bg-muted/30"}`}
                    onClick={() => setActiveNumpad(activeNumpad === pvNumpad(i) ? null : pvNumpad(i))}
                  >
                    <span className={`text-sm font-black ${activeNumpad === pvNumpad(i) ? "text-primary" : "text-muted-foreground"}`}>
                      ${v.price || "0.00"}
                    </span>
                  </div>
                </div>
                <div className="flex flex-col justify-end">
                  <span className="text-[10px] text-transparent mb-1">·</span>
                  <button type="button"
                    onClick={() => setProdVars(pv => pv.filter((_, j) => j !== i))}
                    className="h-9 w-9 rounded-lg flex items-center justify-center text-red-700 hover:bg-red-500/10 transition">
                    <X className="h-4 w-4" />
                  </button>
                </div>
              </div>

              {v.qty && v.name && v.price && parseFloat(v.price) > 0 && (
                <p className="text-xs font-bold" style={{ color: "var(--primary)" }}>
                  {v.qty} {v.name} — ${parseFloat(v.price).toFixed(2)}
                </p>
              )}

              {activeNumpad === pvQtyNumpad(i) && (
                <div ref={numpadRef} className="grid grid-cols-3 gap-1.5">
                  {NUMPAD_KEYS.map((k) => (
                    <button key={k} type="button"
                      onClick={() => {
                        setProdVars(pv => pv.map((x, j) => {
                          if (j !== i) return x;
                          const cur = x.qty ?? "";
                          if (k === "⌫") return { ...x, qty: cur.slice(0, -1) };
                          if (k === ".") return cur.includes(".") ? x : { ...x, qty: cur + "." };
                          const dotIdx = cur.indexOf(".");
                          if (dotIdx !== -1 && cur.length - dotIdx > 2) return x;
                          return { ...x, qty: cur === "0" ? k : cur + k };
                        }));
                      }}
                      className={`h-11 rounded-xl font-black text-lg transition active:scale-95 ${k === "⌫" ? "bg-destructive/20 text-destructive" : "bg-muted hover:bg-muted/70 text-foreground"}`}
                    >{k}</button>
                  ))}
                </div>
              )}

              {activeNumpad === pvNumpad(i) && (
                <div ref={numpadRef} className="grid grid-cols-3 gap-1.5">
                  {NUMPAD_KEYS.map((k) => (
                    <button key={k} type="button"
                      onClick={() => {
                        setProdVars(pv => pv.map((x, j) => {
                          if (j !== i) return x;
                          if (k === "⌫") return { ...x, price: x.price.slice(0, -1) };
                          if (k === ".") return x.price.includes(".") ? x : { ...x, price: x.price + "." };
                          const dotIdx = x.price.indexOf(".");
                          if (dotIdx !== -1 && x.price.length - dotIdx > 2) return x;
                          return { ...x, price: x.price === "0" ? k : x.price + k };
                        }));
                      }}
                      className={`h-11 rounded-xl font-black text-lg transition active:scale-95 ${k === "⌫" ? "bg-destructive/20 text-destructive" : "bg-muted hover:bg-muted/70 text-foreground"}`}
                    >{k}</button>
                  ))}
                </div>
              )}
            </div>
          ))}
          <button type="button"
            onClick={() => setProdVars(pv => [...pv, { name: "each", price: "", qty: "1" }])}
            className="w-full h-9 rounded-xl border border-dashed border-border text-xs font-bold text-muted-foreground hover:bg-muted/20 transition">
            + Add another option
          </button>
        </div>
      )}
    </div>
  );
}

// ─── Add Item Dialog ──────────────────────────────────────────────────────────
function CsvImportModal({
  open,
  busy,
  onClose,
  onFile,
}: {
  open: boolean;
  busy: boolean;
  onClose: () => void;
  onFile: (file: File) => void;
}) {
  const { t } = useTranslation();
  const inputRef = useRef<HTMLInputElement>(null);
  const [dragging, setDragging] = useState(false);

  if (!open) return null;

  const acceptFile = (file: File | null | undefined) => {
    if (!file) return;
    const name = file.name.toLowerCase();
    if (!name.endsWith(".csv") && file.type !== "text/csv" && file.type !== "application/vnd.ms-excel") {
      toast.error("Only CSV files are allowed");
      return;
    }
    onFile(file);
  };

  return (
    <div className="fixed inset-0 z-[80] flex items-center justify-center p-4 bg-black/70" onClick={() => { if (!busy) onClose(); }}>
      <div
        className="w-full max-w-sm rounded-3xl border border-border p-5 flex flex-col gap-4"
        style={{ background: "var(--gradient-card)" }}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between">
          <h2 className="font-black text-lg">{t("import_csv_title", "Import CSV")}</h2>
          <button
            type="button"
            disabled={busy}
            onClick={onClose}
            className="h-8 w-8 rounded-full flex items-center justify-center bg-muted disabled:opacity-40"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <button
          type="button"
          disabled={busy}
          onClick={() => inputRef.current?.click()}
          onDragEnter={(e) => { e.preventDefault(); setDragging(true); }}
          onDragOver={(e) => { e.preventDefault(); setDragging(true); }}
          onDragLeave={(e) => { e.preventDefault(); setDragging(false); }}
          onDrop={(e) => {
            e.preventDefault();
            setDragging(false);
            acceptFile(e.dataTransfer.files?.[0]);
          }}
          className="w-full rounded-2xl border-2 border-dashed px-4 py-10 flex flex-col items-center justify-center gap-2 transition disabled:opacity-50"
          style={{
            borderColor: dragging ? "var(--primary)" : "rgba(37,99,235,0.45)",
            background: dragging ? "rgba(37,99,235,0.12)" : "rgba(37,99,235,0.06)",
          }}
        >
          {busy ? (
            <Loader2 className="h-8 w-8 animate-spin text-primary" />
          ) : (
            <FileUp className="h-8 w-8" style={{ color: "#1d4ed8" }} />
          )}
          <span className="text-sm font-black text-center">
            {busy
              ? t("import_csv_busy", "Importing products…")
              : t("import_csv_drop", "Drop CSV here or tap to browse")}
          </span>
          <span className="text-[11px] text-muted-foreground font-semibold">.csv only</span>
        </button>
        <input
          ref={inputRef}
          type="file"
          accept=".csv,text/csv"
          hidden
          disabled={busy}
          onChange={(e) => {
            acceptFile(e.target.files?.[0]);
            e.target.value = "";
          }}
        />

        <p className="text-[11px] text-muted-foreground leading-relaxed text-center">
          {t(
            "import_csv_hint",
            "Product titles are required (images optional). If the CSV has CP, SP, and quantity, those fill in automatically. Total Cost is calculated as quantity × CP. All other columns are ignored.",
          )}
        </p>
      </div>
    </div>
  );
}

function AddItemDialog({ onDone, onSaved, onImportBulk, ownerId, editProduct, defaultCategory }: {
  onDone: () => void;
  onSaved: (product: Product) => void;
  onImportBulk?: (products: Product[], lines: PurchaseOrderLine[]) => void;
  ownerId: string;
  editProduct?: Product | null;
  defaultCategory?: string;
}) {
  const { profile } = useAuth();
  const { t } = useTranslation();
  const isEdit = !!editProduct;
  const [showCsvImport, setShowCsvImport] = useState(false);
  const [csvBusy, setCsvBusy] = useState(false);

  const [name,      setName]      = useState(editProduct?.name ?? "");
  const [price,     setPrice]     = useState(editProduct ? String(editProduct.price) : "");
  const [costPrice, setCostPrice] = useState(editProduct ? String(editProduct.cost_price ?? "") : "");
  const [unitsPerItem, setUnitsPerItem] = useState(editProduct ? String(editProduct.units_per_item || "") : "");
  const [shotPricePerUnit, setShotPricePerUnit] = useState(() => {
    const shotVar = editProduct?.bottle_variations?.find((v) => v.key === "shot");
    return shotVar ? String(shotVar.price) : "";
  });
  const [bottleVariations, setBottleVariations] = useState<BottleVariation[]>(
    (editProduct?.bottle_variations ?? []).filter((v) => v.key !== "shot")
  );
  // Cigarette special offer
  const [cigSpecialQty,   setCigSpecialQty]   = useState(() => {
    const sv = editProduct?.bottle_variations?.find((v) => v.key === "special");
    return sv ? String(sv.units_consumed) : "";
  });
  const [cigSpecialPrice, setCigSpecialPrice] = useState(() => {
    const sv = editProduct?.bottle_variations?.find((v) => v.key === "special");
    return sv ? String(sv.price) : "";
  });
  // Cigarette retail sale price (per cigarette sold individually)
  const [cigRetailPrice, setCigRetailPrice] = useState(() => {
    const rv = editProduct?.bottle_variations?.find((v) => v.key === "retail");
    return rv ? String(rv.price) : "";
  });
  const [category, setCategory] = useState<string>(editProduct?.category ?? defaultCategory ?? "");
  const [storeCategories, setStoreCategories] = useState<{ id: string; name: string }[]>([]);
  // Base unit for the selling price (e.g. "1 lb", "1 each") — applies to all non-liquor/cigarette categories
  const UNIT_OPTIONS = ["each","lb","lbs","oz","kg","g","bag","bunch","bundle","lot","box","pack","case","dozen","pallet"];
  const [baseUnitQty,  setBaseUnitQty]  = useState(editProduct ? String(editProduct.units_per_item || "") : "");
  const [baseUnit,     setBaseUnit]     = useState("each");
  // Generic product variations (eBay-style: qty + unit + price) — for all categories
  const [prodVars, setProdVars] = useState<ProdVar[]>(() => {
    // On edit: no existing rows yet (loaded via useEffect), start empty
    return [];
  });

  const importCsvFile = async (file: File) => {
    if (!onImportBulk) return;
    setCsvBusy(true);
    try {
      const text = await file.text();
      const { rows, error } = extractProductsFromCsv(text);
      if (error || rows.length === 0) {
        toast.error(error || "No products found in that CSV");
        return;
      }

      const cat = category || storeCategories[0]?.id || defaultCategory || "";
      if (!cat) {
        toast.error("Create a category first, then import");
        return;
      }

      const created: Product[] = [];
      const lines: PurchaseOrderLine[] = [];
      const CHUNK = 50;
      for (let i = 0; i < rows.length; i += CHUNK) {
        const chunk = rows.slice(i, i + CHUNK);
        const payload = chunk.map((r) => ({
          owner_id: ownerId,
          name: r.name,
          price: r.sellPrice,
          cost_price: r.costPrice,
          image_url: r.imageUrl,
          category: cat,
          units_per_item: 1,
          barcode: null,
          stock_qty: 0,
        }));
        const { data, error: insertErr } = await supabase
          .from("products")
          .insert(payload as any)
          .select("*");
        if (insertErr) throw new Error(insertErr.message);
        const inserted = data ?? [];
        for (let j = 0; j < inserted.length; j++) {
          const row = inserted[j];
          const src = chunk[j];
          created.push({
            ...row,
            price: Number(row.price) || src?.sellPrice || 0,
            cost_price: Number(row.cost_price) || src?.costPrice || 0,
            units_per_item: row.units_per_item ?? 0,
            bottle_variations: null,
            stock_qty: row.stock_qty ?? 0,
            sort_order: row.sort_order ?? 0,
            stock_qty_undo: row.stock_qty_undo ?? null,
            stock_qty_undo_saved: row.stock_qty_undo_saved ?? null,
            stock_last_expense_id: row.stock_last_expense_id ?? null,
          } as Product);
          const qty = src?.qty ?? 0;
          const unitCp = src?.costPrice ?? 0;
          lines.push({
            productId: row.id,
            qty,
            // Bulk Edit Total Cost = qty × unit CP (ignore any total column in the CSV)
            batchCost: csvBatchTotal(qty, unitCp),
            sellPrice: src?.sellPrice ?? 0,
          });
        }
      }

      // Base unit labels so items behave like hand-added products
      const varRows = created.map((p) => ({
        product_id: p.id,
        owner_id: ownerId,
        name: "_unit:each",
        price: Number(p.price) || 0,
        sort_order: -1,
      }));
      for (let i = 0; i < varRows.length; i += CHUNK) {
        await supabase.from("product_variations").insert(varRows.slice(i, i + CHUNK));
      }

      toast.success(`Imported ${created.length} item${created.length === 1 ? "" : "s"} — review the bulk list`);
      setShowCsvImport(false);
      onImportBulk(created, lines);
    } catch (e: unknown) {
      toast.error(e instanceof Error ? e.message : "CSV import failed");
    } finally {
      setCsvBusy(false);
    }
  };

  useEffect(() => {
    if (!ownerId) return;
    supabase
      .from("store_categories")
      .select("id, name")
      .eq("owner_id", ownerId)
      .order("sort_order", { ascending: true })
      .then(({ data }) => {
        const cats = data ?? [];
        setStoreCategories(cats);
        // Keep current / defaultCategory when valid; otherwise first category
        if (!editProduct?.category && cats.length > 0) {
          setCategory((prev) => (prev && cats.some((c) => c.id === prev) ? prev : cats[0].id));
        }
      });
  }, [ownerId]); // eslint-disable-line react-hooks/exhaustive-deps
  // Load existing generic product_variations for edit mode
  useEffect(() => {
    if (!editProduct?.id) return;
    supabase
      .from("product_variations")
      .select("id, name, price, sort_order")
      .eq("product_id", editProduct.id)
      .order("sort_order", { ascending: true })
      .then(({ data }) => {
        if (!data) return;
        // sort_order = -1 is the base unit label row
        const unitRow = data.find((v) => v.sort_order === -1);
        if (unitRow) {
          const label = unitRow.name.startsWith("_unit:") ? unitRow.name.slice(6) : unitRow.name;
          setBaseUnit(label);
        }
        const userVars = data.filter((v) => v.sort_order >= 0);
        if (userVars.length > 0) {
          setProdVars(userVars.map((v) => {
            const parts = v.name.trim().split(" ");
            const qty = parts.length >= 2 ? parts[0] : "1";
            const unit = parts.length >= 2 ? parts.slice(1).join(" ") : v.name;
            return { id: v.id, name: unit, price: String(v.price), qty };
          }));
        }
      });
  }, [editProduct?.id]); // eslint-disable-line react-hooks/exhaustive-deps
  const [barcode, setBarcode] = useState(editProduct?.barcode ?? "");
  const [barcodeReady, setBarcodeReady] = useState(false);
  const [file, setFile] = useState<File | null>(null);

  useEffect(() => {
    const handler = (e: Event) => {
      const code = (e as CustomEvent).detail;
      if (typeof code === "string") setBarcode(code);
    };
    window.addEventListener("pospro-raw-barcode", handler);
    return () => window.removeEventListener("pospro-raw-barcode", handler);
  }, []);
  const [preview, setPreview] = useState<string | null>(editProduct?.image_url ?? null);
  const [busy, setBusy] = useState(false);
  // which field the numpad is for: "selling" | "cost" | "units" | "shotprice" | "var_{i}_shots" | "var_{i}_price" | null
  const [activeNumpad, setActiveNumpad] = useState<string | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const camRef  = useRef<HTMLInputElement>(null);
  const skipStockRef = useRef(false);
  const numpadRef    = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (activeNumpad && numpadRef.current) {
      setTimeout(() => numpadRef.current?.scrollIntoView({ behavior: "smooth", block: "nearest" }), 50);
    }
  }, [activeNumpad]);

  // ── numpad ───────────────────────────────────────────────────────────────
  const handleNumpad = (k: string) => {
    let setter: (v: string) => void;
    let current: string;
    if (activeNumpad === "cost")             { setter = setCostPrice;    current = costPrice; }
    else if (activeNumpad === "baseunitqty") { setter = setBaseUnitQty;  current = baseUnitQty; }
    else                                     { setter = setPrice;        current = price; }
    if (k === "⌫") { setter(current.slice(0, -1)); return; }
    if (k === ".") { if (!current.includes(".")) setter(current + "."); return; }
    const dotIdx = current.indexOf(".");
    if (dotIdx !== -1 && current.length - dotIdx > 2) return;
    // For baseunitqty: no leading-zero suppression — just append
    if (activeNumpad === "baseunitqty") { setter(current + k); return; }
    setter(current === "0" ? k : current + k);
  };

  useNumpadKeyboard({
    enabled: !!activeNumpad,
    onKey: handleNumpad,
    onEnter: () => setActiveNumpad(null),
  });

  const InlineNumpad = ({ forField }: { forField: string }) => {
    if (activeNumpad !== forField) return null;
    return (
      <div
        ref={numpadRef}
        className="grid grid-cols-3 gap-1.5 mt-2"
        onMouseDown={e => e.stopPropagation()}
      >
        {["1","2","3","4","5","6","7","8","9",".","0","⌫"].map((k) => (
          <button key={k} type="button"
            onMouseDown={e => { e.preventDefault(); e.stopPropagation(); handleNumpad(k); }}
            onClick={e => e.preventDefault()}
            className={`h-11 rounded-xl font-black text-lg transition active:scale-95 ${k === "⌫" ? "bg-destructive/20 text-destructive" : "bg-muted hover:bg-muted/70 text-foreground"}`}
          >{k}</button>
        ))}
      </div>
    );
  };

  // ── image helpers ─────────────────────────────────────────────────────────
  const onPick = (f: File | undefined | null) => {
    if (!f) return; setFile(f); setPreview(URL.createObjectURL(f));
  };

  const clearImage = () => { setFile(null); setPreview(null); };

  // ── submit ────────────────────────────────────────────────────────────────
  const submit = async () => {
    if (!profile || !name || !price) return;
    setBusy(true);
    let image_url: string | null = null;
    if (file) {
      const ext = file.name.split(".").pop() || "jpg";
      const path = `${profile.id}/${crypto.randomUUID()}.${ext}`;
      const { error: upErr } = await supabase.storage.from("product-images").upload(path, file, { upsert: false });
      if (upErr) { toast.error(upErr.message); setBusy(false); return; }
      image_url = supabase.storage.from("product-images").getPublicUrl(path).data.publicUrl;
    } else if (isEdit) {
      image_url = editProduct?.image_url ?? null;
    }

    const costVal = parseFloat(costPrice) || 0;
    // Base unit: store qty in units_per_item, unit label as a product_variations row with sort_order = -1
    const baseUnitQtyVal = parseFloat(baseUnitQty) || 1;

    if (isEdit && editProduct) {
      const { data: updated, error } = await supabase
        .from("products")
        .update({ name: name.trim(), price: Number(price), cost_price: costVal, image_url, category, units_per_item: baseUnitQtyVal, barcode: barcode || null } as any)
        .eq("id", editProduct.id).select("*").single();
      setBusy(false);
      if (error) { toast.error(error.message); return; }
      // Save product_variations: row -1 = base unit label, rows 0+ = user variations
      await supabase.from("product_variations").delete().eq("product_id", editProduct.id);
      const varRows = [
        { product_id: editProduct.id, owner_id: ownerId, name: `_unit:${baseUnit}`, price: Number(price), sort_order: -1 },
        ...prodVars
          .filter((v) => v.name.trim() && parseFloat(v.price) > 0)
          .map((v, i) => ({ product_id: editProduct.id, owner_id: ownerId, name: `${v.qty || "1"} ${v.name}`.trim(), price: parseFloat(v.price), sort_order: i })),
      ];
      await supabase.from("product_variations").insert(varRows);
      toast.success("Item updated");
      onDone();
      if (!skipStockRef.current)
        onSaved({ ...updated, units_per_item: updated.units_per_item ?? 0, bottle_variations: null });
    } else {
      const { data: inserted, error } = await supabase.from("products").insert({
        owner_id: ownerId, name: name.trim(), price: Number(price), cost_price: costVal,
        image_url, category, units_per_item: baseUnitQtyVal, barcode: barcode || null,
      } as any).select("*").single();
      setBusy(false);
      if (error) { toast.error(error.message); return; }
      const varRows = [
        { product_id: inserted.id, owner_id: ownerId, name: `_unit:${baseUnit}`, price: Number(price), sort_order: -1 },
        ...prodVars
          .filter((v) => v.name.trim() && parseFloat(v.price) > 0)
          .map((v, i) => ({ product_id: inserted.id, owner_id: ownerId, name: `${v.qty || "1"} ${v.name}`.trim(), price: parseFloat(v.price), sort_order: i })),
      ];
      await supabase.from("product_variations").insert(varRows);
      toast.success("Item added");
      setName(""); setPrice(""); setCostPrice(""); setCategory(""); setFile(null); setPreview(null); setProdVars([]); setBaseUnitQty("1"); setBaseUnit("each");
      onDone();
      if (!skipStockRef.current)
        onSaved({ ...inserted, units_per_item: inserted.units_per_item ?? 0, bottle_variations: null });
    }
  };

  return (
    <>
    <DialogContent
      className="max-w-lg w-[calc(100vw-2rem)] max-h-[90dvh] flex flex-col p-4 gap-0"
      onInteractOutside={(e) => e.preventDefault()}
      onEscapeKeyDown={(e) => e.preventDefault()}
    >
      <DialogHeader className="shrink-0 pb-3">
        <DialogTitle>
          {isEdit ? t("edit_item", "Edit Item") : t("add_item", "Add Item")}
        </DialogTitle>
      </DialogHeader>

      <div className="flex-1 min-h-0 overflow-y-auto" style={{ scrollbarWidth: "thin", scrollbarColor: "rgba(251,146,60,0.4) transparent" }}>
        <div className="space-y-3">
            <div className="flex gap-3 items-stretch">
              <div className="relative w-1/2 aspect-[3/4] rounded-xl border-2 border-dashed border-border overflow-hidden shrink-0" style={{ background: "var(--gradient-card)" }}>
                {preview
                  ? <img src={preview} className="absolute inset-0 w-full h-full object-contain" alt="preview" />
                  : <div className="absolute inset-0 flex items-center justify-center"><ImagePlus className="h-8 w-8 text-muted-foreground/40" /></div>
                }
                {preview && (
                  <button onClick={clearImage} className="absolute top-1.5 right-1.5 bg-black/60 text-white rounded-full p-1">
                    <Trash2 className="h-3 w-3" />
                  </button>
                )}
                <input ref={camRef} type="file" accept="image/*" capture="environment" hidden onChange={(e) => onPick(e.target.files?.[0])} />
                <input ref={fileRef} type="file" accept="image/*" hidden onChange={(e) => onPick(e.target.files?.[0])} />
              </div>
              <div className="flex flex-col gap-2 flex-1 justify-center">
                <Button type="button" variant="secondary" className="w-full h-14 text-sm font-bold" onClick={() => camRef.current?.click()}>
                  <Camera className="h-5 w-5 mr-2" /> Take Photo
                </Button>
                <Button type="button" variant="secondary" className="w-full h-14 text-sm font-bold" onClick={() => fileRef.current?.click()}>
                  <ImagePlus className="h-5 w-5 mr-2" /> Upload
                </Button>
                {!isEdit && onImportBulk && (
                  <Button
                    type="button"
                    variant="secondary"
                    className="w-full h-14 text-sm font-bold"
                    onClick={() => setShowCsvImport(true)}
                  >
                    <FileUp className="h-5 w-5 mr-2" /> {t("import_csv", "Import")}
                  </Button>
                )}
                <div className="h-2" />
                <Button
                  type="button"
                  variant={barcodeReady ? "default" : "secondary"}
                  className="w-full h-14 text-sm font-bold"
                  style={barcodeReady ? { background: "var(--gradient-hero)", color: "var(--primary-foreground)" } : undefined}
                  onClick={() => {
                    setBarcodeReady((prev) => {
                      const next = !prev;
                      if (next) {
                        requestAnimationFrame(() => document.getElementById("barcode-input")?.focus());
                      }
                      return next;
                    });
                    window.dispatchEvent(new Event("pospro-toggle-scanner-panel"));
                  }}
                >
                  <span className="mr-2">{barcodeReady ? "📡" : "🏷️"}</span>
                  {barcodeReady ? t("scanner_active", "Scanner Active") : t("add_barcode", "Add Barcode")}
                </Button>
              </div>
            </div>
            <p className="text-[10px] text-muted-foreground/70 leading-snug">
              💡 For best results, use a clear photo with good lighting.
            </p>

            {/* Barcode */}
            <div>
              <Label className="text-xs">Barcode</Label>
              <Input id="barcode-input" value={barcode} onChange={(e) => setBarcode(e.target.value)} placeholder={barcodeReady ? "scan item or type number" : "e.g. 9780201379624"} className={`h-9 mt-1 font-mono ${barcodeReady ? "barcode-scan-ready" : ""}`} />
            </div>

            {/* Name */}
            <div>
              <Label className="text-xs">Item Name</Label>
              <Input value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. Fresh Tomatoes" className="h-9 mt-1" />
            </div>

            {/* Category + Cost Price + Bottle Price */}
            <div className="space-y-0">
              <div className="flex gap-2">
                <div className="flex-1">
                  <Label className="text-xs">{t("category_label", "Category")}</Label>
                  <select
                    value={category}
                    onChange={(e) => setCategory(e.target.value)}
                    className="mt-1 h-9 w-full rounded-lg border border-border bg-muted px-2 text-sm font-bold outline-none cursor-pointer"
                  >
                    {storeCategories.map((cat) => (
                      <option key={cat.id} value={cat.id}>{cat.name}</option>
                    ))}
                  </select>
                </div>
                <div className="flex-1">
                  <Label className="text-xs">{category === "cigarettes" ? t("sell_price_label", "Sell Price") + " (Pack)" : category === "liquor" ? "Bottle Price" : t("sell_price_label", "Sell Price")}</Label>
                  <div
                    className="mt-1 h-9 rounded-lg border border-border bg-muted/30 flex items-center px-3 cursor-pointer active:bg-muted/50 transition"
                    onClick={() => setActiveNumpad(activeNumpad === "selling" ? null : "selling")}
                  >
                    <span className={`text-base font-black ${activeNumpad === "selling" ? "text-primary" : "text-muted-foreground"}`}>
                      ${price || "0.00"}
                    </span>
                  </div>
                </div>
              </div>
              <InlineNumpad forField="selling" />
            </div>

            {/* Base unit — how much do you get for the sell price above? (non-liquor, non-cigarette) */}
            {category !== "liquor" && category !== "cigarettes" && (
              <div className="rounded-xl border border-border p-3 space-y-2" style={{ background: "var(--gradient-card)" }}>
                <div className="flex items-center gap-1.5">
                  <span className="text-xs font-black">📦 Sell price is per</span>
                  <span className="text-[10px] text-muted-foreground">(defines the base unit for variations)</span>
                </div>
                <div className="flex gap-2 items-center">
                  {/* Qty tap-to-numpad */}
                  <div
                    className={`h-9 w-20 rounded-lg border flex items-center justify-center px-3 cursor-pointer transition font-black text-sm ${activeNumpad === "baseunitqty" ? "border-primary bg-muted/50 text-primary" : "border-border bg-muted/30 text-muted-foreground"}`}
                    onClick={() => setActiveNumpad(activeNumpad === "baseunitqty" ? null : "baseunitqty")}
                  >
                    <span className={baseUnitQty ? "" : "text-muted-foreground/40"}>{baseUnitQty || "1"}</span>
                  </div>
                  {/* Unit dropdown */}
                  <select
                    value={baseUnit}
                    onChange={(e) => setBaseUnit(e.target.value)}
                    className="flex-1 h-9 rounded-lg border border-border bg-muted px-2 text-sm font-bold outline-none cursor-pointer"
                  >
                    {UNIT_OPTIONS.map((u) => <option key={u} value={u}>{u}</option>)}
                  </select>
                  {/* Preview */}
                  {price && (
                    <span className="text-xs font-black shrink-0" style={{ color: "var(--primary)" }}>
                      = ${parseFloat(price || "0").toFixed(2)}
                    </span>
                  )}
                </div>
                <InlineNumpad forField="baseunitqty" />
                {baseUnitQty && parseFloat(baseUnitQty) > 1 && price && parseFloat(price) > 0 && (
                  <p className="text-[10px]" style={{ color: "#15803d" }}>
                    ${(parseFloat(price) / parseFloat(baseUnitQty)).toFixed(2)} per single {baseUnit}
                  </p>
                )}
              </div>
            )}

            {/* Shots per Bottle + Shot Price — side by side, liquor only */}
            {category === "liquor" && (
              <div className="space-y-2">
                <div className="grid grid-cols-2 gap-2">
                  <div>
                    <Label className="text-xs">🍾 Drinks per Bottle</Label>
                    <div
                      className="mt-1 h-9 rounded-lg border border-border bg-muted/30 flex items-center px-3 cursor-pointer active:bg-muted/50 transition"
                      onClick={() => setActiveNumpad(activeNumpad === "units" ? null : "units")}
                    >
                      <span className={`text-base font-black ${activeNumpad === "units" ? "text-primary" : "text-muted-foreground"}`}>
                        {unitsPerItem || "0"} drinks
                      </span>
                    </div>
                  </div>
                  <div>
                    <Label className="text-xs">Drink Price ($)</Label>
                    <div
                      className="mt-1 h-9 rounded-lg border border-border bg-muted/30 flex items-center px-3 cursor-pointer active:bg-muted/50 transition"
                      onClick={() => setActiveNumpad(activeNumpad === "shotprice" ? null : "shotprice")}
                    >
                      <span className={`text-base font-black ${activeNumpad === "shotprice" ? "text-primary" : "text-muted-foreground"}`}>
                        ${shotPricePerUnit || "0.00"}
                      </span>
                    </div>
                  </div>
                </div>
                <InlineNumpad forField="units" />
                <InlineNumpad forField="shotprice" />
                {unitsPerItem && parseInt(unitsPerItem) > 0 && parseFloat(costPrice) > 0 && (
                  <p className="text-xs" style={{ color: "var(--primary)" }}>
                    Cost per shot: ${(parseFloat(costPrice) / parseInt(unitsPerItem)).toFixed(2)}
                  </p>
                )}
              </div>
            )}

            {/* Units per pack — cigarettes only */}
            {category === "cigarettes" && (
              <div className="space-y-3">
                <div>
                  <Label className="text-xs">🚬 Units per Pack</Label>
                  <div
                    className="mt-1 h-9 rounded-lg border border-border bg-muted/30 flex items-center px-3 cursor-pointer active:bg-muted/50 transition"
                    onClick={() => setActiveNumpad(activeNumpad === "units" ? null : "units")}
                  >
                    <span className={`text-base font-black ${activeNumpad === "units" ? "text-primary" : "text-muted-foreground"}`}>
                      {unitsPerItem || "0"} per pack
                    </span>
                  </div>
                  <InlineNumpad forField="units" />
                  {unitsPerItem && parseInt(unitsPerItem) > 0 && parseFloat(costPrice) > 0 && (
                    <p className="text-xs mt-1" style={{ color: "var(--primary)" }}>
                      Cost per unit: ${(parseFloat(costPrice) / parseInt(unitsPerItem)).toFixed(2)}
                    </p>
                  )}
                </div>
                {/* Retail Sale Price per cigarette */}
                <div>
                  <Label className="text-xs">Retail Sale Price (per cigarette)</Label>
                  <div
                    className="mt-1 h-9 rounded-lg border border-border bg-muted/30 flex items-center px-3 cursor-pointer active:bg-muted/50 transition"
                    onClick={() => setActiveNumpad(activeNumpad === "cigretail" ? null : "cigretail")}
                  >
                    <span className={`text-base font-black ${activeNumpad === "cigretail" ? "text-primary" : "text-muted-foreground"}`}>
                      ${cigRetailPrice || "0.00"}
                    </span>
                  </div>
                  <InlineNumpad forField="cigretail" />
                  {cigRetailPrice && parseFloat(cigRetailPrice) > 0 && unitsPerItem && parseInt(unitsPerItem) > 0 && (
                    <p className="text-xs mt-1" style={{ color: "var(--primary)" }}>
                      Full pack retail value: ${(parseFloat(cigRetailPrice) * parseInt(unitsPerItem)).toFixed(2)}
                    </p>
                  )}
                </div>
                {/* Special offer */}
                <div className="rounded-xl border border-border p-3 space-y-2" style={{ background: "var(--gradient-card)" }}>
                  <Label className="text-xs">🎁 Special Offer (optional)</Label>
                  <div className="grid grid-cols-2 gap-2">
                    <div>
                      <p className="text-[10px] text-muted-foreground mb-0.5">Qty in deal</p>
                      <input type="number" min="2" step="1"
                        value={cigSpecialQty}
                        onChange={(e) => setCigSpecialQty(e.target.value)}
                        className="w-full h-9 rounded-lg border border-border bg-background px-2 text-sm font-bold outline-none"
                        placeholder="e.g. 3" />
                    </div>
                    <div>
                      <p className="text-[10px] text-muted-foreground mb-0.5">Deal price ($)</p>
                      <input type="number" min="0.01" step="0.01"
                        value={cigSpecialPrice}
                        onChange={(e) => setCigSpecialPrice(e.target.value)}
                        className="w-full h-9 rounded-lg border border-border bg-background px-2 text-sm font-bold outline-none"
                        placeholder="e.g. 5.00" />
                    </div>
                  </div>
                  {cigSpecialQty && cigSpecialPrice && parseInt(cigSpecialQty) > 0 && parseFloat(cigSpecialPrice) > 0 && (
                    <p className="text-xs" style={{ color: "#15803d" }}>
                      {cigSpecialQty} for ${parseFloat(cigSpecialPrice).toFixed(2)} · ${(parseFloat(cigSpecialPrice) / parseInt(cigSpecialQty)).toFixed(2)} each
                    </p>
                  )}
                </div>
              </div>
            )}

            {/* Bottle variations (Half, Nip, PQ etc) — liquor only, no Shot row */}
            {category === "liquor" && (
              <div className="space-y-2">
                <div className="flex items-center justify-between">
                  <Label className="text-xs">🥃 Bottle Variations</Label>
                  <p className="text-[10px] text-muted-foreground">Drinks used from bottle</p>
                </div>
                {bottleVariations.length === 0 && (
                  <button type="button"
                    onClick={() => setBottleVariations([
                      { key: "half", label: "Half Bottle", units_consumed: 0, price: 0 },
                      { key: "nip",  label: "Nip",         units_consumed: 0, price: 0 },
                      { key: "pq",   label: "PQ",          units_consumed: 0, price: 0 },
                    ])}
                    className="w-full h-9 rounded-lg border border-dashed border-border text-xs font-bold text-muted-foreground hover:bg-muted/20 transition">
                    + Set up variations
                  </button>
                )}
                {bottleVariations.filter((v) => v.key !== "shot").map((v, i) => (
                  <div key={v.key} className="rounded-xl border border-border p-2 space-y-1.5" style={{ background: "var(--gradient-card)" }}>
                    <div className="flex items-center justify-between gap-2">
                      <input type="text" value={v.label}
                        onChange={(e) => setBottleVariations(bv => bv.map((x, j) => j === i ? { ...x, label: e.target.value } : x))}
                        className="flex-1 h-8 rounded-lg border border-border bg-background px-2 text-xs font-bold outline-none"
                        placeholder="e.g. Half Bottle" />
                      <button type="button"
                        onClick={() => setBottleVariations(bv => bv.filter((_, j) => j !== i))}
                        className="h-8 w-8 rounded-lg flex items-center justify-center text-red-700 hover:bg-red-500/10 transition">
                        <X className="h-3.5 w-3.5" />
                      </button>
                    </div>
                    <div className="grid grid-cols-2 gap-2">
                      <div>
                        <p className="text-[10px] text-muted-foreground mb-0.5">Drinks used</p>
                        <div
                          className="h-8 rounded-lg border border-border bg-muted/30 flex items-center px-2 cursor-pointer active:bg-muted/50 transition"
                          onClick={() => setActiveNumpad(activeNumpad === `var_${i}_shots` ? null : `var_${i}_shots`)}
                        >
                          <span className={`text-xs font-black ${activeNumpad === `var_${i}_shots` ? "text-primary" : "text-muted-foreground"}`}>
                            {v.units_consumed || "0"}
                          </span>
                        </div>
                        <InlineNumpad forField={`var_${i}_shots`} />
                      </div>
                      <div>
                        <p className="text-[10px] text-muted-foreground mb-0.5">Price ($)</p>
                        <div
                          className="h-8 rounded-lg border border-border bg-muted/30 flex items-center px-2 cursor-pointer active:bg-muted/50 transition"
                          onClick={() => setActiveNumpad(activeNumpad === `var_${i}_price` ? null : `var_${i}_price`)}
                        >
                          <span className={`text-xs font-black ${activeNumpad === `var_${i}_price` ? "text-primary" : "text-muted-foreground"}`}>
                            ${v.price ? v.price.toFixed(2) : "0.00"}
                          </span>
                        </div>
                        <InlineNumpad forField={`var_${i}_price`} />
                      </div>
                    </div>
                    {v.units_consumed > 0 && parseInt(unitsPerItem) > 0 && (
                      <p className="text-[10px]" style={{ color: "var(--primary)" }}>
                        = {Math.floor(parseInt(unitsPerItem) / v.units_consumed)} per bottle
                      </p>
                    )}
                  </div>
                ))}
                <button type="button"
                  onClick={() => setBottleVariations(bv => [...bv, { key: `var${bv.length}`, label: "", units_consumed: 0, price: 0 }])}
                  className="w-full h-8 rounded-xl border border-dashed border-border text-xs font-bold text-muted-foreground hover:bg-muted/20 transition mt-1">
                  + Add Variation
                </button>
              </div>
            )}

            {/* ── Variations — eBay-style (qty + unit + price per option) ── */}
            <ProdVarsBlock
              prodVars={prodVars}
              setProdVars={setProdVars}
              activeNumpad={activeNumpad}
              setActiveNumpad={setActiveNumpad}
              numpadRef={numpadRef}
            />

        </div>
      </div>

      <div className="pt-3 space-y-2">
          <Button
            onClick={() => { skipStockRef.current = false; submit(); }}
            disabled={busy || !name || !price}
            className="w-full font-bold h-11 shrink-0"
            style={{ background: "var(--gradient-hero)", color: "var(--primary-foreground)" }}>
            {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : t("next", "Next →")}
          </Button>
          <Button
            onClick={() => { skipStockRef.current = true; submit(); }}
            disabled={busy || !name || !price}
            variant="outline"
            className="w-full font-bold h-11 shrink-0"
          >
            {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : t("save_and_exit", "Save & Exit")}
          </Button>
        </div>
    </DialogContent>
    <CsvImportModal
      open={showCsvImport}
      busy={csvBusy}
      onClose={() => { if (!csvBusy) setShowCsvImport(false); }}
      onFile={(file) => { void importCsvFile(file); }}
    />
    </>
  );
}
