-- WAIO sosyal ağ şeması. Supabase panelinde SQL Editor'e yapıştırıp Run'a basın.

create table profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  username text unique not null check (username ~ '^[a-z0-9_.-]{3,24}$'),
  display_name text default '',
  avatar text default '',
  share_feed boolean not null default false,   -- işlemlerim takipçilerin ana sayfasında görünsün
  show_open boolean not null default false,    -- açık işlemlerim profilimde herkese görünsün
  show_closed boolean not null default false,  -- kapanan işlemlerim profilimde herkese görünsün
  stat_overall numeric, stat_spot numeric, stat_fut numeric,
  tier int not null default 0,
  trade_count int not null default 0,
  created_at timestamptz not null default now()
);

create table follows (
  follower uuid not null references profiles(id) on delete cascade,
  followee uuid not null references profiles(id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (follower, followee),
  check (follower <> followee)
);

create table trades (
  id bigint generated always as identity primary key,
  user_id uuid not null references profiles(id) on delete cascade,
  kind text not null check (kind in ('spot','fut')),
  side text not null,
  asset_id text, symbol text, name text,
  cur text not null default 'USD',
  price numeric, lev int,
  status text not null check (status in ('open','closed')),
  pnl_pct numeric,
  created_at timestamptz not null default now()
);
create index trades_user_time on trades (user_id, created_at desc);

create table public_positions (
  user_id uuid primary key references profiles(id) on delete cascade,
  data jsonb not null default '[]',
  updated_at timestamptz not null default now()
);

create table user_data (
  user_id uuid primary key references auth.users(id) on delete cascade,
  data jsonb not null default '{}',
  updated_at timestamptz not null default now()
);

-- Kayıt olunca profil satırını otomatik oluştur
create function handle_new_user() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  insert into profiles (id, username, display_name)
  values (new.id, lower(new.raw_user_meta_data->>'username'), new.raw_user_meta_data->>'username');
  return new;
end $$;
create trigger on_auth_user_created after insert on auth.users
  for each row execute function handle_new_user();

-- Kullanıcı adı boş mu? (kayıt öncesi kontrol)
create function username_free(u text) returns boolean
language sql security definer set search_path = public stable as $$
  select not exists (select 1 from profiles where username = lower(u))
$$;
grant execute on function username_free(text) to anon, authenticated;

-- Satır düzeyinde güvenlik (RLS)
alter table profiles enable row level security;
alter table follows enable row level security;
alter table trades enable row level security;
alter table public_positions enable row level security;
alter table user_data enable row level security;

create policy "profiller giriş yapanlara açık" on profiles for select to authenticated using (true);
create policy "kendi profilini güncelle" on profiles for update to authenticated
  using (id = auth.uid()) with check (id = auth.uid());

create policy "takip bilgisi açık" on follows for select to authenticated using (true);
create policy "kendin takip et" on follows for insert to authenticated with check (follower = auth.uid());
create policy "takibi bırak" on follows for delete to authenticated using (follower = auth.uid());

create policy "işlemleri gizlilik ayarına göre oku" on trades for select to authenticated using (
  user_id = auth.uid()
  or (status = 'open'   and exists (select 1 from profiles p where p.id = trades.user_id and p.show_open))
  or (status = 'closed' and exists (select 1 from profiles p where p.id = trades.user_id and p.show_closed))
  or exists (select 1 from profiles p join follows f on f.followee = p.id and f.follower = auth.uid()
             where p.id = trades.user_id and p.share_feed)
);
create policy "kendi işlemini ekle" on trades for insert to authenticated with check (user_id = auth.uid());
create policy "kendi işlemini sil" on trades for delete to authenticated using (user_id = auth.uid());

create policy "açık pozisyonları gizlilik ayarına göre oku" on public_positions for select to authenticated using (
  user_id = auth.uid()
  or exists (select 1 from profiles p where p.id = public_positions.user_id and p.show_open)
);
create policy "kendi pozisyonunu yaz" on public_positions for insert to authenticated with check (user_id = auth.uid());
create policy "kendi pozisyonunu güncelle" on public_positions for update to authenticated
  using (user_id = auth.uid()) with check (user_id = auth.uid());

create policy "kendi verisi" on user_data for all to authenticated
  using (user_id = auth.uid()) with check (user_id = auth.uid());
