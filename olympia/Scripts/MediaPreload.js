/*
 * Olympia Controller - the stage downloads every picture / video of the question set before the
 * match, so a slow network cannot stall a Tăng tốc video or a Về đích picture mid-show.
 *
 * Only the STAGE preloads (never the players' devices nor the audience link: they get a file only
 * when it is on screen, as before):
 *   - default.html on its own (no room, not embedded): the files named in the questions Init.js
 *     read (startMediaPreload() at the end of init()).
 *   - audience.html?room=CODE&view=stage: the room's set read by this screen itself - it asks
 *     room_question_set (the owner or the room's stage only, migrations/0006) and signs the set's
 *     files, as QuestionSet.js does. Nothing goes through the public channel. On a screen not
 *     signed in with the room's managing account, nothing can be read: it says so.
 *
 * Each file is kept in memory (a blob: URL). The graphics ask gv.localMedia(src) for the address
 * to use: the downloaded copy if there is one, else the address unchanged. A file is matched by its
 * name (setFileKey, the lobby's rule), so the engine's own signed link finds the copy this screen
 * downloaded under another link.
 *
 * The progress: OlympiaMediaPreload.state = { phase, total, done, failed: [names], bytes, why }
 *   phase: 'idle' | 'loading' | 'done' | 'unavailable'
 * default.html sends it to the control panel in its state (StateSync.js: media); a stage screen
 * adds it to its presence (AudienceMirror.js), shown by RoomPresence.js.
 */
(function (gv) {
	var TRIES = 3, PARALLEL = 3, RETRY_MS = [4000, 15000];
	var copies = {};          /* key -> blob: URL */
	var listeners = [];
	var state = { phase: 'idle', total: 0, done: 0, failed: [], bytes: 0, why: '' };

	function fileKey(src) {
		var name = String(src || '').split('?')[0].split('#')[0].split(/[\\/]/).pop();
		try { name = decodeURIComponent(name); } catch (e) { /* keep it as it is */ }
		return name.normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/đ/g, 'd').replace(/Đ/g, 'D')
			.replace(/[^A-Za-z0-9._-]+/g, '_').toLowerCase();
	}
	function shortName(src) {
		var name = String(src || '').split('?')[0].split(/[\\/]/).pop();
		try { return decodeURIComponent(name); } catch (e) { return name; }
	}

	/* the address the graphics should use for a question's picture / video */
	gv.localMedia = function (src) {
		if (!src || /^(blob|data):/.test(src)) { return src; }
		return copies[fileKey(src)] || src;
	};

	function changed() {
		listeners.forEach(function (fn) { try { fn(state); } catch (e) { console.error(e); } });
		if (gv.changed && gv.Sync && gv.Sync.publish) { gv.changed(); }
	}
	function sleep(ms) { return new Promise(function (r) { setTimeout(r, ms); }); }

	async function fetchOne(item) {
		var r = await fetch(item.url, { cache: 'no-store' });
		if (!r.ok) { throw new Error('HTTP ' + r.status); }
		var blob = await r.blob();
		if (!blob.size) { throw new Error('empty'); }
		copies[item.key] = URL.createObjectURL(blob);
		state.bytes += blob.size;
	}

	/* items: [{ key, url, name }] - each downloaded once; a failed one is tried again later */
	async function run(items) {
		var seen = {};
		items = items.filter(function (it) { return it.key && !seen[it.key] && (seen[it.key] = true); });
		state.phase = items.length ? 'loading' : 'done';
		state.total = items.length; state.done = 0; state.failed = []; state.why = '';
		changed();
		var left = items.slice();
		for (var attempt = 0; attempt < TRIES && left.length; attempt++) {
			if (attempt) { await sleep(RETRY_MS[attempt - 1] || 15000); }
			var queue = left.slice(), failed = [];
			await Promise.all(Array.from({ length: Math.min(PARALLEL, queue.length) }, async function () {
				while (queue.length) {
					var it = queue.shift();
					try { await fetchOne(it); state.done += 1; }
					catch (e) { failed.push(it); console.warn('[MediaPreload] ' + it.name + ': ' + (e && e.message)); }
					changed();
				}
			}));
			left = failed;
			state.failed = left.map(function (it) { return it.name; });
		}
		state.phase = 'done';
		console.log('[MediaPreload] ' + state.done + ' / ' + state.total + ' files, ' + Math.round(state.bytes / 1048576) + ' MB' + (state.failed.length ? ', failed: ' + state.failed.join(', ') : ''));
		changed();
	}

	function unavailable(why) {
		state.phase = 'unavailable'; state.why = why;
		console.warn('[MediaPreload] ' + why);
		changed();
	}

	function item(src) { return src ? { key: fileKey(src), url: src, name: shortName(src) } : null; }

	/* the files the questions name (what Init.js read; the same tags in a set's XML) */
	function fromQuestions() {
		var out = [], add = function (src) { var it = item(src); if (it) { out.push(it); } };
		add(gv.KdIntro);
		add(gv.VcnvData && gv.VcnvData.image);
		(gv.TangTocQuestions || []).forEach(function (q) { add(q.media && q.media.src); add(q.answerMedia && q.answerMedia.src); });
		Object.keys(gv.VeDichQuestions || {}).forEach(function (seat) {
			var bag = gv.VeDichQuestions[seat] || {};
			[20, 30].forEach(function (v) { (bag[v] || []).forEach(function (q) { add(q.media && q.media.src); }); });
		});
		return out;
	}
	function fromXml(text) {
		var doc = new DOMParser().parseFromString(text || '', 'text/xml'), out = [];
		doc.querySelectorAll('khoidong > intro, vcnv image, tangtoc media, tangtoc answerMedia, vedich media').forEach(function (el) {
			var src = (el.textContent || '').trim();
			if (src) { out.push(src); }
		});
		return out;
	}

	/* default.html on its own: Init.js calls this once the questions are read */
	window.startMediaPreload = function () {
		var p = new URLSearchParams(location.search);
		if (p.get('embedded') === '1' || p.get('room')) { return; }   /* in a room the stage screen preloads */
		run(fromQuestions());
	};

	/* audience.html?view=stage: read the room's set as its owner / stage */
	async function preloadRoomSet(code) {
		var auth = window.OlympiaAuth, db = auth && auth.client;
		if (!db) { return unavailable('không có kết nối máy chủ'); }
		try {
			var session = await auth.ensureAnonymous();
			var r = await db.rpc('room_question_set', { p_code: code });
			if (r.error) { return unavailable('không đọc được bộ đề (' + r.error.message + ')'); }
			var set = r.data;
			if (!set) {
				return unavailable(auth.isManager(session)
					? 'phòng chưa chọn bộ đề, hoặc tài khoản này không quản lý phòng'
					: 'màn chiếu chưa đăng nhập tài khoản quản lý phòng');
			}
			if (set.demo) {
				var names = [];
				for (var f of ['khoidong.xml', 'vcnv.xml', 'tangtoc.xml', 'vedich.xml']) {
					try { var x = await fetch('Demo/' + f); if (x.ok) { names = names.concat(fromXml(await x.text())); } } catch (e) { /* that round has no media */ }
				}
				return run(names.map(item));
			}
			var files = (set.files || []).filter(function (f) { return f && f.key && !/\.xml$/i.test(f.key); });
			if (!files.length) { return run([]); }
			var s = await db.storage.from('sets').createSignedUrls(files.map(function (f) { return set.owner + '/' + set.id + '/' + f.key; }), 12 * 3600);
			if (s.error) { return unavailable('không lấy được liên kết tệp (' + s.error.message + ')'); }
			var items = [];
			(s.data || []).forEach(function (row, i) {
				if (row && row.signedUrl) { items.push({ key: fileKey(files[i].key), url: row.signedUrl, name: files[i].key }); }
			});
			return run(items);
		}
		catch (e) { return unavailable('lỗi khi đọc bộ đề (' + (e && e.message) + ')'); }
	}

	window.OlympiaMediaPreload = {
		state: state,
		onChange: function (fn) { listeners.push(fn); },
		/* what goes to the control panel: small, no address */
		summary: function () { return { phase: state.phase, total: state.total, done: state.done, failed: state.failed.slice(0, 6), failedCount: state.failed.length, mb: Math.round(state.bytes / 104857.6) / 10, why: state.why }; },
		preloadRoomSet: preloadRoomSet
	};

	/* a stage screen starts by itself */
	var params = new URLSearchParams(location.search), code = (params.get('room') || '').trim().toUpperCase();
	if (params.get('view') === 'stage' && /^[A-Z0-9]{4,12}$/.test(code) && /audience(\.html)?$/.test(location.pathname)) {
		document.addEventListener('DOMContentLoaded', function () { preloadRoomSet(code); });
	}
})(window.GameVariables);
