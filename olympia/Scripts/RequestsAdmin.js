/*
 * Olympia Controller - the site admins' page for account requests (requests.html).
 *
 * Only an account whose e-mail is on site_admins (migrations/0022, added by SQL) gets anything:
 * every function checks it again in the database. The page lists the requests (newest first,
 * filtered by status), shows each one's details and history, and sets a status with a message
 * - the message box starts from a template for that status and can be edited before saving.
 *   "Được chấp thuận"  the e-mail goes on manager_allowlist (the person can sign in with Google)
 *   "Spam"             the e-mail and its network are blocked; the sender sees nothing different
 * The person who asked reads the status and the message in the lobby (code + e-mail).
 */
(function () {
	var $ = function (s, root) { return (root || document).querySelector(s); };
	var auth = window.OlympiaAuth, db = auth && auth.client;
	var data = null, filter = 'open';

	var STATUS = {
		pending: 'Đang duyệt', needs_info: 'Yêu cầu thêm thông tin', approved: 'Được chấp thuận',
		rejected: 'Từ chối', spam: 'Spam'
	};
	var FILTERS = [['open', 'Chưa xong'], ['pending', 'Đang duyệt'], ['needs_info', 'Thêm thông tin'],
		['approved', 'Được chấp thuận'], ['rejected', 'Từ chối'], ['spam', 'Spam'], ['all', 'Tất cả']];

	/* the message each status starts from (edited before saving) */
	function template(status, r) {
		var reply = data && data.reply_email ? 'email ' + data.reply_email : 'thư (địa chỉ có ở trang tra cứu)';
		var given = String(r.name || '').trim().split(/\s+/).pop();   /* Vietnamese names: the given name is last */
		var hi = 'Chào ' + given + ',\n\n';
		if (status === 'pending') { return hi + 'Mình đã nhận yêu cầu ' + r.code + ' và đang xem xét. Bạn quay lại sảnh sau ít ngày để xem kết quả nhé.'; }
		if (status === 'needs_info') { return hi + 'Để xét yêu cầu ' + r.code + ', mình cần bạn cho biết thêm:\n- \n\nBạn trả lời qua ' + reply + ', ghi mã ' + r.code + ' ở tiêu đề thư nhé.'; }
		if (status === 'approved') { return hi + 'Yêu cầu ' + r.code + ' đã được chấp thuận. Bạn vào sảnh Olympia Controller và bấm "Đăng nhập bằng Google" bằng đúng email ' + r.email + '. Nếu không dùng Google, bạn gửi ' + reply + ' để nhận mật khẩu.'; }
		if (status === 'rejected') { return hi + 'Rất tiếc, yêu cầu ' + r.code + ' chưa được chấp thuận. Olympia Controller hiện ưu tiên các dự án Olympia cá nhân đơn lẻ. Với cuộc thi Olympia cấp trường hoặc dự án do nhiều người quản lý, bạn có thể dùng Q2T: https://q2t.web.app/'; }
		return '';
	}

	function el(tag, cls, text) { var e = document.createElement(tag); if (cls) { e.className = cls; } if (text != null) { e.textContent = text; } return e; }
	function when(t) { try { return new Date(t).toLocaleString('vi-VN', { hour12: false }); } catch (e) { return ''; } }
	function notice(text) { var n = $('#adminNotice'); n.textContent = text || ''; n.classList.toggle('hidden', !text); }

	function matches(r) { return filter === 'all' ? true : filter === 'open' ? (r.status === 'pending' || r.status === 'needs_info') : r.status === filter; }

	function renderFilter() {
		var box = $('#reqFilter'), counts = data.counts || {};
		box.textContent = '';
		FILTERS.forEach(function (f) {
			var n = f[0] === 'all' ? Object.keys(counts).reduce(function (s, k) { return s + (k === 'spam' ? 0 : counts[k]); }, 0)
				: f[0] === 'open' ? (counts.pending || 0) + (counts.needs_info || 0) : (counts[f[0]] || 0);
			var b = el('button', 'btn sm' + (filter === f[0] ? ' on' : ''));
			b.type = 'button'; b.setAttribute('role', 'tab'); b.setAttribute('aria-selected', filter === f[0] ? 'true' : 'false');
			b.appendChild(document.createTextNode(f[1] + ' '));
			b.appendChild(el('span', 'n', String(n)));
			b.addEventListener('click', function () { filter = f[0]; load(); });
			box.appendChild(b);
		});
	}

	function card(r) {
		var c = el('article', 'reqCard s-' + r.status);
		var head = el('div', 'reqHead');
		head.appendChild(el('code', 'reqCodeSm', r.code));
		head.appendChild(el('b', 'reqName', r.name));
		head.appendChild(el('span', 'lookStatus ' + r.status, STATUS[r.status] || r.status));
		head.appendChild(el('span', 'meta reqAt', 'gửi ' + when(r.created_at)));
		c.appendChild(head);

		var kv = el('dl', 'reqKv');
		function row(k, v, extra) { kv.appendChild(el('dt', null, k)); var d = el('dd', null, v); if (extra) { d.appendChild(extra); } kv.appendChild(d); }
		row('Email', r.email + ' ', r.allowed ? el('span', 'tag ok', 'đã được phép') : null);
		if (r.birth_date) { row('Ngày sinh', r.birth_date); }
		if (r.contact) { row('Liên hệ khác', r.contact); }
		if (r.same_network > 1) { row('Cùng mạng', r.same_network + ' yêu cầu từ cùng một mạng'); }
		c.appendChild(kv);
		c.appendChild(el('div', 'reqAbout', r.about));

		if (r.events && r.events.length) {
			var hist = el('details', 'reqHist');
			hist.appendChild(el('summary', null, 'Lịch sử (' + r.events.length + ')'));
			var ol = el('ol');
			r.events.forEach(function (e) {
				var li = el('li');
				li.appendChild(el('span', 'meta', when(e.at) + (e.by ? ' · ' + e.by : '')));
				li.appendChild(el('b', null, ' ' + (STATUS[e.status] || e.status)));
				if (e.message) { li.appendChild(el('div', 'histMsg', e.message)); }
				ol.appendChild(li);
			});
			hist.appendChild(ol);
			c.appendChild(hist);
		}

		/* set a status: pick one, the message starts from its template */
		var act = el('div', 'reqAct');
		var seg = el('div', 'seg reqSeg');
		var pick = r.status;
		var box = el('textarea'); box.rows = 6; box.maxLength = 4000;
		var edited = false;
		box.addEventListener('input', function () { edited = true; });
		['pending', 'needs_info', 'approved', 'rejected', 'spam'].forEach(function (s) {
			var lab = el('label'), inp = el('input');
			inp.type = 'radio'; inp.name = 'st-' + r.id; inp.value = s; inp.checked = s === pick;
			inp.addEventListener('change', function () {
				pick = s;
				if (!edited || !box.value.trim() || confirm('Thay lời nhắn đang sửa bằng mẫu của "' + STATUS[s] + '"?')) { box.value = template(s, r); edited = false; }
				refresh();
			});
			lab.appendChild(inp); lab.appendChild(document.createTextNode(STATUS[s]));
			seg.appendChild(lab);
		});
		box.value = r.status === pick && r.message ? r.message : template(pick, r);
		var warn = el('p', 'meta reqWarnSm');
		var foot = el('div', 'dlgFoot');
		var res = el('span', 'meta'), save = el('button', 'btn primary', 'Lưu trạng thái');
		save.type = 'button';
		function refresh() {
			box.disabled = pick === 'spam';
			warn.textContent = pick === 'spam' ? 'Spam: chặn email này và mạng đã gửi nó. Họ gửi tiếp vẫn thấy "đã gửi" nhưng không lưu gì; tra cứu mã này sẽ báo không tìm thấy.'
				: pick === 'approved' ? (r.allowed ? 'Email đã có trong danh sách được phép.' : 'Lưu sẽ thêm ' + r.email + ' vào danh sách được phép: họ đăng nhập được bằng Google ngay.')
				: 'Người yêu cầu thấy trạng thái và lời nhắn này khi tra cứu bằng mã + email.';
		}
		refresh();
		save.addEventListener('click', async function () {
			if (pick === 'spam' && !confirm('Đánh dấu ' + r.code + ' là spam và chặn ' + r.email + '?')) { return; }
			save.disabled = true; res.textContent = 'Đang lưu...';
			var out = null;
			try { var q = await db.rpc('admin_set_account_request_status', { p_id: r.id, p_status: pick, p_message: pick === 'spam' ? null : box.value }); out = q.error ? { error: q.error.message } : q.data; }
			catch (e) { out = { error: e.message }; }
			save.disabled = false;
			if (out && out.ok) { res.textContent = 'Đã lưu: ' + STATUS[pick] + (pick === 'approved' && out.allowed ? ' · email đã được phép' : ''); load(); return; }
			res.textContent = 'Không lưu được: ' + ((out && out.error) || 'lỗi');
		});
		foot.appendChild(res); foot.appendChild(save);
		act.appendChild(seg); act.appendChild(box); act.appendChild(warn); act.appendChild(foot);
		c.appendChild(act);
		return c;
	}

	async function load() {
		var q = await db.rpc('admin_list_account_requests', { p_status: filter === 'spam' ? 'spam' : null });
		if (q.error) { notice('Không đọc được danh sách: ' + q.error.message + ' (đã chạy migrations/0022 chưa?)'); return; }
		if (q.data && q.data.error === 'forbidden') { notice('Tài khoản này không phải quản trị viên trang.'); return; }
		data = q.data;
		notice('');
		$('#adminView').classList.remove('hidden');
		if (document.activeElement !== $('#replyEmail')) { $('#replyEmail').value = data.reply_email || ''; }
		if (!data.reply_email && !$('#replyMsg').textContent) { $('#replyMsg').textContent = 'Chưa có email nhận trả lời: người yêu cầu chưa biết gửi thắc mắc về đâu.'; }
		renderFilter();
		var list = $('#reqList'), shown = (data.requests || []).filter(matches);
		list.textContent = '';
		if (!shown.length) { list.appendChild(el('p', 'meta reqEmpty', 'Không có yêu cầu nào ở mục này.')); }
		shown.forEach(function (r) { list.appendChild(card(r)); });
	}

	async function saveReply() {
		var q = await db.rpc('admin_set_request_reply_email', { p_email: $('#replyEmail').value });
		var d = q.error ? { error: q.error.message } : q.data;
		$('#replyMsg').textContent = d && d.ok ? (d.reply_email ? 'Đã lưu. Người yêu cầu sẽ thấy ' + d.reply_email + ' khi tra cứu.' : 'Đã xoá: trang tra cứu không hiện email nào.')
			: d && d.error === 'email' ? 'Email không hợp lệ.' : 'Không lưu được.';
		if (d && d.ok && data) { data.reply_email = d.reply_email; load(); }   /* the templates name it */
	}

	async function start() {
		if (!db) { notice('Không tải được thư viện Supabase (cần mạng).'); return; }
		var session = await auth.currentSession();
		if (!auth.isManager(session)) { notice('Hãy đăng nhập ở sảnh bằng tài khoản quản trị viên trang rồi mở lại trang này.'); return; }
		$('#adminWho').textContent = session.user.email || '';
		var a = await db.rpc('is_site_admin');
		if (a.error) { notice('Máy chủ chưa có chức năng này (chạy migrations/0022_account_request_status.sql).'); return; }
		if (a.data !== true) { notice('Tài khoản ' + (session.user.email || '') + ' không phải quản trị viên trang. Thêm email vào public.site_admins để dùng trang này.'); return; }
		$('#replySave').addEventListener('click', saveReply);
		load();
	}

	start();
})();
