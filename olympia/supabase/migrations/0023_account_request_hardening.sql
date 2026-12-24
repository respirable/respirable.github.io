-- =====================================================================================
-- Olympia Controller - account requests, hardened. Run AFTER 0022. Safe to run again.
--
-- 1. The short code (YC-XXXXXX) is drawn from gen_random_uuid() - a cryptographically strong
--    source - instead of random(), whose next values can in principle be worked out from
--    earlier ones. Each of the 6 characters is one random byte mod 32 (256 is a multiple of
--    32, so every character is equally likely). Codes already given stay as they are.
--
-- 2. Looking a request up (lookup_account_request) is limited per network as well: the IP the
--    request came through (PostgREST's request.headers, first address of x-forwarded-for),
--    hashed with the gate secret - the address itself is never stored. A wrong try counts
--    against the network, the e-mail and the code:
--      - a network: at most 20 wrong tries in 10 minutes, whatever the e-mails / codes
--      - an e-mail (or a code): at most 10 wrong tries from one network, and wrong tries from
--        at most 10 different networks, in 10 minutes
--    Without the header (it is always there through Supabase's API) every call counts as one
--    network 'none', the per-network total is skipped and the limits are 0022's: 10 wrong tries
--    per e-mail and per code.
--    So one person cannot lock someone else out (they only lock their own network), and
--    guessing the code of a known e-mail stays at about 100 tries per 10 minutes - some
--    190 years for the whole space of codes.
-- =====================================================================================

-- ---------- 1. the code ------------------------------------------------------------------

create or replace function public.account_request_new_code() returns text
language plpgsql volatile set search_path = '' as $$
declare
	a text := 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
	b bytea;
	c text;
begin
	loop
		b := pg_catalog.uuid_send(pg_catalog.gen_random_uuid());   -- bytes 0-5 of a v4 UUID are all random
		c := 'YC-';
		for i in 0..5 loop
			c := c || substr(a, 1 + (get_byte(b, i) % 32), 1);
		end loop;
		exit when not exists (select 1 from public.account_requests r where r.code = c);
	end loop;
	return c;
end $$;
revoke execute on function public.account_request_new_code() from public, anon, authenticated;

-- ---------- 2. the look-up: per network too ------------------------------------------------

alter table public.account_request_lookups add column if not exists ip text;
create index if not exists account_request_lookups_ip_at on public.account_request_lookups (ip, at);

-- the network a call comes from, hashed (the same in every call from it; 'none' without a header)
create or replace function public.account_request_network() returns text
language plpgsql stable security definer set search_path = '' as $$
declare
	h   json;
	ip  text;
	salt text;
begin
	begin
		h := nullif(current_setting('request.headers', true), '')::json;
	exception when others then
		h := null;
	end;
	ip := trim(split_part(coalesce(h ->> 'cf-connecting-ip', h ->> 'x-forwarded-for', h ->> 'x-real-ip', ''), ',', 1));
	if ip = '' then return 'none'; end if;
	select g.secret into salt from public.account_request_gate g where g.id = 1;
	return left(encode(pg_catalog.sha256(convert_to(coalesce(salt, '') || '|' || ip, 'UTF8')), 'hex'), 32);
end $$;
revoke execute on function public.account_request_network() from public, anon, authenticated;

-- returns { ok, code, name, status, message, status_at, created_at } or { error: notfound | busy }
create or replace function public.lookup_account_request(p_code text, p_email text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
	v_code  text := upper(regexp_replace(coalesce(p_code, ''), '\s', '', 'g'));
	v_email text := lower(trim(coalesce(p_email, '')));
	v_ip    text := public.account_request_network();
	v_since timestamptz := now() - interval '10 minutes';
	r       public.account_requests;
begin
	if v_code !~ '^YC-' then v_code := 'YC-' || v_code; end if;
	delete from public.account_request_lookups l where l.at < now() - interval '1 day';
	if
		-- this network, every e-mail / code together (not without a header: everyone would share it)
		(v_ip <> 'none' and (select count(*) from public.account_request_lookups l
			where l.ip = v_ip and l.key like 'e:%' and l.at > v_since) >= 20)
		-- this e-mail / this code from this network
		or (select count(*) from public.account_request_lookups l
			where l.ip = v_ip and l.key = 'e:' || v_email and l.at > v_since) >= 10
		or (select count(*) from public.account_request_lookups l
			where l.ip = v_ip and l.key = 'c:' || v_code and l.at > v_since) >= 10
		-- this e-mail / this code from many networks (a shared guess)
		or (select count(distinct l.ip) from public.account_request_lookups l
			where l.key = 'e:' || v_email and l.at > v_since and l.ip is distinct from v_ip) >= 10
		or (select count(distinct l.ip) from public.account_request_lookups l
			where l.key = 'c:' || v_code and l.at > v_since and l.ip is distinct from v_ip) >= 10
	then
		return jsonb_build_object('error', 'busy');
	end if;
	select * into r from public.account_requests x
		where x.code = v_code and x.email = v_email and x.status <> 'spam';
	if not found then
		insert into public.account_request_lookups (key, ip) values ('e:' || v_email, v_ip), ('c:' || v_code, v_ip);
		return jsonb_build_object('error', 'notfound');
	end if;
	return jsonb_build_object('ok', true, 'code', r.code, 'name', r.name, 'status', r.status,
		'message', r.status_message, 'status_at', r.status_at, 'created_at', r.created_at);
end $$;
revoke execute on function public.lookup_account_request(text, text) from public;
grant execute on function public.lookup_account_request(text, text) to anon, authenticated;
