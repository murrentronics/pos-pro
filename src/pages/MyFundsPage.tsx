import { useEffect, useState, useCallback, useMemo } from "react";
import { useAuth } from "@/lib/auth";
import { supabase } from "@/integrations/supabase/client";
import { toast } from "sonner";
import {
  Loader2, PlusCircle, MinusCircle, X, Pencil, Trash2,
  TrendingUp, ArrowDownCircle, CircleDollarSign, Wallet,
  FileDown, ChevronDown, ChevronUp, ShieldCheck,
} from "lucide-react";
import jsPDF from "jspdf";

// ─── Types ────────────────────────────────────────────────────────────────────
type FundCategory = "income" | "untracked";
type FundType     = "deposit" | "withdrawal";

interface FundRow {
  id: string;
  type: FundType;
  category: FundCategory;
  amount: number;
  note: string | null;
  created_at: string;
}

// ─── Helpers ─────────────────────────────────────────────────────────────────
const fmt = (n: number) =>
  n.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

function monthLabel(iso: string): string {
  return new Date(iso).toLocaleDateString("en-US", { month: "long", year: "numeric" });
}

function txTime(iso: string): string {
  return new Date(iso).toLocaleString("en-US", {
    day: "numeric", month: "short", year: "numeric",
    hour: "numeric", minute: "2-digit", hour12: true,
  });
}

// ─── Modal shell ─────────────────────────────────────────────────────────────
function Modal({ title, titleBg, onClose, children }: {
  title: string;
  titleBg: string;
  onClose: () => void;
  children: React.ReactNode;
}) {
  return (
    <div
      className="fixed inset-0 z-[300] flex items-center justify-center p-4"
      style={{ background: "rgba(0,0,0,0.65)" }}
      onClick={onClose}
    >
      <div
        className="w-full max-w-sm rounded-2xl overflow-hidden shadow-2xl"
        style={{ background: "#1a1a1a" }}
        onClick={(e) => e.stopPropagation()}
      >
        {/* Title bar */}
        <div className="flex items-center justify-between px-5 py-4" style={{ background: titleBg }}>
          <span className="font-black text-white text-base">{title}</span>
          <button onClick={onClose} className="h-7 w-7 rounded-full bg-white/20 flex items-center justify-center active:scale-90 transition">
            <X className="h-4 w-4 text-white" />
          </button>
        </div>
        <div className="px-5 py-5 space-y-4">{children}</div>
      </div>
    </div>
  );
}

// ─── Category toggle ─────────────────────────────────────────────────────────
function CatToggle({ value, onChange }: { value: FundCategory; onChange: (v: FundCategory) => void }) {
  return (
    <div className="flex rounded-xl overflow-hidden border border-zinc-700 w-full">
      {(["income", "untracked"] as FundCategory[]).map((cat) => {
        const active = value === cat;
        return (
          <button
            key={cat}
            type="button"
            onClick={() => onChange(cat)}
            className="flex-1 h-10 font-black text-sm flex items-center justify-center gap-1.5 transition"
            style={{
              background: active ? (cat === "income" ? "#0284c7" : "#d97706") : "transparent",
              color: active ? "#ffffff" : "#9ca3af",
            }}
          >
            {cat === "income" ? <TrendingUp className="h-3.5 w-3.5" /> : <CircleDollarSign className="h-3.5 w-3.5" />}
            {cat === "income" ? "Income" : "Untracked"}
          </button>
        );
      })}
    </div>
  );
}

// ─── Deposit modal ────────────────────────────────────────────────────────────
function DepositModal({ onClose, onSaved, ownerId }: { onClose: () => void; onSaved: () => void; ownerId: string }) {
  const [cat, setCat]     = useState<FundCategory>("income");
  const [amount, setAmt]  = useState("");
  const [note, setNote]   = useState("");
  const [saving, setSaving] = useState(false);

  const save = async () => {
    const num = parseFloat(amount);
    if (!num || num <= 0) { toast.error("Enter a valid amount"); return; }
    setSaving(true);
    const { error } = await supabase.from("my_funds").insert({
      owner_id: ownerId, type: "deposit", category: cat,
      amount: num, note: note.trim() || null,
    });
    setSaving(false);
    if (error) { toast.error(error.message); return; }
    toast.success("Deposit saved");
    onSaved();
  };

  return (
    <Modal title="Deposit Cash" titleBg="#16a34a" onClose={onClose}>
      <CatToggle value={cat} onChange={setCat} />
      <div>
        <label className="block text-xs font-black text-zinc-400 mb-1.5 uppercase tracking-wider">Amount</label>
        <div className="flex items-center gap-2 rounded-xl border border-zinc-600 bg-zinc-800 px-3 h-12">
          <span className="text-zinc-400 font-black">$</span>
          <input
            type="number" inputMode="decimal" min="0" step="0.01" placeholder="0.00"
            value={amount} onChange={(e) => setAmt(e.target.value)}
            className="flex-1 bg-transparent text-white font-black text-base outline-none"
            style={{ border: "none" }}
            autoFocus
          />
        </div>
      </div>
      <div>
        <label className="block text-xs font-black text-zinc-400 mb-1.5 uppercase tracking-wider">Note (optional)</label>
        <input
          type="text"
          placeholder={cat === "income" ? "e.g. supplier payment, salary…" : "e.g. found cash, misc…"}
          value={note} onChange={(e) => setNote(e.target.value)}
          className="w-full h-11 px-3 rounded-xl border border-zinc-600 bg-zinc-800 text-white text-sm outline-none"
          style={{ border: "1px solid #52525b" }}
        />
      </div>
      <button
        onClick={save} disabled={saving}
        className="w-full h-12 rounded-xl font-black text-white text-sm flex items-center justify-center gap-2 active:scale-95 transition disabled:opacity-50"
        style={{ background: "#16a34a" }}
      >
        {saving ? <Loader2 className="h-4 w-4 animate-spin" /> : "Deposit Funds"}
      </button>
    </Modal>
  );
}

// ─── Withdraw modal ───────────────────────────────────────────────────────────
function WithdrawModal({ onClose, onSaved, ownerId, incomeAvail, untrackedAvail }: {
  onClose: () => void; onSaved: () => void; ownerId: string;
  incomeAvail: number; untrackedAvail: number;
}) {
  const [cat, setCat]     = useState<FundCategory>("income");
  const [amount, setAmt]  = useState("");
  const [note, setNote]   = useState("");
  const [saving, setSaving] = useState(false);

  const avail = cat === "income" ? incomeAvail : untrackedAvail;

  const save = async () => {
    const num = parseFloat(amount);
    if (!num || num <= 0) { toast.error("Enter a valid amount"); return; }
    if (num > avail) { toast.error(`Cannot exceed available balance ($${fmt(avail)})`); return; }
    setSaving(true);
    const { error } = await supabase.from("my_funds").insert({
      owner_id: ownerId, type: "withdrawal", category: cat,
      amount: num, note: note.trim() || null,
    });
    setSaving(false);
    if (error) { toast.error(error.message); return; }
    toast.success("Withdrawal saved");
    onSaved();
  };

  return (
    <Modal title="Withdraw Cash" titleBg="#dc2626" onClose={onClose}>
      <CatToggle value={cat} onChange={setCat} />
      <p className="text-xs font-semibold" style={{ color: cat === "income" ? "#86efac" : "#fcd34d" }}>
        {cat === "income" ? "Income" : "Untracked"} available: <span className="font-black">${fmt(avail)}</span>
      </p>
      <div>
        <label className="block text-xs font-black text-zinc-400 mb-1.5 uppercase tracking-wider">Amount</label>
        <div className="flex items-center gap-2 rounded-xl border border-zinc-600 bg-zinc-800 px-3 h-12">
          <span className="text-zinc-400 font-black">$</span>
          <input
            type="number" inputMode="decimal" min="0" step="0.01" placeholder="0.00"
            value={amount} onChange={(e) => setAmt(e.target.value)}
            className="flex-1 bg-transparent text-white font-black text-base outline-none"
            style={{ border: "none" }}
            autoFocus
          />
        </div>
      </div>
      <div>
        <label className="block text-xs font-black text-zinc-400 mb-1.5 uppercase tracking-wider">Note (optional)</label>
        <input
          type="text" placeholder="e.g. rent, stock purchase, personal…"
          value={note} onChange={(e) => setNote(e.target.value)}
          className="w-full h-11 px-3 rounded-xl text-white text-sm outline-none"
          style={{ border: "1px solid #52525b", background: "#27272a" }}
        />
      </div>
      <button
        onClick={save} disabled={saving}
        className="w-full h-12 rounded-xl font-black text-white text-sm flex items-center justify-center gap-2 active:scale-95 transition disabled:opacity-50"
        style={{ background: "#dc2626" }}
      >
        {saving ? <Loader2 className="h-4 w-4 animate-spin" /> : "Withdraw Funds"}
      </button>
    </Modal>
  );
}

// ─── Edit modal ───────────────────────────────────────────────────────────────
function EditModal({ row, onClose, onSaved }: { row: FundRow; onClose: () => void; onSaved: () => void }) {
  const [amount, setAmt] = useState(String(row.amount));
  const [note, setNote]  = useState(row.note ?? "");
  const [saving, setSaving] = useState(false);

  const save = async () => {
    const num = parseFloat(amount);
    if (!num || num <= 0) { toast.error("Enter a valid amount"); return; }
    setSaving(true);
    const { error } = await supabase.from("my_funds").update({ amount: num, note: note.trim() || null }).eq("id", row.id);
    setSaving(false);
    if (error) { toast.error(error.message); return; }
    toast.success("Transaction updated");
    onSaved();
  };

  return (
    <Modal title="Edit Transaction" titleBg="#1a1a1a" onClose={onClose}>
      <div>
        <label className="block text-[11px] font-black text-zinc-500 mb-1 uppercase tracking-widest">Amount</label>
        <div className="flex items-center gap-2 rounded-xl border border-zinc-600 bg-zinc-800 px-3 h-12">
          <span className="text-zinc-400 font-black">$</span>
          <input
            type="number" inputMode="decimal" min="0" step="0.01"
            value={amount} onChange={(e) => setAmt(e.target.value)}
            className="flex-1 bg-transparent text-white font-black text-base outline-none"
            style={{ border: "none" }}
            autoFocus
          />
        </div>
      </div>
      <div>
        <label className="block text-[11px] font-black text-zinc-500 mb-1 uppercase tracking-widest">Note</label>
        <input
          type="text" value={note} onChange={(e) => setNote(e.target.value)}
          className="w-full h-11 px-3 rounded-xl text-white text-sm outline-none"
          style={{ border: "1px solid #52525b", background: "#27272a" }}
        />
      </div>
      <div className="flex gap-3 pt-1">
        <button onClick={onClose} className="flex-1 h-11 rounded-xl font-black text-sm border border-zinc-600 text-zinc-300 active:scale-95 transition" style={{ background: "#27272a" }}>
          Cancel
        </button>
        <button onClick={save} disabled={saving}
          className="flex-1 h-11 rounded-xl font-black text-white text-sm flex items-center justify-center gap-2 active:scale-95 transition disabled:opacity-50"
          style={{ background: "#0284c7" }}>
          {saving ? <Loader2 className="h-4 w-4 animate-spin" /> : "Save"}
        </button>
      </div>
    </Modal>
  );
}

// ─── Delete confirm ────────────────────────────────────────────────────────────
function DeleteModal({ row, onClose, onDeleted }: { row: FundRow; onClose: () => void; onDeleted: () => void }) {
  const [deleting, setDeleting] = useState(false);

  const del = async () => {
    setDeleting(true);
    const { error } = await supabase.from("my_funds").delete().eq("id", row.id);
    setDeleting(false);
    if (error) { toast.error(error.message); return; }
    toast.success("Transaction deleted");
    onDeleted();
  };

  return (
    <Modal title="Delete transaction?" titleBg="#7f1d1d" onClose={onClose}>
      <div className="text-center space-y-1 py-1">
        <p className="text-white font-black text-base">
          ${fmt(row.amount)} — {row.note || (row.type === "deposit" ? "Deposit" : "Withdrawal")}
        </p>
        <p className="text-zinc-400 text-sm">This cannot be undone.</p>
      </div>
      <div className="flex gap-3 pt-1">
        <button onClick={onClose} className="flex-1 h-11 rounded-xl font-black text-sm border border-zinc-600 text-zinc-300 active:scale-95 transition" style={{ background: "#27272a" }}>
          Cancel
        </button>
        <button onClick={del} disabled={deleting}
          className="flex-1 h-11 rounded-xl font-black text-white text-sm flex items-center justify-center gap-2 active:scale-95 transition disabled:opacity-50"
          style={{ background: "#dc2626" }}>
          {deleting ? <Loader2 className="h-4 w-4 animate-spin" /> : "Delete"}
        </button>
      </div>
    </Modal>
  );
}

// ─── Category pill ─────────────────────────────────────────────────────────────
function CatPill({ cat }: { cat: FundCategory }) {
  return (
    <span
      className="text-[10px] font-black px-1.5 py-0.5 rounded-full"
      style={cat === "income"
        ? { background: "rgba(2,132,199,0.18)", color: "#38bdf8" }
        : { background: "rgba(217,119,6,0.18)", color: "#fbbf24" }}
    >
      {cat === "income" ? "Income" : "Untracked"}
    </span>
  );
}

// ─── PDF export ────────────────────────────────────────────────────────────────
function exportPdf(rows: FundRow[], ownerName: string, all = true) {
  const doc = new jsPDF({ unit: "pt", format: "a4" });
  const W = doc.internal.pageSize.getWidth();
  let y = 50;

  doc.setFontSize(18); doc.setFont("helvetica", "bold");
  doc.text("My Funds — Transaction History", W / 2, y, { align: "center" }); y += 20;
  doc.setFontSize(10); doc.setFont("helvetica", "normal");
  doc.text(ownerName, W / 2, y, { align: "center" }); y += 10;
  doc.text(new Date().toLocaleDateString("en-US", { month: "long", day: "numeric", year: "numeric" }), W / 2, y, { align: "center" }); y += 25;

  doc.setFontSize(9);
  const display = all ? rows : rows;
  for (const r of display) {
    if (y > 760) { doc.addPage(); y = 50; }
    const sign = r.type === "deposit" ? "+" : "-";
    const line = `${txTime(r.created_at)}  |  ${r.type.toUpperCase()}  [${r.category}]  |  ${sign}$${fmt(r.amount)}${r.note ? "  —  " + r.note : ""}`;
    doc.text(line, 40, y); y += 16;
  }

  doc.save(`my-funds-${Date.now()}.pdf`);
}

// ─── Main page ─────────────────────────────────────────────────────────────────
type TabFilter = "all" | "deposits" | "withdrawals";

export default function MyFundsPage() {
  const { profile } = useAuth();
  const ownerId = profile?.id ?? "";

  const [rows, setRows]           = useState<FundRow[]>([]);
  const [loading, setLoading]     = useState(true);
  const [tab, setTab]             = useState<TabFilter>("all");
  const [showDeposit, setShowDep] = useState(false);
  const [showWithdraw, setShowWd] = useState(false);
  const [editRow, setEditRow]     = useState<FundRow | null>(null);
  const [deleteRow, setDeleteRow] = useState<FundRow | null>(null);
  const [openMonths, setOpenMonths] = useState<Set<string>>(new Set());

  const load = useCallback(async () => {
    if (!ownerId) return;
    const { data, error } = await supabase
      .from("my_funds")
      .select("*")
      .eq("owner_id", ownerId)
      .order("created_at", { ascending: false });
    if (error) { toast.error(error.message); return; }
    setRows((data as FundRow[]) ?? []);
    setLoading(false);
  }, [ownerId]);

  useEffect(() => { load(); }, [load]);

  // Realtime subscription
  useEffect(() => {
    if (!ownerId) return;
    const ch = supabase
      .channel(`my-funds-${ownerId}`)
      .on("postgres_changes", { event: "*", schema: "public", table: "my_funds", filter: `owner_id=eq.${ownerId}` }, load)
      .subscribe();
    return () => { supabase.removeChannel(ch); };
  }, [ownerId, load]);

  // ── Computed stats ──────────────────────────────────────────────────────────
  const stats = useMemo(() => {
    let totalDeposits = 0, incomeDeposits = 0, untrackedDeposits = 0;
    let totalWithdrawals = 0, incomeWithdrawals = 0, untrackedWithdrawals = 0;

    for (const r of rows) {
      if (r.type === "deposit") {
        totalDeposits += r.amount;
        if (r.category === "income")    incomeDeposits    += r.amount;
        else                            untrackedDeposits += r.amount;
      } else {
        totalWithdrawals += r.amount;
        if (r.category === "income")    incomeWithdrawals    += r.amount;
        else                            untrackedWithdrawals += r.amount;
      }
    }

    return {
      totalDeposits,
      incomeAvail:    incomeDeposits    - incomeWithdrawals,
      untrackedAvail: untrackedDeposits - untrackedWithdrawals,
      totalWithdrawals,
      availableBalance: totalDeposits - totalWithdrawals,
    };
  }, [rows]);

  // ── Filtered + grouped rows ─────────────────────────────────────────────────
  const filtered = useMemo(() => rows.filter((r) => {
    if (tab === "deposits")    return r.type === "deposit";
    if (tab === "withdrawals") return r.type === "withdrawal";
    return true;
  }), [rows, tab]);

  const months = useMemo(() => {
    const seen = new Set<string>();
    const out: string[] = [];
    for (const r of filtered) {
      const m = monthLabel(r.created_at);
      if (!seen.has(m)) { seen.add(m); out.push(m); }
    }
    return out;
  }, [filtered]);

  const toggleMonth = (m: string) =>
    setOpenMonths((s) => { const n = new Set(s); n.has(m) ? n.delete(m) : n.add(m); return n; });

  // Open the latest month by default once data loads
  useEffect(() => {
    if (months.length > 0) setOpenMonths(new Set([months[0]]));
  }, [months.length]); // eslint-disable-line react-hooks/exhaustive-deps

  const monthRows = (m: string) => filtered.filter((r) => monthLabel(r.created_at) === m);

  const monthNet = (m: string) => {
    const mr = monthRows(m);
    return mr.reduce((s, r) => s + (r.type === "deposit" ? r.amount : -r.amount), 0);
  };

  const monthDeposits    = (m: string) => monthRows(m).filter((r) => r.type === "deposit").reduce((s, r) => s + r.amount, 0);
  const monthWithdrawals = (m: string) => monthRows(m).filter((r) => r.type === "withdrawal").reduce((s, r) => s + r.amount, 0);

  const done = () => { setShowDep(false); setShowWd(false); setEditRow(null); setDeleteRow(null); load(); };

  if (loading) {
    return (
      <div className="flex items-center justify-center min-h-[60vh]">
        <Loader2 className="h-8 w-8 animate-spin text-primary" />
      </div>
    );
  }

  return (
    <div className="max-w-2xl mx-auto px-3 py-5 space-y-5 pb-24">

      {/* ── Header ──────────────────────────────────────────────────────── */}
      <div>
        <h1 className="text-2xl font-black text-foreground">My Funds</h1>
        <p className="text-sm text-muted-foreground">Your personal fund tracker — deposits &amp; withdrawals</p>
      </div>

      {/* ── Summary cards row 1: Deposits | Income | Untracked ──────────── */}
      <div className="grid grid-cols-3 gap-3">
        {/* Total Deposits */}
        <div className="rounded-2xl p-4 flex flex-col gap-1 border border-border" style={{ background: "var(--card)" }}>
          <div className="h-8 w-8 rounded-xl flex items-center justify-center mb-1" style={{ background: "rgba(2,132,199,0.12)" }}>
            <TrendingUp className="h-4 w-4" style={{ color: "#0284c7" }} />
          </div>
          <span className="text-[10px] font-semibold text-muted-foreground uppercase tracking-wider leading-none">Total Deposits</span>
          <span className="text-lg font-black text-foreground leading-tight">${fmt(stats.totalDeposits)}</span>
        </div>

        {/* From Income */}
        <div className="rounded-2xl p-4 flex flex-col gap-1 border border-border" style={{ background: "var(--card)" }}>
          <div className="h-8 w-8 rounded-xl flex items-center justify-center mb-1" style={{ background: "rgba(22,163,74,0.12)" }}>
            <CircleDollarSign className="h-4 w-4 text-green-600" />
          </div>
          <span className="text-[10px] font-semibold text-muted-foreground uppercase tracking-wider leading-none">From Income</span>
          <span className="text-lg font-black text-foreground leading-tight">${fmt(stats.incomeAvail)}</span>
        </div>

        {/* Untracked */}
        <div className="rounded-2xl p-4 flex flex-col gap-1 border border-border" style={{ background: "var(--card)" }}>
          <div className="h-8 w-8 rounded-xl flex items-center justify-center mb-1" style={{ background: "rgba(217,119,6,0.12)" }}>
            <CircleDollarSign className="h-4 w-4 text-amber-500" />
          </div>
          <span className="text-[10px] font-semibold text-muted-foreground uppercase tracking-wider leading-none">Untracked</span>
          <span className="text-lg font-black text-foreground leading-tight">${fmt(stats.untrackedAvail)}</span>
        </div>
      </div>

      {/* ── Summary cards row 2: Withdrawals | Available Balance ────────── */}
      <div className="grid grid-cols-2 gap-3">
        {/* Withdrawals */}
        <div className="rounded-2xl p-4 flex flex-col gap-1 border border-border" style={{ background: "var(--card)" }}>
          <div className="h-8 w-8 rounded-xl flex items-center justify-center mb-1" style={{ background: "rgba(220,38,38,0.12)" }}>
            <ArrowDownCircle className="h-4 w-4 text-red-500" />
          </div>
          <span className="text-[10px] font-semibold text-muted-foreground uppercase tracking-wider leading-none">Withdrawals</span>
          <span className="text-lg font-black text-foreground leading-tight">${fmt(stats.totalWithdrawals)}</span>
        </div>

        {/* Available Balance */}
        <div className="rounded-2xl p-5 flex flex-col justify-center gap-1" style={{ background: "#0284c7" }}>
          <div className="h-8 w-8 rounded-xl flex items-center justify-center mb-1" style={{ background: "rgba(255,255,255,0.20)" }}>
            <Wallet className="h-4 w-4 text-white" />
          </div>
          <span className="text-[10px] font-semibold text-white/70 uppercase tracking-wider leading-none">Available Balance</span>
          <span className="text-2xl font-black text-white leading-tight">${fmt(stats.availableBalance)}</span>
        </div>
      </div>

      {/* ── Action buttons ───────────────────────────────────────────────── */}
      <div className="grid grid-cols-2 gap-3">
        <button
          onClick={() => setShowDep(true)}
          className="h-13 rounded-2xl font-black text-white text-sm flex items-center justify-center gap-2 active:scale-95 transition shadow-lg"
          style={{ background: "#16a34a", height: "52px" }}
        >
          <PlusCircle className="h-5 w-5" /> Deposit Cash
        </button>
        <button
          onClick={() => setShowWd(true)}
          className="h-13 rounded-2xl font-black text-white text-sm flex items-center justify-center gap-2 active:scale-95 transition shadow-lg"
          style={{ background: "#dc2626", height: "52px" }}
        >
          <MinusCircle className="h-5 w-5" /> Withdraw Cash
        </button>
      </div>

      {/* ── Transaction history ──────────────────────────────────────────── */}
      <div>
        <div className="flex items-center justify-between mb-3">
          <h2 className="font-black text-base text-foreground">Transaction History</h2>
          {rows.length > 0 && (
            <button
              onClick={() => exportPdf(rows, profile?.username ?? "Owner")}
              className="flex items-center gap-1.5 px-3 h-8 rounded-lg text-xs font-black border border-border active:scale-95 transition"
              style={{ background: "var(--card)", color: "var(--foreground)" }}
            >
              <FileDown className="h-3.5 w-3.5" /> Full History PDF
            </button>
          )}
        </div>

        {/* Tab filter */}
        <div className="grid grid-cols-3 rounded-2xl overflow-hidden border border-border mb-4" style={{ background: "var(--card)" }}>
          {(["all", "deposits", "withdrawals"] as TabFilter[]).map((t) => (
            <button
              key={t}
              onClick={() => setTab(t)}
              className="h-10 font-black text-xs capitalize transition"
              style={tab === t
                ? { background: t === "all" ? "#d97706" : t === "deposits" ? "#16a34a" : "#dc2626", color: "#ffffff" }
                : { background: "transparent", color: "var(--muted-foreground)" }}
            >
              {t === "all" ? "All" : t === "deposits" ? "Deposits" : "Withdrawals"}
            </button>
          ))}
        </div>

        {/* Month groups */}
        {months.length === 0 ? (
          <div className="text-center py-16 text-muted-foreground text-sm">No transactions yet.</div>
        ) : (
          <div className="space-y-3">
            {months.map((month) => {
              const isOpen = openMonths.has(month);
              const mr = monthRows(month);
              const net = monthNet(month);
              const deps = monthDeposits(month);
              const wds  = monthWithdrawals(month);

              return (
                <div key={month} className="rounded-2xl border border-border overflow-hidden" style={{ background: "var(--card)" }}>
                  {/* Month header */}
                  <div
                    className="flex items-center justify-between px-4 py-3 cursor-pointer active:bg-muted/40 transition select-none"
                    onClick={() => toggleMonth(month)}
                  >
                    <div className="flex flex-col gap-0.5">
                      <span className="font-black text-sm text-foreground">{month}</span>
                      <div className="flex items-center gap-2 text-[11px]">
                        {deps > 0 && <span style={{ color: "#16a34a" }}>+${fmt(deps)}</span>}
                        {wds  > 0 && <span style={{ color: "#dc2626" }}>-${fmt(wds)}</span>}
                        <span className="font-black" style={{ color: net >= 0 ? "#16a34a" : "#dc2626" }}>
                          Net {net >= 0 ? "+" : ""}{net < 0 ? "-" : ""}${fmt(Math.abs(net))}
                        </span>
                      </div>
                    </div>
                    <div className="flex items-center gap-2">
                      <button
                        onClick={(e) => {
                          e.stopPropagation();
                          exportPdf(mr, profile?.username ?? "Owner");
                        }}
                        className="flex items-center gap-1 px-2 h-7 rounded-lg text-[10px] font-black border border-border active:scale-95 transition"
                        style={{ background: "var(--muted)" }}
                      >
                        <FileDown className="h-3 w-3" /> PDF
                      </button>
                      {isOpen ? <ChevronUp className="h-4 w-4 text-muted-foreground" /> : <ChevronDown className="h-4 w-4 text-muted-foreground" />}
                    </div>
                  </div>

                  {/* Transaction rows */}
                  {isOpen && (
                    <div className="divide-y divide-border/60">
                      {mr.map((r) => {
                        const isDeposit = r.type === "deposit";
                        return (
                          <div key={r.id} className="flex items-center gap-3 px-4 py-3">
                            {/* Icon */}
                            <div
                              className="h-9 w-9 rounded-full flex items-center justify-center shrink-0"
                              style={isDeposit
                                ? { background: "rgba(22,163,74,0.12)" }
                                : { background: "rgba(220,38,38,0.12)" }}
                            >
                              {isDeposit
                                ? <TrendingUp className="h-4 w-4 text-green-600" />
                                : <ArrowDownCircle className="h-4 w-4 text-red-500" />}
                            </div>

                            {/* Info */}
                            <div className="flex-1 min-w-0">
                              <div className="flex items-center gap-1.5 flex-wrap">
                                <span className="text-sm font-black text-foreground capitalize">{r.type}</span>
                                <CatPill cat={r.category} />
                              </div>
                              {r.note && <p className="text-xs text-muted-foreground truncate">{r.note}</p>}
                              <p className="text-[10px] text-muted-foreground/70">{txTime(r.created_at)}</p>
                            </div>

                            {/* Amount */}
                            <span
                              className="font-black text-base shrink-0"
                              style={{ color: isDeposit ? "#16a34a" : "#dc2626" }}
                            >
                              {isDeposit ? "+" : "-"}${fmt(r.amount)}
                            </span>

                            {/* Edit / Delete */}
                            <div className="flex items-center gap-1 shrink-0">
                              <button
                                onClick={() => setEditRow(r)}
                                className="h-7 w-7 rounded-lg flex items-center justify-center active:scale-90 transition"
                                style={{ background: "rgba(2,132,199,0.10)", color: "#0284c7" }}
                              >
                                <Pencil className="h-3.5 w-3.5" />
                              </button>
                              <button
                                onClick={() => setDeleteRow(r)}
                                className="h-7 w-7 rounded-lg flex items-center justify-center active:scale-90 transition"
                                style={{ background: "rgba(220,38,38,0.10)", color: "#dc2626" }}
                              >
                                <Trash2 className="h-3.5 w-3.5" />
                              </button>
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

        {/* Privacy note */}
        <div className="mt-5 flex items-center gap-2 px-4 py-3 rounded-xl border border-border text-xs text-muted-foreground" style={{ background: "var(--card)" }}>
          <ShieldCheck className="h-3.5 w-3.5 shrink-0 text-muted-foreground/60" />
          Personal ledger — only visible to you. Does not affect your business accounts.
        </div>
      </div>

      {/* ── Modals ───────────────────────────────────────────────────────── */}
      {showDeposit  && <DepositModal  ownerId={ownerId} onClose={done} onSaved={done} />}
      {showWithdraw && <WithdrawModal ownerId={ownerId} onClose={done} onSaved={done}
                          incomeAvail={stats.incomeAvail} untrackedAvail={stats.untrackedAvail} />}
      {editRow   && <EditModal   row={editRow}   onClose={() => setEditRow(null)}   onSaved={done} />}
      {deleteRow && <DeleteModal row={deleteRow} onClose={() => setDeleteRow(null)} onDeleted={done} />}
    </div>
  );
}

