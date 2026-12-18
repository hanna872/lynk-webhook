// Supabase Edge Function: lynk-webhook
// Menerima webhook Lynk.id (event "payment.received"), memverifikasi X-Lynk-Signature,
// lalu membuat akun login (email + password) untuk pembeli produk tertentu.
//
// Secrets / env yang dipakai:
//   LYNK_MERCHANT_KEY   (wajib)  merchant key dari dashboard Lynk.id
//   LYNK_PRODUCT_TITLE  (cadangan) hanya dipakai kalau tabel public.products tidak bisa dibaca.
//   PASSWORD_DIGITS     (opsional) jumlah digit akhir no HP untuk password. Default 6.
//   SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY  (otomatis tersedia di Supabase)
//
// Daftar produk yang memberi akses ada di tabel public.products (judul persis seperti di Lynk).
// Setiap pembelian produk yang cocok dicatat di public.purchases, sehingga halaman login
// tahu kelas mana saja yang boleh dibuka pembeli itu.

import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "npm:@supabase/supabase-js@2";

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });

async function sha256Hex(text: string): Promise<string> {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return Array.from(new Uint8Array(buf)).map((b) => b.toString(16).padStart(2, "0")).join("");
}

function safeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

const norm = (s: string) => s.trim().toLowerCase().replace(/\s+/g, " ");

Deno.serve(async (req) => {
  if (req.method !== "POST") return json(405, { ok: false, error: "Method not allowed" });

  const merchantKey = Deno.env.get("LYNK_MERCHANT_KEY") ?? "";
  if (!merchantKey) {
    // Belum dikonfigurasi: terima request (supaya URL bisa disimpan di Lynk) tapi jangan proses apa pun.
    console.warn("LYNK_MERCHANT_KEY belum di-set, webhook diabaikan.");
    return json(200, { ok: false, reason: "merchant key not configured" });
  }

  let payload: any;
  try {
    payload = await req.json();
  } catch {
    return json(400, { ok: false, error: "Invalid JSON" });
  }

  const supabase = createClient(
    Deno.env.get("SUPABASE_URL")!,
    Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!,
    { auth: { persistSession: false, autoRefreshToken: false } },
  );

  // 0) Proses ulang order lama (dipanggil dari database lewat public.reprocess_order).
  //    Dipakai untuk pembeli yang membayar sebelum produknya dikunci.
  let oldId: number | null = null;
  if (payload?.reprocess_ref_id) {
    const token = req.headers.get("x-reprocess-token") ?? "";
    const { data: okToken } = await supabase.rpc("check_reprocess_token", { p_token: token });
    if (!token || okToken !== true) return json(401, { ok: false, error: "Invalid reprocess token" });
    const { data: old } = await supabase.from("lynk_orders").select("id, raw, status")
      .eq("ref_id", String(payload.reprocess_ref_id)).maybeSingle();
    if (!old || !["ignored_product", "error"].includes(old.status)) {
      return json(200, { ok: false, error: "order tidak bisa diproses ulang" });
    }
    payload = old.raw;
    oldId = old.id;
  }
  const reprocess = oldId !== null;
  // Order baru ditambahkan; order yang diproses ulang diperbarui di baris lamanya.
  const save = (row: Record<string, unknown>) =>
    oldId !== null
      ? supabase.from("lynk_orders").update({ note: null, user_id: null, ...row }).eq("id", oldId)
      : supabase.from("lynk_orders").insert(row);

  const data = payload?.data ?? {};
  const md = data?.message_data ?? {};
  const refId: string = String(md?.refId ?? "");
  const messageId: string = String(data?.message_id ?? "");
  const grandTotal = md?.totals?.grandTotal;

  // 1) Verifikasi signature: sha256(grandTotal + refId + message_id + merchantKey)
  const received = req.headers.get("X-Lynk-Signature") ?? "";
  const expected = await sha256Hex(String(grandTotal) + refId + messageId + merchantKey);
  if (!reprocess && (!received || !safeEqual(received.toLowerCase(), expected))) {
    console.warn("Signature tidak valid untuk refId", refId);
    return json(401, { ok: false, error: "Invalid signature" });
  }

  // 2) Hanya proses event pembayaran sukses
  if (payload?.event !== "payment.received" || data?.message_action !== "SUCCESS") {
    return json(200, { ok: true, ignored: "event bukan payment.received SUCCESS" });
  }

  const email = String(md?.customer?.email ?? "").trim().toLowerCase();
  const name = String(md?.customer?.name ?? "").trim();
  const phoneDigits = String(md?.customer?.phone ?? "").replace(/\D/g, "");
  const titles: string[] = (md?.items ?? []).map((i: any) => String(i?.title ?? ""));

  const baseRow = {
    ref_id: refId,
    message_id: messageId,
    event: payload.event,
    email,
    name,
    phone: phoneDigits,
    product_titles: titles,
    grand_total: typeof grandTotal === "number" ? grandTotal : Number(grandTotal) || null,
    raw: payload,
  };

  // 3) Cegah order yang sama diproses dua kali (Lynk bisa retry)
  const { data: existing } = await supabase
    .from("lynk_orders").select("status").eq("ref_id", refId).maybeSingle();
  if (existing && !reprocess) return json(200, { ok: true, duplicate: true, status: existing.status });

  // 4) Cek produk yang dibeli terhadap daftar produk di tabel public.products
  const { data: prods, error: prodErr } = await supabase
    .from("products").select("id, title, active");
  let matched: { id: number; title: string }[] = [];
  if (prodErr) {
    console.error("Gagal membaca tabel products:", prodErr.message);
    const wanted = (Deno.env.get("LYNK_PRODUCT_TITLE") ?? "").split(",").map(norm).filter(Boolean);
    if (!wanted.length || !titles.some((t) => wanted.includes(norm(t)))) {
      await save({ ...baseRow, status: "error", note: "tabel products tidak terbaca" });
      return json(500, { ok: false, error: "products table unavailable" });
    }
  } else {
    matched = (prods ?? []).filter((p: any) => p.active && titles.some((t) => norm(t) === norm(p.title)));
    if (!matched.length) {
      await save({ ...baseRow, status: "ignored_product" });
      return json(200, { ok: true, ignored: "produk tidak terdaftar", titles });
    }
  }

  if (!email) {
    await save({ ...baseRow, status: "error", note: "email kosong" });
    return json(200, { ok: false, error: "email kosong" });
  }

  // 5) Password = N digit terakhir no HP (default 6, minimal Supabase 6 karakter)
  const digits = Math.max(4, Number(Deno.env.get("PASSWORD_DIGITS") ?? "6") || 6);
  if (phoneDigits.length < digits) {
    await save({ ...baseRow, status: "error", note: "no HP terlalu pendek" });
    return json(200, { ok: false, error: "no HP terlalu pendek untuk password" });
  }
  const password = phoneDigits.slice(-digits);

  // 6) Buat user. Jika email sudah terdaftar, password TIDAK diubah.
  const { data: created, error: createErr } = await supabase.auth.admin.createUser({
    email,
    password,
    email_confirm: true,
    user_metadata: { full_name: name, phone: phoneDigits, source: "lynk", lynk_ref_id: refId },
  });

  let userId: string | null = created?.user?.id ?? null;
  let status = "user_created";
  let note: string | null = null;

  if (createErr) {
    const { data: foundId } = await supabase.rpc("get_user_id_by_email", { p_email: email });
    if (foundId) {
      userId = foundId as string;
      status = "user_exists";
    } else {
      status = "error";
      note = createErr.message;
      console.error("Gagal membuat user:", createErr.message);
    }
  }

  // 7) Catat produk yang sekarang dimiliki pembeli ini
  if (userId && matched.length) {
    const { error: purErr } = await supabase.from("purchases").upsert(
      matched.map((p) => ({ user_id: userId, product_id: p.id, ref_id: refId })),
      { onConflict: "user_id,product_id", ignoreDuplicates: true },
    );
    if (purErr) {
      console.error("Gagal mencatat purchases:", purErr.message);
      note = (note ? note + "; " : "") + "gagal mencatat akses produk: " + purErr.message;
    }
  }

  await save({ ...baseRow, user_id: userId, status, note });

  return json(200, { ok: status !== "error", status, ref_id: refId });
});
