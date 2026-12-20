/*
 * Olympia Controller - the two things under the sign-in form (index.html), for people with no
 * manager account:
 *
 *   "Yêu cầu một tài khoản"  a form sent to the Edge Function request-account
 *       (supabase/functions/request-account: checks the Cloudflare Turnstile captcha, stores the
 *       request - one per email per 7 days, migrations/0009 - and mails it to the site owner with the
 *       steps to add the account). The captcha's site key is OlympiaConfig.turnstileSiteKey.
 *       The answer carries a short code (YC-..., migrations/0022), shown and kept on this device;
 *       the form also sends a hidden trap field and how long it was open (spam guards).
 *   "Xem tiến trình xét duyệt"  code + email -> lookup_account_request (0022): the status the
 *       site owner set, their message, and where to write back.
 *   "Tham gia trận đấu"      room code + role: contestant (player.html), audience
 *       (audience.html, with or without answering along: &play=0) or one seat's score screen
 *       (podium.html). Nothing to sign in to.
 */
(function () {
	var $ = function (s) { return document.querySelector(s); };
	var cfg = window.OlympiaConfig || {};
	var MAX_WORDS = 1000, MIN_WORDS = 10;
	var REQ_KEY = 'olympia.lastRequest';   /* { code, email } of the last request sent from this device */
	var openedAt = 0;
	var NEED_CAPTCHA = 'Hãy hoàn thành captcha.';
	/* Cloudflare's always-pass test key, only where the page is tried out locally */
	var TEST_SITE_KEY = '1x00000000000000000000AA';
	var LOCAL = /^(localhost|127\.0\.0\.1|\[::1\])$/.test(location.hostname);

	function msg(sel, text) { $(sel).textContent = text || ''; }
	function show(el, on) { el.classList.toggle('hidden', !on); }

	/* ---------- request an account ---------- */

	function siteKey() { return cfg.turnstileSiteKey || (LOCAL ? TEST_SITE_KEY : ''); }
	var captchaToken = '', widget = null, scriptState = '';

	function loadTurnstile(done) {
		if (window.turnstile) { done(); return; }
		if (scriptState === 'loading') { return; }
		scriptState = 'loading';
		window.__olympiaTurnstileReady = function () { scriptState = 'ready'; done(); };
		var s = document.createElement('script');
		s.src = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit&onload=__olympiaTurnstileReady';
		s.async = true;
		s.onerror = function () { scriptState = ''; msg('#reqMsg', 'Không tải được captcha - kiểm tra mạng rồi mở lại.'); };
		document.head.appendChild(s);
	}

	function renderCaptcha() {
		if (!siteKey()) { msg('#reqMsg', 'Trang này chưa cấu hình captcha (turnstileSiteKey trong Scripts/Config.js) nên chưa gửi được yêu cầu.'); return; }
		loadTurnstile(function () {
			if (widget !== null) { window.turnstile.reset(widget); captchaToken = ''; return; }
			widget = window.turnstile.render('#reqCaptcha', {
				sitekey: siteKey(),
				language: 'vi',
				theme: 'dark',
				callback: function (t) { captchaToken = t; if ($('#reqMsg').textContent === NEED_CAPTCHA) { msg('#reqMsg', ''); } },
				'expired-callback': function () { captchaToken = ''; },
				'error-callback': function () { captchaToken = ''; msg('#reqMsg', 'Captcha lỗi - thử tải lại trang.'); }
			});
		});
	}

	function words(text) { var t = text.trim(); return t ? t.split(/\s+/).length : 0; }
	function countWords() {
		var n = words($('#reqAbout').value), hint = $('#reqWords');
		hint.textContent = n + ' / ' + MAX_WORDS + ' từ (ít nhất ' + MIN_WORDS + ' từ)';
		hint.classList.toggle('over', n > MAX_WORDS);
		return n;
	}

	var ERRORS = {
		captcha: 'Captcha chưa đúng hoặc đã hết hạn - làm lại captcha rồi gửi.',
		name: 'Hãy nhập tên (tối đa 100 ký tự).',
		birth: 'Ngày sinh không hợp lệ.',
		email: 'Email không hợp lệ.',
		contact: 'Thông tin liên hệ khác dài quá (tối đa 300 ký tự).',
		about: 'Phần giới thiệu và lý do không được để trống và tối đa ' + MAX_WORDS + ' từ.',
		about_short: 'Hãy giới thiệu bản thân và lý do kỹ hơn một chút (ít nhất ' + MIN_WORDS + ' từ).',
		links: 'Phần giới thiệu có quá nhiều đường link (tối đa 3).',
		disposable: 'Không nhận email tạm thời / dùng một lần - hãy dùng email bạn thường dùng.',
		ip: 'Đã có quá nhiều yêu cầu từ mạng này trong hôm nay - thử lại vào ngày mai.',
		fast: 'Bạn gửi hơi nhanh - hãy kiểm tra lại thông tin rồi gửi lại sau vài giây.',
		busy: 'Đang có quá nhiều yêu cầu - thử lại sau ít phút.',
		gate: 'Máy chủ chưa được cấu hình đầy đủ để nhận yêu cầu. Hãy báo chủ sở hữu trang web.',
		server: 'Máy chủ gặp lỗi - thử lại sau.'
	};
	function errorText(d) {
		if (d && d.error === 'recent') {
			var until = d.until ? new Date(d.until).toLocaleString('vi-VN') : '';
			return 'Email này đã gửi yêu cầu trong 7 ngày qua' + (until ? ' - gửi lại được sau ' + until : '') + '.';
		}
		return (d && ERRORS[d.error]) || 'Không gửi được yêu cầu - thử lại sau.';
	}

	function check() {
		var name = $('#reqName').value.trim(), email = $('#reqEmail').value.trim(), about = $('#reqAbout').value.trim();
		var birth = $('#reqBirth').value;
		if (!name) { return ERRORS.name; }
		if (birth && (birth < '1900-01-01' || new Date(birth) > new Date())) { return ERRORS.birth; }
		if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) { return ERRORS.email; }
		if (!about || countWords() > MAX_WORDS) { return ERRORS.about; }
		if (words(about) < MIN_WORDS) { return ERRORS.about_short; }
		if (!captchaToken) { return NEED_CAPTCHA; }
		return '';
	}

	async function send(ev) {
		ev.preventDefault();
		var bad = check();
		if (bad) { msg('#reqMsg', bad); return; }
		var client = window.OlympiaAuth && window.OlympiaAuth.client;
		if (!client) { msg('#reqMsg', 'Không tải được thư viện Supabase (cần mạng).'); return; }
		$('#reqSend').disabled = true;
		msg('#reqMsg', 'Đang gửi...');
		var body = {
			name: $('#reqName').value.trim(), birth: $('#reqBirth').value || '', email: $('#reqEmail').value.trim(),
			contact: $('#reqContact').value.trim(), about: $('#reqAbout').value.trim(), captcha: captchaToken,
			website: $('#reqWebsite').value, elapsed: Date.now() - openedAt
		};
		var data = null;
		try {
			var r = await client.functions.invoke('request-account', { body: body });
			if (r.error) {
				/* a 4xx / 5xx answer still carries { error } */
				try { data = await r.error.context.json(); } catch (e) { data = { error: r.error.name === 'FunctionsFetchError' ? 'server' : '' }; }
			}
			else { data = r.data; }
		}
		catch (e) { data = { error: 'server' }; }
		$('#reqSend').disabled = false;
		if (data && data.ok) {
			show($('#reqForm'), false);
			show($('#reqDone'), true);
			$('#reqCodeText').textContent = data.code || '—';
			if (data.code) { remember(REQ_KEY, JSON.stringify({ code: data.code, email: body.email.toLowerCase() })); }
			return;
		}
		msg('#reqMsg', errorText(data));
		renderCaptcha();   /* a token is good for one try */
	}

	function openRequest() {
		openedAt = Date.now();
		show($('#reqForm'), true);
		show($('#reqDone'), false);
		msg('#reqMsg', '');
		countWords();
		$('#reqDialog').showModal();
		renderCaptcha();
	}

	function remember(key, value) { try { localStorage.setItem(key, value); } catch (e) { /* private window */ } }
	function recall(key) { try { return localStorage.getItem(key) || ''; } catch (e) { return ''; } }

	/* ---------- the request's status (code + email) ---------- */

	var STATUS = {
		pending: ['Đang duyệt', 'Yêu cầu của bạn đang được xem xét.'],
		needs_info: ['Yêu cầu thêm thông tin', 'Chủ sở hữu trang web cần thêm thông tin: đọc lời nhắn ở trên và trả lời qua email.'],
		approved: ['Được chấp thuận', 'Bạn đăng nhập được ở sảnh bằng chính email này (Đăng nhập bằng Google, hoặc mật khẩu nếu được gửi riêng).'],
		rejected: ['Từ chối', 'Bạn có thể gửi lại yêu cầu sau 7 ngày kể từ lần gửi trước.']
	};
	function when(t) { try { return new Date(t).toLocaleString('vi-VN', { hour12: false }); } catch (e) { return ''; } }

	/* the owner's message as text, with its web addresses as links */
	function fillMessage(box, text) {
		box.textContent = '';
		String(text || '').split(/(https?:\/\/[^\s<>"]+)/g).forEach(function (part, i) {
			if (i % 2) {
				var a = document.createElement('a');
				a.href = part.replace(/[.,;:!?)]+$/, ''); a.textContent = part; a.target = '_blank'; a.rel = 'noopener';
				box.appendChild(a);
			} else if (part) { box.appendChild(document.createTextNode(part)); }
		});
	}

	function showStatus(d) {
		var st = STATUS[d.status] || [d.status, ''];
		var chip = $('#lookStatus');
		chip.textContent = st[0];
		chip.className = 'lookStatus ' + d.status;
		$('#lookWhen').textContent = d.code + ' · gửi ' + when(d.created_at) + (d.status_at && d.status_at !== d.created_at ? ' · cập nhật ' + when(d.status_at) : '');
		show($('#lookMessage'), !!d.message);
		fillMessage($('#lookMessage'), d.message);
		$('#lookNote').textContent = st[1];
		var reply = $('#lookReply');
		reply.textContent = '';
		if (d.reply_email) {
			reply.appendChild(document.createTextNode('Có thắc mắc hoặc cần bổ sung thông tin? Gửi email tới '));
			var a = document.createElement('a');
			a.href = 'mailto:' + d.reply_email + '?subject=' + encodeURIComponent('[' + d.code + '] Yêu cầu tài khoản Olympia Controller');
			a.textContent = d.reply_email;
			reply.appendChild(a);
			reply.appendChild(document.createTextNode(', ghi mã ' + d.code + ' ở tiêu đề.'));
		}
		show(reply, !!d.reply_email);
		show($('#lookResult'), true);
	}

	async function lookUp(ev) {
		if (ev) { ev.preventDefault(); }
		var code = $('#lookCode').value.trim().toUpperCase(), email = $('#lookEmail').value.trim().toLowerCase();
		show($('#lookResult'), false);
		if (!/^(YC-)?[A-Z0-9]{6}$/.test(code.replace(/\s/g, ''))) { msg('#lookMsg', 'Mã yêu cầu có dạng YC-7K3P9Q.'); return; }
		if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) { msg('#lookMsg', ERRORS.email); return; }
		var client = window.OlympiaAuth && window.OlympiaAuth.client;
		if (!client) { msg('#lookMsg', 'Không tải được thư viện Supabase (cần mạng).'); return; }
		$('#lookSend').disabled = true;
		msg('#lookMsg', 'Đang xem...');
		var d = null;
		try { var r = await client.rpc('lookup_account_request', { p_code: code, p_email: email }); d = r.error ? { error: 'server' } : r.data; }
		catch (e) { d = { error: 'server' }; }
		$('#lookSend').disabled = false;
		if (d && d.ok) { msg('#lookMsg', ''); remember(REQ_KEY, JSON.stringify({ code: d.code, email: email })); showStatus(d); return; }
		msg('#lookMsg', d && d.error === 'notfound' ? 'Không tìm thấy yêu cầu nào với mã và email này - kiểm tra lại cả hai.'
			: d && d.error === 'busy' ? 'Đã thử sai quá nhiều lần - đợi 10 phút rồi thử lại.'
			: 'Máy chủ gặp lỗi - thử lại sau.');
	}

	function openLook() {
		var last = {};
		try { last = JSON.parse(recall(REQ_KEY) || '{}'); } catch (e) { last = {}; }
		if (!$('#lookCode').value && last.code) { $('#lookCode').value = last.code; }
		if (!$('#lookEmail').value && last.email) { $('#lookEmail').value = last.email; }
		msg('#lookMsg', '');
		show($('#lookResult'), false);
		if ($('#reqDialog').open) { $('#reqDialog').close(); }
		$('#lookDialog').showModal();
		if ($('#lookCode').value && $('#lookEmail').value) { lookUp(); } else { $('#lookCode').focus(); }
	}

	/* ---------- join a match ---------- */

	var CODE_KEY = 'olympia.lastJoinCode', AS_KEY = 'olympia.lastJoinAs', SEAT_KEY = 'olympia.lastJoinSeat', PLAY_KEY = 'olympia.lastJoinPlay';

	/* a whole link pasted into "Mã phòng" (…?room=ABC123…) gives its code */
	function cleanCode() {
		var c = $('#joinCode'), m = /[?&]room=([A-Za-z0-9]+)/.exec(c.value);
		c.value = (m ? m[1] : c.value).toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 12);
	}

	function refreshJoin() {
		var as = (document.querySelector('input[name=joinAs]:checked') || {}).value;
		$('#joinPlayBox').classList.toggle('off', as !== 'audience');
		$('#joinSeatBox').classList.toggle('off', as !== 'podium');
	}

	function join(ev) {
		ev.preventDefault();
		var code = $('#joinCode').value.trim().toUpperCase();
		if (!/^[A-Z0-9]{4,12}$/.test(code)) { msg('#joinMsg', 'Mã phòng gồm 4-12 chữ cái hoặc chữ số, người quản lý phòng sẽ đưa cho bạn.'); return; }
		var as = (document.querySelector('input[name=joinAs]:checked') || {}).value;
		remember(CODE_KEY, code);
		remember(AS_KEY, as || '');
		remember(SEAT_KEY, $('#joinSeat').value);
		remember(PLAY_KEY, $('#joinPlay').checked ? '1' : '0');
		var q = new URLSearchParams({ room: code });
		var page = 'player.html';
		if (as === 'audience') { page = 'audience.html'; if (!$('#joinPlay').checked) { q.set('play', '0'); } }
		else if (as === 'podium') { page = 'podium.html'; q.set('seat', $('#joinSeat').value); }
		location.href = page + '?' + q.toString();
	}

	function openJoin() {
		msg('#joinMsg', '');
		/* the same choices as last time on this device: role, podium seat, answering along */
		if (!$('#joinCode').value) {
			$('#joinCode').value = recall(CODE_KEY);
			var last = document.querySelector('input[name=joinAs][value="' + recall(AS_KEY) + '"]');
			if (last) { last.checked = true; }
			if (/^[1-4]$/.test(recall(SEAT_KEY))) { $('#joinSeat').value = recall(SEAT_KEY); }
			if (recall(PLAY_KEY)) { $('#joinPlay').checked = recall(PLAY_KEY) === '1'; }
		}
		refreshJoin();
		$('#joinDialog').showModal();
		$('#joinCode').focus();
		$('#joinCode').select();   /* typing a new code replaces the old one */
	}

	document.addEventListener('DOMContentLoaded', function () {
		$('#reqOpen').addEventListener('click', openRequest);
		$('#reqForm').addEventListener('submit', send);
		$('#reqAbout').addEventListener('input', countWords);
		$('#reqLook').addEventListener('click', openLook);
		$('#reqCodeCopy').addEventListener('click', function () {
			var b = $('#reqCodeCopy');
			if (navigator.clipboard) { navigator.clipboard.writeText($('#reqCodeText').textContent).then(function () { b.textContent = 'Đã sao chép'; }, function () {}); }
		});
		$('#lookOpen').addEventListener('click', openLook);
		$('#lookForm').addEventListener('submit', lookUp);
		$('#joinOpen').addEventListener('click', openJoin);
		$('#joinForm').addEventListener('submit', join);
		$('#joinCode').addEventListener('input', cleanCode);
		document.querySelectorAll('input[name=joinAs]').forEach(function (r) { r.addEventListener('change', refreshJoin); });
		['#reqDialog', '#joinDialog', '#lookDialog'].forEach(function (id) {
			$(id).querySelectorAll('[data-close]').forEach(function (b) { b.addEventListener('click', function () { $(id).close(); }); });
		});
	});
})();
