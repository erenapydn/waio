// Supabase Edge Function: "waio"  (Edge Functions > Create function > adı: waio)
// Ayarlardan "Verify JWT" seçeneğini KAPATIN. Güvenlik x-waio-secret başlığı ile sağlanır.
// Secrets (Edge Functions > Secrets): WAIO_SECRET, VAPID_PUBLIC, VAPID_PRIVATE, VAPID_SUBJECT,
//   FINNHUB_KEY (ABD hisseleri için, isteğe bağlı), COINGECKO_KEY (CoinGecko demo anahtarı, önerilir)
import { createClient } from "npm:@supabase/supabase-js@2";
import webpush from "npm:web-push@3.6.7";

const sb = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
const SECRET = Deno.env.get("WAIO_SECRET")!;
webpush.setVapidDetails(
  Deno.env.get("VAPID_SUBJECT") || "mailto:admin@example.com",
  Deno.env.get("VAPID_PUBLIC")!,
  Deno.env.get("VAPID_PRIVATE")!,
);
const CGH: Record<string, string> = Deno.env.get("COINGECKO_KEY") ? { "x-cg-demo-api-key": Deno.env.get("COINGECKO_KEY")! } : {};
const FHKEY = Deno.env.get("FINNHUB_KEY");
const STOCKS = ["AAPL", "MSFT", "JPM", "XOM", "NVDA", "TSLA", "AMZN", "GOOGL", "SPY", "QQQ"];
const LOCAL: Record<string, string> = { btc: "bitcoin", eth: "ethereum", bnb: "binancecoin", sol: "solana", xrp: "ripple", doge: "dogecoin", "wif-sol": "dogwifcoin" };
const BINANCE = ["https://data-api.binance.vision", "https://api.binance.com", "https://api1.binance.com"];
type P = [number, number];

async function jget(url: string, headers: Record<string, string> = {}) {
  const r = await fetch(url, { headers });
  if (!r.ok) throw new Error(url.split("?")[0] + " " + r.status);
  return r.json();
}
const get = async (key: string) => (await sb.from("price_cache").select("data,updated_at").eq("key", key).maybeSingle()).data;
const put = (key: string, data: unknown) => sb.from("price_cache").upsert({ key, data, updated_at: new Date().toISOString() });
const rnd = (n: number) => Number(Number(n).toPrecision(7));

async function refreshMeta() {
  const pages = await Promise.all([1, 2].map((pg) =>
    jget(`https://api.coingecko.com/api/v3/coins/markets?vs_currency=usd&order=market_cap_desc&per_page=150&page=${pg}&price_change_percentage=24h`, CGH)
  ));
  const L = pages.flat().filter((c: any) => c && c.id && c.current_price != null);
  if (!L.length) throw new Error("CoinGecko boş döndü");
  const list = L.map((c: any) => [c.id, String(c.symbol).toUpperCase(), c.name, c.market_cap_rank, c.market_cap]);
  const c: Record<string, P> = {};
  L.forEach((x: any) => { c[x.id] = [rnd(x.current_price), rnd(x.price_change_percentage_24h || 0)]; });
  const tr = (await sb.from("tracked_coins").select("id")).data || [];
  const extra = [...new Set([...tr.map((x: any) => x.id), "pax-gold"])].filter((id) => !c[id]).slice(0, 200);
  if (extra.length) {
    try {
      const d = await jget(`https://api.coingecko.com/api/v3/simple/price?ids=${extra.join(",")}&vs_currencies=usd&include_24hr_change=true`, CGH);
      for (const id of extra) if (d[id]?.usd != null) c[id] = [rnd(d[id].usd), rnd(d[id].usd_24h_change || 0)];
    } catch (e) { console.error("ek coinler", String(e)); }
  }
  const mk: any = {};
  try { const g = (await jget("https://api.coingecko.com/api/v3/global", CGH)).data; mk.glob = { mc: g.total_market_cap.usd, dom: g.market_cap_percentage.btc, chg: g.market_cap_change_percentage_24h_usd }; } catch (_) {}
  try { const f = (await jget("https://api.alternative.me/fng/")).data[0]; mk.fng = [Number(f.value), f.value_classification]; } catch (_) {}
  try { const fx = await jget("https://open.er-api.com/v6/latest/USD"); mk.fx = fx.rates.TRY; } catch (_) {}
  const prev = (await get("market"))?.data || {};
  await put("meta", { list });
  await put("cg", { c });
  await put("market", { ...prev, ...mk, t: Date.now() });
  return { list, c };
}

async function binanceMap(): Promise<Record<string, P>> {
  for (const base of BINANCE) {
    try {
      const a = await jget(`${base}/api/v3/ticker/24hr?type=MINI`);
      const m: Record<string, P> = {};
      for (const t of a) if (String(t.symbol).endsWith("USDT")) m[t.symbol] = [+t.lastPrice, +t.openPrice || +t.lastPrice];
      return m;
    } catch (e) { console.error("binance", base, String(e)); }
  }
  return {};
}

async function pricesJob() {
  let meta = await get("meta");
  const stale = !meta || Date.now() - new Date(meta.updated_at).getTime() > 20 * 60 * 1000;
  let cgd: Record<string, P> = (await get("cg"))?.data?.c || {};
  let list: any[] = meta?.data?.list || [];
  if (stale) {
    try { const r = await refreshMeta(); list = r.list; cgd = r.c; } catch (e) { console.error("meta", String(e)); }
  }
  const bn = await binanceMap();
  const used = new Set<string>();
  const out: Record<string, P> = {};
  for (const x of list) {
    const id = x[0], sym = x[1], base = cgd[id];
    let v: P | undefined = base;
    const b = bn[sym + "USDT"];
    if (b && !used.has(sym)) {
      used.add(sym);
      // aynı kısaltmalı farklı coin olmasın diye CoinGecko fiyatına yakınlık kontrolü
      if (!base || Math.abs(b[0] / base[0] - 1) < 0.25) v = [rnd(b[0]), rnd((b[0] / b[1] - 1) * 100)];
    }
    if (v) out[id] = v;
  }
  for (const id in cgd) if (!out[id]) out[id] = cgd[id];
  const s: Record<string, P> = {};
  if (FHKEY) {
    await Promise.all(STOCKS.map(async (sym) => {
      try { const q = await jget(`https://finnhub.io/api/v1/quote?symbol=${sym}&token=${FHKEY}`); if (q.c) s[sym] = [rnd(q.c), rnd(q.pc || q.c)]; } catch (_) {}
    }));
  }
  await put("prices", { t: Date.now(), c: out, s });
  const mk = (await get("market"))?.data || {};
  if (s.SPY && s.QQQ) mk.idx = { SPY: s.SPY, QQQ: s.QQQ };
  if (out["pax-gold"]) mk.gold = out["pax-gold"];
  mk.t = Date.now();
  await put("market", mk);
  await evalAlerts(out, s, list);
}

function changeOf(id: string, c: Record<string, P>, s: Record<string, P>): number | null {
  const cg = id.startsWith("cg:") ? id.slice(3) : LOCAL[id];
  if (cg && c[cg]) return c[cg][1];
  const st = s[id.toUpperCase()];
  if (st && st[1]) return (st[0] / st[1] - 1) * 100;
  return null;
}
function labelOf(id: string, symOf: Record<string, string>) {
  if (id.startsWith("cg:")) return symOf[id.slice(3)] || id.slice(3).toUpperCase();
  return id.replace("-sol", "").toUpperCase();
}

async function pushTo(subs: any[], payload: unknown) {
  const body = JSON.stringify(payload);
  await Promise.all(subs.map(async (x) => {
    try { await webpush.sendNotification(x.sub, body, { TTL: 3600 }); }
    catch (e: any) {
      if (e?.statusCode === 404 || e?.statusCode === 410) await sb.from("push_subs").delete().eq("endpoint", x.sub.endpoint);
      else console.error("push", e?.statusCode || String(e));
    }
  }));
}

async function usersWithSubs() {
  const subs = (await sb.from("push_subs").select("user_id,sub")).data || [];
  const by = new Map<string, any[]>();
  subs.forEach((x: any) => { if (!by.has(x.user_id)) by.set(x.user_id, []); by.get(x.user_id)!.push(x); });
  if (!by.size) return { by, uds: [] as any[] };
  const uds = (await sb.from("user_data").select("user_id,data").in("user_id", [...by.keys()])).data || [];
  return { by, uds };
}

async function evalAlerts(c: Record<string, P>, s: Record<string, P>, list: any[]) {
  const { by, uds } = await usersWithSubs();
  if (!uds.length) return;
  const symOf: Record<string, string> = {};
  list.forEach((x: any) => { symOf[x[0]] = x[1]; });
  const day = new Date().toISOString().slice(0, 10);
  for (const ud of uds) {
    const d = ud.data || {};
    const thr = Number(d.thr) || 5;
    const net: Record<string, number> = {};
    (d.hold || []).forEach((x: any) => { net[x.id] = (net[x.id] || 0) + (x.sd === "S" ? -x.q : x.q); });
    const ids = new Set<string>(Object.keys(net).filter((k) => net[k] > 1e-9));
    (d.fut || []).forEach((x: any) => ids.add(x.id));
    for (const id of ids) {
      const chg = changeOf(id, c, s);
      if (chg == null || Math.abs(chg) <= thr) continue;
      const dir = chg > 0 ? "up" : "dn";
      const ins = await sb.from("alert_log").upsert({ user_id: ud.user_id, asset_id: id, dir, day }, { onConflict: "user_id,asset_id,dir,day", ignoreDuplicates: true }).select();
      if (!ins.data?.length) continue;
      await pushTo(by.get(ud.user_id)!, { title: "WAIO uyarısı", body: `${labelOf(id, symOf)} 24 saatte ${chg > 0 ? "+" : ""}${chg.toFixed(2)}% hareket etti`, url: "./#w", tag: "al-" + id });
    }
  }
}

async function tradeJob(b: { id: number }) {
  const t = (await sb.from("trades").select("*").eq("id", b.id).maybeSingle()).data;
  if (!t) return;
  const p = (await sb.from("profiles").select("username,share_feed").eq("id", t.user_id).maybeSingle()).data;
  if (!p?.share_feed) return;
  const fl = (await sb.from("follows").select("follower").eq("followee", t.user_id)).data || [];
  if (!fl.length) return;
  const subs = (await sb.from("push_subs").select("user_id,sub").in("user_id", fl.map((x: any) => x.follower))).data || [];
  if (!subs.length) return;
  const cu = t.cur === "TRY" ? "₺" : "$";
  const res = t.pnl_pct != null ? ` (${Number(t.pnl_pct) > 0 ? "+" : ""}${Number(t.pnl_pct).toFixed(1)}%)` : "";
  const body = t.kind === "spot"
    ? `${t.symbol} ${t.side === "buy" ? "aldı" : "sattı"} · ${cu}${Number(t.price)}${res}`
    : `${t.symbol} için ${t.lev || 1}x ${t.side} ${t.status === "open" ? "açtı" : "kapattı"}${res}`;
  await pushTo(subs, { title: "@" + p.username, body, url: "./#h", tag: "tr-" + t.id });
}

async function weeklyJob() {
  const { by, uds } = await usersWithSubs();
  for (const ud of uds) {
    const h: { t: number; p: number }[] = ud.data?.hist || [];
    if (h.length < 2) continue;
    const last = h[h.length - 1];
    let base = h[0];
    for (const x of h) { if (x.t <= last.t - 7 * 864e5) base = x; else break; }
    if (last.t - base.t < 864e5) continue;
    const d = last.p - base.p;
    await pushTo(by.get(ud.user_id)!, {
      title: "Haftalık özetin hazır",
      body: `Bu hafta getirin ${d >= 0 ? "+" : ""}${d.toFixed(2)} puan değişti (toplam ${last.p >= 0 ? "+" : ""}${last.p.toFixed(1)}%). Kartını paylaş!`,
      url: "./#weekly", tag: "weekly",
    });
  }
}

Deno.serve(async (req) => {
  if (req.headers.get("x-waio-secret") !== SECRET) return new Response("yetkisiz", { status: 401 });
  const job = new URL(req.url).searchParams.get("job");
  try {
    if (job === "prices") await pricesJob();
    else if (job === "trade") await tradeJob(await req.json());
    else if (job === "weekly") await weeklyJob();
    else return new Response("bilinmeyen iş", { status: 400 });
    return new Response("ok");
  } catch (e) {
    console.error(job, String(e));
    return new Response(String(e), { status: 500 });
  }
});
