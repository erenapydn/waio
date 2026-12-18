-- WAIO 2. kurulum: fiyat önbelleği, anlık bildirimler, sıralama.
-- Önce supabase.sql çalışmış olmalı. Bu dosyayı SQL Editor'de çalıştırın.
-- ÇALIŞTIRMADAN ÖNCE aşağıdaki iki yer tutucuyu değiştirin (Ctrl+H ile tümünü):
--   PROJE_REF     -> proje kimliğiniz (adresteki xxxx.supabase.co içindeki xxxx)
--   GIZLI_ANAHTAR -> kendi belirleyeceğiniz uzun rastgele bir metin (Edge Function'daki WAIO_SECRET ile AYNI olmalı)

create extension if not exists pg_net;
create extension if not exists pg_cron;

-- Sunucu fiyat önbelleği (tek satırlık anahtarlar: prices, meta, cg, market)
create table price_cache (
  key text primary key,
  data jsonb not null default '{}',
  updated_at timestamptz not null default now()
);
alter table price_cache enable row level security;
create policy "fiyatlar giriş yapanlara açık" on price_cache for select to authenticated using (true);

-- Kullanıcıların tuttuğu (ilk 300 dışı) coinler, sunucu bunların fiyatını da çeker
create table tracked_coins (
  id text primary key check (id ~ '^[a-z0-9-]{1,80}$'),
  created_at timestamptz not null default now()
);
alter table tracked_coins enable row level security;
create policy "coin ekle" on tracked_coins for insert to authenticated with check (true);
create policy "coin oku" on tracked_coins for select to authenticated using (true);

-- Anlık bildirim abonelikleri
create table push_subs (
  endpoint text primary key,
  user_id uuid not null references auth.users(id) on delete cascade,
  sub jsonb not null,
  created_at timestamptz not null default now()
);
alter table push_subs enable row level security;
create policy "kendi aboneliklerim" on push_subs for select to authenticated using (user_id = auth.uid());
create policy "abonelik ekle" on push_subs for insert to authenticated with check (user_id = auth.uid());
create policy "abonelik güncelle" on push_subs for update to authenticated using (true) with check (user_id = auth.uid());
create policy "abonelik sil" on push_subs for delete to authenticated using (user_id = auth.uid());

-- Aynı uyarının tekrar gönderilmesini engelleyen kayıt (yalnızca sunucu yazar)
create table alert_log (
  user_id uuid not null,
  asset_id text not null,
  dir text not null,
  day date not null,
  primary key (user_id, asset_id, dir, day)
);
alter table alert_log enable row level security;

-- Sıralama için haftalık / aylık getiri değişimi
alter table profiles add column stat_week numeric, add column stat_month numeric;

-- Takip edilenlerin yeni işlemi uygulama açıkken anında gelsin
alter publication supabase_realtime add table trades;

-- Yeni işlem eklenince takipçilere bildirim (Edge Function'ı çağırır)
create function notify_trade() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  perform net.http_post(
    url := 'https://PROJE_REF.supabase.co/functions/v1/waio?job=trade',
    headers := '{"Content-Type":"application/json","x-waio-secret":"GIZLI_ANAHTAR"}'::jsonb,
    body := jsonb_build_object('id', new.id)
  );
  return new;
end $$;
create trigger trades_notify after insert on trades
  for each row execute function notify_trade();

-- Her dakika fiyatları güncelle
select cron.schedule('waio-prices', '* * * * *', $$
  select net.http_post(
    url := 'https://PROJE_REF.supabase.co/functions/v1/waio?job=prices',
    headers := '{"Content-Type":"application/json","x-waio-secret":"GIZLI_ANAHTAR"}'::jsonb
  )
$$);

-- Her pazar 20:00 (Türkiye saati) haftalık özet bildirimi
select cron.schedule('waio-weekly', '0 17 * * 0', $$
  select net.http_post(
    url := 'https://PROJE_REF.supabase.co/functions/v1/waio?job=weekly',
    headers := '{"Content-Type":"application/json","x-waio-secret":"GIZLI_ANAHTAR"}'::jsonb
  )
$$);

-- Eski bildirim kayıtlarını temizle
select cron.schedule('waio-clean', '30 3 * * *', $$ delete from alert_log where day < current_date - 3 $$);
