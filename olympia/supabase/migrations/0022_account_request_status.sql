-- =====================================================================================
-- Olympia Controller - account requests with a short code, a status the site owner sets, and a
-- page where the person who asked looks it up. Run AFTER 0001-0021. Safe to run again.
--
--   - every request gets a short code (YC-7K3P9Q): shown after sending, in the owner's e-mail
--   - status: pending ("Đang duyệt", on arrival) / needs_info ("Yêu cầu thêm thông tin") /
--     approved ("Được chấp thuận") / rejected ("Từ chối") / spam (never shown to anyone), with the
--     owner's message and a history of every change
--   - lookup_account_request(code, email): both must match; tries are limited
--   - the site's admins (site_admins - added here by SQL, once) read and set statuses on
--     requests.html; "approved" puts the e-mail on manager_allowlist at once; "spam" blocks the
--     e-mail and the network it came from (later requests from them look sent but are not stored)
--   - spam guards added to the ones of 0009 (captcha in the Edge Function, the gate secret, one
--     request per e-mail per 7 days, 30 an hour): at most 3 requests per network (hashed IP) a day,
--     no throwaway e-mail domains, a real introduction (10 words at least, 3 links at most). The
--     Edge Function adds a hidden trap field and a minimum time on the form.
--
-- After running this file:
--   insert into public.site_admins (email) values ('<email của bạn>') on conflict do nothing;
--   update public.account_request_settings set reply_email = '<email nhận trả lời>' where id = 1;
-- and deploy supabase/functions/request-account again.
-- =====================================================================================

-- ---------- 1. the request: short code, status, message ----------------------------------

alter table public.account_requests add column if not exists code           text;
alter table public.account_requests add column if not exists status_message text;
alter table public.account_requests add column if not exists status_at      timestamptz;
alter table public.account_requests add column if not exists ip_hash        text;

alter table public.account_requests drop constraint if exists account_requests_status_check;
alter table public.account_requests add constraint account_requests_status_check
	check (status in ('pending', 'needs_info', 'approved', 'rejected', 'spam'));
alter table public.account_requests drop constraint if exists account_requests_message_check;
alter table public.account_requests add constraint account_requests_message_check
	check (status_message is null or char_length(status_message) <= 4000);

-- YC- + 6 of 32 letters / digits without I, O, 0, 1 (easy to read out and type)
create or replace function public.account_request_new_code() returns text
language plpgsql volatile set search_path = '' as $$
declare
	a text := 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
	c text;
begin
	loop
		c := 'YC-';
		for i in 1..6 loop
			c := c || substr(a, 1 + floor(random() * 32)::int, 1);
		end loop;
		exit when not exists (select 1 from public.account_requests r where r.code = c);
	end loop;
	return c;
end $$;
revoke execute on function public.account_request_new_code() from public, anon, authenticated;

update public.account_requests set code = public.account_request_new_code() where code is null;
update public.account_requests set status_at = created_at where status_at is null;
alter table public.account_requests alter column code set default public.account_request_new_code();
alter table public.account_requests alter column code set not null;
alter table public.account_requests alter column status_at set default now();
create unique index if not exists account_requests_code on public.account_requests (code);
create index if not exists account_requests_ip_at on public.account_requests (ip_hash, created_at);

-- every status change: when, what, the message, who
create table if not exists public.account_request_events (
	id         bigint generated always as identity primary key,
	request_id uuid not null references public.account_requests (id) on delete cascade,
	status     text not null,
	message    text,
	by_email   text,
	at         timestamptz not null default now()
);
create index if not exists account_request_events_req on public.account_request_events (request_id, at);
alter table public.account_request_events enable row level security;   -- no policies: functions only

insert into public.account_request_events (request_id, status, at)
	select r.id, r.status, r.created_at from public.account_requests r
	where not exists (select 1 from public.account_request_events e where e.request_id = r.id);

-- ---------- 2. the site's admins, and the e-mail people write back to ---------------------

create table if not exists public.site_admins (
	email    text primary key check (email = lower(email)),
	added_at timestamptz not null default now()
);
alter table public.site_admins enable row level security;   -- no policies: SQL Editor only

create or replace function public.is_site_admin() returns boolean
language sql stable security definer set search_path = '' as $$
	select auth.uid() is not null
		and coalesce((auth.jwt() ->> 'is_anonymous')::boolean, true) = false
		and exists (
			select 1 from auth.users u join public.site_admins s on s.email = lower(u.email)
			where u.id = auth.uid())
$$;
revoke execute on function public.is_site_admin() from public, anon;
grant  execute on function public.is_site_admin() to authenticated;

create table if not exists public.account_request_settings (
	id          int primary key default 1 check (id = 1),
	reply_email text check (reply_email is null or reply_email ~ '^[^@\s]+@[^@\s]+\.[^@\s]+$')
);
alter table public.account_request_settings enable row level security;   -- no policies: functions only
insert into public.account_request_settings (id) values (1) on conflict (id) do nothing;

-- ---------- 3. spam guards ---------------------------------------------------------------

-- e-mail / network marked as spam by an admin: their next requests look sent but are not stored
create table if not exists public.account_request_blocks (
	kind     text not null check (kind in ('email', 'ip')),
	value    text not null,
	added_at timestamptz not null default now(),
	primary key (kind, value)
);
alter table public.account_request_blocks enable row level security;   -- no policies: functions only

-- throwaway mailbox services (add more any time)
create table if not exists public.account_request_disposable (domain text primary key check (domain = lower(domain)));
alter table public.account_request_disposable enable row level security;   -- no policies: functions only
insert into public.account_request_disposable (domain) values
	('mailinator.com'), ('yopmail.com'), ('yopmail.net'), ('guerrillamail.com'), ('guerrillamail.net'),
	('sharklasers.com'), ('grr.la'), ('10minutemail.com'), ('10minutemail.net'), ('temp-mail.org'),
	('tempmail.com'), ('tempmail.net'), ('tempmailo.com'), ('throwawaymail.com'), ('trashmail.com'),
	('getnada.com'), ('nada.email'), ('dispostable.com'), ('maildrop.cc'), ('mailnesia.com'),
	('mintemail.com'), ('mohmal.com'), ('emailondeck.com'), ('fakeinbox.com'), ('mail.tm'),
	('moakt.com'), ('tempr.email'), ('discard.email'), ('spamgourmet.com'), ('mytemp.email')
on conflict (domain) do nothing;

-- failed look-ups, to limit guessing (kept a day)
create table if not exists public.account_request_lookups (
	key text not null,
	at  timestamptz not null default now()
);
create index if not exists account_request_lookups_key_at on public.account_request_lookups (key, at);
alter table public.account_request_lookups enable row level security;   -- no policies: functions only

-- ---------- 4. sending a request (the Edge Function, with the gate secret) -----------------

-- returns { ok, id, code, allowed } (shadow: true when blocked - nothing stored) or
-- { error: gate | name | birth | email | disposable | contact | about | about_short | links |
--   recent (+ until) | ip | busy }
create or replace function public.submit_account_request2(
	p_gate text, p_name text, p_birth date, p_email text, p_contact text, p_about text, p_ip text
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
	v_email   text := lower(trim(coalesce(p_email, '')));
	v_name    text := trim(coalesce(p_name, ''));
	v_contact text := nullif(trim(coalesce(p_contact, '')), '');
	v_about   text := trim(coalesce(p_about, ''));
	v_ip      text := nullif(trim(coalesce(p_ip, '')), '');
	v_words   int;
	v_last    timestamptz;
	v_id      uuid;
	v_code    text;
begin
	if not exists (select 1 from public.account_request_gate g where g.secret = coalesce(p_gate, '')) then
		return jsonb_build_object('error', 'gate');
	end if;
	if v_name = '' or char_length(v_name) > 100 then return jsonb_build_object('error', 'name'); end if;
	if p_birth is not null and (p_birth < date '1900-01-01' or p_birth > current_date) then return jsonb_build_object('error', 'birth'); end if;
	if v_email !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' or char_length(v_email) > 254 then return jsonb_build_object('error', 'email'); end if;
	if exists (select 1 from public.account_request_disposable d where d.domain = split_part(v_email, '@', 2)) then
		return jsonb_build_object('error', 'disposable');
	end if;
	if v_contact is not null and char_length(v_contact) > 300 then return jsonb_build_object('error', 'contact'); end if;
	v_words := coalesce(array_length(regexp_split_to_array(v_about, '\s+'), 1), 0);
	if v_about = '' or char_length(v_about) > 12000 or v_words > 1000 then return jsonb_build_object('error', 'about'); end if;
	if v_words < 10 then return jsonb_build_object('error', 'about_short'); end if;
	if (select count(*) from regexp_matches(v_about, '(https?://|www\.)', 'gi')) > 3 then return jsonb_build_object('error', 'links'); end if;

	-- blocked by an admin: it looks sent, nothing is stored and nobody is mailed
	if exists (select 1 from public.account_request_blocks b
			where (b.kind = 'email' and b.value = v_email) or (b.kind = 'ip' and v_ip is not null and b.value = v_ip)) then
		return jsonb_build_object('ok', true, 'shadow', true, 'code', public.account_request_new_code());
	end if;

	-- one request per email per 7 days (the lock keeps two requests at once from both passing)
	perform pg_advisory_xact_lock(hashtext('account_request:' || v_email));
	select max(r.created_at) into v_last from public.account_requests r
		where r.email = v_email and r.created_at > now() - interval '7 days';
	if v_last is not null then
		return jsonb_build_object('error', 'recent', 'until', v_last + interval '7 days');
	end if;
	-- at most 3 requests a day from one network
	if v_ip is not null and (select count(*) from public.account_requests r
			where r.ip_hash = v_ip and r.created_at > now() - interval '1 day') >= 3 then
		return jsonb_build_object('error', 'ip');
	end if;
	-- a flood (even through the captcha) stops at 30 requests an hour
	if (select count(*) from public.account_requests r where r.created_at > now() - interval '1 hour') >= 30 then
		return jsonb_build_object('error', 'busy');
	end if;

	insert into public.account_requests (name, birth_date, email, contact, about, ip_hash)
	values (v_name, p_birth, v_email, v_contact, v_about, v_ip)
	returning id, code into v_id, v_code;
	insert into public.account_request_events (request_id, status) values (v_id, 'pending');
	return jsonb_build_object('ok', true, 'id', v_id, 'code', v_code,
		'allowed', exists (select 1 from public.manager_allowlist a where a.email = v_email));
end $$;
revoke execute on function public.submit_account_request2(text, text, date, text, text, text, text) from public;
grant execute on function public.submit_account_request2(text, text, date, text, text, text, text) to anon, authenticated;

-- the 0009 call (an Edge Function not deployed again yet) goes the same way, without the network check
create or replace function public.submit_account_request(
	p_gate text, p_name text, p_birth date, p_email text, p_contact text, p_about text
) returns jsonb
language sql security definer set search_path = '' as $$
	select public.submit_account_request2(p_gate, p_name, p_birth, p_email, p_contact, p_about, null)
$$;
revoke execute on function public.submit_account_request(text, text, date, text, text, text) from public;
grant execute on function public.submit_account_request(text, text, date, text, text, text) to anon, authenticated;

-- ---------- 5. looking a request up (anyone, with the code and the e-mail) ----------------

-- returns { ok, code, name, status, message, status_at, created_at, reply_email } or
-- { error: notfound | busy }. 10 failed tries per e-mail or per code in 10 minutes.
create or replace function public.lookup_account_request(p_code text, p_email text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
	v_code  text := upper(regexp_replace(coalesce(p_code, ''), '\s', '', 'g'));
	v_email text := lower(trim(coalesce(p_email, '')));
	r       public.account_requests;
begin
	if v_code !~ '^YC-' then v_code := 'YC-' || v_code; end if;
	delete from public.account_request_lookups l where l.at < now() - interval '1 day';
	if (select count(*) from public.account_request_lookups l where l.key = 'e:' || v_email and l.at > now() - interval '10 minutes') >= 10
		or (select count(*) from public.account_request_lookups l where l.key = 'c:' || v_code and l.at > now() - interval '10 minutes') >= 10 then
		return jsonb_build_object('error', 'busy');
	end if;
	select * into r from public.account_requests x
		where x.code = v_code and x.email = v_email and x.status <> 'spam';
	if not found then
		insert into public.account_request_lookups (key) values ('e:' || v_email), ('c:' || v_code);
		return jsonb_build_object('error', 'notfound');
	end if;
	return jsonb_build_object('ok', true, 'code', r.code, 'name', r.name, 'status', r.status,
		'message', r.status_message, 'status_at', r.status_at, 'created_at', r.created_at,
		'reply_email', (select s.reply_email from public.account_request_settings s where s.id = 1));
end $$;
revoke execute on function public.lookup_account_request(text, text) from public;
grant execute on function public.lookup_account_request(text, text) to anon, authenticated;

-- ---------- 6. the admins' page (requests.html) -------------------------------------------

-- every request (newest first, at most 300; p_status: one status, or null = all but spam), with
-- its history, whether the e-mail is already allowed, and the reply e-mail setting
create or replace function public.admin_list_account_requests(p_status text default null) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
	if not public.is_site_admin() then return jsonb_build_object('error', 'forbidden'); end if;
	return jsonb_build_object('ok', true,
		'reply_email', (select s.reply_email from public.account_request_settings s where s.id = 1),
		'counts', (select coalesce(jsonb_object_agg(c.status, c.n), '{}'::jsonb)
			from (select x.status, count(*) as n from public.account_requests x group by x.status) c),
		'requests', coalesce((select jsonb_agg(q order by q.created_at desc) from (
			select r.id, r.code, r.name, r.birth_date, r.email, r.contact, r.about, r.status,
				r.status_message as message, r.status_at, r.created_at,
				exists (select 1 from public.manager_allowlist a where a.email = r.email) as allowed,
				(select count(*) from public.account_requests o where o.ip_hash = r.ip_hash and r.ip_hash is not null) as same_network,
				(select coalesce(jsonb_agg(jsonb_build_object('status', e.status, 'message', e.message, 'by', e.by_email, 'at', e.at) order by e.at), '[]'::jsonb)
					from public.account_request_events e where e.request_id = r.id) as events
			from public.account_requests r
			where (p_status is null and r.status <> 'spam') or r.status = p_status
			order by r.created_at desc
			limit 300) q), '[]'::jsonb));
end $$;
revoke execute on function public.admin_list_account_requests(text) from public, anon;
grant  execute on function public.admin_list_account_requests(text) to authenticated;

-- set a request's status + message. approved: the e-mail goes on manager_allowlist. spam: the
-- e-mail and its network are blocked. Returns { ok, allowed } or { error: forbidden | status |
-- message | notfound }.
create or replace function public.admin_set_account_request_status(p_id uuid, p_status text, p_message text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
	v_msg text := nullif(trim(coalesce(p_message, '')), '');
	v_by  text;
	r     public.account_requests;
begin
	if not public.is_site_admin() then return jsonb_build_object('error', 'forbidden'); end if;
	if p_status not in ('pending', 'needs_info', 'approved', 'rejected', 'spam') then return jsonb_build_object('error', 'status'); end if;
	if v_msg is not null and char_length(v_msg) > 4000 then return jsonb_build_object('error', 'message'); end if;
	update public.account_requests x set status = p_status, status_message = v_msg, status_at = now()
		where x.id = p_id returning * into r;
	if not found then return jsonb_build_object('error', 'notfound'); end if;
	select lower(u.email) into v_by from auth.users u where u.id = auth.uid();
	insert into public.account_request_events (request_id, status, message, by_email) values (r.id, p_status, v_msg, v_by);
	if p_status = 'approved' then
		insert into public.manager_allowlist (email, note) values (r.email, 'Yêu cầu ' || r.code) on conflict (email) do nothing;
	end if;
	if p_status = 'spam' then
		insert into public.account_request_blocks (kind, value) values ('email', r.email) on conflict do nothing;
		if r.ip_hash is not null then
			insert into public.account_request_blocks (kind, value) values ('ip', r.ip_hash) on conflict do nothing;
		end if;
	end if;
	return jsonb_build_object('ok', true, 'allowed', exists (select 1 from public.manager_allowlist a where a.email = r.email));
end $$;
revoke execute on function public.admin_set_account_request_status(uuid, text, text) from public, anon;
grant  execute on function public.admin_set_account_request_status(uuid, text, text) to authenticated;

-- the e-mail shown to people for their questions ('' = none)
create or replace function public.admin_set_request_reply_email(p_email text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare v text := nullif(lower(trim(coalesce(p_email, ''))), '');
begin
	if not public.is_site_admin() then return jsonb_build_object('error', 'forbidden'); end if;
	if v is not null and v !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' then return jsonb_build_object('error', 'email'); end if;
	update public.account_request_settings set reply_email = v where id = 1;
	return jsonb_build_object('ok', true, 'reply_email', v);
end $$;
revoke execute on function public.admin_set_request_reply_email(text) from public, anon;
grant  execute on function public.admin_set_request_reply_email(text) to authenticated;
