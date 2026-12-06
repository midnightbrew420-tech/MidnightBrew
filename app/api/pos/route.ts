// Copies paid Midnight Brew orders into the Euphoria POS as sales of the
// "midnight" branch (tables hh_transactions + hh_transaction_items), matching
// items to the POS products by name and lowering their stock.
//   POST { orderId }  -> send that order (only if paid, only once)
//   POST {}           -> send paid orders from the last 2 days that weren't sent yet
// Needs on Vercel: POS_SUPABASE_URL, POS_SUPABASE_KEY (the POS's own key),
// plus NEXT_PUBLIC_SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY for this app.
import { NextResponse } from "next/server";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { matchProduct, type PosProduct } from "@/lib/posMatch";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const BRANCH = "midnight";
const STAFF_NAME = "Midnight Brew app";

function env(name: string) {
  return (process.env[name] ?? "").trim().replace(/^["']|["']$/g, "");
}

type Item = { name: string; variant: string | null; unit_price: number; qty: number; line_total: number };
type Order = {
  id: string;
  order_no: number;
  customer_name: string;
  location: string | null;
  room: string | null;
  note: string | null;
  source: string;
  payment_method: string | null;
  subtotal: number;
  adjustment: number;
  total: number;
  paid_at: string | null;
  order_items: Item[];
};

// Midnight Brew payment -> POS pay_method (as the POS's own sales record them: cash / transfer / card).
const PAY: Record<string, string> = { cash: "cash", qr: "transfer", card: "card", grabfood: "grabfood" };

export async function POST(req: Request) {
  const missing = ["NEXT_PUBLIC_SUPABASE_URL", "SUPABASE_SERVICE_ROLE_KEY", "POS_SUPABASE_URL", "POS_SUPABASE_KEY"].filter((k) => !env(k));
  if (missing.length) return NextResponse.json({ sent: 0, reason: `missing in Vercel: ${missing.join(", ")}` }, { status: 501 });

  let body: { orderId?: string };
  try {
    body = await req.json();
  } catch {
    body = {};
  }
  if (body.orderId && !/^[0-9a-f-]{36}$/i.test(body.orderId)) return NextResponse.json({ error: "bad request" }, { status: 400 });

  const opts = { auth: { persistSession: false, autoRefreshToken: false } };
  const db = createClient(env("NEXT_PUBLIC_SUPABASE_URL"), env("SUPABASE_SERVICE_ROLE_KEY"), opts);
  const pos = createClient(env("POS_SUPABASE_URL"), env("POS_SUPABASE_KEY"), opts);

  // Which orders: the one asked for, or the unsent ones of the last 2 days.
  let ids: string[] = [];
  if (body.orderId) ids = [body.orderId];
  else {
    const { data } = await db
      .from("orders")
      .select("id")
      .eq("status", "paid")
      .is("pos_sent_at", null)
      .gte("paid_at", new Date(Date.now() - 2 * 86400_000).toISOString())
      .order("paid_at")
      .limit(20);
    ids = (data ?? []).map((r) => r.id as string);
  }
  if (!ids.length) return NextResponse.json({ sent: 0 });

  let products: PosProduct[] | null = null;
  const results: { order: number; bill?: string; error?: string }[] = [];

  for (const id of ids) {
    // Claim it (once only, and only when paid).
    const { data: rows, error: claimErr } = await db
      .from("orders")
      .update({ pos_sent_at: new Date().toISOString(), pos_error: null })
      .eq("id", id)
      .eq("status", "paid")
      .is("pos_sent_at", null)
      .select(
        "id, order_no, customer_name, location, room, note, source, payment_method, subtotal, adjustment, total, paid_at, order_items(name, variant, unit_price, qty, line_total)"
      );
    if (claimErr) {
      results.push({ order: 0, error: claimErr.message });
      continue;
    }
    const order = rows?.[0] as Order | undefined;
    if (!order) continue;

    try {
      products ??= await loadProducts(pos);
      const bill = await saveSale(pos, order, products);
      await db.from("orders").update({ pos_bill_no: bill, pos_error: null }).eq("id", id);
      results.push({ order: order.order_no, bill });
    } catch (e) {
      const msg = ((e as Error)?.message || String(e)).slice(0, 300);
      const saved = (e as { saleSaved?: boolean }).saleSaved === true;
      // If the sale never reached the POS, release the claim so it is tried again later.
      await db
        .from("orders")
        .update(saved ? { pos_error: msg } : { pos_sent_at: null, pos_error: msg })
        .eq("id", id);
      results.push({ order: order.order_no, error: msg });
    }
  }
  return NextResponse.json({ sent: results.filter((r) => r.bill).length, results });
}

async function loadProducts(pos: SupabaseClient): Promise<PosProduct[]> {
  const { data, error } = await pos.from("hh_products").select("id, name, stock").eq("branch", BRANCH).eq("active", true);
  if (error) throw new Error(`POS products: ${error.message}`);
  return (data ?? []) as PosProduct[];
}

async function saveSale(pos: SupabaseClient, o: Order, products: PosProduct[]) {
  const where = o.location ? ` · ${o.location}${o.room ? ` ${o.room}` : ""}` : "";
  const note = `${o.source === "customer" ? "QR" : "App"} #${o.order_no} · ${o.customer_name}${where}${o.note ? ` · ${o.note}` : ""}`.slice(0, 300);

  // Same numbering as the POS itself: number of sales so far + 1.
  const { count, error: countErr } = await pos.from("hh_transactions").select("id", { count: "exact", head: true });
  if (countErr) throw new Error(`POS bill number: ${countErr.message}`);
  const bill = String((count ?? 0) + 1);

  const total = Number(o.total);
  const { data: tx, error } = await pos
    .from("hh_transactions")
    .insert({
      bill_no: bill,
      staff_id: null,
      staff_name: STAFF_NAME,
      branch: BRANCH,
      subtotal: Number(o.subtotal),
      discount: Math.max(0, -Number(o.adjustment || 0)),
      tax: 0,
      total,
      paid: total,
      change_given: 0,
      pay_method: PAY[o.payment_method ?? ""] ?? o.payment_method ?? "cash",
      note,
      ...(o.paid_at ? { created_at: o.paid_at } : {}),
    })
    .select("id")
    .single();
  if (error || !tx) throw new Error(`POS sale: ${error?.message ?? "not saved"}`);

  try {
    const lines = (o.order_items ?? []).map((i) => ({ i, p: matchProduct(i, products) }));
    if (lines.length) {
      const { error: itemsErr } = await pos.from("hh_transaction_items").insert(
        lines.map(({ i, p }) => ({
          transaction_id: tx.id,
          product_id: p?.id ?? null,
          name: p?.name ?? i.name,
          price: Number(i.unit_price),
          qty: i.qty,
          subtotal: Number(i.line_total),
        }))
      );
      if (itemsErr) throw new Error(`POS items: ${itemsErr.message}`);
    }
    // Lower stock like the POS does.
    for (const { i, p } of lines) {
      if (!p) continue;
      const stock = Math.max(0, Number(p.stock || 0) - i.qty);
      await pos.from("hh_products").update({ stock }).eq("id", p.id);
      p.stock = stock;
    }
  } catch (e) {
    throw Object.assign(e as Error, { saleSaved: true });
  }
  return bill;
}
