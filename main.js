// Global audio instance untuk TTS
let currentTTS = null;

        let chartInstances = {}; let currentUserId = null; let currentNersId = null; let activeNersName = "";
        let currentPasienId = null; let isNersOnline = false; let chatPollingInterval = null; let lastChatCount = 0;
        let allUsersData = []; let globalDataPasien = []; 

        // Status online Ners yang dipilih oleh pasien (bukan status akun Ners yang sedang login)
        let isSelectedNersOnline = false;

        const AI_AUTO_REPLY_DELAY_MS = 5 * 60 * 1000;
        let lastNersReplyAt = 0;
        let lastNersMessageSig = '';
        let pendingAIReplyTimer = null;

        function showAIWaitNote() {
            const chatContainer = document.getElementById('chatContainerPasien');
            if (!chatContainer) return;
            if (document.getElementById('ai-wait-note')) return;
            chatContainer.insertAdjacentHTML('beforeend', `<div id="ai-wait-note" class="text-center text-xs text-gray-400 italic mb-3">AI akan membantu bila belum ada respons 5 menit</div>`);
            chatContainer.scrollTop = chatContainer.scrollHeight;
        }

        function clearAIWaitNote() {
            document.getElementById('ai-wait-note')?.remove();
        }

        let apiKey = localStorage.getItem('inkola_apiKey') || ""; 

        const DEFAULT_AI_PROVIDER = 'gemini';
        const DEFAULT_AI_MODEL_LITE = 'gemini-2.5-flash';
        const DEFAULT_AI_MODEL_EDUKASI = 'gemini-2.5-pro';
        const DEFAULT_AI_MODEL_EDUKASI_FALLBACK = 'gemini-2.5-flash';
        const DEFAULT_AI_MODEL_IMAGE = 'imagen-4.0-generate-001';

        const INKOLA_IDLE_TIMEOUT_MS = 60 * 60 * 1000; // 1 jam

        function nowMs() { return Date.now(); }

        function getLastActiveMs() {
            const v = Number(localStorage.getItem('inkola_last_active') || '0');
            return Number.isFinite(v) ? v : 0;
        }

        function getAuthLastOkMs() {
            const v = Number(localStorage.getItem('inkola_auth_last_ok') || '0');
            return Number.isFinite(v) ? v : 0;
        }

        function markUserActive() {
            try {
                if (localStorage.getItem('inkola_userId')) {
                    localStorage.setItem('inkola_last_active', String(nowMs()));
                }
            } catch (e) {}
        }

        function setAuthLastOk() {
            try {
                const t = String(nowMs());
                localStorage.setItem('inkola_auth_last_ok', t);
                localStorage.setItem('inkola_last_active', t);
            } catch (e) {}
        }

        function isIdleExpired() {
            const last = getLastActiveMs();
            if (!last) return false;
            return (nowMs() - last) > INKOLA_IDLE_TIMEOUT_MS;
        }

        function initIdleTracking() {
            const handler = () => markUserActive();
            try {
                document.addEventListener('click', handler, true);
                document.addEventListener('keydown', handler, true);
                document.addEventListener('mousemove', handler, true);
                document.addEventListener('touchstart', handler, true);
                document.addEventListener('scroll', handler, true);
                window.addEventListener('focus', handler, true);
            } catch (e) {}

            setInterval(() => {
                try {
                    if (!localStorage.getItem('inkola_userId')) return;
                    if (isIdleExpired()) {
                        showToast('Sesi berakhir', 'Anda idle lebih dari 1 jam. Silakan login kembali.', 'warning');
                        logout();
                    }
                } catch (e) {}
            }, 60 * 1000);
        }

        function getAISetting(key, defaultValue) {
            const v = (localStorage.getItem(key) || '').trim();
            return v ? v : defaultValue;
        }

        function getAIProvider() {
            const provider = getAISetting('inkola_aiProvider', DEFAULT_AI_PROVIDER);
            return provider === 'gemini' ? 'gemini' : 'gemini';
        }

        function getAIModels() {
            return {
                lite: getAISetting('inkola_aiModelLite', DEFAULT_AI_MODEL_LITE),
                edukasi: getAISetting('inkola_aiModelEdukasi', DEFAULT_AI_MODEL_EDUKASI),
                edukasiFallback: getAISetting('inkola_aiModelEdukasiFallback', DEFAULT_AI_MODEL_EDUKASI_FALLBACK),
                image: getAISetting('inkola_aiModelImage', DEFAULT_AI_MODEL_IMAGE)
            };
        }

        async function geminiGenerateContent(modelName, bodyObj) {
            if (getAIProvider() !== 'gemini') throw new Error('Provider AI belum didukung');
            // Prefer server-side proxy (keeps keys out of browser -> Google requests).
            const proxyUrl = 'https://inkola.polkesban.online/_api/ai/generate';
            const proxyPayload = apiKey ? { model: modelName, body: bodyObj, api_key: apiKey } : { model: modelName, body: bodyObj };

            const proxyResp = await fetch(proxyUrl, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                credentials: 'include',
                body: JSON.stringify(proxyPayload)
            });

            const proxyRaw = await proxyResp.text();
            let proxyResult;
            try { proxyResult = proxyRaw ? JSON.parse(proxyRaw) : {}; } catch { proxyResult = { rawText: proxyRaw }; }
            if (proxyResp.ok) return proxyResult;

            // If proxy isn't configured on server, allow non-pasien user-provided key to still work via direct call.
            const proxyMsg = (proxyResult?.error?.message || proxyResult?.message || '').toString();
            if (proxyResp.status === 500 && apiKey && /AI\s+belum\s+dik(on)?figurasi/i.test(proxyMsg)) {
                const directResp = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${modelName}:generateContent?key=${apiKey}`, {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify(bodyObj)
                });
                const directRaw = await directResp.text();
                let directResult;
                try { directResult = directRaw ? JSON.parse(directRaw) : {}; } catch { directResult = { rawText: directRaw }; }
                if (!directResp.ok) throw new Error(directResult?.error?.message || `Gagal AI (${modelName})`);
                return directResult;
            }

            throw new Error(proxyResult?.error?.message || proxyResult?.message || `Gagal AI (${modelName})`);
        }

        async function geminiPredictImage(modelName, bodyObj) {
            if (getAIProvider() !== 'gemini') throw new Error('Provider AI belum didukung');
            const proxyUrl = 'https://inkola.polkesban.online/_api/ai/predict';
            const proxyPayload = apiKey ? { model: modelName, body: bodyObj, api_key: apiKey } : { model: modelName, body: bodyObj };

            const proxyResp = await fetch(proxyUrl, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                credentials: 'include',
                body: JSON.stringify(proxyPayload)
            });

            const proxyRaw = await proxyResp.text();
            let proxyResult;
            try { proxyResult = proxyRaw ? JSON.parse(proxyRaw) : {}; } catch { proxyResult = { rawText: proxyRaw }; }
            if (proxyResp.ok) return proxyResult;

            const proxyMsg = (proxyResult?.error?.message || proxyResult?.message || '').toString();
            if (proxyResp.status === 500 && apiKey && /AI\s+belum\s+dik(on)?figurasi/i.test(proxyMsg)) {
                const directResp = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${modelName}:predict?key=${apiKey}`, {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify(bodyObj)
                });
                const directRaw = await directResp.text();
                let directResult;
                try { directResult = directRaw ? JSON.parse(directRaw) : {}; } catch { directResult = { rawText: directRaw }; }
                if (!directResp.ok) throw new Error(directResult?.error?.message || `Gagal AI (${modelName})`);
                return directResult;
            }

            throw new Error(proxyResult?.error?.message || proxyResult?.message || `Gagal AI (${modelName})`);
        }

        function normalizeRole(role) {
            return String(role || '').toLowerCase().trim();
        }

        function isAdminRole(role) {
            return normalizeRole(role) === 'admin';
        }

        function isPasienRole(role) {
            return normalizeRole(role) === 'pasien';
        }

        function isNakesRole(role) {
            const r = normalizeRole(role);
            return !!r && !isPasienRole(r) && !isAdminRole(r);
        }

        function setAppRoleUI(role) {
            const normalized = normalizeRole(role);
            const appHeader = document.getElementById('appHeader');
            const appHeaderTitle = document.getElementById('appHeaderTitle');
            const drawerRoleLabel = document.getElementById('drawerRoleLabel');
            const drawerGroupPasien = document.getElementById('drawerGroupPasien');
            const drawerGroupNers = document.getElementById('drawerGroupNers');
            const drawerGroupAdmin = document.getElementById('drawerGroupAdmin');

            if (appHeader) appHeader.classList.remove('hidden');

            if (drawerGroupPasien) drawerGroupPasien.classList.add('hidden');
            if (drawerGroupNers) drawerGroupNers.classList.add('hidden');
            if (drawerGroupAdmin) drawerGroupAdmin.classList.add('hidden');

            if (normalized === 'pasien') {
                if (appHeaderTitle) appHeaderTitle.textContent = 'InKoLa - Pasien';
                if (drawerRoleLabel) drawerRoleLabel.textContent = 'Menu Pasien';
                if (drawerGroupPasien) drawerGroupPasien.classList.remove('hidden');
            } else if (isNakesRole(normalized)) {
                if (appHeaderTitle) appHeaderTitle.textContent = (normalized === 'ners') ? 'InKoLa - Ners' : 'InKoLa - Nakes';
                if (drawerRoleLabel) drawerRoleLabel.textContent = (normalized === 'ners') ? 'Menu Ners' : 'Menu Nakes';
                if (drawerGroupNers) drawerGroupNers.classList.remove('hidden');
            } else if (normalized === 'admin') {
                if (appHeaderTitle) appHeaderTitle.textContent = 'InKoLa - Admin';
                if (drawerRoleLabel) drawerRoleLabel.textContent = 'Menu Admin';
                if (drawerGroupAdmin) drawerGroupAdmin.classList.remove('hidden');
            } else {
                if (appHeaderTitle) appHeaderTitle.textContent = 'InKoLa';
                if (drawerRoleLabel) drawerRoleLabel.textContent = 'Menu';
            }
        }

        function toggleHeaderUserMenu() {
            const menu = document.getElementById('headerUserMenu');
            if (!menu) return;
            menu.classList.toggle('hidden');
        }

        function closeHeaderUserMenu() {
            const menu = document.getElementById('headerUserMenu');
            if (!menu) return;
            menu.classList.add('hidden');
        }

        // ==========================================
        // NOTIFIKASI (LONCENG) + PENGINGAT
        // ==========================================
        let notifIntervals = { tasks: null };

        function getNotifStorageKey() {
            const uid = localStorage.getItem('inkola_userId');
            return uid ? `inkola_notifications_${String(uid)}` : null;
        }

        function loadNotifications() {
            try {
                const key = getNotifStorageKey();
                if (!key) return [];
                const raw = localStorage.getItem(key);
                const arr = raw ? JSON.parse(raw) : [];
                return Array.isArray(arr) ? arr : [];
            } catch (e) {
                return [];
            }
        }

        function saveNotifications(list) {
            try {
                const key = getNotifStorageKey();
                if (!key) return;
                localStorage.setItem(key, JSON.stringify(Array.isArray(list) ? list : []));
            } catch (e) {}
        }

        function getUnreadNotifCount() {
            const list = loadNotifications();
            return list.filter(n => !n.read).length;
        }

        function updateNotifBadge() {
            const badge = document.getElementById('headerNotifBadge');
            if (!badge) return;
            const count = getUnreadNotifCount();
            if (count > 0) {
                badge.textContent = String(Math.min(99, count));
                badge.classList.remove('hidden');
            } else {
                badge.textContent = '0';
                badge.classList.add('hidden');
            }
        }

        function openHeaderNotification(notifId) {
            try {
                const id = String(notifId || '');
                if (!id) return;

                const list = loadNotifications();
                const notif = list.find(n => String(n?.id || '') === id);
                if (!notif) return;

                if (!notif.read) {
                    const next = list.map(n => (String(n?.id || '') === id ? { ...n, read: true } : n));
                    saveNotifications(next);
                    updateNotifBadge();
                }

                closeHeaderNotifMenu();
                handleNotificationAction(notif);
            } catch (e) {}
        }

        function handleNotificationAction(notif) {
            try {
                const role = localStorage.getItem('inkola_userRole');
                const action = (notif && typeof notif === 'object') ? notif.action : null;

                if (action && action.type === 'pasien_chat') {
                    const nersId = action.nersId ? String(action.nersId) : '';
                    const select = document.getElementById('selectNers');
                    if (nersId && select) select.value = nersId;
                    if (nersId) currentNersId = nersId;
                    if (nersId && typeof gantiNers === 'function') gantiNers();
                    if (typeof switchTabPasien === 'function') switchTabPasien('view-chat', null);
                    return;
                }

                if (action && action.type === 'pasien_tasks') {
                    if (typeof switchTabPasien === 'function') switchTabPasien('view-beranda', null);
                    return;
                }

                if (action && action.type === 'ners_chat') {
                    const pasienId = action.pasienId ? String(action.pasienId) : '';
                    const select = document.getElementById('selectPasien');
                    if (pasienId && select) select.value = pasienId;
                    if (pasienId) currentPasienId = pasienId;
                    if (pasienId && typeof gantiPasien === 'function') gantiPasien();
                    if (typeof switchTabNers === 'function') switchTabNers('view-ners-chat', document.getElementById('nav-ners-chat'));
                    return;
                }

                if (action && action.type === 'ners_panel') {
                    const pasienId = action.pasienId ? String(action.pasienId) : '';
                    const panel = action.panel ? String(action.panel) : '';

                    const select = document.getElementById('selectPasien');
                    if (pasienId && select) select.value = pasienId;
                    if (pasienId) currentPasienId = pasienId;
                    if (pasienId && typeof gantiPasien === 'function') gantiPasien();

                    // Ensure Ners Chat & Clinical panel are visible
                    if (typeof setNersPanelHidden === 'function') {
                        setNersPanelHidden('clinical', false);
                        setNersPanelHidden('chat', false);
                        if (panel === 'bloodsugar') setNersPanelHidden('bloodsugar', false);
                        if (panel === 'dental') setNersPanelHidden('dental', false);
                    }

                    if (typeof switchTabNers === 'function') switchTabNers('view-ners-chat', document.getElementById('nav-ners-chat'));
                    if (typeof applyNersPanelVisibility === 'function') applyNersPanelVisibility();
                    return;
                }

                // Fallback best-effort for old notifications without action payload
                const t = String(notif?.title || '').toLowerCase();
                if (t.includes('pesan baru')) {
                    if (isPasienRole(role) && typeof switchTabPasien === 'function') switchTabPasien('view-chat', null);
                    if (isNakesRole(role) && typeof switchTabNers === 'function') switchTabNers('view-ners-chat', document.getElementById('nav-ners-chat'));
                    return;
                }
                if (t.includes('tugas')) {
                    if (isPasienRole(role) && typeof switchTabPasien === 'function') switchTabPasien('view-beranda', null);
                    return;
                }
                if (t.includes('data baru')) {
                    if (isNakesRole(role) && typeof switchTabNers === 'function') switchTabNers('view-ners-chat', document.getElementById('nav-ners-chat'));
                    return;
                }
            } catch (e) {}
        }

        function renderNotifMenu() {
            const listEl = document.getElementById('headerNotifList');
            const emptyEl = document.getElementById('headerNotifEmpty');
            if (!listEl || !emptyEl) return;

            const list = loadNotifications().sort((a, b) => (b.ts || 0) - (a.ts || 0));
            listEl.innerHTML = '';

            if (!list.length) {
                emptyEl.classList.remove('hidden');
                return;
            }
            emptyEl.classList.add('hidden');

            list.slice(0, 30).forEach(n => {
                const title = escapeHtml(String(n.title || 'Notifikasi'));
                const msg = escapeHtml(String(n.message || ''));
                const time = n.ts ? new Date(n.ts).toLocaleString('id-ID') : '';
                const unreadCls = n.read ? '' : 'bg-medical-50';
                listEl.insertAdjacentHTML('beforeend', `
                    <button type="button" onclick="openHeaderNotification('${String(n.id || '')}')" class="w-full text-left px-4 py-3 border-b border-gray-100 ${unreadCls} hover:bg-gray-50">
                        <div class="flex items-start justify-between gap-3">
                            <div class="min-w-0">
                                <div class="text-sm font-bold text-gray-800 truncate">${title}</div>
                                <div class="text-xs text-gray-700 mt-1">${msg}</div>
                                ${time ? `<div class=\"text-[10px] text-gray-500 mt-2\">${escapeHtml(time)}</div>` : ''}
                            </div>
                            ${n.read ? '' : '<div class="w-2 h-2 rounded-full bg-medical-600 mt-1 flex-shrink-0"></div>'}
                        </div>
                    </button>
                `);
            });
        }

        function closeHeaderNotifMenu() {
            const menu = document.getElementById('headerNotifMenu');
            if (!menu) return;
            menu.classList.add('hidden');
        }

        function toggleHeaderNotifMenu() {
            const menu = document.getElementById('headerNotifMenu');
            if (!menu) return;
            menu.classList.toggle('hidden');
            if (!menu.classList.contains('hidden')) {
                renderNotifMenu();
                updateNotifBadge();
                refreshNotifPermissionBox();
            }
        }

        function refreshNotifPermissionBox() {
            const box = document.getElementById('notifPermissionBox');
            if (!box) return;
            if (!('Notification' in window)) {
                box.classList.add('hidden');
                return;
            }
            if (Notification.permission === 'default') {
                box.classList.remove('hidden');
            } else {
                box.classList.add('hidden');
            }
        }

        async function requestDeviceNotificationPermission() {
            try {
                if (!('Notification' in window)) {
                    showToast('Info', 'Browser tidak mendukung notifikasi perangkat.', 'warning');
                    return false;
                }
                if (Notification.permission === 'granted') {
                    showToast('Info', 'Notifikasi perangkat sudah diizinkan.', 'success');
                    refreshNotifPermissionBox();
                    return true;
                }
                if (Notification.permission === 'denied') {
                    showToast('Info', 'Notifikasi perangkat ditolak. Aktifkan dari pengaturan browser.', 'warning');
                    refreshNotifPermissionBox();
                    return false;
                }
                const p = await Notification.requestPermission();
                const ok = p === 'granted';
                showToast(ok ? 'Berhasil' : 'Info', ok ? 'Notifikasi perangkat diizinkan.' : 'Notifikasi perangkat tidak diizinkan.', ok ? 'success' : 'warning');
                refreshNotifPermissionBox();
                return ok;
            } catch (e) {
                return false;
            }
        }

        function maybeDeviceNotify(title, body, tag = '') {
            try {
                if (!('Notification' in window)) return;
                if (Notification.permission !== 'granted') return;
                new Notification(String(title || 'InKoLa'), { body: String(body || ''), tag: tag ? String(tag) : undefined });
            } catch (e) {}
        }

        function pushNotification(title, message, opts = {}) {
            const uid = localStorage.getItem('inkola_userId');
            if (!uid) return;

            const metaKey = opts.metaKey ? String(opts.metaKey) : '';
            const list = loadNotifications();
            if (metaKey && list.some(n => n.metaKey === metaKey)) {
                updateNotifBadge();
                return;
            }

            const item = {
                id: `n_${Date.now()}_${Math.random().toString(16).slice(2)}`,
                ts: Date.now(),
                title: String(title || 'Notifikasi'),
                message: String(message || ''),
                read: false,
                metaKey,
                action: (opts && typeof opts === 'object' && opts.action && typeof opts.action === 'object') ? opts.action : null
            };
            list.unshift(item);
            saveNotifications(list.slice(0, 100));
            updateNotifBadge();

            // Device notification (optional)
            if (opts.device) {
                maybeDeviceNotify(item.title, item.message, metaKey || item.id);
            }
        }

        function truncateText(s, n = 90) {
            const t = String(s || '').replace(/\s+/g, ' ').trim();
            if (t.length <= n) return t;
            return t.slice(0, Math.max(0, n - 1)) + '…';
        }

        function looksLikeTruncatedAI(text) {
            const t = String(text || '').trim();
            if (t.length < 80) return false;
            // Consider it truncated if it doesn't end with a typical sentence terminator.
            // This is heuristic to catch cut-offs like "... dari 10".
            const last = t.slice(-1);
            if (/[.!?…)]/.test(last)) return false;
            if (/[,:;\-]$/.test(t)) return true;
            // Ends with alnum but no terminator
            if (/[0-9A-Za-zÀ-ÿ\u00C0-\u024F\u1E00-\u1EFF]$/.test(last)) return true;
            return false;
        }

        function getLastIncomingHumanChatSig(chats, myId) {
            if (!Array.isArray(chats) || !myId) return { sig: '', msg: '' };
            const last = [...chats].reverse().find(c => {
                const fromOther = String(c?.pengirim_id) !== String(myId);
                const pesan = String(c?.pesan || '');
                const isSystem = pesan.startsWith('[🤖 Asisten AI]') || pesan.startsWith('[🤖 Sistem]') || pesan.startsWith('[🤖');
                return fromOther && !isSystem && !!pesan;
            });
            if (!last) return { sig: '', msg: '' };
            const pesan = String(last.pesan || '');
            const sig = `${last.pengirim_id}|${pesan}|${last.waktu_format || ''}`;
            return { sig, msg: pesan };
        }

        function notifyNewIncomingChat(peerLabel, myId, peerId, chats) {
            try {
                const { sig, msg } = getLastIncomingHumanChatSig(chats, myId);
                if (!sig) return;
                const key = `inkola_last_incoming_chat_sig_${String(myId)}_${String(peerId)}`;
                const prev = localStorage.getItem(key) || '';
                if (prev && prev !== sig) {
                    const metaKey = `chat_${String(myId)}_${String(peerId)}_${sig}`;
                    const role = localStorage.getItem('inkola_userRole');
                    const action = isPasienRole(role)
                        ? { type: 'pasien_chat', nersId: String(peerId) }
                        : (isNakesRole(role) ? { type: 'ners_chat', pasienId: String(peerId) } : null);
                    pushNotification('Pesan Baru', `${peerLabel}: ${truncateText(msg)}`, { metaKey, device: true, action });
                }
                localStorage.setItem(key, sig);
            } catch (e) {}
        }

        function markAllNotificationsRead() {
            const list = loadNotifications();
            const next = list.map(n => ({ ...n, read: true }));
            saveNotifications(next);
            updateNotifBadge();
            renderNotifMenu();
        }

        function stopNotificationLoops() {
            try {
                if (notifIntervals.tasks) clearInterval(notifIntervals.tasks);
            } catch (e) {}
            notifIntervals.tasks = null;
        }

        function startNotificationLoopsForCurrentUser() {
            stopNotificationLoops();
            updateNotifBadge();
            // Jalankan pengingat tugas untuk pasien
            const role = localStorage.getItem('inkola_userRole');
            if (isPasienRole(role)) {
                // cek langsung saat login/resume
                checkPatientTaskReminders();
                notifIntervals.tasks = setInterval(() => {
                    checkPatientTaskReminders();
                }, 60 * 1000);
            }
        }

        function pad2(x) { return String(x).padStart(2, '0'); }
        function todayKey() {
            const d = new Date();
            return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
        }

        function parseTimeHHMM(s) {
            const m = String(s || '').trim().match(/^([01]?\d|2[0-3]):([0-5]\d)$/);
            if (!m) return null;
            return { hh: parseInt(m[1], 10), mm: parseInt(m[2], 10) };
        }

        function dueDateToday(timeStr) {
            const t = parseTimeHHMM(timeStr);
            if (!t) return null;
            const d = new Date();
            d.setSeconds(0, 0);
            d.setHours(t.hh, t.mm, 0, 0);
            return d;
        }

        async function fetchTugasForUser(userId) {
            const uid = parseInt(userId, 10);
            if (!uid) return [];
            try {
                const res = await fetch(`https://inkola.polkesban.online/api.php?action=get_tugas&user_id=${encodeURIComponent(uid)}`);
                const result = await res.json();
                if (result?.status !== 'success' || !Array.isArray(result.data)) return [];
                return result.data;
            } catch (e) {
                return [];
            }
        }

        async function checkPatientTaskReminders() {
            try {
                const role = localStorage.getItem('inkola_userRole');
                if (!isPasienRole(role)) return;
                if (!currentUserId) return;

                const tasks = await fetchTugasForUser(currentUserId);
                const now = new Date();

                tasks.forEach(t => {
                    const status = (String(t.status) === '1' || t.status === 1);
                    if (status) return;
                    const due = dueDateToday(t.waktu_tugas);
                    if (!due) return;

                    const diffMs = due.getTime() - now.getTime();
                    const diffMin = Math.round(diffMs / 60000);

                    const day = todayKey();
                    const taskId = String(t.id || '0');
                    const baseKey = `task_${currentUserId}_${taskId}_${day}`;

                    // H-5 menit (0..5 menit sebelum)
                    if (diffMin >= 0 && diffMin <= 5) {
                        const metaKey = `${baseKey}_dueSoon`;
                        pushNotification('Pengingat Tugas', `${t.nama_tugas || 'Tugas'} akan jatuh tempo ${diffMin} menit lagi.`, { metaKey, device: true, action: { type: 'pasien_tasks' } });
                    }

                    // Terlambat (>= 1 menit lewat jadwal)
                    if (diffMin <= -1) {
                        const metaKey = `${baseKey}_overdue`;
                        pushNotification('Tugas Terlambat', `${t.nama_tugas || 'Tugas'} belum dikerjakan sesuai jadwal (${t.waktu_tugas || '-' }).`, { metaKey, device: true, action: { type: 'pasien_tasks' } });
                    }
                });
            } catch (e) {}
        }

        function updateHeaderUserLabel(name, role) {
            const el = document.getElementById('headerUserLabel');
            const r = normalizeRole(role);
            const roleLabel = r ? r.replace(/_/g, ' ') : '';
            const n = String(name || '').trim();

            const text = n ? `${n} • ${roleLabel}` : (roleLabel || 'Login');
            if (el) el.textContent = text;

            const btn = document.getElementById('headerUserMenuBtn');
            if (btn) btn.title = text;

            const identity = document.getElementById('headerUserMenuIdentity');
            if (identity) identity.textContent = text;
        }

        function setHeaderUserAvatar(url) {
            const img = document.getElementById('headerUserAvatar');
            const icon = document.getElementById('headerUserAvatarIcon');
            const u = String(url || '').trim();
            if (!img || !icon) return;

            if (u) {
                img.src = u;
                img.classList.remove('hidden');
                icon.classList.add('hidden');
            } else {
                img.removeAttribute('src');
                img.classList.add('hidden');
                icon.classList.remove('hidden');
            }
        }

        async function refreshCurrentUserProfileForHeader() {
            try {
                if (!currentUserId) return;
                const res = await fetch(`https://inkola.polkesban.online/api.php?action=get_user&id=${currentUserId}`);
                const result = await res.json();
                if (result?.status !== 'success' || !result?.data) return;

                const name = result.data.nama_lengkap || localStorage.getItem('inkola_userName') || '';
                const role = result.data.peran || localStorage.getItem('inkola_userRole') || '';
                const fotoUrl = result.data.foto_url || '';

                if (name) localStorage.setItem('inkola_userName', name);
                if (role) localStorage.setItem('inkola_userRole', role);
                localStorage.setItem('inkola_userFotoUrl', fotoUrl);

                updateHeaderUserLabel(name, role);
                setHeaderUserAvatar(fotoUrl);
            } catch (e) {}
        }

        async function onProfilFotoSelected(prefix, inputEl) {
            const btn = document.getElementById(`btnSimpanProfil_${prefix}`);
            const originalBtn = btn ? btn.innerHTML : '';
            try {
                const file = inputEl && inputEl.files ? inputEl.files[0] : null;
                if (!file) return;
                if (!String(file.type || '').startsWith('image/')) {
                    showToast('Peringatan', 'File harus berupa gambar.', 'warning');
                    inputEl.value = '';
                    return;
                }
                if (file.size > (5 * 1024 * 1024)) {
                    showToast('Peringatan', 'Ukuran foto maksimal 5MB.', 'warning');
                    inputEl.value = '';
                    return;
                }

                if (btn) { btn.innerHTML = '<i class="fa-solid fa-spinner fa-spin"></i> Mengunggah...'; btn.disabled = true; }

                const dataUrl = await new Promise((resolve, reject) => {
                    const reader = new FileReader();
                    reader.onerror = () => reject(new Error('Gagal membaca file.'));
                    reader.onload = () => resolve(String(reader.result || ''));
                    reader.readAsDataURL(file);
                });

                const response = await fetch('https://inkola.polkesban.online/api.php?action=upload_foto', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ image: dataUrl })
                });
                const result = await response.json();
                if (!response.ok || result?.status !== 'success' || !result?.url) {
                    throw new Error(result?.message || 'Gagal upload foto.');
                }

                const urlEl = document.getElementById(`profilFotoUrl_${prefix}`);
                if (urlEl) urlEl.value = result.url;

                const preview = document.getElementById(`profilFotoPreview_${prefix}`);
                if (preview) {
                    preview.src = result.url;
                    preview.classList.remove('hidden');
                }

                if (String(currentUserId || '') === String(localStorage.getItem('inkola_userId') || '')) {
                    localStorage.setItem('inkola_userFotoUrl', result.url);
                    setHeaderUserAvatar(result.url);
                }

                showToast('Upload Foto', 'Foto berhasil terunggah. Untuk menyimpan ke profil, klik tombol Simpan Perubahan.', 'success');
                if (btn) { btn.innerHTML = originalBtn; btn.disabled = false; }
            } catch (e) {
                showToast('Gagal', e?.message || 'Gagal upload foto.', 'danger');
                try { if (inputEl) inputEl.value = ''; } catch (err) {}
                if (btn) { btn.disabled = false; if (originalBtn) btn.innerHTML = originalBtn; }
            }
        }

        function goToMyProfile() {
            const role = localStorage.getItem('inkola_userRole');
            if (isPasienRole(role)) {
                if (typeof switchTabPasien === 'function') switchTabPasien('view-profil', null);
                if (typeof loadProfilSaya === 'function') loadProfilSaya();
                return;
            }
            if (isAdminRole(role)) {
                if (typeof switchTabAdmin === 'function') switchTabAdmin('view-admin-profil', null);
                if (typeof loadProfilSaya === 'function') loadProfilSaya();
                return;
            }
            if (isNakesRole(role)) {
                if (typeof switchTabNers === 'function') switchTabNers('view-ners-profil', null);
                if (typeof loadProfilSaya === 'function') loadProfilSaya();
                return;
            }
        }

        function goToHelp() {
            const role = localStorage.getItem('inkola_userRole');
            if (isPasienRole(role)) {
                if (typeof switchTabPasien === 'function') switchTabPasien('view-help', null);
                return;
            }
            if (isAdminRole(role)) {
                if (typeof switchTabAdmin === 'function') switchTabAdmin('view-admin-help', null);
                return;
            }
            if (isNakesRole(role)) {
                if (typeof switchTabNers === 'function') switchTabNers('view-ners-help', null);
                return;
            }
            // fallback: jika role belum terset, arahkan ke help pasien (paling umum)
            if (typeof switchTabPasien === 'function') switchTabPasien('view-help', null);
        }

        window.onload = async function() {
            initIdleTracking();
            const storedUserId = localStorage.getItem('inkola_userId'); const storedUserRole = localStorage.getItem('inkola_userRole'); const storedUserName = localStorage.getItem('inkola_userName');
            const storedUserFotoUrl = localStorage.getItem('inkola_userFotoUrl');

            // Close header user menu when clicking outside
            try {
                document.addEventListener('click', (e) => {
                    // Close notification menu
                    const nBtn = document.getElementById('headerNotifBtn');
                    const nMenu = document.getElementById('headerNotifMenu');
                    if (nMenu && !nMenu.classList.contains('hidden')) {
                        if (!(nBtn && nBtn.contains(e.target)) && !nMenu.contains(e.target)) {
                            closeHeaderNotifMenu();
                        }
                    }

                    const btn = document.getElementById('headerUserMenuBtn');
                    const menu = document.getElementById('headerUserMenu');
                    if (!menu || menu.classList.contains('hidden')) return;
                    if (btn && btn.contains(e.target)) return;
                    if (menu.contains(e.target)) return;
                    closeHeaderUserMenu();
                });
            } catch (e) {}

            // Shortcut input chat: Enter kirim, Shift+Enter baris baru
            try {
                const inpPasien = document.getElementById('chatInputPasien');
                if (inpPasien && !inpPasien.dataset.boundEnterSend) {
                    inpPasien.dataset.boundEnterSend = '1';
                    inpPasien.addEventListener('keydown', (e) => {
                        if (e.key === 'Enter' && !e.shiftKey) {
                            e.preventDefault();
                            kirimPesanPasien();
                        }
                    });
                }

                const inpNers = document.getElementById('chatInputNers');
                if (inpNers && !inpNers.dataset.boundEnterSend) {
                    inpNers.dataset.boundEnterSend = '1';
                    inpNers.addEventListener('keydown', (e) => {
                        if (e.key === 'Enter' && !e.shiftKey) {
                            e.preventDefault();
                            kirimPesanNers();
                        }
                    });
                }
            } catch (e) {}

            if (storedUserId && storedUserRole && storedUserRole !== 'undefined' && storedUserRole !== 'null') {
                // Auto-logout jika idle terlalu lama
                if (isIdleExpired()) {
                    localStorage.clear();
                    const viewLogin = document.getElementById('view-login');
                    if (viewLogin) viewLogin.classList.remove('hidden');
                    refreshLoginCaptcha();
                    showToast('Sesi berakhir', 'Anda idle lebih dari 1 jam. Silakan login kembali.', 'warning');
                    return;
                }

                // Validasi userId ke server, jika tidak valid, clear localStorage dan tampilkan login
                try {
                    const cekUser = await fetch(`https://inkola.polkesban.online/api.php?action=get_user&id=${encodeURIComponent(storedUserId)}`);
                    if (cekUser.status === 401 || cekUser.status === 403) {
                        localStorage.clear();
                        const viewLogin = document.getElementById('view-login');
                        if (viewLogin) viewLogin.classList.remove('hidden');
                        refreshLoginCaptcha();
                        return;
                    }
                    const cekResult = await cekUser.json();
                    if (!cekResult || cekResult.status !== 'success') {
                        const msg = String(cekResult?.message || '').toLowerCase();
                        const isNotFound = msg.includes('tidak ditemukan') || msg.includes('not found');
                        if (isNotFound) {
                            localStorage.clear();
                            const viewLogin = document.getElementById('view-login');
                            if (viewLogin) viewLogin.classList.remove('hidden');
                            refreshLoginCaptcha();
                            return;
                        }
                        // Jika server mengembalikan error sementara, perlakukan seperti masalah jaringan (resume sementara)
                        throw new Error(cekResult?.message || 'Gagal validasi user.');
                    }
                    setAuthLastOk();
                } catch (e) {
                    // Jika jaringan bermasalah, jangan paksa logout jika masih dalam rentang sesi
                    const lastOk = getAuthLastOkMs();
                    if (!lastOk || (nowMs() - lastOk) > INKOLA_IDLE_TIMEOUT_MS) {
                        localStorage.clear();
                        const viewLogin = document.getElementById('view-login');
                        if (viewLogin) viewLogin.classList.remove('hidden');
                        refreshLoginCaptcha();
                        return;
                    }
                    showToast('Info', 'Koneksi sedang tidak stabil. Anda tetap masuk sementara.', 'warning');
                }
                currentUserId = storedUserId; const viewLogin = document.getElementById('view-login'); if (viewLogin) viewLogin.classList.add('hidden');
                setAppRoleUI(storedUserRole);
                updateHeaderUserLabel(storedUserName, storedUserRole);
                setHeaderUserAvatar(storedUserFotoUrl);
                refreshCurrentUserProfileForHeader();
                markUserActive();
                startNotificationLoopsForCurrentUser();
                if (isPasienRole(storedUserRole)) {
                    const elNamaPasien = document.getElementById('display-nama-pasien');
                    if (elNamaPasien) elNamaPasien.innerText = storedUserName;
                    const elDashPasien = document.getElementById('dashboard-pasien');
                    if (elDashPasien) elDashPasien.classList.remove('hidden');
                    if (typeof loadEdukasiData === 'function') loadEdukasiData();
                    if (typeof loadNersList === 'function') loadNersList();
                    if (typeof loadTugasPasien === 'function') loadTugasPasien();
                    if (typeof switchTabPasien === 'function') switchTabPasien('view-beranda', null);
                } else if (isNakesRole(storedUserRole)) {
                    const elNamaNers = document.getElementById('display-nama-ners'); if (elNamaNers) elNamaNers.innerText = storedUserName;
                    const elDashNers = document.getElementById('dashboard-ners'); if (elDashNers) { elDashNers.classList.remove('hidden'); elDashNers.classList.add('flex'); }
                    await loadPasienList(); updateOnlineStatus(1); initTinyMCE(); initApiKeyUI(); loadEdukasiDataNers();
                    if (typeof switchTabNers === 'function') switchTabNers('view-ners-pantau', null);
                } else if (isAdminRole(storedUserRole)) {
                    const elNamaAdmin = document.getElementById('display-nama-admin'); if (elNamaAdmin) elNamaAdmin.innerText = storedUserName;
                    const elDashAdmin = document.getElementById('dashboard-admin'); if (elDashAdmin) { elDashAdmin.classList.remove('hidden'); elDashAdmin.classList.add('flex'); }
                    loadAllUsersForAdmin(); 
                    if (typeof switchTabAdmin === 'function') switchTabAdmin('view-admin-users', null);
                } else { localStorage.clear(); location.reload(); }
            } else {
                const viewLogin = document.getElementById('view-login'); if (viewLogin) viewLogin.classList.remove('hidden');
                stopNotificationLoops();
                updateNotifBadge();
                refreshLoginCaptcha();
            }
        };

        // ==========================================
        // FITUR BARU: KELOLA TUGAS HARIAN
        // ==========================================

        async function loadTugasPasien() {
            const container = document.getElementById('list-tugas-pasien');
            if(!currentUserId || !container) return;

            try {
                const response = await fetch(`https://inkola.polkesban.online/api.php?action=get_tugas&user_id=${currentUserId}`);
                const result = await response.json();
                
                container.innerHTML = '';
                if(result.status === 'success' && result.data.length > 0) {
                    result.data.forEach(tugas => {
                        const isChecked = tugas.status == 1 ? 'checked' : '';
                        // Escape single quote in string for JS attribute
                        const esc = s => String(s || '').replace(/'/g, "\\'");
                        const nm = `'${esc(tugas.nama_tugas)}'`;
                        const tm = `'${esc(tugas.waktu_tugas)}'`;
                        const jn = `'${esc(tugas.jenis)}'`;
                        const dc = `'${esc((tugas.deskripsi || '').slice(0, 240))}'`;
                        const html = `
                            <label class="flex items-center p-4 bg-gray-50 rounded-xl border border-gray-100 cursor-pointer hover:bg-gray-100 transition">
                                <input type="checkbox" onchange="updateStatusTugas(${tugas.id}, this.checked, ${nm}, ${tm}, ${jn}, ${dc})" class="task-checkbox w-6 h-6 text-medical-600 rounded" ${isChecked}>
                                <div class="ml-4 flex-1">
                                    <p class="font-bold text-gray-700 task-title transition-colors duration-200">${tugas.nama_tugas}</p>
                                    <p class="text-sm text-gray-400 task-time">${tugas.waktu_tugas || ''}</p>
                                </div>
                            </label>
                        `;
                        container.insertAdjacentHTML('beforeend', html);
                    });
                } else {
                    container.innerHTML = '<div class="text-center p-4 bg-gray-50 rounded-xl text-sm text-gray-400 border border-dashed border-gray-200">Belum ada tugas hari ini. Anda bebas beristirahat!</div>';
                }
            } catch (error) {
                container.innerHTML = '<div class="text-center text-red-400 text-sm">Gagal memuat tugas.</div>';
            }
        }

        function classifyTaskCategory(taskName, taskTime, taskJenis, taskDesc) {
            const name = String(taskName || '');
            const time = String(taskTime || '');
            const jenis = String(taskJenis || '');
            const desc = String(taskDesc || '');
            const t = `${jenis} ${name} ${time} ${desc}`.toLowerCase();

            // Prefer explicit jenis
            if (jenis) {
                const j = jenis.toLowerCase();
                if (j.includes('gula') || j.includes('gd') || j.includes('gula_darah') || j.includes('blood')) return 'bloodsugar';
                if (j.includes('gigi') || j.includes('mulut') || j.includes('dental') || j.includes('skrining')) return 'dental';
            }

            // Heuristics from text
            const hasGd = t.includes('gula darah') || t.includes('glukosa') || /(^|\W)gd(\W|$)/.test(t) || t.includes('hipoglik') || t.includes('hiperglik');
            const hasDental = t.includes('skrining gigi') || t.includes('kesehatan gigi') || t.includes('gigi') || t.includes('mulut') || t.includes('dental') || t.includes('sikat gigi') || t.includes('benang gigi') || t.includes('kumur');

            if (hasGd && !hasDental) return 'bloodsugar';
            if (hasDental && !hasGd) return 'dental';

            return '';
        }

        async function getVerifierNakesIdForCategory(userId, category) {
            const uid = parseInt(userId, 10);
            if (!uid) return 0;
            const cat = String(category || '').toLowerCase();
            if (cat === 'bloodsugar') {
                try {
                    const gd = await fetchBloodSugarAiRecord(uid);
                    const n = gd?.ai_reviewed_by ? parseInt(gd.ai_reviewed_by, 10) : 0;
                    return (Number.isFinite(n) && n > 0) ? n : 0;
                } catch (e) {
                    return 0;
                }
            }
            if (cat === 'dental') {
                try {
                    const last = await fetchLatestDentalRecordForPrompt(uid);
                    const n = last?.ai_reviewed_by ? parseInt(last.ai_reviewed_by, 10) : 0;
                    return (Number.isFinite(n) && n > 0) ? n : 0;
                } catch (e) {
                    return 0;
                }
            }
            return 0;
        }

        async function notifyTaskCompletionToRelevantVerifier(taskName, taskTime, taskJenis, taskDesc) {
            try {
                const role = localStorage.getItem('inkola_userRole');
                if (!isPasienRole(role)) return;
                if (!currentUserId) return;

                const category = classifyTaskCategory(taskName, taskTime, taskJenis, taskDesc);
                if (!category) return;

                const verifierId = await getVerifierNakesIdForCategory(currentUserId, category);
                if (!verifierId) return;

                const pasienName = localStorage.getItem('inkola_userName') || 'Pasien';
                const nm = String(taskName || '').trim() || 'Tugas';
                const tm = String(taskTime || '').trim();
                const timePart = tm ? ` (jam ${tm})` : '';
                const ctx = (category === 'bloodsugar') ? 'Gula Darah' : (category === 'dental' ? 'Kesehatan Gigi' : 'Tugas');
                const pesan = `[📌 Tugas Selesai • ${ctx}] ${pasienName} menyelesaikan: "${nm}"${timePart}.`;

                try {
                    await fetch('https://inkola.polkesban.online/_api/chat/send', {
                        method: 'POST',
                        headers: { 'Content-Type': 'application/json' },
                        body: JSON.stringify({ pengirim_id: currentUserId, penerima_id: verifierId, pesan })
                    });
                } catch (e) {}
            } catch (e) {}
        }

        async function updateStatusTugas(id, isChecked, taskName = '', taskTime = '', taskJenis = '', taskDesc = '') {
            const statusInt = isChecked ? 1 : 0;
            try {
                // JURUS JALUR ATAS: Tempelkan id dan status langsung ke dalam URL!
                const urlAPI = `https://inkola.polkesban.online/api.php?action=update_tugas_status&id=${id}&status=${statusInt}`;
                
                await fetch(urlAPI, {
                    method: 'POST' 
                    // Kita kosongkan body-nya, karena data sudah ada di URL
                });
        
                if(isChecked) showToast('Hebat!', 'Satu tugas berhasil diselesaikan.', 'success');
                if (isChecked) {
                    // Kirim notifikasi ke Nakes
                    notifyTaskCompletionToRelevantVerifier(taskName, taskTime, taskJenis, taskDesc);
                }
            } catch (error) {
                showToast('Error', 'Gagal update status server.', 'danger');
            }
        }

        function bukaModalTugas() {
            if(!currentPasienId) { showToast('Peringatan', 'Silakan pilih pasien di menu dropdown terlebih dahulu.', 'warning'); return; }
            const select = document.getElementById('selectPasien');
            const targetName = select.options[select.selectedIndex].text;
            document.getElementById('labelTugasPasienName').innerText = `Pasien: ${targetName}`;
            document.getElementById('modalKelolaTugas').classList.remove('hidden');
            document.getElementById('modalKelolaTugas').classList.add('flex');
            loadTugasNers();
        }

        function tutupModalTugas() {
            document.getElementById('modalKelolaTugas').classList.add('hidden');
            document.getElementById('modalKelolaTugas').classList.remove('flex');
            document.getElementById('formTambahTugas').reset();
        }

        async function loadTugasNers() {
            const container = document.getElementById('listTugasNers');
            container.innerHTML = '<p class="text-xs text-gray-400 text-center"><i class="fa-solid fa-spinner fa-spin"></i> Memuat...</p>';
            
            try {
                const response = await fetch(`https://inkola.polkesban.online/api.php?action=get_tugas&user_id=${currentPasienId}`);
                const result = await response.json();
                
                container.innerHTML = '';
                if(result.status === 'success' && result.data.length > 0) {
                    result.data.forEach(tugas => {
                        const statusBadge = tugas.status == 1 
                            ? '<span class="text-[10px] bg-green-100 text-green-700 px-2 py-0.5 rounded font-bold">Selesai</span>' 
                            : '<span class="text-[10px] bg-yellow-100 text-yellow-700 px-2 py-0.5 rounded font-bold">Belum</span>';
                            
                        const html = `
                            <div class="flex justify-between items-center bg-white p-3 rounded-xl border border-gray-200 shadow-sm">
                                <div>
                                    <p class="font-bold text-sm text-gray-800">${tugas.nama_tugas} ${statusBadge}</p>
                                    <p class="text-xs text-medical-600 font-medium"><i class="fa-regular fa-clock mr-1"></i> ${tugas.waktu_tugas}</p>
                                </div>
                                <button onclick="hapusTugasNers(${tugas.id})" class="text-red-400 hover:text-red-600 transition w-8 h-8 rounded-full bg-red-50 hover:bg-red-100 flex items-center justify-center">
                                    <i class="fa-solid fa-trash text-sm"></i>
                                </button>
                            </div>
                        `;
                        container.insertAdjacentHTML('beforeend', html);
                    });
                } else { container.innerHTML = '<div class="text-center p-4 bg-gray-50 rounded-xl text-xs text-gray-400 border border-dashed border-gray-200">Tidak ada tugas saat ini.</div>'; }
            } catch (error) { container.innerHTML = '<p class="text-xs text-red-500">Gagal memuat tugas dari server.</p>'; }
        }

        async function simpanTugasNers(event) {
            if(event) event.preventDefault();
            const btn = document.getElementById('btnSimpanTugas');
            const nama = document.getElementById('inputNamaTugas').value;
            const waktu = document.getElementById('inputWaktuTugas').value;

            if(!nama || !waktu) return;
            btn.innerHTML = '<i class="fa-solid fa-spinner fa-spin"></i>'; btn.disabled = true;

            try {
                const response = await fetch('https://inkola.polkesban.online/api.php?action=save_tugas', {
                    method: 'POST', headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ pasien_id: currentPasienId, ners_id: currentUserId, nama_tugas: nama, waktu_tugas: waktu })
                });
                const res = await response.json();
                if(res.status === 'success') {
                    document.getElementById('formTambahTugas').reset(); loadTugasNers();
                    fetch('https://inkola.polkesban.online/_api/chat/send', {
                        method: 'POST', headers: { 'Content-Type': 'application/json' },
                        body: JSON.stringify({ pengirim_id: currentUserId, penerima_id: currentPasienId, pesan: `[🤖 Sistem] Ners telah menambahkan tugas harian baru untuk Anda ("${nama}" jam ${waktu}). Silakan cek Beranda.` })
                    });
                }
            } catch (error) { showToast('Error', 'Gagal tersambung.', 'danger'); }
            finally { btn.innerHTML = 'Tambahkan'; btn.disabled = false; }
        }

        async function hapusTugasNers(id) {
            try {
                await fetch('https://inkola.polkesban.online/api.php?action=delete_tugas', {
                    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id: id })
                });
                loadTugasNers();
            } catch (error) { showToast('Error', 'Gagal menghapus', 'danger'); }
        }

        async function rekomendasiTugasAI() {
            const btn = document.getElementById('btnAITugas');
            btn.innerHTML = '<i class="fa-solid fa-spinner fa-spin"></i> AI Sedang Menganalisis...'; btn.disabled = true;

            try {
                const resGD = await fetch(`https://inkola.polkesban.online/api.php?action=get_gula_darah&user_id=${currentPasienId}`);
                const dataGD = await resGD.json(); let historyGD = "Belum ada catatan gula darah.";
                if(dataGD.status === 'success' && dataGD.data.length > 0) historyGD = dataGD.data.join(" mg/dL, ") + " mg/dL";

                const resChat = await fetch(`https://inkola.polkesban.online/_api/chat/get?pasien_id=${currentPasienId}&ners_id=${currentUserId}`);
                const dataChat = await resChat.json(); let historyChat = "Tidak ada keluhan spesifik.";
                if(dataChat.status === 'success' && dataChat.data.length > 0) {
                    let keluhan = dataChat.data.filter(c => c.pengirim_id == currentPasienId).slice(-3).map(c => c.pesan).join(" | ");
                    if(keluhan) historyChat = keluhan;
                }

                                const gdCtx = await getBloodSugarContextForPrompt(currentPasienId);
                                const dentalCtx = await getDentalContextForPrompt(currentPasienId);
                                const ctx = [gdCtx, dentalCtx].filter(Boolean).join("\n\n");

                                const promptTeks = `${ctx ? (ctx + "\n\n") : ''}` +
                                `Riwayat gula darah 7 hari terakhir: ${historyGD}. Keluhan chat terbaru: ${historyChat}. Buatkan rekomendasi 3 tugas asuhan/kesehatan harian (seperti obat, makanan, aktivitas) untuk pasien ini.
                ATURAN MUTLAK: Format jawaban WAJIB berupa JSON array seperti contoh berikut tanpa tambahan teks apapun (terutama jangan tambahkan tanda baca markdown seperti \`\`\`json):
                [
                  {"nama_tugas": "Minum Obat Metformin", "waktu_tugas": "08:00"},
                  {"nama_tugas": "Jalan Kaki Ringan", "waktu_tugas": "16:00"}
                ]`;

                const { lite } = getAIModels();
                const resultAI = await geminiGenerateContent(lite, {
                    systemInstruction: { parts: [{ text: "Anda Asisten AI Ners. Jawab MURNI JSON tanpa markdown." }] },
                    contents: [{ parts: [{ text: promptTeks }] }]
                });
                let aiResponse = resultAI.candidates?.[0]?.content?.parts?.[0]?.text;
                
                if(aiResponse) {
                    aiResponse = aiResponse.replace(/```json/gi, '').replace(/```/g, '').trim();
                    const tasks = JSON.parse(aiResponse);
                    
                    for (const task of tasks) {
                        await fetch('https://inkola.polkesban.online/api.php?action=save_tugas', {
                            method: 'POST', headers: { 'Content-Type': 'application/json' },
                            body: JSON.stringify({
                                pasien_id: currentPasienId,
                                ners_id: currentUserId,
                                nama_tugas: task.nama_tugas,
                                waktu_tugas: task.waktu_tugas,
                                jenis: task.jenis || 'lainnya'
                            })
                        });
                    }
                    
                    showToast('Berhasil', 'AI berhasil meracik tugas dan menambahkannya ke daftar.', 'success'); loadTugasNers(); 
                    
                    fetch('https://inkola.polkesban.online/_api/chat/send', {
                        method: 'POST', headers: { 'Content-Type': 'application/json' },
                        body: JSON.stringify({ pengirim_id: currentUserId, penerima_id: currentPasienId, pesan: `[🤖 Sistem] Ners dibantu Asisten AI telah merekomendasikan daftar Tugas Harian kesehatan khusus untuk Anda hari ini. Segera cek menu Beranda.` })
                    });
                }
            } catch (error) { console.error(error); showToast('Error', 'Gagal memproses data AI. Pastikan API Key aktif.', 'danger'); } 
            finally { btn.innerHTML = '<i class="fa-solid fa-wand-magic-sparkles"></i> Minta AI Racik Tugas Harian'; btn.disabled = false; }
        }

        // ==========================================
        // FUNGSI TinyMCE EDITOR & EDUKASI AI
        // ==========================================
        function getEdukasiEditorBlock() {
            return document.getElementById('edukasiEditorBlock');
        }

        function moveEdukasiEditorToHome() {
            const home = document.getElementById('edukasiEditorHome');
            const block = getEdukasiEditorBlock();
            if (!home || !block) return;
            if (home.nextElementSibling !== block) home.insertAdjacentElement('afterend', block);
        }

        function setEdukasiEditorVisible(visible) {
            const block = getEdukasiEditorBlock();
            if (!block) return;
            block.classList.toggle('hidden', !visible);
            if (visible) {
                setTimeout(() => {
                    try { window.dispatchEvent(new Event('resize')); } catch (e) {}
                }, 0);
            }
        }

        function hideEdukasiEditor() {
            setEdukasiEditorVisible(false);
            moveEdukasiEditorToHome();
        }

        function bukaBuatMateriEdukasi() {
            moveEdukasiEditorToHome();
            setEdukasiEditorVisible(true);
            batalEditEdukasi();
            const block = getEdukasiEditorBlock();
            if (block) block.scrollIntoView({ behavior: 'smooth', block: 'start' });
        }

        function initTinyMCE() {
            if (document.getElementById('editor')) {
                tinymce.init({
                    selector: 'textarea#editor',
                    plugins: [
                      // Core editing features
                      'anchor', 'autolink', 'charmap', 'codesample', 'emoticons', 'link', 'lists', 'media', 'searchreplace', 'table', 'visualblocks', 'wordcount',
                      // Your account includes a free trial of TinyMCE premium features
                      // Try the most popular premium features until Mar 14, 2026:
                      'checklist', 'mediaembed', 'casechange', 'formatpainter', 'pageembed', 'a11ychecker', 'permanentpen', 'powerpaste', 'advtable', 'advcode', 'advtemplate', 'ai', 'uploadcare', 'mentions', 'tinycomments', 'tableofcontents', 'footnotes', 'mergetags', 'autocorrect', 'typography', 'inlinecss', 'markdown','importword', 'exportword', 'exportpdf'
                    ],
                    toolbar: 'undo redo | blocks fontfamily fontsize | bold italic underline strikethrough | link media table mergetags | addcomment showcomments | a11ycheck typography uploadcare | align lineheight | checklist numlist bullist indent outdent | emoticons charmap | removeformat',
                    tinycomments_mode: 'embedded',
                    tinycomments_author: 'Author name',
                    mergetags_list: [
                      { value: 'First.Name', title: 'First Name' },
                      { value: 'Email', title: 'Email' },
                    ],
                    ai_request: (request, respondWith) => respondWith.string(() => Promise.reject('See docs to implement AI Assistant')),
                    uploadcare_public_key: '2397746caa9b8f65abe8',
                  });
            }
        }

        function batalEditEdukasi() {
            document.getElementById('editEdukasiId').value = ''; 
            document.getElementById('inputJudulEdukasi').value = '';
            if(tinymce.get('editor')) tinymce.get('editor').setContent(''); 
            document.getElementById('modeEditAlert').classList.add('hidden');
            const spanBtn = document.getElementById('textBtnSimpanEdukasi'); 
            if(spanBtn) spanBtn.innerText = 'Terbitkan Edukasi';
            document.getElementById('selectPasienEdukasi').value = 'ALL'; 
            document.getElementById('selectPasienEdukasi').disabled = false;
        }

        function aksiEditEdukasi(id, encodedJudul, encodedHtml, btnEl) {
            const judul = decodeURIComponent(encodedJudul); 
            const html = decodeURIComponent(encodedHtml);
            document.getElementById('editEdukasiId').value = id; 
            document.getElementById('inputJudulEdukasi').value = judul;
            if(tinymce.get('editor')) tinymce.get('editor').setContent(html);
            
            const match = judul.match(/^\[P-(\d+)\]\s*(.*)$/);
            if (match) { 
                document.getElementById('selectPasienEdukasi').value = match[1]; 
                document.getElementById('inputJudulEdukasi').value = match[2]; 
            } else { 
                document.getElementById('selectPasienEdukasi').value = 'ALL'; 
            }
            document.getElementById('selectPasienEdukasi').disabled = true;

            document.getElementById('modeEditAlert').classList.remove('hidden'); 
            document.getElementById('textBtnSimpanEdukasi').innerText = 'Simpan Perubahan';

            // Buka editor inline tepat di bawah kartu yang diedit (jika asal klik dari tombol pada kartu).
            const block = getEdukasiEditorBlock();
            if (block) {
                setEdukasiEditorVisible(true);
                const card = btnEl && btnEl.closest ? btnEl.closest('[data-edukasi-card-id]') : null;
                if (card) card.insertAdjacentElement('afterend', block);
                else moveEdukasiEditorToHome();
                block.scrollIntoView({ behavior: 'smooth', block: 'start' });
            }
            showToast('Mode Edit', 'Silakan edit materi di dalam editor.', 'medical');
        }

        async function aksiHapusEdukasi(id) {
            if(!confirm("Apakah Anda yakin ingin menghapus artikel edukasi ini secara permanen?")) return;
            try {
                const response = await fetch('https://inkola.polkesban.online/api.php?action=delete_edukasi', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id: id }) });
                const res = await response.json();
                if(res.status === 'success') { 
                    showToast('Berhasil', 'Edukasi telah dihapus.', 'success'); 
                    loadEdukasiDataNers(); 
                } else { 
                    showToast('Gagal', res.message, 'danger'); 
                }
            } catch (error) { 
                showToast('Error', 'Server terputus.', 'danger'); 
            }
        }

        async function simpanEdukasiNers() {
            const btn = document.getElementById('btnSimpanEdukasi'); 
            let judul = document.getElementById('inputJudulEdukasi').value.trim();
            const targetPasienId = document.getElementById('selectPasienEdukasi').value; 
            const editId = document.getElementById('editEdukasiId').value;
            let htmlContent = tinymce.get('editor') ? tinymce.get('editor').getContent() : '';

            if(!judul || htmlContent === '') { 
                showToast('Peringatan', 'Judul dan isi edukasi tidak boleh kosong.', 'warning'); 
                return; 
            }
            if(targetPasienId !== 'ALL') { 
                judul = `[P-${targetPasienId}] ${judul}`; 
            }

            btn.innerHTML = '<i class="fa-solid fa-spinner fa-spin"></i> Menyimpan...'; 
            btn.disabled = true;
            const isEditMode = (editId !== ''); 
            const urlAction = isEditMode ? 'update_edukasi' : 'save_edukasi';
            const payload = { judul: judul, konten_teks: htmlContent };
            if (targetPasienId !== 'ALL') payload.target_user_id = Number(targetPasienId);
            else payload.target_user_id = null;
            if (isEditMode) payload.id = editId;

            try {
                const response = await fetch(`https://inkola.polkesban.online/api.php?action=${urlAction}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) });
                const res = await response.json();
                if(res.status === 'success') {
                    showToast('Berhasil', isEditMode ? 'Perubahan berhasil disimpan.' : 'Edukasi sukses diterbitkan.', 'success');
                    batalEditEdukasi(); 
                    loadEdukasiDataNers(); 
                    if(!isEditMode && targetPasienId !== 'ALL') {
                        fetch('https://inkola.polkesban.online/_api/chat/send', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ pengirim_id: currentUserId, penerima_id: targetPasienId, pesan: `[🤖 Sistem] Ners telah membuatkan *Materi Edukasi Khusus* untuk Anda. Silakan cek menu 'Edukasi'.` }) });
                    }
                } else { 
                    showToast('Gagal', res.message, 'danger'); 
                }
            } catch (error) { 
                console.error(error); 
                showToast('Error', 'Server terputus.', 'danger'); 
            }
            finally { 
                const isStillEditMode = (document.getElementById('editEdukasiId').value !== ''); 
                btn.innerHTML = `<i class="fa-solid fa-cloud-arrow-up"></i> <span id="textBtnSimpanEdukasi">${isStillEditMode ? 'Simpan Perubahan' : 'Terbitkan Edukasi'}</span>`; 
                btn.disabled = false; 
            }
        }

        async function buatEdukasiAI() {
            const selectTarget = document.getElementById('selectPasienEdukasi'); 
            const targetId = selectTarget.value; 
            const targetName = selectTarget.options[selectTarget.selectedIndex].text.replace(/\[.*?\] /g, ''); 
            const editId = document.getElementById('editEdukasiId') ? document.getElementById('editEdukasiId').value : '';
            const isEditMode = (editId !== '');

            const inputJudulEl = document.getElementById('inputJudulEdukasi');
            const userJudul = inputJudulEl ? String(inputJudulEl.value || '').trim() : '';
            if(targetId === 'ALL') { 
                showToast('Info AI', 'AI akan membuat artikel umum.', 'medical'); 
            }

            const btn = document.getElementById('btnGenerateEdukasi'); 
            const originalBtn = btn.innerHTML;
            btn.innerHTML = '<i class="fa-solid fa-spinner fa-spin"></i> AI Meracik...'; 
            btn.disabled = true;

            const existingHtmlRaw = (tinymce.get('editor') ? tinymce.get('editor').getContent() : '') || '';
            let existingHtmlProtected = existingHtmlRaw;
            const userOutlineText = stripHtmlToText(existingHtmlRaw);
            const userOutlineForPrompt = truncateForPrompt(userOutlineText, 1200);
            const protectedTokens = [];
            const protectBlock = (html) => {
                const token = `[[INKOLA_KEEP_${protectedTokens.length + 1}]]`;
                protectedTokens.push({ token, html });
                return token;
            };

            if (!isEditMode) {
                if(tinymce.get('editor')) tinymce.get('editor').setContent('<p class="text-gray-400 italic">Asisten AI sedang menyusun materi terbaik. Mohon tunggu beberapa detik...</p>');
            } else {
                // Pada mode edit: jangan hapus konten pengguna; kita hanya akan merevisi selektif.
                showToast('Info AI', 'AI akan merevisi materi tanpa menghapus link/video yang sudah ada.', 'medical');
            }

            try {
                let contextPrompt = ""; 
                let judulAI = "Edukasi Kesehatan Harian";
                if (targetId !== 'ALL') {
                    judulAI = userJudul || `Asuhan Mandiri Bapak/Ibu ${targetName}`;
                    const gdCtx = await getBloodSugarContextForPrompt(targetId);

                    const resChat = await fetch(`https://inkola.polkesban.online/_api/chat/get?pasien_id=${targetId}&ners_id=${currentUserId}`); 
                    const dataChat = await resChat.json(); 
                    let historyChat = "Tidak ada chat terekam.";
                    if (dataChat.status === 'success' && Array.isArray(dataChat.data) && dataChat.data.length > 0) {
                        // Build a more complete transcript (then truncate safely for prompt size).
                        const lines = dataChat.data
                            .filter(c => c && typeof c === 'object')
                            .map(c => {
                                const pesan = String(c.pesan || '').trim();
                                if (!pesan) return '';
                                // Skip system/AI tags and media markers to keep transcript readable.
                                if (pesan.startsWith('[🤖')) return '';
                                if (pesan.startsWith('[FOTO:') || pesan.startsWith('[VIDEO:')) return '';
                                const who = String(c.pengirim_id) === String(targetId) ? 'Pasien' : 'Nakes';
                                const t = c.waktu_format ? String(c.waktu_format) : '';
                                const msg = pesan.replace(/\s+/g, ' ').trim();
                                return `${t ? `[${t}] ` : ''}${who}: ${msg}`;
                            })
                            .filter(Boolean);

                        const transcript = lines.join("\n");
                        historyChat = transcript ? truncateForPrompt(transcript, 6000) : 'Tidak ada chat relevan.';
                    }
                    const dentalCtx = await getDentalContextForPrompt(targetId);
                    contextPrompt = `Pasien: ${targetName}.\n` +
                        `${gdCtx ? (gdCtx + "\n") : ''}` +
                        `${dentalCtx ? (dentalCtx + '\n') : ''}` +
                        `Riwayat Chat (transkrip; bisa dipotong bila terlalu panjang):\n${historyChat}\n\n` +
                        `${userJudul ? `Judul dari perawat: ${userJudul}\n` : ''}` +
                        `${userOutlineForPrompt ? `Poin/outline dari perawat (bila ada): ${userOutlineForPrompt}\n` : ''}` +
                        `TUGAS: Buat materi asuhan keperawatan mandiri (self-care) KHUSUS untuk kondisi pasien ini. Jika ada hasil skrining/analisis gigi & mulut, integrasikan anjuran self-care oral hygiene yang relevan dan selaras dengan ringkasan terverifikasi (jika ada). Gunakan judul/poin dari perawat sebagai arahan utama bila tersedia.`;
                } else { 
                    judulAI = userJudul || 'Edukasi Umum untuk Semua Pasien';

                    // In ALL mode, the title/outline typed by the nurse should drive the article.
                    // If nurse didn't provide anything, fall back to a safe default topic.
                    const base = (userJudul || userOutlineForPrompt)
                        ? `TUGAS: Buat 1 artikel edukasi umum untuk SEMUA pasien berdasarkan arahan perawat berikut.\n` +
                          `${userJudul ? `Judul dari perawat: ${userJudul}\n` : ''}` +
                          `${userOutlineForPrompt ? `Poin/outline dari perawat (bila ada): ${userOutlineForPrompt}\n` : ''}` +
                          `Pastikan isi mengikuti judul/poin tersebut. Jika poin kurang lengkap, lengkapi dengan struktur edukasi yang rapi dan praktis.`
                        : `TUGAS: Buatkan 1 artikel edukasi umum tentang manajemen gaya hidup penderita Diabetes (gizi, olahraga, atau pengobatan).`;
                    contextPrompt = base;
                }

                // Lindungi link/iframe yang sudah ada agar tidak hilang saat revisi AI.
                // - Iframe: biasanya embed video dari tombol Video/Media.
                // - Link eksternal: materi/rujukan/video (http/https).
                if (isEditMode && existingHtmlProtected) {
                    existingHtmlProtected = existingHtmlProtected
                        .replace(/<iframe[\s\S]*?<\/iframe>/gi, (m) => protectBlock(m))
                        .replace(/<a\s+[^>]*href\s*=\s*(["'])https?:\/\/[^"']+\1[^>]*>[\s\S]*?<\/a>/gi, (m) => protectBlock(m));
                }

                const systemPrompt = `Anda adalah Perawat Edukator Senior.
ATURAN MUTLAK FORMAT OUTPUT:
1. HARUS HTML MURNI (<h2>, <h3>, <p>, <ul>, <li>, <strong>).
2. DILARANG menggunakan tag <br>. Gunakan <p> untuk memisahkan paragraf.
3. DILARANG membuat tag kosong (seperti <p></p> atau <p>&nbsp;</p>).
4. Buat tulisan padat, terstruktur, dan rapi.
5. VIDEO: Jangan menambahkan iframe baru. Jika menyarankan video senam/diet, tulis: "[SARAN VIDEO: Tambahkan video tentang XYZ di sini menggunakan tombol Video di editor]".
6. KEAMANAN: DILARANG membuat <script> atau event handler inline (onclick, onload, dll).`;

                const userPrompt = (() => {
                    if (!isEditMode) return contextPrompt;
                    const keepList = protectedTokens.length
                        ? protectedTokens.map((x) => x.token).join(', ')
                        : '(tidak ada)';

                    return `MODE: REVISI SELEKTIF (EDIT MATERI EDUKASI)

DATA TERBARU (wajib jadi acuan):
${contextPrompt}

KONTEN EDUKASI SAAT INI (HTML):
${existingHtmlProtected || '(kosong)'}

ATURAN REVISI:
1) Perbarui HANYA bagian yang perlu disesuaikan berdasarkan DATA TERBARU. Jangan menulis ulang seluruh artikel bila tidak perlu.
2) PERTAHANKAN token berikut apa adanya (jangan dihapus/diubah): ${keepList}
   - Token tersebut mewakili link/video/materi yang sudah disematkan perawat. Jika tetap relevan, biarkan di tempatnya.
   - Jika Anda menilai sebuah token kurang relevan, JANGAN menghapusnya; cukup beri catatan singkat di sekitar token (mis. "opsional") tanpa mengubah token.
3) Pertahankan struktur heading yang sudah ada bila masih cocok; tambahkan/ubah seperlunya.
4) Output: kembalikan HTML FINAL (hasil revisi) lengkap.`;
                })();

                let result;
                const { edukasi, edukasiFallback } = getAIModels();
                try {
                    result = await geminiGenerateContent(edukasi, {
                        systemInstruction: { parts: [{ text: systemPrompt }] },
                        contents: [{ parts: [{ text: userPrompt }] }],
                        generationConfig: { temperature: 0.7, maxOutputTokens: 8192 }
                    });
                } catch (errPro) {
                    console.warn('Edukasi AI: model utama gagal, fallback', errPro);
                    showToast('Info AI', 'Model utama bermasalah, otomatis beralih ke fallback.', 'medical');
                    result = await geminiGenerateContent(edukasiFallback, {
                        systemInstruction: { parts: [{ text: systemPrompt }] },
                        contents: [{ parts: [{ text: userPrompt }] }],
                        generationConfig: { temperature: 0.7, maxOutputTokens: 8192 }
                    });
                }

                let aiHtml = result.candidates?.[0]?.content?.parts?.[0]?.text;
                if(aiHtml) {
                    aiHtml = aiHtml.replace(/```html/gi, '').replace(/```/g, '').trim(); 
                    aiHtml = aiHtml.replace(/<p>(\s|&nbsp;|<br>)*<\/p>/gi, ''); 
                    aiHtml = aiHtml.replace(/(<br\s*\/?>\s*){2,}/gi, '');
                    // Hardening: jangan izinkan script dari AI.
                    aiHtml = aiHtml.replace(/<script[\s\S]*?<\/script>/gi, '');

                    // Jika AI mencoba menambahkan iframe baru, ganti dengan catatan.
                    aiHtml = aiHtml.replace(/<iframe[\s\S]*?<\/iframe>/gi, '<p class="text-blue-500 font-bold italic border border-blue-200 bg-blue-50 p-3 rounded-lg">[⚠️ AI mencoba memasukkan video di sini. Gunakan tombol Video pada editor untuk memasukkan link YouTube secara manual]</p>');

                    // Pulihkan blok yang dilindungi (link/iframe yang sudah ada sebelumnya).
                    if (isEditMode && protectedTokens.length) {
                        for (const item of protectedTokens) {
                            aiHtml = aiHtml.split(item.token).join(item.html);
                        }

                        // Safeguard: jika AI menghilangkan blok yang seharusnya dipertahankan,
                        // tempel kembali di akhir agar link/video tidak terhapus.
                        const extractUrl = (blockHtml) => {
                            const mIframe = blockHtml.match(/<iframe[^>]*\ssrc\s*=\s*(["'])([^"']+)\1/i);
                            if (mIframe) return mIframe[2];
                            const mA = blockHtml.match(/<a[^>]*\shref\s*=\s*(["'])([^"']+)\1/i);
                            if (mA) return mA[2];
                            return '';
                        };

                        const missingBlocks = [];
                        for (const item of protectedTokens) {
                            const url = extractUrl(item.html);
                            if (url && aiHtml.includes(url)) continue;
                            if (!url && aiHtml.includes(item.html)) continue;
                            // Jika tidak bisa dievaluasi, tetap anggap perlu dipertahankan.
                            if (!aiHtml.includes(item.html)) missingBlocks.push(item.html);
                        }

                        if (missingBlocks.length) {
                            aiHtml += '\n<h3>Lampiran Link/Video (dipertahankan)</h3>';
                            aiHtml += '\n<ul>' + missingBlocks.map((b) => `<li>${b}</li>`).join('') + '</ul>';
                            showToast('Info AI', `Beberapa link/video dipertahankan otomatis (${missingBlocks.length}).`, 'medical');
                        }
                    }

                    if(tinymce.get('editor')) tinymce.get('editor').setContent(aiHtml);
                    if (!isEditMode) {
                        // Jangan menimpa judul yang sudah diketik perawat.
                        if (inputJudulEl && !userJudul) inputJudulEl.value = judulAI;
                        showToast('Berhasil', 'Draf AI siap. Silakan sematkan link video asli (jika perlu) lewat tombol Video.', 'success');
                    } else {
                        showToast('Berhasil', 'Materi berhasil direvisi. Silakan cek bagian yang diubah AI.', 'success');
                    }
                }
            } catch (error) { 
                console.error(error); 
                showToast('Error', 'Gagal memuat AI.', 'danger'); 
                // Pada mode edit, kembalikan konten semula bila terjadi error.
                if(tinymce.get('editor')) tinymce.get('editor').setContent(isEditMode ? existingHtmlRaw : ''); 
            } finally { 
                btn.innerHTML = originalBtn; 
                btn.disabled = false; 
            }
        }

        async function buatGambarAI() {
            const promptText = prompt('Masukkan deskripsi gambar yang ingin dibuat AI:\n(Contoh: Ilustrasi makanan sehat untuk penderita diabetes, warna cerah, kartun)');
            if(!promptText) return;

            const btn = document.getElementById('btnGenerateGambar');
            const originalBtn = btn.innerHTML;
            btn.innerHTML = '<i class="fa-solid fa-spinner fa-spin"></i> Merender...';
            btn.disabled = true;

            try {
                const { image } = getAIModels();
                const result = await geminiPredictImage(image, {
                    instances: { prompt: promptText },
                    parameters: { sampleCount: 1 }
                });
                
                if(result.predictions && result.predictions.length > 0) {
                    const base64Image = `data:image/png;base64,${result.predictions[0].bytesBase64Encoded}`;
                    tinymce.get('editor').execCommand('mceInsertContent', false, `<img src="${base64Image}" />`);
                    showToast('Berhasil', 'Gambar AI berhasil disisipkan.', 'success');
                } else {
                    throw new Error(result.error?.message || "Gagal merender gambar.");
                }
            } catch(e) {
                console.error(e);
                showToast('Error', 'Gagal memanggil AI Image. Cek API atau Kuota.', 'danger');
            } finally {
                btn.innerHTML = originalBtn;
                btn.disabled = false;
            }
        }

        async function loadEdukasiDataNers() {
            const container = document.getElementById('edukasiListNers'); if(!container) return;
            container.innerHTML = '<div class="col-span-2 text-center text-gray-400 py-4"><i class="fa-solid fa-spinner fa-spin mr-2"></i> Memuat daftar edukasi...</div>';

            try {
                const response = await fetch('https://inkola.polkesban.online/api.php?action=get_edukasi'); const result = await response.json();
                if(result.status === 'success' && result.data && result.data.length > 0) {
                    container.innerHTML = '';
                    result.data.forEach(item => {
                        let displayTitle = item.judul; let badgeText = 'Publik (Semua Pasien)'; let badgeClass = 'bg-green-100 text-green-700';
                        const match = item.judul.match(/^\[P-(\d+)\]\s*(.*)$/);
                        if (match) {
                            const targetPasienId = match[1]; displayTitle = match[2];
                            let pasienInfo = globalDataPasien.find(p => p.id == targetPasienId);
                            if (pasienInfo) { let nik = pasienInfo.nik ? pasienInfo.nik : '-'; badgeText = `Privat: ${pasienInfo.nama_lengkap} (NIK: ${nik})`; } 
                            else { badgeText = `Privat (ID: ${targetPasienId})`; }
                            badgeClass = 'bg-purple-100 text-purple-700';
                        }
                        const tempDiv = document.createElement('div');
                        const rawHtml = String(item.konten_teks || '');
                        tempDiv.innerHTML = (window.DOMPurify && typeof window.DOMPurify.sanitize === 'function')
                            ? window.DOMPurify.sanitize(rawHtml, { USE_PROFILES: { html: true } })
                            : rawHtml;
                        const snippet = (tempDiv.textContent || tempDiv.innerText || "").substring(0, 80) + "...";
                        const safeHtml = encodeURIComponent(item.konten_teks); const safeTitleForEdit = encodeURIComponent(item.judul); const safeTitleForPreview = encodeURIComponent(displayTitle);
                        let html = `
                            <div class="bg-white border border-gray-200 rounded-xl shadow-sm p-4 flex flex-col justify-between hover:shadow-md transition" data-edukasi-card-id="${item.id}">
                                <div><span class="text-[10px] font-bold ${badgeClass} px-2 py-1 rounded-md mb-2 inline-block">${badgeText}</span><h3 class="font-bold text-gray-800 text-base mb-1 line-clamp-1">${displayTitle}</h3><p class="text-xs text-gray-500 line-clamp-2">${snippet}</p></div>
                                <div class="mt-4 pt-3 border-t border-gray-100 flex justify-end gap-2">
                                    <button onclick="bukaArtikelEdukasi('${safeTitleForPreview}', '${safeHtml}')" class="text-emerald-600 bg-emerald-50 hover:bg-emerald-100 px-3 py-1.5 rounded-lg text-xs font-bold transition flex items-center"><i class="fa-solid fa-eye mr-1"></i> Lihat</button>
                                    <button onclick="aksiEditEdukasi(${item.id}, '${safeTitleForEdit}', '${safeHtml}', this)" class="text-blue-600 bg-blue-50 hover:bg-blue-100 px-3 py-1.5 rounded-lg text-xs font-bold transition flex items-center"><i class="fa-solid fa-pen-to-square mr-1"></i> Edit</button>
                                    <button onclick="aksiHapusEdukasi(${item.id})" class="text-red-600 bg-red-50 hover:bg-red-100 px-3 py-1.5 rounded-lg text-xs font-bold transition flex items-center"><i class="fa-solid fa-trash mr-1"></i> Hapus</button>
                                </div>
                            </div>`;
                        container.insertAdjacentHTML('beforeend', html);
                    });
                } else { container.innerHTML = '<div class="col-span-2 text-center py-6 text-gray-400 border-2 border-dashed border-gray-200 rounded-xl">Belum ada materi edukasi terpublikasi.</div>'; }
            } catch (error) {
                let errorMsg = 'Gagal memuat data dari server.';
                if (error && error.message) errorMsg += `<br><span class='text-xs'>${error.message}</span>`;
                container.innerHTML = `<div class="col-span-2 text-center text-red-400 py-4">${errorMsg}</div>`;
                if (window.console && window.console.error) console.error('EdukasiNers Fetch Error:', error);
            }
        }

        async function loadEdukasiData() {
            const container = document.getElementById('edukasiContainer'); const bannerKhusus = document.getElementById('bannerEdukasiKhusus');
            if(!container) return;

            try {
                const response = await fetch('https://inkola.polkesban.online/api.php?action=get_edukasi'); const result = await response.json();
                if(result.status === 'success' && result.data && result.data.length > 0) {
                    container.innerHTML = ''; let punyaMateriKhusus = false;
                    result.data.forEach(item => {
                        let isForMe = true; let displayTitle = item.judul; let isSpecial = false;
                        const match = item.judul.match(/^\[P-(\d+)\]\s*(.*)$/);
                        if (match) {
                            const targetId = match[1]; displayTitle = match[2];
                            if (currentUserId !== targetId && localStorage.getItem('inkola_userRole') === 'pasien') { isForMe = false; } 
                            else if (currentUserId === targetId) { isSpecial = true; punyaMateriKhusus = true; }
                        }
                        if (isForMe) {
                            const tempDiv = document.createElement('div');
                            const rawHtml = String(item.konten_teks || '');
                            tempDiv.innerHTML = (window.DOMPurify && typeof window.DOMPurify.sanitize === 'function')
                                ? window.DOMPurify.sanitize(rawHtml, { USE_PROFILES: { html: true } })
                                : rawHtml;
                            const snippet = (tempDiv.textContent || tempDiv.innerText || "").substring(0, 90) + "...";
                            const safeHtml = encodeURIComponent(item.konten_teks); const safeTitle = encodeURIComponent(displayTitle);
                            let icon = isSpecial ? 'fa-solid fa-star text-white' : 'fa-solid fa-file-lines text-medical-500';
                            let bgIconClass = isSpecial ? 'bg-gradient-to-br from-purple-500 to-indigo-500 shadow-md' : 'bg-medical-50';
                            let borderClass = isSpecial ? 'border-purple-200 bg-purple-50/30' : 'border-gray-100 bg-white hover:bg-gray-50';
                            let html = `
                                <div onclick="bukaArtikelEdukasi('${safeTitle}', '${safeHtml}')" class="${borderClass} rounded-2xl shadow-sm border overflow-hidden flex flex-row p-4 gap-4 cursor-pointer transition transform active:scale-[0.98]">
                                    <div class="${bgIconClass} w-16 h-16 rounded-2xl flex items-center justify-center text-2xl flex-shrink-0"><i class="${icon}"></i></div>
                                    <div class="flex-1 min-w-0">
                                        ${isSpecial ? '<span class="text-[10px] font-bold text-purple-600 uppercase tracking-wider mb-1 block">Khusus Untuk Anda</span>' : ''}
                                        <h3 class="font-bold text-gray-800 text-base leading-tight truncate">${displayTitle}</h3>
                                        <p class="text-xs text-gray-500 mt-1 line-clamp-2">${snippet}</p>
                                    </div>
                                </div>`;
                            if(isSpecial) container.insertAdjacentHTML('afterbegin', html); else container.insertAdjacentHTML('beforeend', html);
                        }
                    });
                    if(punyaMateriKhusus && bannerKhusus) bannerKhusus.classList.remove('hidden'); else if(bannerKhusus) bannerKhusus.classList.add('hidden');
                } else { container.innerHTML = '<p class="text-center p-5 text-gray-400">Belum ada materi edukasi.</p>'; }
            } catch (error) {
                let errorMsg = 'Gagal memuat edukasi.';
                if (error && error.message) errorMsg += `<br><span class='text-xs'>${error.message}</span>`;
                container.innerHTML = `<p class="text-center p-5 text-red-400">${errorMsg}</p>`;
                if (window.console && window.console.error) console.error('Edukasi Fetch Error:', error);
            }
        }

        function bukaArtikelEdukasi(encodedTitle, encodedHtml) {
            document.getElementById('modalEdukasiTitle').innerText = decodeURIComponent(encodedTitle);
            const rawHtml = decodeURIComponent(encodedHtml);
            const safeHtml = (window.DOMPurify && typeof window.DOMPurify.sanitize === 'function')
                ? window.DOMPurify.sanitize(rawHtml, { USE_PROFILES: { html: true } })
                : rawHtml;
            document.getElementById('modalEdukasiBody').innerHTML = safeHtml; 
            const modal = document.getElementById('modalEdukasiFull'); const box = document.getElementById('modalEdukasiContentBox');
            modal.classList.remove('hidden'); modal.classList.add('flex'); setTimeout(() => { box.classList.remove('translate-y-full'); }, 10);
        }

        function tutupModalEdukasi() {
            const btnBaca = document.getElementById('btnBacakanArtikel');
            if (btnBaca) btnBaca.querySelector('i').className = 'fa-solid fa-volume-high';

            const box = document.getElementById('modalEdukasiContentBox'); box.classList.add('translate-y-full');
            setTimeout(() => { const modal = document.getElementById('modalEdukasiFull'); modal.classList.add('hidden'); modal.classList.remove('flex'); document.getElementById('modalEdukasiBody').innerHTML = ''; }, 300); 
        }

        // --- FUNGSI PEMBACA TEKS (TEXT TO SPEECH) EDUKASI --- //
function bacakanArtikelTts(btnElement) {
    const icon = btnElement.querySelector('i');
    const isPlaying = btnElement.querySelector('i').classList.contains('fa-stop-circle');
    // Stop audio jika sedang play
    if (window.currentTTS) {
        window.currentTTS.pause();
        window.currentTTS.currentTime = 0;
        window.currentTTS = null;
    }
    document.querySelectorAll('#btnBacakanArtikel i').forEach(i => {
        i.className = 'fa-solid fa-volume-high';
        i.classList.remove('fa-spin');
    });
    if (isPlaying) return;
    const contentContainer = document.getElementById('modalEdukasiBody');

    // Baca HANYA isi materi edukasi (tanpa judul/header preview).
    // Ambil elemen-elemen konten utama agar jeda mengikuti paragraf/heading.
    const parts = [];
    try {
        const nodes = contentContainer ? contentContainer.querySelectorAll('h1,h2,h3,h4,p,li') : [];
        nodes.forEach(el => {
            let text = (el.textContent || el.innerText || '').replace(/\s+/g, ' ').trim();
            if (!text) return;
            // Pastikan ada jeda antar blok. Tambahkan titik jika tidak ada tanda akhir kalimat.
            if (!/[.!?…]$/.test(text)) text += '.';
            parts.push(text);
        });
    } catch (e) {}

    let teksToRead = parts.join(' ');
    if (!teksToRead.trim()) {
        showToast('Info', 'Tidak ada teks untuk dibaca.', 'warning');
        return;
    }

    // Normalisasi teks untuk TTS agar ejaan (unit/akronim) lebih natural.
    teksToRead = normalizeForTTS(teksToRead);

    const splitToSentenceChunks = (text, maxChars = 900) => {
        const t = String(text || '').trim();
        if (!t) return [];

        // Split into sentences by punctuation boundaries.
        // Keep punctuation with the sentence.
        const sentences = t
            .replace(/\s+/g, ' ')
            .split(/(?<=[.!?…])\s+/)
            .map(s => s.trim())
            .filter(Boolean);

        const chunks = [];
        let buf = '';
        const pushBuf = () => {
            const b = buf.trim();
            if (b) chunks.push(b);
            buf = '';
        };

        for (const s of sentences) {
            if (!s) continue;
            // If a single sentence is too long, split by words.
            if (s.length > maxChars) {
                pushBuf();
                const words = s.split(/\s+/).filter(Boolean);
                let wbuf = '';
                for (const w of words) {
                    const next = (wbuf ? (wbuf + ' ' + w) : w);
                    if (next.length > maxChars) {
                        if (wbuf) chunks.push(wbuf);
                        wbuf = w;
                    } else {
                        wbuf = next;
                    }
                }
                if (wbuf) chunks.push(wbuf);
                continue;
            }

            const next = buf ? (buf + ' ' + s) : s;
            if (next.length > maxChars) {
                pushBuf();
                buf = s;
            } else {
                buf = next;
            }
        }
        pushBuf();
        return chunks;
    };

    const chunks = splitToSentenceChunks(teksToRead, 900);
    if (!chunks.length) {
        showToast('Info', 'Tidak ada teks untuk dibaca.', 'warning');
        return;
    }

    const narrator = document.getElementById('tts-narrator-edukasi')?.value || btnElement.dataset.gender || 'perempuan';
    const voice = narrator === 'laki-laki' ? 'id-ID-ArdiNeural' : 'id-ID-GadisNeural';

    // Spinner
    icon.className = 'fa-solid fa-spinner fa-spin';
    window.__inkolaTtsStop = false;

    const fetchAudioBlob = async (chunkText) => {
        const resp = await fetch('https://tts.inkola.polkesban.online/generate_audio', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ text: chunkText, voice })
        });
        if (!resp.ok) throw new Error('Network response was not ok');
        return await resp.blob();
    };

    const playBlob = (blob) => new Promise((resolve, reject) => {
        const audioUrl = URL.createObjectURL(blob);
        const audio = new Audio(audioUrl);
        window.currentTTS = audio;
        icon.className = 'fa-solid fa-stop-circle text-medical-600 text-base';
        audio.onended = () => {
            try { URL.revokeObjectURL(audioUrl); } catch (e) {}
            resolve();
        };
        audio.onerror = () => {
            try { URL.revokeObjectURL(audioUrl); } catch (e) {}
            reject(new Error('Audio error'));
        };
        audio.play().catch(reject);
    });

    // Main queue with 1-step prefetch to reduce gaps.
    (async () => {
        try {
            let nextPromise = fetchAudioBlob(chunks[0]);
            for (let i = 0; i < chunks.length; i++) {
                if (window.__inkolaTtsStop) break;
                const blob = await nextPromise;
                if (i + 1 < chunks.length) {
                    nextPromise = fetchAudioBlob(chunks[i + 1]);
                }
                await playBlob(blob);
            }
        } catch (e) {
            // ignore
        } finally {
            icon.className = 'fa-solid fa-volume-high';
            window.currentTTS = null;
            window.__inkolaTtsStop = false;
        }
    })();
}

        function normalizeForTTS(inputText) {
            let t = String(inputText || '');
            if (!t.trim()) return '';

            // Rapikan whitespace
            t = t.replace(/\s+/g, ' ').trim();

            // Hilangkan tag sistem/AI jika ada
            t = t.replace(/^\s*\[🤖[^\]]*\]\s*/g, '');

            // Hindari pembacaan tanda bintang berulang
            t = t.replace(/\*+/g, '');

            // Perbaiki singkatan/unit medis umum agar tidak dieja per karakter
            t = t
                .replace(/\bmg\s*\/\s*dL\b/gi, 'miligram per desiliter')
                .replace(/\bmmol\s*\/\s*L\b/gi, 'milimol per liter')
                .replace(/\bmmHg\b/g, 'milimeter air raksa')
                .replace(/\bkg\b/gi, 'kilogram')
                .replace(/\bcm\b/gi, 'sentimeter')
                .replace(/\bml\b/gi, 'mili liter')
                .replace(/\bL\b/g, 'liter')
                .replace(/\bSpO\s*2\b/gi, 'saturasi oksigen')
                .replace(/\bHR\b/g, 'denyut jantung')
                .replace(/\bRR\b/g, 'laju napas')
                .replace(/\bBMI\b/gi, 'indeks massa tubuh')
                .replace(/\bHbA1c\b/gi, 'H B A satu C')
                .replace(/\bBP\b/g, 'tekanan darah')
                .replace(/\bTPR\b/gi, 'tiga pilar')
                .replace(/\bTDS\b/gi, 'tekanan sistolik')
                .replace(/\bTDD\b/gi, 'tekanan diastolik');

            // Waktu (HH:MM) dibaca lebih natural
            t = t.replace(/\b(\d{1,2})\s*:\s*(\d{2})\b/g, '$1 $2');

            // Jeda untuk tanda ':' (Edge-TTS sering "menabrak").
            // Ubah pola "Kata: ..." menjadi "Kata. ..." untuk memberi jeda,
            // tanpa mengubah tampilan materi (hanya teks yang dibacakan).
            // Hindari mengganggu format waktu/angka (sudah ditangani di atas).
            const urlPlaceholders = [];
            t = t.replace(/\bhttps?:\/\/\S+/gi, (m) => {
                urlPlaceholders.push(m);
                return `__INKOLA_URL_${urlPlaceholders.length - 1}__`;
            });
            t = t.replace(/([A-Za-zÀ-ÖØ-öø-ÿ])\s*:\s*/g, '$1. ');
            t = t.replace(/__INKOLA_URL_(\d+)__/g, (_, i) => urlPlaceholders[Number(i)] || '');

            // Jika ada "NIK: 0123..." hindari dibacakan digit panjang
            t = t.replace(/\bNIK\s*[:=]?\s*\d{8,}\b/gi, 'NIK, nomor disembunyikan');

            // Rapikan lagi
            t = t.replace(/\s+/g, ' ').trim();
            return t;
        }




        // ==========================================
        // FUNGSI UMUM & ADMIN
        // ==========================================
        async function loadProfilSaya() {
            try {
                const response = await fetch(`https://inkola.polkesban.online/api.php?action=get_user&id=${currentUserId}`); const result = await response.json();
                if(result.status === 'success') {
                    const role = localStorage.getItem('inkola_userRole'); let prefix = role === 'pasien' ? 'pasien' : (role === 'admin' ? 'admin' : 'ners');
                    document.getElementById(`profilNama_${prefix}`).value = result.data.nama_lengkap || '';
                    document.getElementById(`profilNik_${prefix}`).value = result.data.nik || '';
                    document.getElementById(`profilEmail_${prefix}`).value = result.data.email || '';
                    document.getElementById(`profilGender_${prefix}`).value = result.data.jenis_kelamin || 'P';
                    document.getElementById(`profilPassword_${prefix}`).value = ''; 

                    const fotoUrl = result.data.foto_url || '';
                    const fotoUrlEl = document.getElementById(`profilFotoUrl_${prefix}`);
                    if (fotoUrlEl) fotoUrlEl.value = fotoUrl;
                    const fotoPreview = document.getElementById(`profilFotoPreview_${prefix}`);
                    if (fotoPreview) {
                        if (fotoUrl) {
                            fotoPreview.src = fotoUrl;
                            fotoPreview.classList.remove('hidden');
                        } else {
                            fotoPreview.removeAttribute('src');
                            fotoPreview.classList.add('hidden');
                        }
                    }

                    if (prefix === 'ners') {
                        const elStr = document.getElementById('profilSTR_ners');
                        const elSip = document.getElementById('profilSIP_ners');
                        if (elStr) elStr.value = result.data.no_str || '';
                        if (elSip) elSip.value = result.data.no_sip || '';
                    }
                }
            } catch (error) {}
        }

        async function simpanProfilSaya(event, prefix) {
            event.preventDefault(); const btn = document.getElementById(`btnSimpanProfil_${prefix}`); const originalText = btn.innerHTML;
            const payload = {
                id: currentUserId, nama_lengkap: document.getElementById(`profilNama_${prefix}`).value,
                nik: document.getElementById(`profilNik_${prefix}`).value, email: document.getElementById(`profilEmail_${prefix}`).value,
                jenis_kelamin: document.getElementById(`profilGender_${prefix}`).value, password: document.getElementById(`profilPassword_${prefix}`).value
            };

            const fotoUrlEl = document.getElementById(`profilFotoUrl_${prefix}`);
            if (fotoUrlEl) payload.foto_url = fotoUrlEl.value;

            if (prefix === 'ners') {
                const elStr = document.getElementById('profilSTR_ners');
                const elSip = document.getElementById('profilSIP_ners');
                if (elStr) payload.no_str = elStr.value;
                if (elSip) payload.no_sip = elSip.value;
            }

            btn.innerHTML = '<i class="fa-solid fa-spinner fa-spin"></i> Menyimpan...'; btn.disabled = true;

            try {
                const response = await fetch('https://inkola.polkesban.online/api.php?action=update_user', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) });
                const result = await response.json();
                if(result.status === 'success') {
                    const changedPassword = !!(payload.password && String(payload.password).trim() !== '');
                    const changedFoto = (payload.foto_url !== undefined);
                    const successMsg = changedPassword && changedFoto
                        ? 'Profil dan kata sandi berhasil diperbarui.'
                        : (changedPassword ? 'Kata sandi berhasil diperbarui.' : 'Profil Anda telah diperbarui.');
                    showToast('Berhasil', successMsg, 'success');
                    localStorage.setItem('inkola_userName', payload.nama_lengkap);
                    if (payload.foto_url !== undefined) localStorage.setItem('inkola_userFotoUrl', payload.foto_url || '');
                    const elName = document.getElementById(`display-nama-${prefix}`); if(elName) elName.innerText = payload.nama_lengkap;
                    updateHeaderUserLabel(payload.nama_lengkap, localStorage.getItem('inkola_userRole'));
                    setHeaderUserAvatar(payload.foto_url || localStorage.getItem('inkola_userFotoUrl'));
                    refreshCurrentUserProfileForHeader();
                    document.getElementById(`profilPassword_${prefix}`).value = '';
                } else { showToast('Gagal', result.message, 'danger'); }
            } catch(e) { showToast('Error', 'Gagal menyambung ke server.', 'danger'); } finally { btn.innerHTML = originalText; btn.disabled = false; }
        }

        function switchTabAdmin(viewId, element) {
            document.querySelectorAll('.view-admin').forEach(view => { view.classList.remove('block'); view.classList.add('hidden'); });
            const targetView = document.getElementById(viewId); if (targetView) { targetView.classList.remove('hidden'); targetView.classList.add('block'); }
            document.querySelectorAll('.nav-admin').forEach(nav => { nav.classList.remove('bg-slate-700', 'text-white', 'shadow-inner'); nav.classList.add('text-slate-300'); });
            if(element) { element.classList.remove('text-slate-300'); element.classList.add('bg-slate-700', 'text-white', 'shadow-inner'); }
            if(viewId === 'view-admin-users') loadAllUsersForAdmin();
        }

        async function loadAllUsersForAdmin() {
            try {
                const res = await fetch('https://inkola.polkesban.online/api.php?action=get_users'); const result = await res.json();
                if (result.status === 'success') {
                    allUsersData = result.data; const tbody = document.getElementById('table-body-users'); tbody.innerHTML = '';
                    if(allUsersData.length === 0) { tbody.innerHTML = '<tr><td colspan="6" class="p-8 text-center text-gray-500">Belum ada pengguna.</td></tr>'; return; }
                    allUsersData.forEach(u => {
                        let badgeClass = isAdminRole(u.peran) ? 'bg-purple-100 text-purple-700 border border-purple-200' : (isNakesRole(u.peran) ? 'bg-blue-100 text-blue-700 border border-blue-200' : 'bg-green-100 text-green-700 border border-green-200');
                        let genderText = u.jenis_kelamin === 'L' ? '<i class="fa-solid fa-mars text-blue-500 mr-1"></i> Lk' : (u.jenis_kelamin === 'P' ? '<i class="fa-solid fa-venus text-pink-500 mr-1"></i> Pr' : '-');
                        let deleteBtn = u.id == currentUserId ? `<button disabled class="text-gray-300 cursor-not-allowed mx-1"><i class="fa-solid fa-trash"></i></button>` : `<button onclick="hapusUserAdmin(${u.id})" class="text-red-500 hover:text-red-700 mx-1 transition transform hover:scale-110"><i class="fa-solid fa-trash"></i></button>`;
                        tbody.insertAdjacentHTML('beforeend', `
                            <tr class="border-b border-gray-100 hover:bg-slate-50 transition">
                                <td class="p-4 text-gray-500 font-mono text-xs">#${u.id}</td><td class="p-4 text-gray-600 font-mono text-xs">${u.nik || '-'}</td>
                                <td class="p-4 font-bold text-gray-800">${u.nama_lengkap}</td><td class="p-4 text-gray-600 text-xs">${genderText}</td>
                                <td class="p-4"><span class="${badgeClass} px-3 py-1 rounded-full text-[10px] font-bold uppercase tracking-wider">${u.peran}</span></td>
                                <td class="p-4 text-center"><button onclick="bukaModalEditUser(${u.id})" class="text-blue-500 hover:text-blue-700 mx-1 transition transform hover:scale-110"><i class="fa-solid fa-pen-to-square"></i></button>${deleteBtn}</td>
                            </tr>
                        `);
                    });
                }
            } catch (e) {
                let errorMsg = 'Gagal mengambil data.';
                if (e && e.message) errorMsg += `<br><span class='text-xs'>${e.message}</span>`;
                document.getElementById('table-body-users').innerHTML = `<tr><td colspan="6" class="p-8 text-center text-red-500">${errorMsg}</td></tr>`;
                if (window.console && window.console.error) console.error('Admin Fetch Error:', e);
            }
        }

        function bukaModalEditUser(userId) {
            const user = allUsersData.find(u => u.id == userId); if(!user) return;
            document.getElementById('editUserIdAdmin').value = user.id; document.getElementById('editUserNama').value = user.nama_lengkap;
            document.getElementById('editUserNik').value = user.nik || ''; document.getElementById('editUserEmail').value = user.email;
            document.getElementById('editUserPeran').value = user.peran; document.getElementById('editUserGender').value = user.jenis_kelamin || 'P';
            document.getElementById('editUserPassword').value = ''; 
            document.getElementById('modalAdminEditUser').classList.remove('hidden'); document.getElementById('modalAdminEditUser').classList.add('flex');
        }

        function tutupModalEditUser() { document.getElementById('modalAdminEditUser').classList.add('hidden'); document.getElementById('modalAdminEditUser').classList.remove('flex'); }

        async function simpanEditUserAdmin(event) {
            event.preventDefault(); const btn = document.getElementById('btnSimpanEditUser');
            const payload = {
                id: document.getElementById('editUserIdAdmin').value, nama_lengkap: document.getElementById('editUserNama').value,
                nik: document.getElementById('editUserNik').value, email: document.getElementById('editUserEmail').value,
                peran: document.getElementById('editUserPeran').value, jenis_kelamin: document.getElementById('editUserGender').value,
                password: document.getElementById('editUserPassword').value
            };
            btn.innerHTML = '<i class="fa-solid fa-spinner fa-spin"></i> Menyimpan...'; btn.disabled = true;

            try {
                const response = await fetch('https://inkola.polkesban.online/api.php?action=update_user', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) });
                const result = await response.json();
                if(result.status === 'success') { showToast('Berhasil', 'Data diperbarui.', 'success'); tutupModalEditUser(); loadAllUsersForAdmin(); } else { showToast('Gagal', result.message, 'danger'); }
            } catch(e) { showToast('Error', 'Gagal menyambung ke server.', 'danger'); } finally { btn.innerHTML = 'Simpan Perubahan'; btn.disabled = false; }
        }

        async function hapusUserAdmin(userId) {
            if(!confirm("Yakin ingin menghapus pengguna ini? Semua data terkait (Chat, Gula Darah) juga akan hilang.")) return;
            try {
                const response = await fetch('https://inkola.polkesban.online/api.php?action=delete_user', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id: userId }) });
                const result = await response.json();
                if(result.status === 'success') { showToast('Berhasil', 'Pengguna dihapus.', 'success'); loadAllUsersForAdmin(); } else { showToast('Gagal', result.message, 'danger'); }
            } catch(e) { showToast('Error', 'Gagal menghapus.', 'danger'); }
        }

        async function tambahPengguna(event) {
            event.preventDefault(); const btn = document.getElementById('btnTambahUser');
            const nama = document.getElementById('addNama').value, email = document.getElementById('addEmail').value, password = document.getElementById('addPassword').value;
            const peran = document.getElementById('addPeran').value, nik = document.getElementById('addNik').value, gender = document.getElementById('addGender').value;
            const originalBtn = btn.innerHTML; btn.innerHTML = '<i class="fa-solid fa-spinner fa-spin"></i> Memproses...'; btn.disabled = true;

            try {
                const response = await fetch('https://inkola.polkesban.online/api.php?action=add_user', {
                    method: 'POST', headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ nama_lengkap: nama, email: email, password: password, peran: peran, nik: nik, jenis_kelamin: gender })
                });
                const result = await response.json();
                if(result.status === 'success') { showToast('Berhasil', result.message, 'success'); document.getElementById('formTambahUser').reset(); switchTabAdmin('view-admin-users', document.getElementById('nav-admin-users')); } 
                else { showToast('Gagal', result.message, 'danger'); }
            } catch (error) { showToast('Error', 'Gagal server.', 'danger'); } finally { btn.innerHTML = originalBtn; btn.disabled = false; }
        }

        // ==========================================
        // FUNGSI UMUM LAINNYA
        // ==========================================
        async function handleLogin(event) {
            event.preventDefault();
            const emailInput = document.getElementById('username').value;
            const passwordInput = document.getElementById('password').value;
            const captchaInput = (document.getElementById('loginCaptchaAnswer')?.value || '').trim();
            if (!captchaInput) {
                showToast('Peringatan', 'Captcha belum diisi.', 'warning');
                try { document.getElementById('loginCaptchaAnswer')?.focus(); } catch (e) {}
                return;
            }
            const btn = document.getElementById('btnLogin'); btn.innerHTML = '<i class="fa-solid fa-spinner fa-spin"></i> Memproses...'; btn.disabled = true;

            try {
                const response = await fetch('https://inkola.polkesban.online/login.php', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ email: emailInput, password: passwordInput, captcha_answer: captchaInput })
                });
                const rawText = await response.text();
                let result;
                try {
                    result = JSON.parse(rawText);
                } catch (e) {
                    console.error('Login response invalid JSON:', rawText);
                    throw new Error('Respon login tidak valid (bukan JSON).');
                }
                if (result.status === 'success') {
                    currentUserId = result.data.id; const role = result.data.peran; const nama = result.data.nama_lengkap;
                    localStorage.setItem('inkola_userId', currentUserId); localStorage.setItem('inkola_userRole', role); localStorage.setItem('inkola_userName', nama);
                    setAuthLastOk();
                    document.getElementById('view-login').classList.add('hidden');
                    setAppRoleUI(role);
                    updateHeaderUserLabel(nama, role);
                    setHeaderUserAvatar(localStorage.getItem('inkola_userFotoUrl'));
                    refreshCurrentUserProfileForHeader();
                    startNotificationLoopsForCurrentUser();
                    
                    if (isPasienRole(role)) {
                        document.getElementById('display-nama-pasien').innerText = nama; document.getElementById('dashboard-pasien').classList.remove('hidden');
                        loadEdukasiData(); loadNersList(); loadTugasPasien();
                        switchTabPasien('view-beranda', null);
                    } else if (isNakesRole(role)) {
                        document.getElementById('display-nama-ners').innerText = nama; document.getElementById('dashboard-ners').classList.remove('hidden'); document.getElementById('dashboard-ners').classList.add('flex');
                        await loadPasienList(); updateOnlineStatus(1); initTinyMCE(); initApiKeyUI(); loadEdukasiDataNers();
                        switchTabNers('view-ners-pantau', null);
                    } else if (isAdminRole(role)) {
                        document.getElementById('display-nama-admin').innerText = nama; document.getElementById('dashboard-admin').classList.remove('hidden'); document.getElementById('dashboard-admin').classList.add('flex');
                        loadAllUsersForAdmin(); 
                        switchTabAdmin('view-admin-users', null);
                    }
                } else {
                    const viewLogin = document.getElementById('view-login');
                    if (viewLogin) viewLogin.classList.remove('hidden');
                    showToast('Gagal', result.message, 'danger');
                    if (result?.captcha_question) {
                        const q = document.getElementById('loginCaptchaQuestion');
                        if (q) q.textContent = result.captcha_question;
                        const a = document.getElementById('loginCaptchaAnswer');
                        if (a) a.value = '';
                    } else {
                        refreshLoginCaptcha();
                    }
                }
            } catch (error) {
                console.error('Error login:', error);
                showToast('Error', (error && error.message) ? error.message : 'Gagal terhubung ke server.', 'danger');
                refreshLoginCaptcha();
            } finally { btn.innerHTML = 'Masuk ke Sistem'; btn.disabled = false; }
        }

        function toggleLoginPassword() {
            const input = document.getElementById('password');
            const icon = document.getElementById('loginPasswordToggleIcon');
            if (!input || !icon) return;
            const isHidden = (input.type === 'password');
            input.type = isHidden ? 'text' : 'password';
            icon.className = isHidden ? 'fa-solid fa-eye-slash' : 'fa-solid fa-eye';
        }

        async function refreshLoginCaptcha() {
            const q = document.getElementById('loginCaptchaQuestion');
            const a = document.getElementById('loginCaptchaAnswer');
            if (q) q.textContent = 'Memuat...';
            if (a) a.value = '';
            try {
                const res = await fetch(`https://inkola.polkesban.online/login.php?action=get_captcha&_=${Date.now()}`, {
                    cache: 'no-store',
                    credentials: 'same-origin'
                });
                const result = await res.json();
                if (result?.status === 'success' && result?.question) {
                    if (q) q.textContent = result.question;
                } else {
                    if (q) q.textContent = 'Captcha tidak tersedia';
                }
            } catch (e) {
                if (q) q.textContent = 'Captcha tidak tersedia';
            }
        }

        async function handleRegister(event) {
            event.preventDefault(); const btn = document.getElementById('btnRegister');
            const nik = document.getElementById('regNik').value, nama = document.getElementById('regNama').value;
            const email = document.getElementById('regEmail').value, gender = document.getElementById('regGender').value, password = document.getElementById('regPassword').value;

            if (nik.length !== 16) { showToast('Peringatan', 'NIK harus 16 angka.', 'warning'); return; }
            const originalBtn = btn.innerHTML; btn.innerHTML = '<i class="fa-solid fa-spinner fa-spin"></i> Memproses...'; btn.disabled = true;

            try {
                const response = await fetch('https://inkola.polkesban.online/api.php?action=add_user', {
                    method: 'POST', headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ nama_lengkap: nama, email: email, password: password, peran: 'pasien', nik: nik, jenis_kelamin: gender })
                });
                const result = await response.json();
                if(result.status === 'success') { showToast('Berhasil', 'Pendaftaran berhasil.', 'success'); document.getElementById('registerForm').reset(); showLogin(); }
                else { showToast('Gagal', result.message, 'danger'); }
            } catch (error) { showToast('Error', 'Gagal server.', 'danger'); } finally { btn.innerHTML = originalBtn; btn.disabled = false; }
        }

        function showRegister() { document.getElementById('view-login').classList.add('hidden'); document.getElementById('view-register').classList.remove('hidden'); }
        function showLogin() {
            document.getElementById('view-register').classList.add('hidden');
            document.getElementById('view-login').classList.remove('hidden');
            refreshLoginCaptcha();
        }
        async function logout() {
            if(isNakesRole(localStorage.getItem('inkola_userRole'))) {
                await updateOnlineStatus(0);
            }
            stopNotificationLoops();
            closeHeaderNotifMenu();
            try {
                await fetch('https://inkola.polkesban.online/login.php?action=logout', { method: 'POST', credentials: 'include' });
            } catch (e) {}
            localStorage.clear();
            const appHeader = document.getElementById('appHeader');
            if (appHeader) appHeader.classList.add('hidden');
            if (typeof closeDrawerMenu === 'function') closeDrawerMenu();
            closeHeaderUserMenu();
            // Sembunyikan semua dashboard
            const dashPasien = document.getElementById('dashboard-pasien');
            if (dashPasien) dashPasien.classList.add('hidden');
            const dashNers = document.getElementById('dashboard-ners');
            if (dashNers) dashNers.classList.add('hidden');
            const dashAdmin = document.getElementById('dashboard-admin');
            if (dashAdmin) dashAdmin.classList.add('hidden');
            // Tampilkan login
            const viewLogin = document.getElementById('view-login');
            if (viewLogin) viewLogin.classList.remove('hidden');
            refreshLoginCaptcha();
        }

        async function updateOnlineStatus(status) {
            if(!currentUserId) return;
            try {
                await fetch('https://inkola.polkesban.online/api.php?action=set_status', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ user_id: currentUserId, is_online: status }) });
                isNersOnline = (status === 1); const btnStatus = document.getElementById('btnStatusNers');
                if(btnStatus) {
                    if(isNersOnline) { btnStatus.innerHTML = '<i class="fa-solid fa-toggle-on text-green-500 text-lg mr-1"></i> Sedang Online'; btnStatus.classList.replace('text-gray-400', 'text-green-600'); }
                    else { btnStatus.innerHTML = '<i class="fa-solid fa-toggle-off text-gray-400 text-lg mr-1"></i> Sedang Offline (Mode AI Aktif)'; btnStatus.classList.replace('text-green-600', 'text-gray-400'); }
                }
            } catch (e) {}
        }
        function toggleOnlineStatus() { updateOnlineStatus(isNersOnline ? 0 : 1); }

        async function loadNersList() {
            try {
                const res = await fetch('https://inkola.polkesban.online/api.php?action=get_users&peran=ners');
                const rawText = await res.text();
                let result;
                try {
                    result = JSON.parse(rawText);
                } catch (e) {
                    console.error('get_users&peran=ners invalid JSON:', rawText);
                    throw new Error('Respon daftar Ners tidak valid.');
                }
                if (result.status === 'success') {
                    const select = document.getElementById('selectNers');
                    if (!select) {
                        console.error('Element #selectNers tidak ditemukan.');
                        return;
                    }
                    select.innerHTML = '';
                    if (result.data.length === 0) { select.innerHTML = '<option value="">Belum ada Ners terdaftar</option>'; return; }
                    result.data.forEach(ners => {
                        let genderLabel = ners.nama_lengkap.toLowerCase().match(/bapak|pak|mas|budi|anton|\(lk\)/) ? 'Lk' : 'Pr';
                        let statusIkon = ners.is_online == 1 ? '🟢' : '⚪';
                        select.insertAdjacentHTML('beforeend', `<option value="${ners.id}" data-nama="${ners.nama_lengkap}" data-online="${ners.is_online}">${statusIkon} ${ners.nama_lengkap} (${genderLabel})</option>`);
                    }); gantiNers(); 
                }
            } catch (error) {
                console.error('Error loadNersList:', error);
                const select = document.getElementById('selectNers');
                if (select) select.innerHTML = '<option value="">Gagal memuat data Ners</option>';
            }
        }

        async function loadPasienList() {
            try {
                const res = await fetch('https://inkola.polkesban.online/api.php?action=get_users&peran=pasien'); const result = await res.json();
                if (result.status === 'success') {
                    globalDataPasien = result.data; 
                    const select = document.getElementById('selectPasien'); const selectEdukasi = document.getElementById('selectPasienEdukasi');
                    select.innerHTML = '<option value="">Memuat data Pasien...</option>';
                    if(selectEdukasi) selectEdukasi.innerHTML = '<option value="ALL">🔊 Publikasikan untuk SEMUA Pasien</option>';
                    if (result.data.length === 0) { select.innerHTML = '<option value="">Belum ada Pasien</option>'; return; }
                    select.innerHTML = '<option value="">Pilih Pasien...</option>';
                    result.data.forEach(pasien => { 
                        let nikTeks = pasien.nik ? ` (NIK: ${pasien.nik})` : '';
                        select.insertAdjacentHTML('beforeend', `<option value="${pasien.id}">${pasien.nama_lengkap}${nikTeks}</option>`); 
                        if(selectEdukasi) selectEdukasi.insertAdjacentHTML('beforeend', `<option value="${pasien.id}">👤 Khusus: ${pasien.nama_lengkap}${nikTeks}</option>`); 
                    });
                    renderPantauPasienTable();
                }
            } catch (error) {}
        }

        async function getLastGulaDarahValue(userId) {
            try {
                const response = await fetch(`https://inkola.polkesban.online/api.php?action=get_gula_darah&user_id=${encodeURIComponent(userId)}`);
                const result = await response.json();
                if (result?.status !== 'success' || !Array.isArray(result.data) || result.data.length === 0) return null;
                const last = result.data[result.data.length - 1];
                const val = Number(last);
                return Number.isFinite(val) ? val : null;
            } catch (e) {
                return null;
            }
        }

        function tindakLanjutPantau(pasienId) {
            const select = document.getElementById('selectPasien');
            if (select) {
                select.value = String(pasienId);
            }
            currentPasienId = String(pasienId);
            switchTabNers('view-ners-chat', document.getElementById('nav-ners-chat'));
            gantiPasien();
        }

        async function renderPantauPasienTable() {
            const tbody = document.getElementById('tablePantauPasien');
            if (!tbody) return;

            const pasienList = Array.isArray(globalDataPasien) ? globalDataPasien : [];
            if (pasienList.length === 0) {
                tbody.innerHTML = '<tr><td colspan="3" class="p-4 text-center text-xs text-gray-400">Belum ada pasien.</td></tr>';
                return;
            }

            tbody.innerHTML = '<tr><td colspan="3" class="p-4 text-center text-xs text-gray-400"><i class="fa-solid fa-spinner fa-spin"></i> Memuat data...</td></tr>';
            const lastValues = await Promise.all(pasienList.map(p => getLastGulaDarahValue(p.id)));

            tbody.innerHTML = '';
            pasienList.forEach((pasien, idx) => {
                const last = lastValues[idx];
                const pasienIdNum = Number(pasien.id);
                if (!Number.isFinite(pasienIdNum)) return;
                const gdHtml = (last === null)
                    ? '<span class="bg-gray-100 text-gray-600 px-3 py-1 rounded-full font-bold">—</span>'
                    : `<span class="bg-alert-warning bg-opacity-20 text-alert-warning px-3 py-1 rounded-full font-bold">${escapeHtml(String(last))} mg/dL</span>`;

                tbody.insertAdjacentHTML('beforeend', `
                    <tr class="border-b border-gray-100 hover:bg-gray-50">
                        <td class="p-4 font-bold text-gray-800">${escapeHtml(pasien.nama_lengkap || '-')}</td>
                        <td class="p-4">${gdHtml}</td>
                        <td class="p-4"><button onclick="tindakLanjutPantau(${pasienIdNum})" class="bg-medical-100 text-medical-700 px-4 py-2 rounded-lg font-bold hover:bg-medical-200 transition">Tindak Lanjut</button></td>
                    </tr>
                `);
            });
        }

        function gantiNers() {
            const select = document.getElementById('selectNers'); if(!select.value) return; currentNersId = select.value;
            const selectedOption = select.options[select.selectedIndex]; activeNersName = selectedOption.getAttribute('data-nama');
            const isOnline = selectedOption.getAttribute('data-online') == "1";
            isSelectedNersOnline = isOnline;

            // Ganti Ners: batalkan auto-reply AI yang tertunda + bersihkan indikator
            if (pendingAIReplyTimer) { clearTimeout(pendingAIReplyTimer); pendingAIReplyTimer = null; }
            clearAIWaitNote();
            const statusIndicator = document.getElementById('statusIndicatorNers');
            if(statusIndicator) {
                if(isOnline) { statusIndicator.innerHTML = '<i class="fa-solid fa-circle text-[10px] mr-1 text-green-500"></i> Ners Sedang Online'; statusIndicator.classList.replace('text-gray-500', 'text-green-600'); }
                else { statusIndicator.innerHTML = '<i class="fa-solid fa-circle text-[10px] mr-1 text-gray-400"></i> Ners Sedang Offline (Mode AI Aktif)'; statusIndicator.classList.replace('text-green-600', 'text-gray-500'); }
            }
            lastChatCount = 0; document.getElementById('chatContainerPasien').innerHTML = ''; loadChatPasien();
        }

        function gantiPasien() {
            const select = document.getElementById('selectPasien'); if(!select.value) return; 
            currentPasienId = select.value; lastChatCount = 0; 
            document.getElementById('chatContainerNers').innerHTML = ''; loadChatNers();
            loadGulaDarahNers();
            loadSkriningGigiNers();
            if(!document.getElementById('modalKelolaTugas').classList.contains('hidden')) {
                loadTugasNers(); document.getElementById('labelTugasPasienName').innerText = `Pasien: ${select.options[select.selectedIndex].text}`;
            }
            applyNersPanelVisibility();
        }

        function getNersPanelHidden(key) {
            return localStorage.getItem(`inkola_ners_panel_hidden_${String(key || '')}`) === '1';
        }

        function setNersPanelHidden(key, hidden) {
            // Prevent hiding both main columns (chat + clinical) at once
            if (hidden && (key === 'chat' || key === 'clinical')) {
                const otherKey = (key === 'chat') ? 'clinical' : 'chat';
                if (getNersPanelHidden(otherKey)) {
                    showToast('Peringatan', 'Minimal satu panel harus tampil.', 'warning');
                    return;
                }
            }
            localStorage.setItem(`inkola_ners_panel_hidden_${String(key || '')}`, hidden ? '1' : '0');
            applyNersPanelVisibility();
        }

        function toggleNersPanelSection(key) {
            setNersPanelHidden(key, !getNersPanelHidden(key));
        }

        function applyNersPanelVisibility() {
            const grid = document.getElementById('nersChatGrid');
            const chatPanel = document.getElementById('nersChatPanel');
            const clinicalPanel = document.getElementById('nersClinicalPanel');
            const bsBody = document.getElementById('nersBloodSugarBody');
            const dentalBody = document.getElementById('nersDentalBody');

            const chatHidden = getNersPanelHidden('chat');
            const clinicalHidden = getNersPanelHidden('clinical');
            const bsHidden = getNersPanelHidden('bloodsugar');
            const dentalHidden = getNersPanelHidden('dental');

            if (chatPanel) chatPanel.classList.toggle('hidden', chatHidden);
            if (clinicalPanel) clinicalPanel.classList.toggle('hidden', clinicalHidden);
            const twoCols = (!chatHidden && !clinicalHidden);
            if (grid) grid.classList.toggle('lg:grid-cols-2', twoCols);
            if (bsBody) bsBody.classList.toggle('hidden', bsHidden);
            if (dentalBody) dentalBody.classList.toggle('hidden', dentalHidden);

            const setText = (id, text) => {
                const el = document.getElementById(id);
                if (el) el.textContent = text;
            };

            setText('btnToggleNersBloodSugar', bsHidden ? 'Lihat' : 'Tutup');
            setText('btnToggleNersDental', dentalHidden ? 'Lihat' : 'Tutup');
            setText('btnToggleNersChatPanel', chatHidden ? 'Buka Chat' : 'Tutup Chat');
            setText('btnToggleNersChatFromClinical', chatHidden ? 'Buka Chat' : 'Tutup Chat');
            setText('btnToggleNersClinicalPanel', clinicalHidden ? 'Buka Panel Klinis' : 'Tutup Panel Klinis');
            setText('btnToggleNersClinicalFromChat', clinicalHidden ? 'Buka Panel Klinis' : 'Tutup Panel Klinis');
        }

        function switchTabPasien(viewId, element) {
            document.querySelectorAll('.view-pasien').forEach(view => { view.classList.remove('block', 'flex'); view.classList.add('hidden'); });
            clearInterval(chatPollingInterval); 
            const targetView = document.getElementById(viewId);
            if (!targetView) return;
            if(viewId === 'view-beranda') { loadTugasPasien(); initChart('bloodSugarChartHome', 'last-gd-value-home'); }
            if(viewId === 'view-pantau') { initChart('bloodSugarChart', 'last-gd-value'); loadGulaDarahPasien(); toggleSkriningGigiFollowups(); loadSkriningGigiPasien(); }
            if(viewId === 'view-chat') { targetView.classList.remove('hidden'); targetView.classList.add('flex'); if(currentNersId) loadChatPasien(); chatPollingInterval = setInterval(() => { if(currentNersId) loadChatPasien(); }, 3000); }
            else if(viewId === 'view-edukasi') { targetView.classList.remove('hidden'); targetView.classList.add('block'); loadEdukasiData(); }
            else { targetView.classList.remove('hidden'); targetView.classList.add('block'); }
            document.querySelectorAll('.nav-pasien').forEach(nav => { nav.classList.remove('text-medical-600'); nav.classList.add('text-gray-400'); });
            if(element) { element.classList.remove('text-gray-400'); element.classList.add('text-medical-600'); }
        }

        function switchTabNers(viewId, element) {
            document.querySelectorAll('.view-ners').forEach(view => { view.classList.remove('block', 'flex'); view.classList.add('hidden'); });
            clearInterval(chatPollingInterval); const targetView = document.getElementById(viewId);
            if(viewId === 'view-ners-chat') {
                targetView.classList.remove('hidden');
                targetView.classList.add('flex');
                applyNersPanelVisibility();
                if(currentPasienId) { loadChatNers(); loadGulaDarahNers(); loadSkriningGigiNers(); }
                chatPollingInterval = setInterval(() => { if(currentPasienId) loadChatNers(); }, 3000);
            }
            else {
                targetView.classList.remove('hidden');
                targetView.classList.add('block');
                if(viewId === 'view-ners-edukasi') {
                    hideEdukasiEditor();
                    loadEdukasiDataNers();
                    setTimeout(() => { window.dispatchEvent(new Event('resize')); }, 100);
                }
                if(viewId === 'view-ners-pantau') { renderPantauPasienTable(); }
            }
            document.querySelectorAll('.nav-ners').forEach(nav => { nav.classList.remove('bg-medical-50', 'text-medical-700', 'text-purple-600', 'bg-purple-50', 'text-yellow-600', 'bg-yellow-50'); nav.classList.add('text-gray-500'); });
            if(element) { element.classList.remove('text-gray-500'); if(element.id === 'nav-ners-edukasi') { element.classList.add('bg-purple-50', 'text-purple-600'); } else if(element.id === 'nav-ners-pengaturan') { element.classList.add('bg-yellow-50', 'text-yellow-600'); } else { element.classList.add('bg-medical-50', 'text-medical-700'); } }
        }

        async function initChart(canvasId = 'bloodSugarChart', lastValueId = 'last-gd-value') {
            if (!currentUserId) return;
            try {
                const response = await fetch(`https://inkola.polkesban.online/api.php?action=get_gula_darah&user_id=${currentUserId}`); const result = await response.json();
                let labels = ['Sen', 'Sel', 'Rab', 'Kam', 'Jum', 'Sab', 'Min']; let dataGrafik = [0, 0, 0, 0, 0, 0, 0];
                if (result.status === 'success' && result.data && result.data.length > 0) {
                    labels = result.labels; dataGrafik = result.data;
                    const lastEl = document.getElementById(lastValueId);
                    if (lastEl) lastEl.innerText = dataGrafik[dataGrafik.length-1];
                }
                const canvas = document.getElementById(canvasId); if (!canvas) return;
                if (chartInstances[canvasId]) chartInstances[canvasId].destroy();
                chartInstances[canvasId] = new Chart(canvas.getContext('2d'), {
                    type: 'line',
                    data: { labels: labels, datasets: [{ label: 'Gula Darah', data: dataGrafik, borderColor: '#0284c7', backgroundColor: 'rgba(2, 132, 199, 0.1)', borderWidth: 3, pointBackgroundColor: '#0284c7', fill: true, tension: 0.3 }] },
                    options: { responsive: true, plugins: { legend: { display: false } }, scales: { y: { min: 80, suggestedMax: 160 } } }
                });
            } catch (error) {}
        }

        async function simpanGD(event) {
            event.preventDefault(); const btn = document.getElementById('btnSimpanGD'); const input = document.getElementById('inputGD'); const nilaiGD = input.value;
            btn.innerHTML = 'Menyimpan...'; btn.disabled = true;
            try {
                const response = await fetch('https://inkola.polkesban.online/api.php?action=save_gula_darah', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ user_id: currentUserId, nilai: nilaiGD }) });
                const result = await response.json();
                if(result.status === 'success') {
                    showToast('Berhasil', `Data dicatat.`, 'success');
                    input.value = '';
                    switchTabPasien('view-pantau', null);
                    initChart('bloodSugarChartHome', 'last-gd-value-home');
                    loadGulaDarahPasien();
                }
            } catch (error) {} finally { btn.innerHTML = 'Simpan Data'; btn.disabled = false; }
        }

        // ==========================================
        // FITUR: ANALISIS AI GULA DARAH + VERIFIKASI NERS
        // ==========================================

        let bloodSugarAiRecordPasien = null;

        function getBloodSugarAiResult(aiObj) {
            if (!aiObj || typeof aiObj !== 'object') return null;
            return (aiObj && typeof aiObj === 'object' && aiObj.result && typeof aiObj.result === 'object') ? aiObj.result : aiObj;
        }

        function getNersReviewStatusDisplay(statusRaw) {
            const status = String(statusRaw || '').toLowerCase().trim();
            if (status === 'verified') return { label: 'Terverifikasi (Ners)', cls: 'bg-green-100 text-green-800 border-green-200' };
            if (status === 'draft') return { label: 'Draft (belum diverifikasi)', cls: 'bg-yellow-100 text-yellow-800 border-yellow-200' };
            return { label: 'Belum diverifikasi', cls: 'bg-gray-100 text-gray-700 border-gray-200' };
        }

        function extractBloodSugarReviewHtml(rec) {
            const wrapper = rec?.ai_review;
            const result = (wrapper && typeof wrapper === 'object' && wrapper.result && typeof wrapper.result === 'object') ? wrapper.result : null;
            const html = result?.review_html ? String(result.review_html) : '';
            return html ? sanitizeTinyHtml(html) : '';
        }

        function extractBloodSugarReviewText(rec) {
            const wrapper = rec?.ai_review;
            const result = (wrapper && typeof wrapper === 'object' && wrapper.result && typeof wrapper.result === 'object') ? wrapper.result : null;
            const txt = result?.review_text ? String(result.review_text) : '';
            return String(txt || '').trim();
        }

        function buildBloodSugarVerificationMetaFromRecord(rec) {
            if (!rec || typeof rec !== 'object') return null;
            const status = rec?.ai_review_status || '';
            const disp = getNersReviewStatusDisplay(status);
            return {
                status: String(status || ''),
                label: disp.label,
                cls: disp.cls,
                reviewed_at: rec?.ai_reviewed_at || '',
                reviewed_by: rec?.ai_reviewed_by,
                reviewed_by_name: rec?.ai_reviewed_by_name || null
            };
        }

        function getBloodSugarAiSavedAtFromRecord(rec) {
            if (!rec || typeof rec !== 'object') return '';
            const wrapper = rec.ai;
            const savedAt = (wrapper && typeof wrapper === 'object' && wrapper.saved_at) ? wrapper.saved_at : '';
            if (savedAt) return String(savedAt);
            if (rec.ai_updated_at) return String(rec.ai_updated_at);
            return '';
        }

        function getBloodSugarVerifiedAtFromRecord(rec) {
            if (!rec || typeof rec !== 'object') return '';
            const status = String(rec.ai_review_status || '').toLowerCase().trim();
            if (status !== 'verified') return '';
            return rec.ai_reviewed_at ? String(rec.ai_reviewed_at) : '';
        }

        function buildBloodSugarAcceptanceLocalKey(rec) {
            const uid = rec?.user_id;
            if (!uid) return '';
            const aiSavedAt = getBloodSugarAiSavedAtFromRecord(rec) || 'unknown';
            const verifiedAt = getBloodSugarVerifiedAtFromRecord(rec) || 'unverified';
            return `inkola_gd_selfcare_accepted_${uid}_${aiSavedAt}_${verifiedAt}`;
        }

        function getBloodSugarSelfCareAcceptanceState(rec) {
            const currentAiSavedAt = getBloodSugarAiSavedAtFromRecord(rec);
            const currentVerifiedAt = getBloodSugarVerifiedAtFromRecord(rec);
            const acceptedAiSavedAt = rec?.selfcare_tasks_accepted_ai_saved_at ? String(rec.selfcare_tasks_accepted_ai_saved_at) : '';
            const acceptedVerifiedAt = rec?.selfcare_tasks_accepted_verified_at ? String(rec.selfcare_tasks_accepted_verified_at) : '';
            const acceptedLocalKey = buildBloodSugarAcceptanceLocalKey(rec);
            const acceptedLocal = acceptedLocalKey ? (localStorage.getItem(acceptedLocalKey) === '1') : false;

            const acceptedForThisAi = !!acceptedAiSavedAt && !!currentAiSavedAt && (acceptedAiSavedAt === currentAiSavedAt);
            const hasNewVerification = !!currentVerifiedAt && (!acceptedVerifiedAt || isLaterSqlDateTime(currentVerifiedAt, acceptedVerifiedAt));
            const disabled = (acceptedForThisAi && !hasNewVerification) || acceptedLocal;
            return {
                disabled,
                currentAiSavedAt,
                currentVerifiedAt,
                acceptedAiSavedAt,
                acceptedVerifiedAt,
                acceptedLocalKey
            };
        }

        async function saveBloodSugarSelfCareAcceptanceToServer(userId, aiSavedAt, verifiedAt) {
            const response = await fetch('https://inkola.polkesban.online/api.php?action=save_gula_darah_selfcare_accept', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    user_id: parseInt(userId, 10),
                    accepted_ai_saved_at: aiSavedAt || null,
                    accepted_verified_at: verifiedAt || null
                })
            });
            const txt = await response.text();
            let res;
            try { res = txt ? JSON.parse(txt) : {}; } catch { res = { rawText: txt }; }
            if (!response.ok || res?.status !== 'success') throw new Error(res?.message || 'Gagal menyimpan status persetujuan.');
            return res?.data?.record || null;
        }

        async function acceptBloodSugarSelfCareToTasks() {
            if (!currentUserId) return showToast('Peringatan', 'Sesi tidak valid.', 'warning');

            const rec = bloodSugarAiRecordPasien;
            if (!rec?.ai) return showToast('Info', 'Belum ada analisis AI gula darah.', 'warning');

            const ai = getBloodSugarAiResult(rec.ai) || {};
            const selfCare = Array.isArray(ai.asuhan_mandiri_pasien)
                ? ai.asuhan_mandiri_pasien
                : (Array.isArray(ai.anjuran) ? ai.anjuran : []);
            if (!selfCare.length) return showToast('Info', 'Tidak ada asuhan mandiri untuk dijadikan tugas.', 'warning');

            const acceptance = getBloodSugarSelfCareAcceptanceState(rec);
            if (acceptance.disabled) {
                showToast('Info', 'Rencana ini sudah dijadikan tugas harian.', 'warning');
                return;
            }

            const truncateText = (text, maxChars) => {
                const s = String(text || '').replace(/\s+/g, ' ').trim();
                if (!s) return '';
                if (s.length <= maxChars) return s;
                return s.slice(0, Math.max(0, maxChars - 1)).trimEnd() + '…';
            };

            const toTaskTitle = (item) => {
                const s = String(item || '').trim();
                if (!s) return '';
                const first = s.split(/(?<=[.!?])\s+|\n+/)[0] || s;
                return truncateText(first, 120);
            };

            const times = ['07:00', '12:00', '19:00'];
            try {
                for (let i = 0; i < selfCare.length; i++) {
                    const fullText = String(selfCare[i] || '').trim();
                    if (!fullText) continue;
                    const nama = toTaskTitle(fullText);
                    const waktu = times[i % times.length];
                    const resp = await fetch('https://inkola.polkesban.online/api.php?action=save_tugas', {
                        method: 'POST',
                        headers: { 'Content-Type': 'application/json' },
                        body: JSON.stringify({
                            user_id: currentUserId,
                            jenis: 'gula_darah',
                            nama_tugas: nama,
                            deskripsi: truncateText(`Dari analisis gula darah: ${fullText}`, 900),
                            waktu_tugas: waktu
                        })
                    });
                    const json = await resp.json();
                    if (json?.status !== 'success') throw new Error(json?.message || 'Gagal menambahkan tugas.');
                }

                const nowSql = new Date().toISOString().slice(0, 19).replace('T', ' ');
                const aiSavedAt = acceptance.currentAiSavedAt || nowSql;
                const verifiedAt = acceptance.currentVerifiedAt || null;

                try {
                    await saveBloodSugarSelfCareAcceptanceToServer(parseInt(currentUserId, 10), aiSavedAt, verifiedAt);
                } catch (e) {
                    console.warn('Gagal simpan persetujuan gula darah ke server, fallback lokal.', e);
                }

                const localKey = acceptance.acceptedLocalKey || buildBloodSugarAcceptanceLocalKey(rec);
                if (localKey) localStorage.setItem(localKey, '1');

                rec.selfcare_tasks_accepted_at = nowSql;
                rec.selfcare_tasks_accepted_ai_saved_at = aiSavedAt;
                rec.selfcare_tasks_accepted_verified_at = verifiedAt;

                if (typeof loadTugasPasien === 'function') loadTugasPasien();
                try { await loadGulaDarahPasien(); } catch { /* ignore */ }
                showToast('Berhasil', 'Asuhan mandiri ditambahkan ke Tugas Harian (Beranda).', 'success');
            } catch (e) {
                console.error(e);
                showToast('Gagal', e?.message || 'Tidak dapat menyimpan tugas.', 'danger');
            }
        }

        function renderAiBloodSugarAnalysis(containerEl, aiWrapper, opts) {
            if (!containerEl) return;
            if (!aiWrapper || typeof aiWrapper !== 'object') {
                containerEl.innerHTML = '<div class="text-xs text-gray-500">Belum ada analisis AI gula darah.</div>';
                return;
            }

            const verification = opts?.verification || null;
            const reviewHtml = opts?.reviewHtml ? sanitizeTinyHtml(opts.reviewHtml) : '';
            const verifierName = verification?.reviewed_by_name ? String(verification.reviewed_by_name).trim() : '';
            const showVerificationHeader = (opts && Object.prototype.hasOwnProperty.call(opts, 'showVerificationHeader'))
                ? !!opts.showVerificationHeader
                : true;

            const verificationHtml = (verification && showVerificationHeader)
                ? `<div class="mb-2 flex items-center justify-between gap-2">
                        <div class="inline-flex items-center gap-2">
                            <span class="text-[11px] font-bold px-2 py-1 rounded-lg border ${escapeHtml(verification.cls || '')}">${escapeHtml(verification.label || '')}</span>
                            ${verifierName ? `<span class="text-[11px] text-gray-500">Oleh: <b>${escapeHtml(verifierName)}</b></span>` : ''}
                            ${verification.reviewed_at ? `<span class="text-[11px] text-gray-500">${escapeHtml(verification.reviewed_at)}</span>` : ''}
                        </div>
                   </div>`
                : '';

            const reviewBoxHtml = reviewHtml
                ? `<div class="mb-3 bg-white border border-gray-200 rounded-xl p-3">
                        <div class="font-bold text-gray-800">${escapeHtml(String(verification?.status || '').toLowerCase().trim() === 'draft' ? 'Ringkasan Draft (Belum Diverifikasi)' : 'Ringkasan Terverifikasi Ners')}</div>
                        <div class="mt-2 text-sm text-gray-700">${reviewHtml}</div>
                   </div>`
                : '';

            const ai = getBloodSugarAiResult(aiWrapper) || {};
            const ringkasan = String(ai.ringkasan || '').trim();
            const pola = Array.isArray(ai.pola) ? ai.pola : [];
            const selfCare = Array.isArray(ai.asuhan_mandiri_pasien) ? ai.asuhan_mandiri_pasien : [];
            const anjuran = Array.isArray(ai.anjuran) ? ai.anjuran : [];
            const selfCareFallback = selfCare.length ? selfCare : anjuran;
            const redFlags = Array.isArray(ai.red_flags) ? ai.red_flags : [];
            const catatanAman = String(ai.catatan_aman || '').trim();

            const list = (arr) => arr.length ? `<ul class="list-disc pl-5 space-y-1">${arr.map(x => `<li>${escapeHtml(String(x || ''))}</li>`).join('')}</ul>` : '<div class="text-xs text-gray-500">(Tidak ada)</div>';

            const isPasienView = containerEl?.id === 'bloodSugarAiOutput';
            const recForAccept = opts?.record || (isPasienView ? bloodSugarAiRecordPasien : null);
            const acceptBtnHtml = (() => {
                if (!(isPasienView && selfCareFallback.length && recForAccept)) return '';
                const acceptance = getBloodSugarSelfCareAcceptanceState(recForAccept);
                const disabled = !!acceptance.disabled;
                const baseCls = 'mt-3 w-full text-xs font-bold text-white bg-medical-600 px-3 py-3 rounded-xl transition';
                const cls = disabled ? (baseCls + ' opacity-50 cursor-not-allowed') : (baseCls + ' hover:bg-medical-700');
                const label = disabled ? 'Sudah Disetujui' : 'Setuju → Jadikan Tugas Harian';
                return `
                    <button id="btnAcceptBloodSugarSelfCare" type="button" onclick="acceptBloodSugarSelfCareToTasks()" class="${cls}" ${disabled ? 'disabled' : ''}>${escapeHtml(label)}</button>
                    <div class="text-[11px] text-gray-500 mt-2">Saat Anda setuju, rencana asuhan mandiri akan ditambahkan ke checklist tugas harian di Beranda.</div>
                `;
            })();

            containerEl.innerHTML = [
                verificationHtml,
                reviewBoxHtml,
                ringkasan ? `<div class="bg-gray-50 border border-gray-200 rounded-xl p-3"><div class="font-bold text-gray-800">Ringkasan</div><div class="mt-2 text-sm text-gray-700">${escapeHtml(ringkasan)}</div></div>` : '',
                `<div class="mt-3 bg-gray-50 border border-gray-200 rounded-xl p-3"><div class="font-bold text-gray-800">Pola/Interpretasi</div><div class="mt-2 text-sm text-gray-700">${list(pola)}</div></div>`,
                `<div class="mt-3 bg-gray-50 border border-gray-200 rounded-xl p-3"><div class="font-bold text-gray-800">Asuhan Mandiri Pasien</div><div class="mt-2 text-sm text-gray-700">${list(selfCareFallback)}</div>${acceptBtnHtml}</div>`,
                `<div class="mt-3 bg-gray-50 border border-gray-200 rounded-xl p-3"><div class="font-bold text-gray-800">Red Flags</div><div class="mt-2 text-sm text-gray-700">${redFlags.length ? `<ul class="list-disc pl-5 space-y-1">${redFlags.map(x => `<li class=\"text-red-600\">${escapeHtml(String(x || ''))}</li>`).join('')}</ul>` : '<div class="text-xs text-gray-500">(Tidak ada)</div>'}</div></div>`,
                catatanAman ? `<div class="mt-3 text-xs text-gray-500">${escapeHtml(catatanAman)}</div>` : ''
            ].filter(Boolean).join('');
        }

        function formatBloodSugarAiReviewHtmlFromAi(aiWrapper) {
            const ai = getBloodSugarAiResult(aiWrapper);
            if (!ai || typeof ai !== 'object') return '';
            const ringkasan = String(ai.ringkasan || '').trim();
            const pola = Array.isArray(ai.pola) ? ai.pola : [];
            const selfCare = Array.isArray(ai.asuhan_mandiri_pasien) ? ai.asuhan_mandiri_pasien : [];
            const anjuran = Array.isArray(ai.anjuran) ? ai.anjuran : [];
            const selfCareFallback = selfCare.length ? selfCare : anjuran;
            const redFlags = Array.isArray(ai.red_flags) ? ai.red_flags : [];

            const list = (arr) => arr.length ? `<ul>${arr.map(x => `<li>${escapeHtml(String(x || ''))}</li>`).join('')}</ul>` : '<p>(Tidak ada)</p>';
            return [
                '<h3>Ringkasan Klinis (Untuk Diverifikasi Ners)</h3>',
                ringkasan ? `<p><strong>Ringkasan:</strong> ${escapeHtml(ringkasan)}</p>` : '',
                '<h4>Pola/Interpretasi</h4>',
                list(pola),
                '<h4>Asuhan Mandiri Pasien</h4>',
                list(selfCareFallback),
                '<h4>Red Flags</h4>',
                redFlags.length ? `<ul>${redFlags.map(x => `<li>${escapeHtml(String(x || ''))}</li>`).join('')}</ul>` : '<p>(Tidak ada)</p>'
            ].filter(Boolean).join('\n');
        }

        async function fetchBloodSugarSeries(userId) {
            const uid = parseInt(userId, 10);
            if (!uid) return { values: [], labels: [], last_at: null };
            try {
                const response = await fetch(`https://inkola.polkesban.online/api.php?action=get_gula_darah&user_id=${encodeURIComponent(uid)}`);
                const result = await response.json();
                const values = (result?.status === 'success' && Array.isArray(result.data)) ? result.data : [];
                const labels = (result?.status === 'success' && Array.isArray(result.labels)) ? result.labels : [];
                const last_at = result?.meta?.last_at || null;
                return { values, labels, last_at };
            } catch (e) {
                return { values: [], labels: [], last_at: null };
            }
        }

        async function fetchBloodSugarAiRecord(userId) {
            const uid = parseInt(userId, 10);
            if (!uid) return null;
            try {
                const res = await fetch(`https://inkola.polkesban.online/api.php?action=get_gula_darah_ai&user_id=${encodeURIComponent(uid)}`);
                const result = await res.json();
                if (result?.status !== 'success') return null;
                return result.data || null;
            } catch (e) {
                return null;
            }
        }

        function isBloodSugarAiUpToDate(aiRec, lastAt) {
            const a = aiRec?.ai_source_last_at ? String(aiRec.ai_source_last_at) : '';
            const b = lastAt ? String(lastAt) : '';
            if (!a || !b) return false;
            return a === b;
        }

        function setBloodSugarAiButtonState(btn, enabled, labelEnabled = 'Buat Analisis AI', labelDisabled = 'Sudah Dianalisis') {
            if (!btn) return;
            btn.disabled = !enabled;
            btn.textContent = enabled ? labelEnabled : labelDisabled;
            btn.classList.toggle('opacity-50', !enabled);
            btn.classList.toggle('cursor-not-allowed', !enabled);
        }

        async function loadGulaDarahPasien() {
            const out = document.getElementById('bloodSugarAiOutput');
            const titleEl = document.getElementById('bloodSugarAiTitle');
            const statusEl = document.getElementById('bloodSugarAiStatus');
            const btn = document.getElementById('btnGenerateBloodSugarAI');
            if (!out || !btn) return;
            if (!currentUserId) return;

            const series = await fetchBloodSugarSeries(currentUserId);
            const aiRec = await fetchBloodSugarAiRecord(currentUserId);
            bloodSugarAiRecordPasien = aiRec;
            const hasValues = Array.isArray(series.values) && series.values.length > 0;

            if (!hasValues) {
                bloodSugarAiRecordPasien = null;
                if (titleEl) titleEl.textContent = 'Analisis AI Gula Darah (Sementara)';
                if (statusEl) statusEl.innerHTML = '';
                out.innerHTML = '<div class="text-xs text-gray-500">Catat gula darah terlebih dahulu untuk mendapatkan analisis.</div>';
                btn.classList.add('hidden');
                return;
            }

            btn.classList.remove('hidden');
            const upToDate = isBloodSugarAiUpToDate(aiRec, series.last_at);
            setBloodSugarAiButtonState(btn, !upToDate, 'Buat Analisis AI', 'Sudah Dianalisis (isi data baru)');

            const verification = buildBloodSugarVerificationMetaFromRecord(aiRec);
            const verified = String(verification?.status || '').toLowerCase().trim() === 'verified';
            if (titleEl) titleEl.textContent = verified ? 'Hasil Analisis Gula Darah' : 'Analisis AI Gula Darah (Sementara)';

            if (statusEl && verification) {
                statusEl.innerHTML = `<span class="inline-flex items-center gap-2 text-[11px] font-bold px-2 py-1 rounded-lg border ${escapeHtml(verification.cls || '')}">${escapeHtml(verification.label || '')}</span>`;
            }

            const reviewHtml = verified ? extractBloodSugarReviewHtml(aiRec) : '';
            if (!aiRec?.ai) {
                out.innerHTML = '<div class="text-xs text-gray-500">Belum ada analisis AI gula darah.</div>';
                return;
            }

            // Status badge sudah ditampilkan di area header card (#bloodSugarAiStatus)
            renderAiBloodSugarAnalysis(out, aiRec.ai, { verification, reviewHtml, showVerificationHeader: false, record: aiRec });
        }

        async function generateBloodSugarAiForPasien() {
            if (!currentUserId) return;

            const btn = document.getElementById('btnGenerateBloodSugarAI');
            const out = document.getElementById('bloodSugarAiOutput');
            const original = btn?.textContent;
            if (btn) { btn.disabled = true; btn.textContent = 'Menganalisis...'; }
            if (out) out.innerHTML = '<div class="text-xs text-gray-500"><i class="fa-solid fa-spinner fa-spin"></i> AI sedang menganalisis...</div>';

            try {
                const series = await fetchBloodSugarSeries(currentUserId);
                if (!series.values.length) throw new Error('Belum ada data gula darah.');

                const existing = await fetchBloodSugarAiRecord(currentUserId);
                if (existing && isBloodSugarAiUpToDate(existing, series.last_at)) {
                    showToast('Info', 'Analisis sudah ada. Isi gula darah baru untuk analisis berikutnya.', 'warning');
                    await loadGulaDarahPasien();
                    return;
                }

                const prompt = `Buat analisis singkat berbasis catatan gula darah 7 hari terakhir (mg/dL).\n` +
                    `ATURAN: Ini analisis pendukung (bukan diagnosis pasti). Fokus pada tren, kemungkinan hipoglikemia/hiperglikemia, dan edukasi self-care.\n` +
                    `DATA (berurutan dari lama ke terbaru):\n` +
                    `Tanggal: ${series.labels.join(', ')}\n` +
                    `Nilai: ${series.values.join(', ')}\n\n` +
                    `ATURAN OUTPUT: WAJIB MURNI JSON TANPA MARKDOWN dengan schema:\n` +
                    `{\n` +
                    `  "ringkasan": "...",\n` +
                    `  "pola": ["..."],\n` +
                    `  "asuhan_mandiri_pasien": ["..."],\n` +
                    `  "anjuran": ["..."],\n` +
                    `  "red_flags": ["..."],\n` +
                    `  "catatan_aman": "..."\n` +
                    `}`;

                const { lite, liteFallback } = (() => {
                    const m = getAIModels();
                    return { lite: m.lite, liteFallback: (m.edukasiFallback || m.lite) };
                })();

                const result = await geminiGenerateJsonWithFallback(lite, liteFallback, prompt);
                const text = extractCandidateText(result);
                const aiObj = tryParseJsonLoose(text) || { raw_text: text };

                const response = await fetch('https://inkola.polkesban.online/api.php?action=save_gula_darah_ai', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ user_id: currentUserId, ai: aiObj, ai_model: lite })
                });
                const res = await response.json();
                if (!response.ok || res?.status !== 'success') throw new Error(res?.message || 'Gagal menyimpan analisis AI gula darah.');

                await loadGulaDarahPasien();
                showToast('Berhasil', 'Analisis AI gula darah tersimpan.', 'success');
            } catch (e) {
                console.error(e);
                showToast('Gagal', e?.message || 'Tidak dapat memproses AI.', 'danger');
                if (out) out.innerHTML = '<div class="text-xs text-red-500">Gagal membuat analisis AI gula darah.</div>';
            } finally {
                if (btn) { btn.disabled = false; btn.textContent = original || 'Buat Analisis AI'; }
            }
        }

        async function loadGulaDarahNers() {
            const card = document.getElementById('nersBloodSugarCard');
            const aiBox = document.getElementById('nersBloodSugarAiBox');
            if (!card || !aiBox) return;
            if (!currentPasienId) {
                card.classList.add('hidden');
                card.innerHTML = '';
                aiBox.classList.add('hidden');
                aiBox.innerHTML = '';
                return;
            }

            card.classList.remove('hidden');
            card.innerHTML = '<div class="text-xs text-gray-400 text-center"><i class="fa-solid fa-spinner fa-spin"></i> Memuat gula darah...</div>';
            aiBox.classList.remove('hidden');
            aiBox.innerHTML = '<div class="text-xs text-gray-400 text-center"><i class="fa-solid fa-spinner fa-spin"></i> Memuat analisis...</div>';

            try {
                const series = await fetchBloodSugarSeries(currentPasienId);
                const aiRec = await fetchBloodSugarAiRecord(currentPasienId);
                const hasValues = Array.isArray(series.values) && series.values.length > 0;

                if (!hasValues) {
                    card.innerHTML = '<div class="text-xs text-gray-500">Belum ada catatan gula darah pasien ini.</div>';
                    aiBox.innerHTML = '<div class="text-xs text-gray-500">Belum ada analisis AI gula darah.</div>';
                    return;
                }

                // Notifikasi input data baru (pasien) untuk Nakes
                try {
                    const lastAt = series.last_at ? String(series.last_at) : '';
                    if (lastAt) {
                        const k = `inkola_seen_gd_lastat_${String(currentPasienId)}`;
                        const prev = localStorage.getItem(k) || '';
                        if (prev && prev !== lastAt) {
                            pushNotification('Data Baru', 'Ada input gula darah baru dari pasien.', { metaKey: `${k}_${lastAt}`, device: true, action: { type: 'ners_panel', pasienId: String(currentPasienId), panel: 'bloodsugar' } });
                        }
                        localStorage.setItem(k, lastAt);
                    }
                } catch (e) {}

                const role = localStorage.getItem('inkola_userRole');
                const canReview = isNakesRole(role) || isAdminRole(role);

                const lastVal = series.values[series.values.length - 1];
                const lastLabel = series.labels[series.labels.length - 1] || '-';
                const upToDate = isBloodSugarAiUpToDate(aiRec, series.last_at);
                const aiBtnCls = upToDate
                    ? 'text-xs font-bold text-white bg-purple-600 px-3 py-2 rounded-xl transition opacity-50 cursor-not-allowed'
                    : 'text-xs font-bold text-white bg-purple-600 px-3 py-2 rounded-xl hover:bg-purple-700 transition';

                card.innerHTML = `
                    <div class="flex items-start justify-between gap-3">
                        <div class="flex-1">
                            <div class="font-bold text-gray-800">Gula Darah (7 hari)</div>
                            <div class="text-xs text-gray-500 mt-1">Terakhir: <b>${escapeHtml(String(lastVal))} mg/dL</b> (${escapeHtml(String(lastLabel))})</div>
                            <div class="text-[11px] text-gray-500 mt-1">Nilai: ${escapeHtml(series.values.join(', '))} mg/dL</div>
                        </div>
                        <div class="flex gap-2">
                            <button type="button" onclick="generateBloodSugarAiForNers()" class="${aiBtnCls}" ${upToDate ? 'disabled' : ''}>AI</button>
                        </div>
                    </div>
                `;

                const verification = buildBloodSugarVerificationMetaFromRecord(aiRec);
                const status = String(verification?.status || '').toLowerCase().trim();
                const title = (status === 'verified') ? 'Hasil Analisis Gula Darah' : 'Analisis AI Gula Darah (Sementara)';
                const reviewHtmlExisting = extractBloodSugarReviewHtml(aiRec);
                const initialReviewHtml = reviewHtmlExisting || formatBloodSugarAiReviewHtmlFromAi(aiRec?.ai);

                aiBox.innerHTML = `
                    <div class="font-bold text-gray-800">${escapeHtml(title)}</div>
                    <div id="nersBloodSugarAiOutput" class="mt-2"></div>
                    ${aiRec?.ai && canReview ? `
                        <div class="mt-3 bg-white border border-gray-200 rounded-xl p-3">
                            <div class="font-bold text-gray-800">Edit &amp; Verifikasi (Nakes)</div>
                            <div class="text-[11px] text-gray-500 mt-1">Edit ringkasan tanpa kode/JSON, lalu simpan draft atau verifikasi.</div>
                            <textarea id="nersBloodSugarAiReviewEditor"></textarea>
                            <div class="mt-2 flex gap-2">
                                <button type="button" onclick="saveBloodSugarAiReview('draft')" class="flex-1 text-xs font-bold text-gray-700 bg-white border border-gray-200 px-3 py-3 rounded-xl hover:bg-gray-100 transition">Simpan Draft</button>
                                <button type="button" onclick="saveBloodSugarAiReview('verified')" class="flex-1 text-xs font-bold text-white bg-medical-600 px-3 py-3 rounded-xl hover:bg-medical-700 transition">Verifikasi (Nakes)</button>
                            </div>
                        </div>
                    ` : (aiRec?.ai ? `<div class="mt-3 text-xs text-gray-500">Verifikasi hanya dapat dilakukan oleh tenaga kesehatan.</div>` : `<div class="mt-3 text-xs text-gray-500">Belum ada output AI untuk ditampilkan.</div>`)}
                    <div class="text-[11px] text-gray-500 mt-2">Catatan: Output AI bersifat pendukung dan bukan pengganti pemeriksaan klinis.</div>
                `;

                const out = document.getElementById('nersBloodSugarAiOutput');
                if (aiRec?.ai) {
                    const reviewHtmlForRender = extractBloodSugarReviewHtml(aiRec);
                    renderAiBloodSugarAnalysis(out, aiRec.ai, { verification, reviewHtml: reviewHtmlForRender });
                    if (canReview) {
                        setTimeout(() => initBloodSugarReviewTinyMCE(sanitizeTinyHtml(initialReviewHtml || '')), 0);
                    }
                } else {
                    if (out) out.innerHTML = '<div class="text-xs text-gray-500">Belum ada analisis AI gula darah.</div>';
                }
            } catch (e) {
                console.error(e);
                card.innerHTML = '<div class="text-xs text-red-500">Gagal memuat gula darah.</div>';
                aiBox.innerHTML = '<div class="text-xs text-red-500">Gagal memuat analisis gula darah.</div>';
            }
        }

        async function generateBloodSugarAiForNers() {
            if (!currentPasienId) return;
            const out = document.getElementById('nersBloodSugarAiOutput');
            if (out) out.innerHTML = '<div class="text-xs text-gray-500"><i class="fa-solid fa-spinner fa-spin"></i> AI sedang menganalisis...</div>';

            try {
                const series = await fetchBloodSugarSeries(currentPasienId);
                if (!series.values.length) throw new Error('Belum ada data gula darah.');
                const existing = await fetchBloodSugarAiRecord(currentPasienId);
                if (existing && isBloodSugarAiUpToDate(existing, series.last_at)) {
                    showToast('Info', 'Analisis sudah ada. Minta pasien isi data baru untuk analisis berikutnya.', 'warning');
                    await loadGulaDarahNers();
                    return;
                }

                const prompt = `Buat analisis singkat berbasis catatan gula darah 7 hari terakhir (mg/dL) untuk lampiran asesmen Ners.\n` +
                    `ATURAN: Analisis pendukung, bukan diagnosis pasti.\n` +
                    `DATA (lama->baru): Tanggal ${series.labels.join(', ')} | Nilai ${series.values.join(', ')}\n\n` +
                    `OUTPUT WAJIB MURNI JSON TANPA MARKDOWN dengan schema: {"ringkasan":"...","pola":["..."],"asuhan_mandiri_pasien":["..."],"anjuran":["..."],"red_flags":["..."],"catatan_aman":"..."}`;

                const { lite, liteFallback } = (() => {
                    const m = getAIModels();
                    return { lite: m.lite, liteFallback: (m.edukasiFallback || m.lite) };
                })();
                const result = await geminiGenerateJsonWithFallback(lite, liteFallback, prompt);
                const text = extractCandidateText(result);
                const aiObj = tryParseJsonLoose(text) || { raw_text: text };

                const response = await fetch('https://inkola.polkesban.online/api.php?action=save_gula_darah_ai', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ user_id: currentPasienId, ai: aiObj, ai_model: lite })
                });
                const res = await response.json();
                if (!response.ok || res?.status !== 'success') throw new Error(res?.message || 'Gagal menyimpan analisis AI gula darah.');

                await loadGulaDarahNers();
                showToast('Berhasil', 'Analisis AI gula darah tersimpan.', 'success');
            } catch (e) {
                console.error(e);
                showToast('Gagal', e?.message || 'Tidak dapat memproses AI.', 'danger');
                if (out) out.innerHTML = '<div class="text-xs text-red-500">Gagal membuat analisis AI gula darah.</div>';
            }
        }

        function initBloodSugarReviewTinyMCE(initialHtml) {
            const el = document.getElementById('nersBloodSugarAiReviewEditor');
            if (!el) return;
            if (typeof tinymce === 'undefined') return;

            try { tinymce.remove('#nersBloodSugarAiReviewEditor'); } catch (e) {}

            tinymce.init({
                selector: 'textarea#nersBloodSugarAiReviewEditor',
                menubar: false,
                statusbar: false,
                height: 260,
                plugins: ['lists', 'link', 'table', 'autolink'],
                toolbar: 'undo redo | bold italic underline | bullist numlist | table link | removeformat',
                setup: (editor) => {
                    editor.on('init', () => {
                        editor.setContent(String(initialHtml || ''));
                    });
                }
            });
        }

        async function saveBloodSugarAiReview(status) {
            try {
                if (!currentUserId) throw new Error('User belum login.');
                if (!currentPasienId) throw new Error('Pasien belum dipilih.');
                const aiRec = await fetchBloodSugarAiRecord(currentPasienId);
                if (!aiRec?.ai) throw new Error('Belum ada analisis AI gula darah.');

                const tiny = (typeof tinymce !== 'undefined') ? tinymce.get('nersBloodSugarAiReviewEditor') : null;
                const fallbackEl = document.getElementById('nersBloodSugarAiReviewEditor');
                const rawHtml = tiny ? tiny.getContent() : (fallbackEl ? String(fallbackEl.value || '') : '');
                const cleanHtml = sanitizeTinyHtml(rawHtml);
                const rawText = tiny ? tiny.getContent({ format: 'text' }) : (fallbackEl ? String(fallbackEl.value || '') : '');
                const cleanText = String(rawText || '').trim();
                if (!cleanText) throw new Error('Editor masih kosong.');

                const payload = { review_html: cleanHtml, review_text: cleanText };

                const response = await fetch('https://inkola.polkesban.online/api.php?action=save_gula_darah_ai_review', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ user_id: currentPasienId, reviewer_id: currentUserId, status: status, ai_review: payload })
                });
                const res = await response.json();
                if (!response.ok || res?.status !== 'success') throw new Error(res?.message || 'Gagal menyimpan review.');

                showToast('Berhasil', status === 'verified' ? 'Review gula darah terverifikasi (Ners).' : 'Draft review tersimpan.', 'success');
                await loadGulaDarahNers();
            } catch (e) {
                showToast('Gagal', e?.message || 'Tidak dapat menyimpan review.', 'danger');
            }
        }

        // ==========================================
        // FITUR: SKRINING KESEHATAN GIGI & MULUT
        // ==========================================

        let skriningGigiHistoryPasien = [];
        let skriningGigiSelectedPasien = null;
        let skriningGigiHistoryNers = [];
        let skriningGigiSelectedNers = null;

        function isMobileViewport() {
            try {
                const m = window.matchMedia && window.matchMedia('(max-width: 767px)');
                if (m && typeof m.matches === 'boolean') return m.matches;
                const w = window.innerWidth || document.documentElement?.clientWidth || 9999;
                return w <= 767;
            } catch (e) {
                const w = window.innerWidth || document.documentElement?.clientWidth || 9999;
                return w <= 767;
            }
        }

        function syncDentalAiPasienHeaderAndButtons(rec) {
            const titleEl = document.getElementById('skriningGigiAiTitle');
            const btnAI = document.getElementById('btnGenerateDentalAI');
            const btnPrint = document.getElementById('btnPrintDentalSummary');
            const hasSaved = !!(rec && rec.id);
            const status = String(rec?.ai_review_status || '').toLowerCase().trim();
            const verified = status === 'verified';
            const hasAi = !!(rec && rec.ai && typeof rec.ai === 'object' && Object.keys(rec.ai).length);

            if (titleEl) titleEl.textContent = verified ? 'Hasil Analisis' : 'Analisis AI (Sementara)';
            if (btnAI) btnAI.classList.toggle('hidden', !hasSaved);
            if (btnPrint) btnPrint.classList.toggle('hidden', !hasSaved);

            if (btnAI) {
                // Sesuai workflow: 1 analisis per 1 skrining. Analisis baru aktif bila ada skrining baru.
                const enabled = hasSaved && !hasAi;
                btnAI.disabled = !enabled;
                btnAI.textContent = enabled ? 'Buat Analisis AI' : 'Sudah Dianalisis (isi skrining baru)';
                btnAI.classList.toggle('opacity-50', !enabled);
                btnAI.classList.toggle('cursor-not-allowed', !enabled);
            }
        }

        function setSkriningGigiSubmitText(text) {
            const span = document.getElementById('textBtnSimpanSkriningGigi');
            const btn = document.getElementById('btnSimpanSkriningGigi');
            if (span) span.textContent = text;
            else if (btn) btn.textContent = text;
        }

        function getSkriningGigiSubmitLabelPasien() {
            const hasHistory = Array.isArray(skriningGigiHistoryPasien) && skriningGigiHistoryPasien.length > 0;
            return hasHistory ? 'Perbarui Skrining' : 'Simpan Skrining';
        }

        function refreshSkriningGigiSubmitLabelPasien() {
            const btn = document.getElementById('btnSimpanSkriningGigi');
            if (!btn || btn.disabled) return;
            setSkriningGigiSubmitText(getSkriningGigiSubmitLabelPasien());
        }

        function toggleSkriningGigiSection(bodyId, btnId) {
            if (!isMobileViewport()) return;
            const body = document.getElementById(bodyId);
            const btn = document.getElementById(btnId);
            if (!body || !btn) return;

            body.dataset.userToggled = '1';
            const isHidden = body.classList.contains('hidden');
            if (isHidden) body.classList.remove('hidden');
            else body.classList.add('hidden');
            btn.textContent = isHidden ? 'Tutup' : 'Lihat';
        }

        function syncSkriningGigiCollapseButtons() {
            if (!isMobileViewport()) return;
            const pairs = [
                { bodyId: 'skriningGigiHistoryBody', btnId: 'btnToggleSkriningGigiHistory' },
                { bodyId: 'skriningGigiAiBody', btnId: 'btnToggleSkriningGigiAi' },
                { bodyId: 'skriningGigiFormBody', btnId: 'btnToggleSkriningGigiForm' }
            ];
            for (const p of pairs) {
                const body = document.getElementById(p.bodyId);
                const btn = document.getElementById(p.btnId);
                if (!body || !btn) continue;
                const isHidden = body.classList.contains('hidden');
                btn.textContent = isHidden ? 'Lihat' : 'Tutup';
            }
        }

        function applySkriningGigiMobileDefaults() {
            if (!isMobileViewport()) return;
            const formBody = document.getElementById('skriningGigiFormBody');
            if (!formBody) return;
            const hasHistory = Array.isArray(skriningGigiHistoryPasien) && skriningGigiHistoryPasien.length > 0;
            if (formBody.dataset.userToggled === '1') return;
            if (hasHistory) formBody.classList.add('hidden');
            else formBody.classList.remove('hidden');
        }

        function getRadioValue(name, fallback = '') {
            try {
                const el = document.querySelector(`input[name="${name}"]:checked`);
                return el ? el.value : fallback;
            } catch (e) {
                return fallback;
            }
        }

        function toggleSkriningGigiFollowups() {
            const nyeri = getRadioValue('dg_nyeri', 'tidak');
            const luka = getRadioValue('dg_luka_mulut', 'tidak');
            const followNyeri = document.getElementById('followNyeri');
            const followLuka = document.getElementById('followLuka');
            if (followNyeri) followNyeri.classList.toggle('hidden', nyeri !== 'ya');
            if (followLuka) followLuka.classList.toggle('hidden', luka !== 'ya');
        }

        function hitungTriaseSkriningGigi(payload) {
            const nyeri = payload.nyeri === 'ya';
            const skala = Number(payload.nyeri_skala || 0);
            const bengkak = payload.bengkak === 'ya';
            const gigiGoyang = payload.gigi_goyang === 'ya';
            const luka = payload.luka_mulut === 'ya';
            const lukaDurasi = payload.luka_durasi || '';

            if (bengkak) return { level: 'tinggi', label: 'Perlu pemeriksaan segera', note: 'Ada pembengkakan.' };
            if (nyeri && skala >= 7) return { level: 'tinggi', label: 'Perlu pemeriksaan segera', note: 'Nyeri berat.' };
            if (gigiGoyang) return { level: 'tinggi', label: 'Perlu pemeriksaan', note: 'Ada gigi goyang.' };
            if (luka && lukaDurasi === '>2_minggu') return { level: 'sedang', label: 'Perlu evaluasi', note: 'Luka/sariawan > 2 minggu.' };

            const keluhanRingan = (payload.gusi_berdarah === 'ya') || (payload.bau_mulut === 'ya') || (nyeri && skala > 0);
            if (keluhanRingan) return { level: 'sedang', label: 'Perlu edukasi & kontrol', note: 'Ada keluhan ringan.' };
            return { level: 'rendah', label: 'Risiko rendah', note: 'Tidak ada keluhan utama.' };
        }

        function renderSkriningGigiSummary(targetEl, record) {
            if (!targetEl) return;
            if (!record || !record.data) {
                targetEl.classList.add('hidden');
                targetEl.innerHTML = '';
                return;
            }

            const triase = record.triase || {};
            const d = record.data || {};
            const createdAt = record.created_at ? new Date(String(record.created_at).replace(' ', 'T')) : null;
            const createdText = createdAt && !isNaN(createdAt.getTime()) ? createdAt.toLocaleString('id-ID') : (record.created_at || '-');

            const ringkas = [];
            if (d.nyeri === 'ya') ringkas.push(`Nyeri${d.nyeri_skala ? ' (skala ' + d.nyeri_skala + ')' : ''}${d.nyeri_lokasi ? ' - ' + d.nyeri_lokasi : ''}`);
            if (d.bengkak === 'ya') ringkas.push('Bengkak gusi/pipi');
            if (d.gusi_berdarah === 'ya') ringkas.push('Gusi berdarah');
            if (d.bau_mulut === 'ya') ringkas.push('Bau mulut');
            if (d.gigi_goyang === 'ya') ringkas.push('Gigi goyang');
            if (d.luka_mulut === 'ya') ringkas.push(`Luka/sariawan${d.luka_durasi ? ' (' + String(d.luka_durasi).replace(/_/g, ' ') + ')' : ''}`);
            const ringkasText = ringkas.length ? ringkas.join(' • ') : 'Tidak ada keluhan utama.';

            targetEl.classList.remove('hidden');
            targetEl.innerHTML = `
                <div class="font-bold text-gray-800">Hasil skrining: ${triase.label || '—'}</div>
                <div class="text-xs text-gray-500 mt-1">Diisi: ${createdText}</div>
                <div class="text-sm text-gray-700 mt-2">${ringkasText}</div>
                ${d.catatan ? `<div class="text-xs text-gray-500 mt-2">Catatan: ${String(d.catatan).replace(/</g,'&lt;').replace(/>/g,'&gt;')}</div>` : ''}
            `;
        }

        function escapeHtml(s) {
            return String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
        }

        function formatNeedLabel(key) {
            return String(key || '').replace(/_/g, ' ');
        }

        function asStringArray(v) {
            if (!v) return [];
            if (Array.isArray(v)) return v.map(x => String(x)).filter(Boolean);
            if (typeof v === 'string') {
                const s = v.trim();
                if (!s) return [];
                // Split common delimiters to keep print/UI readable
                return s.split(/\s*(?:\n|\r\n|;|\||•)\s*/).map(x => x.trim()).filter(Boolean);
            }
            return [String(v)];
        }

        function normalizeDarbyWalshNeedName(name) {
            const raw = String(name || '').trim();
            if (!raw) return '';

            // Canonical list (per user): always display and order using these Indonesian labels.
            // NOTE: We only normalize known synonyms; unknown labels are returned as-is.
            const rules = [
                { canonical: 'Perlindungan dari resiko kesehatan', patterns: [/perlindungan\s+dari\s+resiko\s+kesehatan/i, /protection\s+from\s+health\s+risks?/i] },
                { canonical: 'Bebas dari ketakutan dan stress', patterns: [/bebas\s+dari\s+ketakutan\s+dan\s+stress/i, /freedom\s+from\s+fear\s+and\s+stress/i, /appreciation\s*and\s*respect/i, /apresiasi\s*dan\s*(respek|hormat)/i] },
                { canonical: 'Kesan wajah yang sehat', patterns: [/kesan\s+wajah\s+yang\s+sehat/i, /wholesome\s+facial\s+image/i, /facial\s+image/i] },
                { canonical: 'Integritas kulit dan membran mukosa pada kepala dan leher', patterns: [/integritas\s+kulit\s+dan\s+membran\s+mukosa\s+pada\s+kepala\s+dan\s+leher/i, /skin\s+and\s+mucous\s+membrane\s+integrity/i, /(head|kepala)\s*(and|dan)\s*(neck|leher).*integrity/i] },
                { canonical: 'Bebas dari nyeri pada kepala dan leher', patterns: [/bebas\s+dari\s+nyeri\s+pada\s+(kepala|leher)\s+dan\s+(leher|kepala)/i, /freedom\s+from\s+pain\s+on\s+(head|kepala)\s+and\s+(neck|leher)/i, /pain\s+on\s+head\s+and\s+neck/i, /head\s+and\s+neck\s+pain/i] },
                { canonical: 'Kondisi biologis dan fungsi gigi geligi yang baik', patterns: [/kondisi\s+biologis\s+dan\s+fungsi\s+gigi\s+geligi\s+yang\s+baik/i, /biologically\s+sound\s+and\s+functional\s+dentition/i, /functional\s+dentition/i] },
                { canonical: 'Konseptualisasi dan pemecahan masalah', patterns: [/konseptualisasi\s+dan\s+pemecahan\s+masalah/i, /conceptualization\s+and\s+problem\s+solving/i, /problem\s*solving/i] },
                { canonical: 'Tanggung jawab terhadap kesehatan gigi dan mulutnya', patterns: [/tanggung\s+jawab\s+terhadap\s+kesehatan\s+gigi\s+dan\s+mulut(nya)?/i, /responsibility\s+for\s+oral\s+health/i, /oral\s+health\s+responsibility/i] },
            ];

            const hit = rules.find(r => r.patterns.some(p => p.test(raw)));
            return hit ? hit.canonical : raw;
        }

        function getDarbyWalshCanonicalNeeds() {
            return [
                'Perlindungan dari resiko kesehatan',
                'Bebas dari ketakutan dan stress',
                'Kesan wajah yang sehat',
                'Integritas kulit dan membran mukosa pada kepala dan leher',
                'Bebas dari nyeri pada kepala dan leher',
                'Kondisi biologis dan fungsi gigi geligi yang baik',
                'Konseptualisasi dan pemecahan masalah',
                'Tanggung jawab terhadap kesehatan gigi dan mulutnya',
            ];
        }

        function canonicalizeDarbyWalshNeeds(needsRaw) {
            const canonicalList = getDarbyWalshCanonicalNeeds();
            const arr = Array.isArray(needsRaw) ? needsRaw : [];
            const picked = new Map();

            // First pass: pick matching entries for each canonical need
            for (const item of arr) {
                if (!item || typeof item !== 'object') continue;
                const rawName = item.need || item.kebutuhan || '';
                const canonicalName = normalizeDarbyWalshNeedName(rawName);
                if (!canonicalList.includes(canonicalName)) continue;
                if (!picked.has(canonicalName)) picked.set(canonicalName, item);
            }

            // Second pass: return all 8 needs in fixed order, filling missing with placeholders
            return canonicalList.map((label, idx) => {
                const it = picked.get(label);
                if (it) {
                    return {
                        ...it,
                        need: label,
                        priority: (it.priority != null ? it.priority : (idx + 1))
                    };
                }
                return {
                    need: label,
                    status: 'tidak_diketahui',
                    priority: idx + 1,
                    diagnosis: '',
                    related_to: [],
                    as_evidenced_by: [],
                    statement: '',
                    evidence: ''
                };
            });
        }

        function getDentalAiResult(aiObj) {
            if (!aiObj || typeof aiObj !== 'object') return null;
            return (aiObj && typeof aiObj === 'object' && aiObj.result && typeof aiObj.result === 'object') ? aiObj.result : aiObj;
        }

        function getDentalReviewStatusDisplay(statusRaw) {
            const status = String(statusRaw || '').toLowerCase().trim();
            if (status === 'verified') {
                return { label: 'Terverifikasi (Terapis Gigi)', cls: 'bg-green-100 text-green-800 border-green-200' };
            }
            if (status === 'draft') {
                return { label: 'Draft (belum diverifikasi)', cls: 'bg-yellow-100 text-yellow-800 border-yellow-200' };
            }
            return { label: 'Belum diverifikasi', cls: 'bg-gray-100 text-gray-700 border-gray-200' };
        }

        function sanitizeTinyHtml(html) {
            try {
                const input = String(html || '');
                const tpl = document.createElement('template');
                tpl.innerHTML = input;

                const allowedTags = new Set([
                    'P', 'BR', 'UL', 'OL', 'LI', 'B', 'STRONG', 'I', 'EM', 'U',
                    'H3', 'H4', 'TABLE', 'THEAD', 'TBODY', 'TR', 'TH', 'TD', 'A'
                ]);
                const allowedAttrs = {
                    'A': new Set(['href', 'target', 'rel']),
                    'TH': new Set(['colspan', 'rowspan']),
                    'TD': new Set(['colspan', 'rowspan'])
                };

                const walk = (node) => {
                    if (!node) return;
                    const children = Array.from(node.childNodes || []);
                    for (const child of children) {
                        if (child.nodeType === Node.ELEMENT_NODE) {
                            const tag = child.tagName;
                            if (!allowedTags.has(tag)) {
                                // unwrap: keep text content
                                const text = document.createTextNode(child.textContent || '');
                                child.replaceWith(text);
                                continue;
                            }

                            // drop all attributes except whitelisted
                            const keep = allowedAttrs[tag] || new Set();
                            for (const attr of Array.from(child.attributes || [])) {
                                const name = String(attr.name || '').toLowerCase();
                                if (name.startsWith('on')) {
                                    child.removeAttribute(attr.name);
                                    continue;
                                }
                                if (!keep.has(attr.name)) {
                                    child.removeAttribute(attr.name);
                                }
                            }

                            if (tag === 'A') {
                                const href = (child.getAttribute('href') || '').trim();
                                const safe = /^https?:\/\//i.test(href) || /^mailto:/i.test(href) || href.startsWith('#');
                                if (!safe) child.removeAttribute('href');
                                child.setAttribute('rel', 'noopener noreferrer');
                                if (!child.getAttribute('target')) child.setAttribute('target', '_blank');
                            }

                            walk(child);
                        } else if (child.nodeType === Node.COMMENT_NODE) {
                            child.remove();
                        }
                    }
                };
                walk(tpl.content);
                return tpl.innerHTML;
            } catch (e) {
                return '';
            }
        }

        function formatDentalAiReviewHtmlFromAi(aiWrapper) {
            const ai = getDentalAiResult(aiWrapper);
            if (!ai || typeof ai !== 'object') return '';

            const goals = Array.isArray(ai.client_centered_goals) ? ai.client_centered_goals : [];
            const selfCare = Array.isArray(ai.asuhan_mandiri_pasien) ? ai.asuhan_mandiri_pasien : [];
            const followup = Array.isArray(ai.anjuran_tindak_lanjut) ? ai.anjuran_tindak_lanjut : [];
            const redFlags = Array.isArray(ai.red_flags) ? ai.red_flags : [];
            const needsRaw = Array.isArray(ai.darby_walsh_human_needs) ? ai.darby_walsh_human_needs : [];
            const needs = canonicalizeDarbyWalshNeeds(needsRaw);

            const list = (arr) => arr.length ? `<ul>${arr.map(x => `<li>${escapeHtml(x)}</li>`).join('')}</ul>` : '<p>(Tidak ada)</p>';
            const needsHtml = needs.length ? `<table border="1" cellpadding="6" cellspacing="0"><thead><tr><th>Kebutuhan</th><th>Ringkas</th></tr></thead><tbody>${needs.map(n => {
                const need = escapeHtml(normalizeDarbyWalshNeedName(n.need || n.kebutuhan || ''));
                const dx = escapeHtml((n.diagnosis || n.masalah || n.problem || '').trim());
                const statement = escapeHtml((n.statement || n.diagnosis_statement || n.rangkuman || '').trim());
                const relatedTo = asStringArray(n.related_to || n.sehubungan_dengan || n.relatedFactors);
                const aeb = asStringArray(n.as_evidenced_by || n.ditandai_oleh || n.defining_characteristics);
                const parts = [];
                if (dx) parts.push(`<div><b>Dx/Masalah:</b> ${dx}</div>`);
                if (statement) parts.push(`<div><i>${statement}</i></div>`);
                if (relatedTo.length) parts.push(`<div><b>r/t:</b> ${escapeHtml(relatedTo.join('; '))}</div>`);
                if (aeb.length) parts.push(`<div><b>aeb:</b> ${escapeHtml(aeb.join('; '))}</div>`);
                return `<tr><td valign="top">${need}</td><td valign="top">${parts.join('') || '-'}</td></tr>`;
            }).join('')}</tbody></table>` : '<p>(Mapping kebutuhan belum tersedia)</p>';

            return [
                '<h3>Ringkasan Klinis (Untuk Diverifikasi Terapis Gigi)</h3>',
                '<h4>Darby & Walsh: 8 Kebutuhan Manusia</h4>',
                needsHtml,
                '<h4>Client-Centered Goals</h4>',
                list(goals),
                '<h4>Asuhan Mandiri Pasien</h4>',
                list(selfCare),
                '<h4>Red Flags</h4>',
                list(redFlags),
                '<h4>Anjuran Tindak Lanjut</h4>',
                list(followup)
            ].join('\n');
        }

        function extractDentalReviewHtml(rec) {
            const wrapper = rec?.ai_review;
            const result = (wrapper && typeof wrapper === 'object' && wrapper.result && typeof wrapper.result === 'object') ? wrapper.result : null;
            const html = result?.review_html ? String(result.review_html) : '';
            return html ? sanitizeTinyHtml(html) : '';
        }

        function extractDentalReviewText(rec) {
            const wrapper = rec?.ai_review;
            const result = (wrapper && typeof wrapper === 'object' && wrapper.result && typeof wrapper.result === 'object') ? wrapper.result : null;
            const txt = result?.review_text ? String(result.review_text) : '';
            return String(txt || '').trim();
        }

        function stripHtmlToText(html) {
            try {
                const tpl = document.createElement('template');
                tpl.innerHTML = String(html || '');
                return String(tpl.content?.textContent || '').replace(/\s+/g, ' ').trim();
            } catch (e) {
                return '';
            }
        }

        function truncateForPrompt(text, maxLen) {
            const t = String(text || '').trim();
            if (!t) return '';
            const m = Math.max(50, parseInt(maxLen || 0, 10) || 0);
            if (t.length <= m) return t;
            return t.slice(0, m - 1).trimEnd() + '…';
        }

        function buildDentalScreeningSummaryForPrompt(rec) {
            if (!rec || typeof rec !== 'object') return '';
            const d = rec.data || {};
            const triase = rec.triase || {};
            const chips = [];
            if (d.nyeri === 'ya') chips.push(`Nyeri${d.nyeri_skala ? ` (skala ${d.nyeri_skala})` : ''}${d.nyeri_lokasi ? ` di ${d.nyeri_lokasi}` : ''}`);
            if (d.bengkak === 'ya') chips.push('Bengkak');
            if (d.gusi_berdarah === 'ya') chips.push('Gusi berdarah');
            if (d.bau_mulut === 'ya') chips.push('Bau mulut');
            if (d.gigi_goyang === 'ya') chips.push('Gigi goyang');
            if (d.luka_mulut === 'ya') chips.push(`Luka/sariawan${d.luka_durasi ? ` (${d.luka_durasi})` : ''}`);

            const habits = [];
            if (d.sikat_2x != null) habits.push(`Sikat 2x/hari: ${d.sikat_2x ? 'ya' : 'tidak'}`);
            if (d.bersihkan_lidah != null) habits.push(`Bersihkan lidah: ${d.bersihkan_lidah ? 'ya' : 'tidak'}`);
            if (d.benang_gigi != null) habits.push(`Benang gigi: ${d.benang_gigi ? 'ya' : 'tidak'}`);
            if (d.kumur_fluoride != null) habits.push(`Kumur fluoride: ${d.kumur_fluoride ? 'ya' : 'tidak'}`);
            if (d.kontrol_terakhir) habits.push(`Kontrol terakhir: ${d.kontrol_terakhir}`);

            const catatan = String(d.catatan || '').trim();

            return [
                `Tanggal: ${rec.created_at || '-'}`,
                `Triase: ${triase.label || '-'}`,
                `Keluhan utama: ${chips.length ? chips.join(', ') : 'Tidak ada keluhan utama'}`,
                habits.length ? `Kebiasaan: ${habits.join('; ')}` : '',
                catatan ? `Catatan pasien: ${catatan}` : ''
            ].filter(Boolean).join('. ');
        }

        function buildDentalAnalysisSummaryForPrompt(rec) {
            if (!rec || typeof rec !== 'object') return '';
            const verification = buildDentalVerificationMetaFromRecord(rec);
            const status = String(verification?.status || '').toLowerCase().trim();
            const verifiedText = extractDentalReviewText(rec);
            if (status === 'verified' && verifiedText) {
                return `Status: verified (Terapis Gigi). Ringkasan terverifikasi: ${truncateForPrompt(verifiedText, 800)}`;
            }

            const reviewHtml = extractDentalReviewHtml(rec);
            const reviewTextFallback = stripHtmlToText(reviewHtml);
            if (reviewTextFallback && (status === 'draft' || status === 'verified')) {
                return `Status: ${status || 'draft'}. Ringkasan editor: ${truncateForPrompt(reviewTextFallback, 800)}`;
            }

            const ai = getDentalAiResult(rec.ai) || null;
            if (!ai || typeof ai !== 'object') return '';

            const dx = Array.isArray(ai.diagnosis_sementara) ? ai.diagnosis_sementara : [];
            const red = Array.isArray(ai.red_flags) ? ai.red_flags : [];
            const selfCare = Array.isArray(ai.asuhan_mandiri_pasien) ? ai.asuhan_mandiri_pasien : [];
            const dxText = dx.length
                ? dx.slice(0, 4).map(d => (d?.judul || d?.diagnosis || '')).filter(Boolean).join('; ')
                : '';
            const redText = red.length ? red.slice(0, 4).join('; ') : '';
            const selfText = selfCare.length ? selfCare.slice(0, 5).join('; ') : '';

            const parts = [];
            parts.push(`Status: ${status || 'belum_diverifikasi'}`);
            if (dxText) parts.push(`Diagnosis/masalah sementara (AI): ${dxText}`);
            if (selfText) parts.push(`Asuhan mandiri (AI): ${selfText}`);
            if (redText) parts.push(`Red flags (AI): ${redText}`);
            return parts.join('. ');
        }

        async function fetchLatestDentalRecordForPrompt(userId) {
            const uid = parseInt(userId, 10);
            if (!uid) return null;
            try {
                const res = await fetch(`https://inkola.polkesban.online/api.php?action=get_skrining_gigi&user_id=${uid}`);
                const result = await res.json();
                if (result?.status !== 'success') return null;
                const last = result?.data?.last || null;
                if (last) return last;
                const hist = Array.isArray(result?.data?.history) ? result.data.history : [];
                return hist.length ? hist[0] : null;
            } catch (e) {
                return null;
            }
        }

        async function getDentalContextForPrompt(userId) {
            const rec = await fetchLatestDentalRecordForPrompt(userId);
            if (!rec) return '';
            const screening = buildDentalScreeningSummaryForPrompt(rec);
            const analysis = buildDentalAnalysisSummaryForPrompt(rec);
            const combined = [
                'KONTEKS SKRINING GIGI & MULUT (terakhir):',
                screening ? `- ${screening}` : '',
                analysis ? `- ${analysis}` : ''
            ].filter(Boolean).join('\n');
            return truncateForPrompt(combined, 1500);
        }

        async function getBloodSugarContextForPrompt(userId) {
            const uid = parseInt(userId, 10);
            if (!uid) return '';
            const series = await fetchBloodSugarSeries(uid);
            const values = Array.isArray(series?.values) ? series.values : [];
            const labels = Array.isArray(series?.labels) ? series.labels : [];
            const lastVal = values.length ? values[values.length - 1] : null;
            const lastLabel = labels.length ? labels[labels.length - 1] : '';

            const rec = await fetchBloodSugarAiRecord(uid);
            const verification = buildBloodSugarVerificationMetaFromRecord(rec);
            const status = String(verification?.status || '').toLowerCase().trim();

            const analysisParts = [];
            const reviewText = rec ? extractBloodSugarReviewText(rec) : '';
            if ((status === 'verified' || status === 'draft') && reviewText) {
                analysisParts.push(`Status review: ${status}. Ringkasan editor: ${truncateForPrompt(reviewText, 800)}`);
            } else {
                const reviewHtml = rec ? extractBloodSugarReviewHtml(rec) : '';
                const reviewTextFallback = reviewHtml ? stripHtmlToText(reviewHtml) : '';
                if (reviewTextFallback && (status === 'verified' || status === 'draft')) {
                    analysisParts.push(`Status review: ${status}. Ringkasan editor: ${truncateForPrompt(reviewTextFallback, 800)}`);
                } else {
                    const ai = rec?.ai ? (getBloodSugarAiResult(rec.ai) || {}) : null;
                    if (ai && typeof ai === 'object') {
                        const ringkasan = String(ai.ringkasan || '').trim();
                        const selfCare = Array.isArray(ai.asuhan_mandiri_pasien) ? ai.asuhan_mandiri_pasien : (Array.isArray(ai.anjuran) ? ai.anjuran : []);
                        const red = Array.isArray(ai.red_flags) ? ai.red_flags : [];
                        const parts = [];
                        parts.push(`Status review: ${status || 'belum_diverifikasi'}`);
                        if (ringkasan) parts.push(`Ringkasan (AI): ${truncateForPrompt(ringkasan, 500)}`);
                        if (selfCare.length) parts.push(`Asuhan mandiri (AI): ${truncateForPrompt(selfCare.slice(0, 6).join('; '), 600)}`);
                        if (red.length) parts.push(`Red flags (AI): ${truncateForPrompt(red.slice(0, 5).join('; '), 500)}`);
                        analysisParts.push(parts.join('. '));
                    } else {
                        analysisParts.push('Belum ada analisis AI gula darah.');
                    }
                }
            }

            const combined = [
                'KONTEKS GULA DARAH (7 hari terakhir):',
                values.length ? `- Nilai: ${truncateForPrompt(values.join(' mg/dL, ') + ' mg/dL', 400)}` : '- Belum ada catatan gula darah.',
                (lastVal != null) ? `- Terakhir: ${lastVal} mg/dL${lastLabel ? ` (${lastLabel})` : ''}` : '',
                analysisParts.length ? `- ${analysisParts.join(' ')}` : ''
            ].filter(Boolean).join('\n');
            return truncateForPrompt(combined, 1500);
        }

        function initDentalReviewTinyMCE(initialHtml) {
            const el = document.getElementById('nersDentalAiReviewEditor');
            if (!el) return;
            if (typeof tinymce === 'undefined') return;

            try { tinymce.remove('#nersDentalAiReviewEditor'); } catch (e) {}

            tinymce.init({
                selector: 'textarea#nersDentalAiReviewEditor',
                menubar: false,
                statusbar: false,
                height: 320,
                plugins: ['lists', 'link', 'table', 'autolink'],
                toolbar: 'undo redo | bold italic underline | bullist numlist | table link | removeformat',
                setup: (editor) => {
                    editor.on('init', () => {
                        editor.setContent(String(initialHtml || ''));
                    });
                }
            });
        }

        function buildDentalVerificationMetaFromRecord(rec) {
            if (!rec || typeof rec !== 'object') return null;
            const status = rec?.ai_review_status || '';
            const disp = getDentalReviewStatusDisplay(status);
            const reviewedAt = rec?.ai_reviewed_at || '';
            return {
                status: String(status || ''),
                label: disp.label,
                cls: disp.cls,
                reviewed_at: reviewedAt,
                reviewed_by: rec?.ai_reviewed_by,
                reviewed_by_name: rec?.ai_reviewed_by_name || null
            };
        }

        function pickDentalAiForPasien(rec) {
            const status = String(rec?.ai_review_status || '').toLowerCase().trim();
            const verification = buildDentalVerificationMetaFromRecord(rec);
            const reviewHtml = (status === 'verified') ? extractDentalReviewHtml(rec) : '';
            // Tetap tampilkan output AI terstruktur untuk pasien (agar fitur lain tetap jalan),
            // namun tampilkan hasil verifikasi terapis sebagai ringkasan teratas.
            return { ai: (rec?.ai || null), verification, reviewHtml };
        }

        function pickDentalAiForNers(rec) {
            const verification = buildDentalVerificationMetaFromRecord(rec);
            const reviewHtml = extractDentalReviewHtml(rec);
            return { ai: (rec?.ai || null), verification, reviewHtml };
        }

        function getDentalAiSavedAtFromRecord(rec) {
            if (!rec || typeof rec !== 'object') return '';
            const wrapper = rec.ai;
            const savedAt = (wrapper && typeof wrapper === 'object' && wrapper.saved_at) ? wrapper.saved_at : '';
            if (savedAt) return String(savedAt);
            if (rec.ai_updated_at) return String(rec.ai_updated_at);
            return '';
        }

        function getDentalVerifiedAtFromRecord(rec) {
            if (!rec || typeof rec !== 'object') return '';
            const status = String(rec.ai_review_status || '').toLowerCase().trim();
            if (status !== 'verified') return '';
            return rec.ai_reviewed_at ? String(rec.ai_reviewed_at) : '';
        }

        function isLaterSqlDateTime(a, b) {
            const aa = String(a || '').trim();
            const bb = String(b || '').trim();
            if (!aa || !bb) return false;
            // Format umum MySQL: YYYY-MM-DD HH:MM:SS => lexicographic comparable
            return aa > bb;
        }

        function buildDentalAcceptanceLocalKey(rec) {
            const id = rec?.id;
            if (!id) return '';
            const aiSavedAt = getDentalAiSavedAtFromRecord(rec) || 'unknown';
            const verifiedAt = getDentalVerifiedAtFromRecord(rec) || 'unverified';
            return `inkola_dental_selfcare_accepted_${id}_${aiSavedAt}_${verifiedAt}`;
        }

        function getDentalSelfCareAcceptanceState(rec) {
            const currentAiSavedAt = getDentalAiSavedAtFromRecord(rec);
            const currentVerifiedAt = getDentalVerifiedAtFromRecord(rec);
            const acceptedAiSavedAt = rec?.selfcare_tasks_accepted_ai_saved_at ? String(rec.selfcare_tasks_accepted_ai_saved_at) : '';
            const acceptedVerifiedAt = rec?.selfcare_tasks_accepted_verified_at ? String(rec.selfcare_tasks_accepted_verified_at) : '';
            const acceptedLocalKey = buildDentalAcceptanceLocalKey(rec);
            const acceptedLocal = acceptedLocalKey ? (localStorage.getItem(acceptedLocalKey) === '1') : false;

            const acceptedForThisAi = !!acceptedAiSavedAt && !!currentAiSavedAt && (acceptedAiSavedAt === currentAiSavedAt);
            const hasNewVerification = !!currentVerifiedAt && (!acceptedVerifiedAt || isLaterSqlDateTime(currentVerifiedAt, acceptedVerifiedAt));
            const disabled = (acceptedForThisAi && !hasNewVerification) || acceptedLocal;
            return {
                disabled,
                currentAiSavedAt,
                currentVerifiedAt,
                acceptedAiSavedAt,
                acceptedVerifiedAt,
                acceptedLocalKey
            };
        }

        function renderAiDentalAnalysis(containerEl, aiObj, opts) {
            if (!containerEl) return;
            if (!aiObj || typeof aiObj !== 'object') {
                containerEl.innerHTML = '<div class="text-xs text-gray-500">Belum ada analisis AI untuk hasil yang dipilih.</div>';
                return;
            }

            const verification = opts?.verification || null;
            const reviewHtml = opts?.reviewHtml ? sanitizeTinyHtml(opts.reviewHtml) : '';
            const verifierName = verification?.reviewed_by_name ? String(verification.reviewed_by_name).trim() : '';
            const verificationHtml = verification
                ? `<div class="mb-2 flex items-center justify-between gap-2">
                        <div class="inline-flex items-center gap-2">
                            <span class="text-[11px] font-bold px-2 py-1 rounded-lg border ${escapeHtml(verification.cls || '')}">${escapeHtml(verification.label || '')}</span>
                            ${verifierName ? `<span class="text-[11px] text-gray-500">Oleh: <b>${escapeHtml(verifierName)}</b></span>` : ''}
                            ${verification.reviewed_at ? `<span class="text-[11px] text-gray-500">${escapeHtml(verification.reviewed_at)}</span>` : ''}
                        </div>
                   </div>`
                : '';
            const reviewBoxHtml = reviewHtml
                ? `<div class="mb-3 bg-white border border-gray-200 rounded-xl p-3">
                        <div class="font-bold text-gray-800">${escapeHtml(String(verification?.status || '').toLowerCase().trim() === 'draft' ? 'Ringkasan Draft (Belum Diverifikasi)' : 'Ringkasan Terverifikasi Terapis Gigi')}</div>
                        <div class="mt-2 text-sm text-gray-700">${reviewHtml}</div>
                   </div>`
                : '';

            const aiMetaModel = aiObj?.model || '';
            const aiMetaSavedAt = aiObj?.saved_at || '';
            const ai = getDentalAiResult(aiObj) || {};

            const diagnosis = Array.isArray(ai.diagnosis_sementara) ? ai.diagnosis_sementara : [];
            const goals = Array.isArray(ai.client_centered_goals) ? ai.client_centered_goals : [];
            const selfCare = Array.isArray(ai.asuhan_mandiri_pasien) ? ai.asuhan_mandiri_pasien : [];
            const followup = Array.isArray(ai.anjuran_tindak_lanjut) ? ai.anjuran_tindak_lanjut : [];
            const redFlags = Array.isArray(ai.red_flags) ? ai.red_flags : [];
            const needsRaw = Array.isArray(ai.darby_walsh_human_needs) ? ai.darby_walsh_human_needs : [];
            const needs = canonicalizeDarbyWalshNeeds(needsRaw);

            const diagHtml = diagnosis.length ? `<ol class="list-decimal pl-5 space-y-1">${diagnosis.map(d => `<li><span class="font-bold">${escapeHtml(d.judul || d.diagnosis || '')}</span>${d.alasan ? ` — <span class="text-gray-600">${escapeHtml(d.alasan)}</span>` : ''}</li>`).join('')}</ol>` : '<div class="text-xs text-gray-500">(Tidak ada diagnosis yang dihasilkan)</div>';
            const goalsHtml = goals.length ? `<ul class="list-disc pl-5 space-y-1">${goals.map(g => `<li>${escapeHtml(g)}</li>`).join('')}</ul>` : '<div class="text-xs text-gray-500">(Tidak ada goals)</div>';
            const selfHtml = selfCare.length ? `<ul class="list-disc pl-5 space-y-1">${selfCare.map(a => `<li>${escapeHtml(a)}</li>`).join('')}</ul>` : '<div class="text-xs text-gray-500">(Tidak ada asuhan mandiri)</div>';
            const followHtml = followup.length ? `<ul class="list-disc pl-5 space-y-1">${followup.map(a => `<li>${escapeHtml(a)}</li>`).join('')}</ul>` : '';
            const redHtml = redFlags.length ? `<ul class="list-disc pl-5 space-y-1">${redFlags.map(a => `<li class="text-red-600">${escapeHtml(a)}</li>`).join('')}</ul>` : '';

            const needsHaveEmbeddedDiagnosis = needs.some(n => {
                if (!n || typeof n !== 'object') return false;
                const statement = n.statement || n.diagnosis_statement || n.rangkuman || '';
                const dx = n.diagnosis || n.masalah || n.problem || '';
                const rel = n.related_to || n.sehubungan_dengan || n.relatedFactors || '';
                const aeb = n.as_evidenced_by || n.ditandai_oleh || n.defining_characteristics || '';
                return !!(String(statement || '').trim() || String(dx || '').trim() || asStringArray(rel).length || asStringArray(aeb).length);
            });

            const needsHtml = needs.length
                ? `<div class="space-y-2">${needs.map(n => {
                    const need = escapeHtml(normalizeDarbyWalshNeedName(n.need || n.kebutuhan || ''));
                    const status = escapeHtml(n.status || '');
                    const evidence = escapeHtml(n.evidence || n.bukti || '');
                    const priority = n.priority != null ? escapeHtml(n.priority) : '';

                    const statement = escapeHtml(n.statement || n.diagnosis_statement || n.rangkuman || '');
                    const dx = escapeHtml(n.diagnosis || n.masalah || n.problem || '');
                    const relatedTo = asStringArray(n.related_to || n.sehubungan_dengan || n.relatedFactors);
                    const aeb = asStringArray(n.as_evidenced_by || n.ditandai_oleh || n.defining_characteristics);

                    const relatedHtml = relatedTo.length
                        ? `<div class="mt-2 text-xs text-gray-700"><span class="font-bold">Sehubungan dengan:</span><ul class="list-disc pl-5 mt-1 space-y-1">${relatedTo.map(x => `<li>${escapeHtml(x)}</li>`).join('')}</ul></div>`
                        : '';
                    const aebHtml = aeb.length
                        ? `<div class="mt-2 text-xs text-gray-700"><span class="font-bold">Ditandai oleh:</span><ul class="list-disc pl-5 mt-1 space-y-1">${aeb.map(x => `<li>${escapeHtml(x)}</li>`).join('')}</ul></div>`
                        : '';
                    const dxHtml = dx
                        ? `<div class="mt-2 text-xs text-gray-700"><span class="font-bold">Masalah/Dx sementara:</span> ${dx}</div>`
                        : '';
                    const statementHtml = statement
                        ? `<div class="mt-2 text-xs text-gray-700 italic">${statement}</div>`
                        : '';
                    const fallbackEvidenceHtml = (!statement && !dx && !relatedTo.length && !aeb.length && evidence)
                        ? `<div class="text-xs text-gray-600 mt-2">Bukti: ${evidence}</div>`
                        : '';

                    return `<div class="p-3 rounded-xl bg-gray-50 border border-gray-200">
                        <div class="font-bold text-gray-800">${need}${priority ? ` <span class="text-xs text-gray-500">(Prioritas ${priority})</span>` : ''}</div>
                        <div class="text-xs text-gray-600 mt-1">Status: <span class="font-bold">${status}</span></div>
                        ${dxHtml}
                        ${statementHtml}
                        ${relatedHtml}
                        ${aebHtml}
                        ${fallbackEvidenceHtml}
                    </div>`;
                }).join('')}</div>`
                : '<div class="text-xs text-gray-500">(Mapping kebutuhan belum tersedia)</div>';

            const isPasienView = containerEl?.id === 'skriningGigiAiOutput';
            const acceptBtnHtml = (() => {
                if (!(isPasienView && selfCare.length)) return '';
                const rec = skriningGigiSelectedPasien;
                const acceptance = getDentalSelfCareAcceptanceState(rec);
                const disabled = !!acceptance.disabled;
                const baseCls = 'mt-3 w-full text-xs font-bold text-white bg-medical-600 px-3 py-3 rounded-xl transition';
                const cls = disabled ? (baseCls + ' opacity-50 cursor-not-allowed') : (baseCls + ' hover:bg-medical-700');
                const label = disabled ? 'Sudah Disetujui' : 'Setuju → Jadikan Tugas Harian';
                return `
                    <button id="btnAcceptDentalSelfCare" type="button" onclick="acceptDentalSelfCareToTasks()" class="${cls}" ${disabled ? 'disabled' : ''}>${escapeHtml(label)}</button>
                    <div class="text-[11px] text-gray-500 mt-2">Saat Anda setuju, rencana asuhan mandiri akan ditambahkan ke checklist tugas harian di Beranda.</div>
                `;
            })();

            containerEl.innerHTML = `
                ${verificationHtml}
                ${reviewBoxHtml}
                ${(aiMetaModel || aiMetaSavedAt) ? `<div class="text-[11px] text-gray-500 mb-2">${aiMetaModel ? `Model: <b>${escapeHtml(aiMetaModel)}</b>` : ''}${aiMetaModel && aiMetaSavedAt ? ' • ' : ''}${aiMetaSavedAt ? `Tersimpan: <b>${escapeHtml(aiMetaSavedAt)}</b>` : ''}</div>` : ''}
                <div class="grid grid-cols-1 md:grid-cols-2 gap-3">
                    <div class="bg-white border border-gray-200 rounded-xl p-3 md:col-span-2">
                        <div class="font-bold text-gray-800">Darby &amp; Walsh: 8 Kebutuhan Manusia</div>
                        <div class="mt-2">${needsHtml}</div>
                        ${(!needsHaveEmbeddedDiagnosis && diagnosis.length) ? `<div class="mt-3 pt-3 border-t border-gray-100"><div class="font-bold text-gray-800">${escapeHtml(String(verification?.status || '').toLowerCase().trim() === 'verified' ? 'Diagnosis Dental Hygiene' : 'Diagnosis Dental Hygiene (Sementara)')}</div><div class="mt-2 text-sm text-gray-700">${diagHtml}</div></div>` : ''}
                    </div>
                    <div class="bg-white border border-gray-200 rounded-xl p-3">
                        <div class="font-bold text-gray-800">Client-Centered Goals</div>
                        <div class="mt-2 text-sm text-gray-700">${goalsHtml}</div>
                    </div>
                    <div class="bg-white border border-gray-200 rounded-xl p-3">
                        <div class="font-bold text-gray-800">Asuhan Mandiri Pasien</div>
                        <div class="mt-2 text-sm text-gray-700">${selfHtml}</div>
                        ${acceptBtnHtml}
                    </div>
                </div>
                ${(redHtml || followHtml) ? `
                    <div class="mt-3 grid grid-cols-1 md:grid-cols-2 gap-3">
                        <div class="bg-white border border-gray-200 rounded-xl p-3">
                            <div class="font-bold text-gray-800">Red Flags</div>
                            <div class="mt-2 text-sm">${redHtml || '<div class="text-xs text-gray-500">(Tidak ada)</div>'}</div>
                        </div>
                        <div class="bg-white border border-gray-200 rounded-xl p-3">
                            <div class="font-bold text-gray-800">Anjuran Tindak Lanjut</div>
                            <div class="mt-2 text-sm">${followHtml || '<div class="text-xs text-gray-500">(Tidak ada)</div>'}</div>
                        </div>
                    </div>
                ` : ''}
                ${ai.catatan_aman ? `<div class="mt-3 text-xs text-gray-500">${escapeHtml(ai.catatan_aman)}</div>` : ''}
            `;
        }

        function renderSkriningGigiHistoryList(listEl, history, onSelect, selectedId) {
            if (!listEl) return;
            if (!Array.isArray(history) || history.length === 0) {
                listEl.innerHTML = '<div class="text-center p-3 bg-white rounded-xl text-xs text-gray-400 border border-dashed border-gray-200">Belum ada riwayat skrining.</div>';
                return;
            }

            listEl.innerHTML = '';
            history.forEach((rec) => {
                const tri = rec?.triase?.label || '—';
                const createdAt = rec?.created_at || '-';
                const id = rec?.id;
                const isSelected = selectedId && id && String(selectedId) === String(id);

                const d = rec?.data || {};
                const chips = [];
                if (d.nyeri === 'ya') chips.push('Nyeri');
                if (d.bengkak === 'ya') chips.push('Bengkak');
                if (d.gusi_berdarah === 'ya') chips.push('Gusi berdarah');
                if (d.bau_mulut === 'ya') chips.push('Bau mulut');
                if (d.gigi_goyang === 'ya') chips.push('Gigi goyang');
                if (d.luka_mulut === 'ya') chips.push('Luka/sariawan');

                const hasAI = !!rec?.ai;
                const html = `
                    <button type="button" class="w-full text-left p-3 rounded-xl border ${isSelected ? 'border-medical-400 bg-medical-50' : 'border-gray-200 bg-white hover:bg-gray-50'} transition" data-id="${escapeHtml(id)}">
                        <div class="flex items-start justify-between gap-3">
                            <div class="flex-1">
                                <div class="font-bold text-gray-800">${escapeHtml(createdAt)}</div>
                                <div class="text-xs text-gray-600 mt-1">${escapeHtml(tri)}${chips.length ? ` • ${escapeHtml(chips.join(' • '))}` : ''}</div>
                            </div>
                            <div class="text-[11px] font-bold ${hasAI ? 'text-purple-700' : 'text-gray-400'}">${hasAI ? 'AI siap' : 'AI kosong'}</div>
                        </div>
                    </button>
                `;
                const wrapper = document.createElement('div');
                wrapper.innerHTML = html;
                const btn = wrapper.firstElementChild;
                btn.addEventListener('click', () => onSelect(rec));
                listEl.appendChild(btn);
            });
        }

        async function geminiGenerateJsonWithFallback(primaryModel, fallbackModel, promptText) {
            const bodyObj = {
                systemInstruction: { parts: [{ text: "Anda Asisten AI Dental Hygiene. Jawab MURNI JSON tanpa markdown dan tanpa teks tambahan." }] },
                contents: [{ parts: [{ text: promptText }] }]
            };

            try {
                return await geminiGenerateContent(primaryModel, bodyObj);
            } catch (errPrimary) {
                console.warn('Dental AI: model utama gagal, fallback', errPrimary);
                showToast('Info AI', 'Model utama bermasalah, otomatis beralih ke fallback.', 'medical');
                return await geminiGenerateContent(fallbackModel, bodyObj);
            }
        }

        function extractCandidateText(result) {
            return result?.candidates?.[0]?.content?.parts?.map(p => p.text).filter(Boolean).join('') || '';
        }

        function tryParseJsonLoose(text) {
            if (!text) return null;
            let t = String(text).trim();
            t = t.replace(/```json/gi, '').replace(/```/g, '').trim();
            const start = t.indexOf('{');
            const end = t.lastIndexOf('}');
            if (start >= 0 && end > start) t = t.slice(start, end + 1);
            try {
                return JSON.parse(t);
            } catch (e) {
                return null;
            }
        }

        async function saveDentalAiToServer(skriningId, userId, aiObj, modelName) {
            try {
                const response = await fetch('https://inkola.polkesban.online/api.php?action=save_skrining_gigi_ai', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ skrining_id: skriningId, user_id: userId, ai: aiObj, ai_model: modelName })
                });
                const txt = await response.text();
                let res;
                try { res = txt ? JSON.parse(txt) : {}; } catch { res = { rawText: txt }; }
                if (!response.ok || res?.status !== 'success') throw new Error(res?.message || 'Gagal menyimpan analisis AI');
                return res?.data?.ai || aiObj;
            } catch (e) {
                console.warn('Gagal simpan AI ke server:', e);
                return aiObj;
            }
        }

        async function saveDentalAiReviewToServer(skriningId, userId, reviewerId, status, aiReviewResult) {
            try {
                const response = await fetch('https://inkola.polkesban.online/api.php?action=save_skrining_gigi_ai_review', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ skrining_id: skriningId, user_id: userId, reviewer_id: reviewerId, status: status, ai_review: aiReviewResult })
                });
                const txt = await response.text();
                let res;
                try { res = txt ? JSON.parse(txt) : {}; } catch { res = { rawText: txt }; }
                if (!response.ok || res?.status !== 'success') throw new Error(res?.message || 'Gagal menyimpan review AI');
                return res?.data?.record || null;
            } catch (e) {
                console.warn('Gagal simpan review AI ke server:', e);
                throw e;
            }
        }

        async function saveDentalSelfCareAcceptanceToServer(skriningId, userId, aiSavedAt, verifiedAt) {
            const response = await fetch('https://inkola.polkesban.online/api.php?action=save_skrining_gigi_selfcare_accept', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    skrining_id: skriningId,
                    user_id: userId,
                    accepted_ai_saved_at: aiSavedAt || null,
                    accepted_verified_at: verifiedAt || null
                })
            });
            const txt = await response.text();
            let res;
            try { res = txt ? JSON.parse(txt) : {}; } catch { res = { rawText: txt }; }
            if (!response.ok || res?.status !== 'success') throw new Error(res?.message || 'Gagal menyimpan status persetujuan.');
            return res?.data?.record || null;
        }

        async function loadSkriningGigiPasien() {
            if (!currentUserId) return;
            const badge = document.getElementById('skriningGigiLastBadge');
            const summary = document.getElementById('skriningGigiLastSummary');
            const listEl = document.getElementById('skriningGigiHistoryList');
            const aiOut = document.getElementById('skriningGigiAiOutput');
            if (!badge || !summary) return;

            syncSkriningGigiCollapseButtons();
            refreshSkriningGigiSubmitLabelPasien();

            badge.textContent = '';
            try {
                const res = await fetch(`https://inkola.polkesban.online/api.php?action=get_skrining_gigi&user_id=${currentUserId}`);
                const result = await res.json();
                if (result?.status === 'success' && result.data?.history) {
                    skriningGigiHistoryPasien = Array.isArray(result.data.history) ? result.data.history : [];
                    refreshSkriningGigiSubmitLabelPasien();
                    applySkriningGigiMobileDefaults();
                    syncSkriningGigiCollapseButtons();
                    const preferredId = skriningGigiSelectedPasien?.id;
                    const selected = (preferredId ? skriningGigiHistoryPasien.find(r => String(r.id) === String(preferredId)) : null) || (result.data.last || skriningGigiHistoryPasien[0] || null);
                    if (selected) {
                        skriningGigiSelectedPasien = selected;
                        syncDentalAiPasienHeaderAndButtons(selected);
                        renderSkriningGigiSummary(summary, selected);
                        badge.textContent = 'Terakhir: ' + (selected.created_at || '-');

                        const onSelect = (rec) => {
                            skriningGigiSelectedPasien = rec;
                            syncDentalAiPasienHeaderAndButtons(rec);
                            renderSkriningGigiSummary(summary, rec);
                            renderSkriningGigiHistoryList(listEl, skriningGigiHistoryPasien, onSelect, rec?.id);
                            const picked = pickDentalAiForPasien(rec);
                            renderAiDentalAnalysis(aiOut, picked?.ai || null, { verification: picked?.verification || null, reviewHtml: picked?.reviewHtml || '' });
                        };
                        renderSkriningGigiHistoryList(listEl, skriningGigiHistoryPasien, onSelect, selected?.id);
                        const pickedFirst = pickDentalAiForPasien(selected);
                        renderAiDentalAnalysis(aiOut, pickedFirst?.ai || null, { verification: pickedFirst?.verification || null, reviewHtml: pickedFirst?.reviewHtml || '' });
                    } else {
                        skriningGigiHistoryPasien = [];
                        summary.classList.add('hidden');
                        summary.innerHTML = '';
                        badge.textContent = 'Belum pernah diisi';
                        syncDentalAiPasienHeaderAndButtons(null);
                        if (listEl) listEl.innerHTML = '<div class="text-center p-3 bg-white rounded-xl text-xs text-gray-400 border border-dashed border-gray-200">Belum ada riwayat skrining.</div>';
                        if (aiOut) aiOut.innerHTML = '<div class="text-xs text-gray-500">Isi skrining terlebih dahulu untuk mendapatkan analisis.</div>';
                        refreshSkriningGigiSubmitLabelPasien();
                        applySkriningGigiMobileDefaults();
                        syncSkriningGigiCollapseButtons();
                    }
                } else {
                    skriningGigiHistoryPasien = [];
                    summary.classList.add('hidden');
                    summary.innerHTML = '';
                    badge.textContent = 'Belum pernah diisi';
                    syncDentalAiPasienHeaderAndButtons(null);
                    if (listEl) listEl.innerHTML = '<div class="text-center p-3 bg-white rounded-xl text-xs text-gray-400 border border-dashed border-gray-200">Belum ada riwayat skrining.</div>';
                    if (aiOut) aiOut.innerHTML = '<div class="text-xs text-gray-500">Isi skrining terlebih dahulu untuk mendapatkan analisis.</div>';
                    refreshSkriningGigiSubmitLabelPasien();
                    applySkriningGigiMobileDefaults();
                    syncSkriningGigiCollapseButtons();
                }
            } catch (e) {
                skriningGigiHistoryPasien = [];
                summary.classList.add('hidden');
                summary.innerHTML = '';
                badge.textContent = 'Gagal memuat';
                syncDentalAiPasienHeaderAndButtons(null);
                if (listEl) listEl.innerHTML = '<div class="text-center p-3 bg-white rounded-xl text-xs text-red-400 border border-dashed border-red-200">Gagal memuat riwayat skrining.</div>';
                if (aiOut) aiOut.innerHTML = '<div class="text-xs text-gray-500">Tidak dapat memuat analisis.</div>';
                refreshSkriningGigiSubmitLabelPasien();
                applySkriningGigiMobileDefaults();
                syncSkriningGigiCollapseButtons();
            }
        }

        async function simpanSkriningGigi(event) {
            event.preventDefault();
            if (!currentUserId) return;

            const btn = document.getElementById('btnSimpanSkriningGigi');
            if (btn) { btn.disabled = true; setSkriningGigiSubmitText('Menyimpan...'); }

            try {
                const payload = {
                    nyeri: getRadioValue('dg_nyeri', 'tidak'),
                    nyeri_skala: document.getElementById('dg_nyeri_skala')?.value || '',
                    nyeri_lokasi: document.getElementById('dg_nyeri_lokasi')?.value?.trim() || '',
                    bengkak: getRadioValue('dg_bengkak', 'tidak'),
                    gusi_berdarah: getRadioValue('dg_gusi_berdarah', 'tidak'),
                    bau_mulut: getRadioValue('dg_bau_mulut', 'tidak'),
                    gigi_goyang: getRadioValue('dg_gigi_goyang', 'tidak'),
                    luka_mulut: getRadioValue('dg_luka_mulut', 'tidak'),
                    luka_durasi: document.getElementById('dg_luka_durasi')?.value || '',
                    sikat_2x: document.getElementById('dg_sikat_2x')?.checked ? 1 : 0,
                    bersihkan_lidah: document.getElementById('dg_bersihkan_lidah')?.checked ? 1 : 0,
                    benang_gigi: document.getElementById('dg_benang_gigi')?.checked ? 1 : 0,
                    kumur_fluoride: document.getElementById('dg_kumur_fluoride')?.checked ? 1 : 0,
                    kontrol_terakhir: document.getElementById('dg_kontrol_terakhir')?.value || '',
                    catatan: document.getElementById('dg_catatan')?.value?.trim() || ''
                };

                const triase = hitungTriaseSkriningGigi(payload);
                const response = await fetch('https://inkola.polkesban.online/api.php?action=save_skrining_gigi', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ user_id: currentUserId, data: payload, triase: triase })
                });

                const resultText = await response.text();
                let result;
                try { result = resultText ? JSON.parse(resultText) : {}; } catch { result = { rawText: resultText }; }
                if (!response.ok || result?.status !== 'success') throw new Error(result?.message || 'Gagal menyimpan skrining');

                showToast('Berhasil', 'Skrining gigi & mulut tersimpan.', 'success');
                await loadSkriningGigiPasien();
            } catch (e) {
                showToast('Gagal', e?.message || 'Tidak dapat menyimpan data.', 'danger');
            } finally {
                if (btn) { btn.disabled = false; refreshSkriningGigiSubmitLabelPasien(); }
                applySkriningGigiMobileDefaults();
                syncSkriningGigiCollapseButtons();
            }
        }

        async function loadSkriningGigiNers() {
            const card = document.getElementById('nersDentalScreeningCard');
            const historyBox = document.getElementById('nersDentalScreeningHistory');
            const aiBox = document.getElementById('nersDentalAiBox');
            if (!card) return;
            if (!currentPasienId) {
                card.classList.add('hidden');
                card.innerHTML = '';
                if (historyBox) { historyBox.classList.add('hidden'); historyBox.innerHTML = ''; }
                if (aiBox) { aiBox.classList.add('hidden'); aiBox.innerHTML = ''; }
                return;
            }

            card.classList.remove('hidden');
            card.innerHTML = '<div class="text-xs text-gray-400 text-center"><i class="fa-solid fa-spinner fa-spin"></i> Memuat skrining gigi...</div>';
            try {
                const res = await fetch(`https://inkola.polkesban.online/api.php?action=get_skrining_gigi&user_id=${currentPasienId}`);
                const result = await res.json();
                if (result?.status === 'success' && result.data?.history) {
                    skriningGigiHistoryNers = Array.isArray(result.data.history) ? result.data.history : [];
                    const preferredId = skriningGigiSelectedNers?.id;
                    const selected = (preferredId ? skriningGigiHistoryNers.find(r => String(r.id) === String(preferredId)) : null) || (result.data.last || skriningGigiHistoryNers[0] || null);
                    skriningGigiSelectedNers = selected;

                    // Notifikasi input data baru (skrining gigi)
                    try {
                        const lastCreatedAt = (result.data.last && result.data.last.created_at) ? String(result.data.last.created_at) : (skriningGigiHistoryNers[0]?.created_at ? String(skriningGigiHistoryNers[0].created_at) : '');
                        if (lastCreatedAt) {
                            const k = `inkola_seen_dental_createdat_${String(currentPasienId)}`;
                            const prev = localStorage.getItem(k) || '';
                            if (prev && prev !== lastCreatedAt) {
                                pushNotification('Data Baru', 'Ada input skrining gigi & mulut baru dari pasien.', { metaKey: `${k}_${lastCreatedAt}`, device: true, action: { type: 'ners_panel', pasienId: String(currentPasienId), panel: 'dental' } });
                            }
                            localStorage.setItem(k, lastCreatedAt);
                        }
                    } catch (e) {}

                    if (selected) {
                        const triase = selected.triase || {};
                        const createdAt = selected.created_at || '-';
                        const d = selected.data || {};
                        const hasAi = !!(selected.ai && typeof selected.ai === 'object' && Object.keys(selected.ai).length);
                        const chips = [];
                        if (d.nyeri === 'ya') chips.push('Nyeri');
                        if (d.bengkak === 'ya') chips.push('Bengkak');
                        if (d.gusi_berdarah === 'ya') chips.push('Gusi berdarah');
                        if (d.bau_mulut === 'ya') chips.push('Bau mulut');
                        if (d.gigi_goyang === 'ya') chips.push('Gigi goyang');
                        if (d.luka_mulut === 'ya') chips.push('Luka/sariawan');

                        card.innerHTML = `
                            <div class="flex items-start justify-between gap-3">
                                <div class="flex-1">
                                    <div class="font-bold text-gray-800">Skrining Gigi (Dipilih)</div>
                                    <div class="text-xs text-gray-500 mt-1">Diisi: ${escapeHtml(createdAt)}</div>
                                    <div class="mt-2 text-sm"><span class="font-bold">${escapeHtml(triase.label || '—')}</span></div>
                                    <div class="text-xs text-gray-600 mt-1">${escapeHtml(chips.length ? chips.join(' • ') : 'Tidak ada keluhan utama.')}</div>
                                </div>
                                <div class="flex gap-2">
                                    <button type="button" onclick="generateDentalAiForNers()" class="text-xs font-bold text-white bg-purple-600 px-3 py-2 rounded-xl transition ${hasAi ? 'opacity-50 cursor-not-allowed' : 'hover:bg-purple-700'}" ${hasAi ? 'disabled' : ''}>AI</button>
                                    <button type="button" onclick="printDentalSummary('ners')" class="text-xs font-bold text-gray-700 bg-white border border-gray-200 px-3 py-2 rounded-xl hover:bg-gray-100 transition">Print</button>
                                </div>
                            </div>
                        `;

                        if (historyBox) {
                            historyBox.classList.remove('hidden');
                            historyBox.innerHTML = `
                                <div class="flex items-center justify-between">
                                    <div class="font-bold text-gray-800">Riwayat Skrining</div>
                                    <button type="button" onclick="loadSkriningGigiNers()" class="text-xs font-bold text-medical-700 bg-gray-50 border border-gray-200 px-3 py-2 rounded-xl hover:bg-gray-100 transition">Refresh</button>
                                </div>
                                <div id="nersDentalHistoryList" class="mt-2 space-y-2"></div>
                            `;
                            const listEl = document.getElementById('nersDentalHistoryList');
                            const onSelect = (rec) => {
                                skriningGigiSelectedNers = rec;
                                loadSkriningGigiNers();
                            };
                            renderSkriningGigiHistoryList(listEl, skriningGigiHistoryNers, onSelect, selected?.id);
                        }

                        if (aiBox) {
                            aiBox.classList.remove('hidden');
                            const picked = pickDentalAiForNers(selected);
                            const effectiveAi = picked?.ai || null;
                            const verification = picked?.verification || null;
                            const reviewHtmlExisting = picked?.reviewHtml || '';
                            const initialReviewHtml = reviewHtmlExisting || formatDentalAiReviewHtmlFromAi(effectiveAi);
                            const aiResultForEditor = getDentalAiResult(effectiveAi);
                            aiBox.innerHTML = `
                                <div class="font-bold text-gray-800">${escapeHtml(String(verification?.status || '').toLowerCase().trim() === 'verified' ? 'Hasil Analisis' : 'Analisis AI (Sementara)')}</div>
                                <div id="nersDentalAiOutput" class="mt-2"></div>
                                ${aiResultForEditor ? `
                                    <div class="mt-3 bg-white border border-gray-200 rounded-xl p-3">
                                        <div class="font-bold text-gray-800">Edit &amp; Verifikasi (Terapis Gigi)</div>
                                        <div class="text-[11px] text-gray-500 mt-1">Edit ringkasan klinis tanpa kode/JSON, lalu simpan draft atau verifikasi.</div>
                                        <textarea id="nersDentalAiReviewEditor"></textarea>
                                        <div class="mt-2 flex gap-2">
                                            <button type="button" onclick="saveDentalAiReview('draft')" class="flex-1 text-xs font-bold text-gray-700 bg-white border border-gray-200 px-3 py-3 rounded-xl hover:bg-gray-100 transition">Simpan Draft</button>
                                            <button type="button" onclick="saveDentalAiReview('verified')" class="flex-1 text-xs font-bold text-white bg-medical-600 px-3 py-3 rounded-xl hover:bg-medical-700 transition">Verifikasi (Terapis Gigi)</button>
                                        </div>
                                    </div>
                                ` : `<div class="mt-3 text-xs text-gray-500">Belum ada output AI untuk diedit/verifikasi.</div>`}
                                <div class="text-[11px] text-gray-500 mt-2">Catatan: Output AI bersifat pendukung dan bukan pengganti pemeriksaan klinis.</div>
                            `;
                            renderAiDentalAnalysis(document.getElementById('nersDentalAiOutput'), effectiveAi, { verification, reviewHtml: reviewHtmlExisting });
                            if (aiResultForEditor) {
                                setTimeout(() => initDentalReviewTinyMCE(sanitizeTinyHtml(initialReviewHtml)), 0);
                            }
                        }
                    } else {
                        card.innerHTML = '<div class="text-xs text-gray-500">Belum ada skrining gigi untuk pasien ini.</div>';
                        if (historyBox) { historyBox.classList.add('hidden'); historyBox.innerHTML = ''; }
                        if (aiBox) { aiBox.classList.add('hidden'); aiBox.innerHTML = ''; }
                    }
                } else {
                    card.innerHTML = '<div class="text-xs text-gray-500">Belum ada skrining gigi untuk pasien ini.</div>';
                    if (historyBox) { historyBox.classList.add('hidden'); historyBox.innerHTML = ''; }
                    if (aiBox) { aiBox.classList.add('hidden'); aiBox.innerHTML = ''; }
                }
            } catch (e) {
                card.innerHTML = '<div class="text-xs text-red-500">Gagal memuat skrining gigi.</div>';
                if (historyBox) { historyBox.classList.add('hidden'); historyBox.innerHTML = ''; }
                if (aiBox) { aiBox.classList.add('hidden'); aiBox.innerHTML = ''; }
            }
        }

        async function saveDentalAiReview(status) {
            try {
                if (!currentUserId) throw new Error('User belum login.');
                if (!currentPasienId) throw new Error('Pasien belum dipilih.');
                if (!skriningGigiSelectedNers?.id) throw new Error('Belum ada skrining dipilih.');
                const tiny = (typeof tinymce !== 'undefined') ? tinymce.get('nersDentalAiReviewEditor') : null;
                const fallbackEl = document.getElementById('nersDentalAiReviewEditor');
                const rawHtml = tiny ? tiny.getContent() : (fallbackEl ? String(fallbackEl.value || '') : '');
                const cleanHtml = sanitizeTinyHtml(rawHtml);
                const rawText = tiny ? tiny.getContent({ format: 'text' }) : (fallbackEl ? String(fallbackEl.value || '') : '');
                const cleanText = String(rawText || '').trim();
                if (!cleanText) throw new Error('Editor masih kosong.');

                const payload = { review_html: cleanHtml, review_text: cleanText };

                await saveDentalAiReviewToServer(
                    parseInt(skriningGigiSelectedNers.id, 10),
                    parseInt(currentPasienId, 10),
                    parseInt(currentUserId, 10),
                    status,
                    payload
                );
                showToast('Berhasil', status === 'verified' ? 'Review terverifikasi (Terapis Gigi).' : 'Draft review tersimpan.', 'success');
                await loadSkriningGigiNers();
            } catch (e) {
                showToast('Gagal', e?.message || 'Tidak dapat menyimpan review.', 'danger');
            }
        }

        async function generateDentalAiForPasien() {
            if (!skriningGigiSelectedPasien?.id || !skriningGigiSelectedPasien?.data) return showToast('Peringatan', 'Pilih riwayat skrining terlebih dahulu.', 'warning');
            if (skriningGigiSelectedPasien?.ai && typeof skriningGigiSelectedPasien.ai === 'object' && Object.keys(skriningGigiSelectedPasien.ai).length) {
                return showToast('Info', 'Analisis sudah dibuat untuk skrining ini. Isi/perbarui skrining untuk analisis berikutnya.', 'warning');
            }

            const btn = document.getElementById('btnGenerateDentalAI');
            const out = document.getElementById('skriningGigiAiOutput');
            const original = btn?.textContent;
            if (btn) { btn.disabled = true; btn.textContent = 'Menganalisis...'; }
            if (out) out.innerHTML = '<div class="text-xs text-gray-500"><i class="fa-solid fa-spinner fa-spin"></i> AI sedang menganalisis...</div>';

            try {
                const { edukasi, edukasiFallback } = getAIModels();
                const data = skriningGigiSelectedPasien.data;
                const triase = skriningGigiSelectedPasien.triase || {};
                const canonicalNeeds = getDarbyWalshCanonicalNeeds();
                const prompt = `Buat analisis dental hygiene berdasarkan hasil skrining berikut.\n\n` +
                    `KONTEKS: Ini adalah analisis sementara untuk membantu edukasi dan asuhan mandiri pasien. Jangan membuat klaim diagnosis pasti.\n` +
                    `Gunakan kerangka "8 kebutuhan manusia" Darby & Walsh dan WAJIB menggunakan daftar & urutan berikut:\n` +
                    `${canonicalNeeds.map((n, i) => `${i + 1}. ${n}`).join('\\n')}\n` +
                    `ATURAN: Field need di output HARUS persis salah satu dari 8 kebutuhan di atas (jangan diganti dengan kebutuhan lain seperti "Nutritionally sound and appropriate dietary intake").\n` +
                    `ARAHAN KLINIS: Jangan buat bagian "Diagnosis" terpisah. Masukkan masalah/diagnosis sementara sebagai bagian dari penyebab (related_to / r/t) atau tanda-gejala (as_evidenced_by / aeb) pada tiap kebutuhan Darby & Walsh.\n` +
                    `Contoh format (1 kebutuhan): "Tidak terpenuhinya <need> sehubungan dengan <related_to/diagnosis> ditandai oleh <as_evidenced_by>".\n\n` +
                    `DATA SKRINING (JSON): ${JSON.stringify(data)}\n` +
                    `TRIASE RINGKAS: ${JSON.stringify(triase)}\n\n` +
                    `ATURAN OUTPUT: WAJIB MURNI JSON TANPA MARKDOWN. Schema JSON yang harus Anda hasilkan:\n` +
                    `{\n` +
                    `  "darby_walsh_human_needs": [\n` +
                    `    {\n` +
                    `      "need":"... (total 8 item, pakai daftar & urutan 1-8 persis seperti yang diberikan)",\n` +
                    `      "status":"terpenuhi|bermasalah|tidak_diketahui",\n` +
                    `      "priority":1,\n` +
                    `      "diagnosis":"... (judul masalah/diagnosis singkat; contoh: Risiko Tinggi Progresi Penyakit Oral)",\n` +
                    `      "related_to":["..."],\n` +
                    `      "as_evidenced_by":["..."],\n` +
                    `      "statement":"... (1 kalimat ringkas sesuai contoh r/t dan aeb)",\n` +
                    `      "evidence":"... (ringkas; opsional)"\n` +
                    `    }\n` +
                    `  ],\n` +
                    `  "client_centered_goals": [ "..." ... max 5 ],\n` +
                    `  "asuhan_mandiri_pasien": [ "..." ... max 8 ],\n` +
                    `  "anjuran_tindak_lanjut": [ "..." ... max 6 ],\n` +
                    `  "red_flags": [ "..." ... max 6 ],\n` +
                    `  "catatan_aman": "..."\n` +
                    `}`;

                const result = await geminiGenerateJsonWithFallback(edukasi, edukasiFallback, prompt);
                const text = extractCandidateText(result);
                const aiObj = tryParseJsonLoose(text) || { raw_text: text };
                if (aiObj && typeof aiObj === 'object' && Array.isArray(aiObj.darby_walsh_human_needs)) {
                    aiObj.darby_walsh_human_needs = canonicalizeDarbyWalshNeeds(aiObj.darby_walsh_human_needs);
                }
                const savedAi = await saveDentalAiToServer(skriningGigiSelectedPasien.id, currentUserId, aiObj, edukasi);

                // Update local cache (review lama akan di-reset di server)
                skriningGigiSelectedPasien.ai = savedAi;
                skriningGigiSelectedPasien.ai_review = null;
                skriningGigiSelectedPasien.ai_review_status = null;
                skriningGigiSelectedPasien.ai_reviewed_by = null;
                skriningGigiSelectedPasien.ai_reviewed_at = null;
                skriningGigiHistoryPasien = (skriningGigiHistoryPasien || []).map(r => String(r.id) === String(skriningGigiSelectedPasien.id)
                    ? { ...r, ai: savedAi, ai_review: null, ai_review_status: null, ai_reviewed_by: null, ai_reviewed_at: null }
                    : r);

                await loadSkriningGigiPasien();
                showToast('Berhasil', 'Analisis AI tersimpan.', 'success');
            } catch (e) {
                console.error(e);
                showToast('Gagal', e?.message || 'Tidak dapat memproses AI.', 'danger');
                if (out) out.innerHTML = '<div class="text-xs text-red-500">Gagal membuat analisis AI.</div>';
            } finally {
                if (btn) { btn.disabled = false; btn.textContent = original || 'Buat Analisis AI'; }
            }
        }

        async function generateDentalAiForNers() {
            if (!skriningGigiSelectedNers?.id || !skriningGigiSelectedNers?.data) return showToast('Peringatan', 'Belum ada skrining dipilih.', 'warning');
            if (skriningGigiSelectedNers?.ai && typeof skriningGigiSelectedNers.ai === 'object' && Object.keys(skriningGigiSelectedNers.ai).length) {
                return showToast('Info', 'Analisis sudah dibuat untuk skrining ini. Minta pasien isi/perbarui skrining untuk analisis berikutnya.', 'warning');
            }
            const aiOut = document.getElementById('nersDentalAiOutput');
            if (aiOut) aiOut.innerHTML = '<div class="text-xs text-gray-500"><i class="fa-solid fa-spinner fa-spin"></i> AI sedang menganalisis...</div>';

            try {
                const { edukasi, edukasiFallback } = getAIModels();
                const data = skriningGigiSelectedNers.data;
                const triase = skriningGigiSelectedNers.triase || {};
                const canonicalNeeds = getDarbyWalshCanonicalNeeds();
                const prompt = `Buat analisis dental hygiene untuk pasien (untuk lampiran asesmen).\n` +
                    `ATURAN: analisis sementara, bukan diagnosis pasti, gunakan 8 kebutuhan manusia Darby & Walsh.\n\n` +
                    `WAJIB menggunakan daftar & urutan 8 kebutuhan berikut:\n` +
                    `${canonicalNeeds.map((n, i) => `${i + 1}. ${n}`).join('\\n')}\n\n` +
                    `Jangan buat bagian "Diagnosis" terpisah; diagnosis/masalah sementara harus menjadi bagian dari related_to (r/t) atau as_evidenced_by (aeb) pada tiap kebutuhan.\n\n` +
                    `DATA SKRINING (JSON): ${JSON.stringify(data)}\n` +
                    `TRIASE RINGKAS: ${JSON.stringify(triase)}\n\n` +
                    `OUTPUT HARUS MURNI JSON TANPA MARKDOWN dengan schema sama seperti berikut:\n` +
                    `{\n` +
                    `  "darby_walsh_human_needs": [ {"need":"...","status":"...","priority":1,"diagnosis":"...","related_to":["..."],"as_evidenced_by":["..."],"statement":"...","evidence":"..."} ... total 8 item ],\n` +
                    `  "client_centered_goals": ["..."],\n` +
                    `  "asuhan_mandiri_pasien": ["..."],\n` +
                    `  "anjuran_tindak_lanjut": ["..."],\n` +
                    `  "red_flags": ["..."],\n` +
                    `  "catatan_aman": "..."\n` +
                    `}`;

                const result = await geminiGenerateJsonWithFallback(edukasi, edukasiFallback, prompt);
                const text = extractCandidateText(result);
                const aiObj = tryParseJsonLoose(text) || { raw_text: text };
                if (aiObj && typeof aiObj === 'object' && Array.isArray(aiObj.darby_walsh_human_needs)) {
                    aiObj.darby_walsh_human_needs = canonicalizeDarbyWalshNeeds(aiObj.darby_walsh_human_needs);
                }
                const savedAi = await saveDentalAiToServer(skriningGigiSelectedNers.id, currentPasienId, aiObj, edukasi);

                skriningGigiSelectedNers.ai = savedAi;
                skriningGigiSelectedNers.ai_review = null;
                skriningGigiSelectedNers.ai_review_status = null;
                skriningGigiSelectedNers.ai_reviewed_by = null;
                skriningGigiSelectedNers.ai_reviewed_at = null;
                skriningGigiHistoryNers = (skriningGigiHistoryNers || []).map(r => String(r.id) === String(skriningGigiSelectedNers.id)
                    ? { ...r, ai: savedAi, ai_review: null, ai_review_status: null, ai_reviewed_by: null, ai_reviewed_at: null }
                    : r);
                await loadSkriningGigiNers();
                showToast('Berhasil', 'Analisis AI tersimpan.', 'success');
            } catch (e) {
                console.error(e);
                showToast('Gagal', e?.message || 'Tidak dapat memproses AI.', 'danger');
                if (aiOut) aiOut.innerHTML = '<div class="text-xs text-red-500">Gagal membuat analisis AI.</div>';
            }
        }

        function formatAiPrettyText(ai) {
            if (!ai || typeof ai !== 'object') return null;
            const normalized = (ai && typeof ai === 'object' && ai.result && typeof ai.result === 'object') ? ai.result : ai;
            const diagnosis = Array.isArray(normalized.diagnosis_sementara) ? normalized.diagnosis_sementara : [];
            const goals = Array.isArray(normalized.client_centered_goals) ? normalized.client_centered_goals : [];
            const selfCare = Array.isArray(normalized.asuhan_mandiri_pasien) ? normalized.asuhan_mandiri_pasien : [];
            const needsRaw = Array.isArray(normalized.darby_walsh_human_needs) ? normalized.darby_walsh_human_needs : [];
            const needs = canonicalizeDarbyWalshNeeds(needsRaw);
            const red = Array.isArray(normalized.red_flags) ? normalized.red_flags : [];
            const follow = Array.isArray(normalized.anjuran_tindak_lanjut) ? normalized.anjuran_tindak_lanjut : [];

            let out = '';
            const needsHaveEmbeddedDiagnosis = needs.some(n => {
                if (!n || typeof n !== 'object') return false;
                const statement = n.statement || n.diagnosis_statement || n.rangkuman || '';
                const dx = n.diagnosis || n.masalah || n.problem || '';
                const rel = n.related_to || n.sehubungan_dengan || n.relatedFactors || '';
                const aeb = n.as_evidenced_by || n.ditandai_oleh || n.defining_characteristics || '';
                return !!(String(statement || '').trim() || String(dx || '').trim() || asStringArray(rel).length || asStringArray(aeb).length);
            });

            if (!needsHaveEmbeddedDiagnosis && diagnosis.length) {
                out += 'DIAGNOSIS SEMENTARA:\n' + diagnosis.map((d, i) => `${i + 1}. ${d.judul || d.diagnosis || ''}${d.alasan ? ' — ' + d.alasan : ''}`).join('\n') + '\n\n';
            }
            if (goals.length) {
                out += 'CLIENT-CENTERED GOALS:\n' + goals.map((g, i) => `${i + 1}. ${g}`).join('\n') + '\n\n';
            }
            if (selfCare.length) {
                out += 'ASUHAN MANDIRI PASIEN:\n' + selfCare.map((a, i) => `${i + 1}. ${a}`).join('\n') + '\n\n';
            }
            if (needs.length) {
                out += 'DARBY & WALSH (8 KEBUTUHAN MANUSIA):\n' + needs.map((n, i) => {
                    const need = normalizeDarbyWalshNeedName(n.need || n.kebutuhan || '');
                    const status = n.status || '';
                    const priority = (n.priority != null) ? ` (Prioritas ${n.priority})` : '';
                    const statement = (n.statement || n.diagnosis_statement || n.rangkuman || '').trim();
                    const dx = (n.diagnosis || n.masalah || n.problem || '').trim();
                    const relatedTo = asStringArray(n.related_to || n.sehubungan_dengan || n.relatedFactors);
                    const aeb = asStringArray(n.as_evidenced_by || n.ditandai_oleh || n.defining_characteristics);

                    let lines = [`${i + 1}. ${need} — ${status}${priority}`];
                    if (dx) lines.push(`   Dx/Masalah: ${dx}`);
                    if (statement) lines.push(`   Ringkas: ${statement}`);
                    if (relatedTo.length) lines.push(`   r/t: ${relatedTo.join('; ')}`);
                    if (aeb.length) lines.push(`   aeb: ${aeb.join('; ')}`);
                    if (!dx && !statement && !relatedTo.length && !aeb.length && n.evidence) lines.push(`   Bukti: ${n.evidence}`);
                    return lines.join('\n');
                }).join('\n') + '\n\n';
            }
            if (red.length) {
                out += 'RED FLAGS:\n' + red.map((r, i) => `${i + 1}. ${r}`).join('\n') + '\n\n';
            }
            if (follow.length) {
                out += 'ANJURAN TINDAK LANJUT:\n' + follow.map((f, i) => `${i + 1}. ${f}`).join('\n') + '\n\n';
            }
            if (normalized.catatan_aman) out += 'CATATAN AMAN:\n' + normalized.catatan_aman + '\n';
            return out.trim() || null;
        }

        async function acceptDentalSelfCareToTasks() {
            if (!currentUserId) return showToast('Peringatan', 'Sesi tidak valid.', 'warning');
            const rec = skriningGigiSelectedPasien;
            const skriningId = rec?.id;
            const aiWrapper = rec?.ai;
            const aiObj = (aiWrapper && typeof aiWrapper === 'object' && aiWrapper.result && typeof aiWrapper.result === 'object') ? aiWrapper.result : aiWrapper;
            const selfCare = Array.isArray(aiObj?.asuhan_mandiri_pasien) ? aiObj.asuhan_mandiri_pasien : [];
            if (!skriningId || !selfCare.length) return showToast('Info', 'Tidak ada rencana asuhan mandiri untuk dijadikan tugas.', 'warning');

            const acceptance = getDentalSelfCareAcceptanceState(rec);
            if (acceptance.disabled) {
                showToast('Info', 'Rencana ini sudah dijadikan tugas harian.', 'warning');
                return;
            }

            const truncateText = (text, maxChars) => {
                const s = String(text || '').replace(/\s+/g, ' ').trim();
                if (!s) return '';
                if (s.length <= maxChars) return s;
                return s.slice(0, Math.max(0, maxChars - 1)).trimEnd() + '…';
            };

            const toTaskTitle = (item) => {
                const s = String(item || '').trim();
                if (!s) return '';
                // Keep the title short to fit typical VARCHAR columns
                // Prefer first sentence/phrase.
                const first = s.split(/(?<=[.!?])\s+|\n+/)[0] || s;
                return truncateText(first, 120);
            };

            const times = ['07:00', '12:00', '19:00'];
            try {
                for (let i = 0; i < selfCare.length; i++) {
                    const fullText = String(selfCare[i] || '').trim();
                    if (!fullText) continue;
                    const nama = toTaskTitle(fullText);
                    const waktu = times[i % times.length];
                    const resp = await fetch('https://inkola.polkesban.online/api.php?action=save_tugas', {
                        method: 'POST',
                        headers: { 'Content-Type': 'application/json' },
                        body: JSON.stringify({
                            user_id: currentUserId,
                            // DB column `jenis` is likely a short enum/varchar; keep it compatible.
                            jenis: 'kesehatan_gigi',
                            nama_tugas: nama,
                            deskripsi: truncateText(`Dari asuhan mandiri skrining gigi (ID: ${skriningId}): ${fullText}`, 900),
                            waktu_tugas: waktu
                        })
                    });
                    const json = await resp.json();
                    if (json?.status !== 'success') {
                        throw new Error(json?.message || 'Gagal menambahkan tugas.');
                    }
                }

                const nowSql = new Date().toISOString().slice(0, 19).replace('T', ' ');
                const aiSavedAt = acceptance.currentAiSavedAt || nowSql;
                const verifiedAt = acceptance.currentVerifiedAt || null;

                // Simpan ke server untuk konsistensi lintas device
                try {
                    await saveDentalSelfCareAcceptanceToServer(parseInt(skriningId, 10), parseInt(currentUserId, 10), aiSavedAt, verifiedAt);
                } catch (e) {
                    console.warn('Gagal simpan persetujuan ke server, fallback lokal.', e);
                }

                // Simpan juga lokal (per versi) untuk respon UI cepat & fallback
                const localKey = acceptance.acceptedLocalKey || buildDentalAcceptanceLocalKey(rec);
                if (localKey) localStorage.setItem(localKey, '1');

                // Update state lokal agar tombol langsung nonaktif
                rec.selfcare_tasks_accepted_at = nowSql;
                rec.selfcare_tasks_accepted_ai_saved_at = aiSavedAt;
                rec.selfcare_tasks_accepted_verified_at = verifiedAt;

                if (typeof loadTugasPasien === 'function') loadTugasPasien();
                try { await loadSkriningGigiPasien(); } catch { /* ignore */ }
                showToast('Berhasil', 'Asuhan mandiri ditambahkan ke Tugas Harian (Beranda).', 'success');
            } catch (e) {
                console.error(e);
                showToast('Gagal', e?.message || 'Tidak dapat menyimpan tugas.', 'danger');
            }
        }

        function printDentalSummary(role) {
            const isPasien = role === 'pasien';
            const rec = isPasien ? skriningGigiSelectedPasien : skriningGigiSelectedNers;
            const userId = isPasien ? currentUserId : currentPasienId;

            if (!rec?.data) {
                showToast('Peringatan', 'Tidak ada skrining yang dipilih.', 'warning');
                return;
            }

            const patientName = isPasien
                ? (localStorage.getItem('inkola_userName') || 'Pasien')
                : (document.getElementById('selectPasien')?.options?.[document.getElementById('selectPasien')?.selectedIndex]?.text || 'Pasien');

            const nersName = localStorage.getItem('inkola_userRole') === 'pasien'
                ? (activeNersName || 'Ners')
                : (localStorage.getItem('inkola_userName') || 'Ners');

            const createdAt = rec.created_at || '-';
            const tri = rec.triase?.label || '-';
            const dataJson = rec.data;
            const ai = rec.ai || null;

            const status = String(rec?.ai_review_status || '').toLowerCase().trim();
            const verification = buildDentalVerificationMetaFromRecord(rec);
            const reviewHtml = extractDentalReviewHtml(rec);

            const pretty = formatAiPrettyText(ai);
            const aiText = pretty ? escapeHtml(pretty) : 'Belum ada analisis AI.';

            const screeningHtml = (() => {
                const d = dataJson || {};
                const lines = [];
                const add = (label, value) => {
                    const v = String(value || '').trim();
                    if (!v) return;
                    lines.push(`<tr><td style="width:220px; padding:6px 8px; border:1px solid #e5e7eb; font-weight:bold;">${escapeHtml(label)}</td><td style="padding:6px 8px; border:1px solid #e5e7eb;">${escapeHtml(v)}</td></tr>`);
                };

                add('Nyeri', d.nyeri);
                add('Skala nyeri', d.nyeri_skala);
                add('Lokasi nyeri', d.nyeri_lokasi);
                add('Bengkak', d.bengkak);
                add('Gusi berdarah', d.gusi_berdarah);
                add('Bau mulut', d.bau_mulut);
                add('Gigi goyang', d.gigi_goyang);
                add('Luka/sariawan', d.luka_mulut);
                add('Durasi luka', d.luka_durasi ? String(d.luka_durasi).replace(/_/g, ' ') : '');
                add('Sikat gigi 2x/hari', d.sikat_2x ? 'ya' : '');
                add('Bersihkan lidah', d.bersihkan_lidah ? 'ya' : '');
                add('Benang gigi / interdental', d.benang_gigi ? 'ya' : '');
                add('Kumur fluoride', d.kumur_fluoride ? 'ya' : '');
                add('Kontrol terakhir', d.kontrol_terakhir);
                add('Catatan', d.catatan);

                return lines.length
                    ? `<table style="border-collapse:collapse; width:100%; font-size:12px;">${lines.join('')}</table>`
                    : `<div class="muted">Tidak ada data skrining.</div>`;
            })();

            const reviewSectionHtml = (() => {
                if (!reviewHtml) return '';
                if (isPasien && status !== 'verified') return '';

                const title = (status === 'verified')
                    ? 'Ringkasan Terverifikasi Terapis Gigi'
                    : 'Ringkasan Draft (Belum Diverifikasi)';
                const meta = verification?.reviewed_at
                    ? `<div class="muted">Status: <b>${escapeHtml(verification.label || '')}</b>${verification.reviewed_at ? ` • ${escapeHtml(verification.reviewed_at)}` : ''}</div>`
                    : '';

                return `
                    <div class="box">
                        <h2>${escapeHtml(title)}</h2>
                        ${meta}
                        <div class="review">${reviewHtml}</div>
                    </div>
                `;
            })();

            const shouldPrintAiSection = (() => {
                // Jika sudah terverifikasi dan ringkasan terverifikasi ada, tidak perlu lagi mencetak Analisis AI (Sementara)
                if (status === 'verified' && !!reviewHtml) return false;
                return true;
            })();

            const aiSectionTitle = (status === 'verified') ? 'Hasil Analisis' : 'Analisis AI (Sementara)';

            const html = `
                <html>
                <head>
                    <title>Ringkasan Skrining Gigi</title>
                    <meta charset="utf-8" />
                    <style>
                        body { font-family: Arial, sans-serif; padding: 24px; color: #111827; }
                        h1 { font-size: 18px; margin: 0 0 12px; }
                        h2 { font-size: 14px; margin: 18px 0 8px; }
                        .meta { font-size: 12px; color: #374151; margin-bottom: 12px; }
                        .box { border: 1px solid #e5e7eb; border-radius: 10px; padding: 12px; margin: 10px 0; }
                        pre { white-space: pre-wrap; word-wrap: break-word; font-size: 11px; background: #f9fafb; padding: 10px; border-radius: 10px; border: 1px solid #e5e7eb; }
                        .review { font-size: 12px; }
                        .review h3 { margin: 8px 0 6px; font-size: 13px; }
                        .review h4 { margin: 8px 0 6px; font-size: 12px; }
                        .review ul, .review ol { margin: 6px 0 6px 18px; }
                        .review table { width: 100%; border-collapse: collapse; font-size: 12px; }
                        .review th, .review td { border: 1px solid #e5e7eb; padding: 6px 8px; vertical-align: top; }
                        .muted { color: #6b7280; font-size: 11px; }
                        @media print { .no-print { display: none; } body { padding: 0; } }
                    </style>
                </head>
                <body>
                    <div class="no-print" style="margin-bottom: 12px;">
                        <button onclick="window.print()" style="padding:10px 14px; font-weight:bold; border-radius:10px; border:1px solid #e5e7eb;">Print / Save PDF</button>
                    </div>

                    <h1>Ringkasan Skrining Kesehatan Gigi & Mulut</h1>
                    <div class="meta">
                        <div><b>Pasien:</b> ${escapeHtml(patientName)} (ID: ${escapeHtml(userId)})</div>
                        <div><b>Diisi:</b> ${escapeHtml(createdAt)}</div>
                        <div><b>Triase:</b> ${escapeHtml(tri)}</div>
                        <div><b>Petugas/Ners:</b> ${escapeHtml(nersName)}</div>
                        ${status === 'verified' ? `<div><b>Diverifikasi oleh:</b> ${escapeHtml(verification?.reviewed_by_name || 'Terapis Gigi')} ${verification?.reviewed_at ? `(${escapeHtml(verification.reviewed_at)})` : ''}</div>` : ''}
                    </div>

                    <div class="box">
                        <h2>Data Skrining</h2>
                        ${screeningHtml}
                    </div>

                    ${reviewSectionHtml}

                    ${shouldPrintAiSection ? `
                        <div class="box">
                            <h2>${escapeHtml(aiSectionTitle)}</h2>
                            <pre>${aiText}</pre>
                            <div class="muted">Catatan: Output AI bersifat pendukung dan bukan pengganti pemeriksaan klinis.</div>
                        </div>
                    ` : ''}

                    <div class="box">
                        <h2>Tanda Tangan</h2>
                        <div style="height: 60px;"></div>
                        <div class="meta">Nama & Paraf: ____________________________</div>
                    </div>
                </body>
                </html>
            `;

            const printViaIframe = () => {
                try {
                    const existing = document.getElementById('inkolaPrintFrame');
                    if (existing) existing.remove();
                    const iframe = document.createElement('iframe');
                    iframe.id = 'inkolaPrintFrame';
                    iframe.style.position = 'fixed';
                    iframe.style.right = '0';
                    iframe.style.bottom = '0';
                    iframe.style.width = '0';
                    iframe.style.height = '0';
                    iframe.style.border = '0';
                    document.body.appendChild(iframe);
                    const doc = iframe.contentWindow.document;
                    doc.open();
                    doc.write(html);
                    doc.close();
                    setTimeout(() => {
                        iframe.contentWindow.focus();
                        iframe.contentWindow.print();
                    }, 250);
                } catch (e) {
                    showToast('Peringatan', 'Tidak dapat membuka print di perangkat ini.', 'warning');
                }
            };

            // Mobile/HP: hindari pop-up, gunakan iframe print agar tombol Print/Export bekerja.
            if (isMobileViewport()) {
                printViaIframe();
                return;
            }

            const w = window.open('', '_blank');
            if (!w) {
                printViaIframe();
                return;
            }

            w.document.open();
            w.document.write(html);
            w.document.close();
            w.focus();
        }

        // ==========================================
        // FITUR CHAT & MULTIMEDIA
        // ==========================================
        function mulaiVideoCallNers() { if(!currentPasienId) return showToast('Peringatan', 'Pilih pasien.', 'warning'); const roomName = 'inkola_medis_' + currentUserId + '_' + Date.now(); kirimPesanNers(`[VIDEO:${roomName}]`); bukaJitsi(roomName); }
        function mulaiVideoCallPasien() { if(!currentNersId) return showToast('Peringatan', 'Pilih perawat.', 'warning'); const roomName = 'inkola_medis_' + currentUserId + '_' + Date.now(); kirimPesanPasien(`[VIDEO:${roomName}]`); bukaJitsi(roomName); }
        function bukaJitsi(roomName) { window.open(`https://meet.jit.si/${roomName}`, '_blank'); }
        function bukaKamera() { document.getElementById('inputFotoPasien').click(); }
        
        async function prosesFotoUpload(event) { 
            const file = event.target.files[0]; if (!file) return; showToast('Memproses', 'Mengompresi dan mengirim foto...', 'medical'); 
            const reader = new FileReader(); reader.readAsDataURL(file); 
            reader.onload = function(e) { 
                const img = new Image(); img.src = e.target.result; 
                img.onload = async function() { 
                    const canvas = document.createElement('canvas'); const MAX_WIDTH = 800; let width = img.width; let height = img.height; 
                    if (width > MAX_WIDTH) { height = Math.round((height * MAX_WIDTH) / width); width = MAX_WIDTH; } 
                    canvas.width = width; canvas.height = height; const ctx = canvas.getContext('2d'); ctx.drawImage(img, 0, 0, width, height); 
                    const base64Foto = canvas.toDataURL('image/jpeg', 0.6); 
                    try { 
                        const response = await fetch('https://inkola.polkesban.online/api.php?action=upload_foto', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ image: base64Foto }) }); 
                        const result = await response.json(); 
                        if(result.status === 'success') { kirimPesanPasien(`[FOTO:${result.url}]`); showToast('Berhasil', 'Foto berhasil dikirim.', 'success'); } 
                        else showToast('Gagal', result.message, 'danger'); 
                    } catch (error) { showToast('Error', 'Gagal server.', 'danger'); } 
                } 
            } 
        }

        function renderPesanChat(rawPesan, gender = 'perempuan') { 
            if (rawPesan.startsWith('[FOTO:')) { const url = rawPesan.replace('[FOTO:','').replace(']', ''); return `<div class="mt-1"><img src="${url}" onclick="window.open('${url}', '_blank')" class="w-full max-w-[220px] rounded-xl border-2 border-white shadow-sm cursor-pointer hover:opacity-90" alt="Foto"></div>`; } 
            else if (rawPesan.startsWith('[VIDEO:')) { const room = rawPesan.replace('[VIDEO:','').replace(']', ''); return `<div class="bg-blue-50 border border-blue-200 p-3 rounded-xl text-center mt-1 w-full shadow-inner"><i class="fa-solid fa-video text-blue-500 text-3xl mb-2 animate-pulse-fast"></i><p class="font-bold text-blue-800 text-sm mb-2">Video Call</p><button onclick="bukaJitsi('${room}')" class="bg-blue-600 text-white px-4 py-3 rounded-xl text-sm w-full font-bold hover:bg-blue-700 shadow-md flex justify-center gap-2"><i class="fa-solid fa-phone-volume"></i> Gabung Ruangan</button></div>`; } 
            else { let text = rawPesan.replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/\n/g, '<br>'); let encodedTeks = encodeURIComponent(rawPesan); return `<div class="relative pr-6"><p class="leading-relaxed text-[15px]">${text}</p><button onclick="bacakanTeks(this)" data-teks="${encodedTeks}" data-gender="${gender}" class="absolute top-0 right-0 mt-0.5 opacity-60 hover:opacity-100 transition" title="Bacakan Pesan Ini"><i class="fa-solid fa-volume-high text-base text-gray-400 hover:text-medical-600 transition"></i></button></div>`; } 
        }

        async function loadChatPasien() {
            if(!currentUserId || !currentNersId) return; const chatContainer = document.getElementById('chatContainerPasien');
            try {
                const response = await fetch(`https://inkola.polkesban.online/_api/chat/get?pasien_id=${currentUserId}&ners_id=${currentNersId}`); const result = await response.json();
                if (result.status === 'success' && result.data.length !== lastChatCount) {
                    notifyNewIncomingChat(String(activeNersName || 'Nakes'), currentUserId, currentNersId, result.data);
                    chatContainer.innerHTML = ''; if (result.data.length === 0) chatContainer.innerHTML = `<div class="text-center text-gray-400 mt-4 text-sm">Belum ada obrolan dengan ${activeNersName}.</div>`;
                    // Jika ada pesan baru dari Ners (bukan AI/Sistem), batalkan timer AI dan anggap Ners sudah menjawab.
                    const lastHumanNersMsg = [...result.data].reverse().find(c => (c.pengirim_id != currentUserId) && !(String(c.pesan || '').startsWith('[🤖')));
                    if (lastHumanNersMsg) {
                        const sig = `${lastHumanNersMsg.pengirim_id}|${lastHumanNersMsg.pesan}|${lastHumanNersMsg.waktu_format || ''}`;
                        if (sig && sig !== lastNersMessageSig) {
                            lastNersMessageSig = sig;
                            lastNersReplyAt = Date.now();
                            if (pendingAIReplyTimer) { clearTimeout(pendingAIReplyTimer); pendingAIReplyTimer = null; }
                            clearAIWaitNote();
                        }
                    }
                    result.data.forEach(chat => {
                        let isMe = (chat.pengirim_id == currentUserId); let isAI = chat.pesan.startsWith("[🤖 Asisten AI]") || chat.pesan.startsWith("[🤖 Sistem]"); let rawPesan = isAI ? chat.pesan.replace("[🤖 Asisten AI]", "").replace("[🤖 Sistem]", "").trim() : chat.pesan;
                        let senderName = isAI ? `Sistem / AI (${activeNersName})` : (isMe ? "Anda" : chat.nama_pengirim);
                        // Ambil gender nakes dari selectNers jika ada
                        let nersGender = 'perempuan';
                        const selectNers = document.getElementById('selectNers');
                        if (selectNers && selectNers.selectedIndex >= 0) {
                            const opt = selectNers.options[selectNers.selectedIndex];
                            const label = opt.textContent || '';
                            if (label.match(/\(Lk\)/i)) nersGender = 'laki-laki';
                            else if (label.match(/\(Pr\)/i)) nersGender = 'perempuan';
                        }
                        // Jika saya (pasien), narator = gender saya (default perempuan), jika nakes/AI = gender nakes
                        let myName = localStorage.getItem('inkola_userName') || '';
                        let myGender = myName.toLowerCase().match(/bapak|pak|mas|budi|anton|\(lk\)/) ? 'laki-laki' : 'perempuan';
                        let messageGender = isMe ? myGender : nersGender; if (isAI) messageGender = nersGender;
                        let htmlPesan = renderPesanChat(rawPesan, messageGender); let html = '';
                        if (isMe) { html = `<div class="flex justify-end mb-4"><div class="bg-medical-600 text-white rounded-bl-2xl rounded-t-2xl px-4 py-3 max-w-[85%] shadow-sm"><p class="text-[11px] font-bold text-medical-200 mb-1">${senderName}</p><div class="text-white">${htmlPesan}</div><span class="text-[10px] opacity-70 block text-right mt-1">${chat.waktu_format}</span></div></div>`; } 
                        else { html = `<div class="flex justify-start mb-4"><div class="bg-white border rounded-br-2xl ${isAI ? 'bg-purple-50 border-purple-200' : ''} rounded-t-2xl px-4 py-3 max-w-[85%] shadow-sm"><div class="flex justify-between items-start mb-1"><p class="text-[11px] font-bold ${isAI ? 'text-purple-700' : 'text-medical-700'}">${senderName}</p></div><div class="text-gray-800">${htmlPesan}</div><span class="text-[10px] opacity-70 block text-right mt-1">${chat.waktu_format}</span></div></div>`; }
                        chatContainer.insertAdjacentHTML('beforeend', html);
                    });
                    // Jika AI sedang menunggu (ners online), tampilkan indikator setelah render supaya tidak hilang saat refresh.
                    if (pendingAIReplyTimer && isSelectedNersOnline) showAIWaitNote();
                    chatContainer.scrollTop = chatContainer.scrollHeight;
                    lastChatCount = result.data.length;
                }
            } catch (error) {}
        }

        async function loadChatNers() {
            if(!currentUserId || !currentPasienId) return; const chatContainer = document.getElementById('chatContainerNers');
            try {
                const response = await fetch(`https://inkola.polkesban.online/_api/chat/get?pasien_id=${currentPasienId}&ners_id=${currentUserId}`); const result = await response.json();
                if (result.status === 'success' && result.data.length !== lastChatCount) {
                    // Label pasien dari dropdown (jika ada)
                    let pasienLabel = 'Pasien';
                    try {
                        const sel = document.getElementById('selectPasien');
                        if (sel && sel.selectedIndex >= 0) pasienLabel = String(sel.options[sel.selectedIndex]?.text || 'Pasien');
                    } catch (e) {}
                    notifyNewIncomingChat(pasienLabel, currentUserId, currentPasienId, result.data);
                    chatContainer.innerHTML = ''; if (result.data.length === 0) chatContainer.innerHTML = `<div class="text-center text-gray-400 mt-4 text-sm">Belum ada obrolan dengan pasien ini.</div>`;
                    result.data.forEach(chat => {
                        let isMe = (chat.pengirim_id == currentUserId); let isAI = chat.pesan.startsWith("[🤖 Asisten AI]") || chat.pesan.startsWith("[🤖 Sistem]"); let rawPesan = isAI ? chat.pesan.replace("[🤖 Asisten AI]", "").replace("[🤖 Sistem]", "").trim() : chat.pesan;
                        let targetClass = (!isMe && !isAI) ? "msg-pasien-asli" : "";
                        let myName = localStorage.getItem('inkola_userName') || ''; let myGender = myName.toLowerCase().match(/bapak|pak|mas|budi|anton|\(lk\)/) ? 'laki-laki' : 'perempuan';
                        let messageGender = isMe ? myGender : 'perempuan'; if (isAI) messageGender = myGender;
                        let htmlPesan = renderPesanChat(rawPesan, messageGender);
                        let html = `<div class="flex ${isMe ? 'justify-end' : 'justify-start'} mb-2"><div class="${isMe ? 'bg-medical-600 text-white' : 'bg-white border text-gray-800'} ${isAI && isMe ? 'bg-purple-600 border-purple-700 text-white' : ''} ${isAI && !isMe ? 'bg-purple-50 border-purple-200' : ''} p-3 rounded-xl max-w-[80%] shadow-sm">${isAI ? `<p class="text-[10px] font-bold ${isMe ? 'text-purple-200' : 'text-purple-700'} mb-1"><i class="fa-solid fa-robot"></i> Pesan Sistem/AI ke Pasien</p>` : ''}<div class="${targetClass}">${htmlPesan}</div></div></div>`;
                        chatContainer.insertAdjacentHTML('beforeend', html);
                    }); chatContainer.scrollTop = chatContainer.scrollHeight; lastChatCount = result.data.length;
                }
            } catch (error) {}
        }

        async function kirimPesanPasien(to=null){
            if(!currentUserId||!currentNersId) return;
            const inp=document.getElementById('chatInputPasien');
            const psn=to!==null?to:inp.value.trim();
            if(!psn) return;
            if(to===null) inp.value='';
            try{
                const r=await fetch('https://inkola.polkesban.online/_api/chat/send',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({pengirim_id:currentUserId,penerima_id:currentNersId,pesan:psn})});
                const rs=await r.json();
                if(rs.status==='success'){
                    lastChatCount=0;
                    loadChatPasien();
                    if(!psn.startsWith('[FOTO:')&&!psn.startsWith('[VIDEO:')) scheduleAIResponseIfNeeded(psn);
                }
            }catch(e){}
        }

        async function kirimPesanNers(to=null){
            if(!currentUserId||!currentPasienId) return;
            const inp=document.getElementById('chatInputNers');
            const psn=to!==null?to:inp.value.trim();
            if(!psn) return;
            if(to===null) inp.value='';
            try{
                await fetch('https://inkola.polkesban.online/_api/chat/send',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({pengirim_id:currentUserId,penerima_id:currentPasienId,pesan:psn})});
                // Ners membalas: batalkan auto-reply AI yang tertunda
                lastNersReplyAt = Date.now();
                if (pendingAIReplyTimer) { clearTimeout(pendingAIReplyTimer); pendingAIReplyTimer = null; }
                clearAIWaitNote();
                lastChatCount=0;
                loadChatNers();
            }catch(e){}
        }
        
        async function bantuJawabAI(){
            const ptMsg = document.querySelectorAll('#chatContainerNers .msg-pasien-asli');
            if(ptMsg.length === 0) return showToast('Info', 'Belum ada keluhan pasien.', 'warning');

            const lastMsg = ptMsg[ptMsg.length - 1].innerText;
            const inp = document.getElementById('chatInputNers');
            const ori = inp.placeholder;
            inp.placeholder = 'AI sedang meracik...';
            inp.value = '';
            inp.disabled = true;

            try {
                const { lite } = getAIModels();
                const gdCtx = currentPasienId ? await getBloodSugarContextForPrompt(currentPasienId) : '';
                const dentalCtx = currentPasienId ? await getDentalContextForPrompt(currentPasienId) : '';
                const ctx = [gdCtx, dentalCtx].filter(Boolean).join("\n\n");
                const baseSystem = 'Anda adalah Perawat Ners. TULIS HANYA teks balasan siap-kirim (tanpa kalimat pengantar seperti "Tentu, ini draf...", tanpa judul, tanpa pemisah --- , tanpa markdown, tanpa tanda kutip). Gunakan bahasa Indonesia yang ramah dan profesional. Pastikan balasan SELESAI dan diakhiri kalimat lengkap (tanda titik), jangan berhenti di tengah kalimat.';
                const baseBody = {
                    systemInstruction: { parts: [{ text: baseSystem }] },
                    contents: [{ parts: [{ text: `${ctx ? (ctx + "\n\n") : ''}Pesan pasien: "${lastMsg}"\n\nTugas: tuliskan balasan yang bisa langsung dikirim.` }] }],
                    generationConfig: { temperature: 0.35, maxOutputTokens: 2048 }
                };

                const r = await geminiGenerateContent(lite, baseBody);
                let ai = r.candidates?.[0]?.content?.parts?.[0]?.text;
                if(ai){
                    ai = ai.replace(/\r\n/g, '\n');
                    // Bersihkan pengantar umum + pemisah "---" bila masih muncul
                    ai = ai.replace(/^\s*(Tentu[\s\S]{0,300}?:\s*\n+)?\s*(-{3,}\s*\n+)?/i, '');
                    ai = ai.replace(/^\s*(Berikut|Ini)\s+(adalah\s+)?draf[\s\S]{0,300}?:\s*\n+/i, '');
                    ai = ai.replace(/^\s*-{3,}\s*\n+/g, '');
                    ai = ai.replace(/\*+/g, '');
                    ai = ai.trim();

                    // If it looks cut off (no terminator), retry once with stricter prompt.
                    if (looksLikeTruncatedAI(ai)) {
                        try {
                            // Slightly lower temperature to reduce rambly/cut outputs.
                            const retryBody = {
                                ...baseBody,
                                systemInstruction: { parts: [{ text: baseSystem + ' Jika jawaban terlalu panjang, RINGKAS tapi tetap lengkap.' }] },
                                generationConfig: { temperature: 0.2, maxOutputTokens: 2048 }
                            };
                            const r2 = await geminiGenerateContent(lite, retryBody);
                            let ai2 = r2.candidates?.[0]?.content?.parts?.[0]?.text;
                            if (ai2) {
                                ai2 = String(ai2).replace(/\r\n/g, '\n');
                                ai2 = ai2.replace(/^\s*(Tentu[\s\S]{0,300}?:\s*\n+)?\s*(-{3,}\s*\n+)?/i, '');
                                ai2 = ai2.replace(/^\s*(Berikut|Ini)\s+(adalah\s+)?draf[\s\S]{0,300}?:\s*\n+/i, '');
                                ai2 = ai2.replace(/^\s*-{3,}\s*\n+/g, '');
                                ai2 = ai2.replace(/\*+/g, '');
                                ai2 = ai2.trim();
                                if (ai2 && !looksLikeTruncatedAI(ai2)) ai = ai2;
                            }
                        } catch (e) {}
                    }

                    inp.value = ai;
                    showToast('Berhasil', 'Draf siap.', 'success');
                }
            } catch(e) {
                showToast('Error', e?.message || 'Gagal memanggil AI.', 'danger');
            } finally {
                inp.placeholder = ori;
                inp.disabled = false;
            }
        }
        
        function scheduleAIResponseIfNeeded(msg) {
            if (String(msg || '').startsWith('[FOTO:') || String(msg || '').startsWith('[VIDEO:')) return;

            if (pendingAIReplyTimer) { clearTimeout(pendingAIReplyTimer); pendingAIReplyTimer = null; }
            clearAIWaitNote();

            const sincePatientMsgAt = Date.now();

            // Ambil status online Ners yang dipilih secara on-demand.
            // Jika belum diketahui (mis. daftar ners belum selesai dimuat), anggap "online" agar AI tidak membalas instan.
            let selectedOnline = null;
            try {
                const select = document.getElementById('selectNers');
                if (select && select.value) {
                    const opt = select.options[select.selectedIndex];
                    const attr = opt?.getAttribute('data-online');
                    if (attr === '1') selectedOnline = true;
                    else if (attr === '0') selectedOnline = false;
                }
            } catch (e) {}

            if (selectedOnline === true) isSelectedNersOnline = true;
            if (selectedOnline === false) isSelectedNersOnline = false;

            // Jika Ners offline, AI bisa langsung membantu.
            if (selectedOnline === false) {
                triggerAIResponse(msg);
                return;
            }

            // Jika Ners online, tunggu 5 menit. Jika tidak ada balasan Ners setelah pesan pasien ini, AI membalas.
            // Jika status belum diketahui, tetap pakai pola tunggu (tidak membalas instan).
            showAIWaitNote();
            pendingAIReplyTimer = setTimeout(() => {
                // Jika Ners sudah membalas setelah pesan pasien ini, batalkan.
                if (lastNersReplyAt && lastNersReplyAt > sincePatientMsgAt) return;
                pendingAIReplyTimer = null;
                clearAIWaitNote();
                triggerAIResponse(msg);
            }, AI_AUTO_REPLY_DELAY_MS);
        }

        async function triggerAIResponse(msg){
            clearAIWaitNote();
            const typingId = 'typing-' + Date.now();
            document.getElementById('chatContainerPasien').insertAdjacentHTML('beforeend', `<div id="${typingId}" class="flex items-center gap-2 text-xs text-purple-600 font-medium italic mb-4 animate-pulse"><i class="fa-solid fa-robot"></i> Asisten AI sedang mengetik...</div>`);
            document.getElementById('chatContainerPasien').scrollTop = document.getElementById('chatContainerPasien').scrollHeight;

            try {
                const { lite } = getAIModels();
                const gdCtx = currentUserId ? await getBloodSugarContextForPrompt(currentUserId) : '';
                const dentalCtx = currentUserId ? await getDentalContextForPrompt(currentUserId) : '';
                const ctx = [gdCtx, dentalCtx].filter(Boolean).join("\n\n");
                const r = await geminiGenerateContent(lite, {
                    systemInstruction: { parts: [{ text: 'Anda AI Perawat. Jawab ramah tanpa markdown. Pastikan jawaban diakhiri kalimat lengkap (tanda titik), jangan berhenti di tengah kalimat.' }] },
                    contents: [{ parts: [{ text: `${ctx ? (ctx + "\n\n") : ''}Pesan pasien: ${msg}` }] }],
                    generationConfig: { temperature: 0.35, maxOutputTokens: 1024 }
                });
                let ai = r.candidates?.[0]?.content?.parts?.[0]?.text;
                document.getElementById(typingId)?.remove();
                if(ai){
                    await fetch('https://inkola.polkesban.online/_api/chat/send',{
                        method:'POST',
                        headers:{'Content-Type':'application/json'},
                        body:JSON.stringify({pengirim_id:currentNersId,penerima_id:currentUserId,pesan:"[🤖 Asisten AI] "+ai.replace(/\*/g,'')})
                    });
                    lastChatCount = 0;
                    loadChatPasien();
                }
            } catch(e) {
                document.getElementById(typingId)?.remove();
            }
        }
        
        let speechRecognition=null; let isRecording=false; function initSpeechRecognition(){ if('webkitSpeechRecognition'in window||'SpeechRecognition'in window){ const SR=window.SpeechRecognition||window.webkitSpeechRecognition; speechRecognition=new SR(); speechRecognition.lang='id-ID'; speechRecognition.interimResults=true; speechRecognition.onstart=function(){isRecording=true; document.getElementById('chatInputPasien').placeholder="Mendengarkan..."; document.getElementById('btnVoiceInput').classList.add('bg-red-100'); }; speechRecognition.onresult=function(e){ document.getElementById('chatInputPasien').value=Array.from(e.results).map(r=>r[0].transcript).join(''); }; speechRecognition.onend=function(){isRecording=false; document.getElementById('chatInputPasien').placeholder="Ketik pesan..."; document.getElementById('btnVoiceInput').classList.remove('bg-red-100');}; } }
        function toggleVoiceInput(){ if(!speechRecognition)initSpeechRecognition(); if(!speechRecognition)return showToast('Maaf','Tidak didukung','danger'); if(isRecording)speechRecognition.stop(); else{ document.getElementById('chatInputPasien').value=''; try{speechRecognition.start();}catch(e){} } }

        function bacakanTeks(btnElement) {
            const icon = btnElement.querySelector('i');
            if (icon.classList.contains('fa-spinner')) return;
            // Stop audio jika sedang play
            if (window.currentTTS) {
                window.currentTTS.pause();
                window.currentTTS.currentTime = 0;
                window.currentTTS = null;
            }
            const isPlaying = icon.classList.contains('fa-stop-circle');
            document.querySelectorAll('.fa-stop-circle, .fa-spinner').forEach(i => {
                i.className = 'fa-solid fa-volume-high text-base text-gray-400 hover:text-medical-600 transition';
            });
            if (isPlaying) return;
            let teks = decodeURIComponent(btnElement.getAttribute('data-teks'));
            teks = teks.replace(/\*/g, '');
            teks = normalizeForTTS(teks);
            // Ambil narrator dari dropdown jika ada
            let gender = (document.getElementById('tts-narrator')?.value || btnElement.getAttribute('data-gender') || 'perempuan');
            icon.className = 'fa-solid fa-spinner fa-spin text-medical-600 text-base';
            const voice = gender === 'laki-laki' ? 'id-ID-ArdiNeural' : 'id-ID-GadisNeural';
            fetch('https://tts.inkola.polkesban.online/generate_audio', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ text: teks, voice: voice })
            })
            .then(response => {
                if (!response.ok) throw new Error('Network response was not ok');
                return response.blob();
            })
            .then(audioBlob => {
                const audioUrl = URL.createObjectURL(audioBlob);
                const audio = new Audio(audioUrl);
                window.currentTTS = audio;
                icon.className = 'fa-solid fa-stop-circle text-medical-600 text-base';
                audio.onended = () => {
                    icon.className = 'fa-solid fa-volume-high text-base text-gray-400 hover:text-medical-600 transition';
                    window.currentTTS = null;
                };
                audio.onerror = () => {
                    icon.className = 'fa-solid fa-volume-high text-base text-gray-400 hover:text-medical-600 transition';
                    window.currentTTS = null;
                    showToast('Gagal', 'Audio tidak dapat diputar.', 'danger');
                };
                audio.play().catch(() => {
                    icon.className = 'fa-solid fa-volume-high text-base text-gray-400 hover:text-medical-600 transition';
                    window.currentTTS = null;
                    showToast('Gagal', 'Audio tidak dapat diputar.', 'danger');
                });
            })
            .catch(error => {
                icon.className = 'fa-solid fa-volume-high text-base text-gray-400 hover:text-medical-600 transition';
                window.currentTTS = null;
                showToast('Gagal', 'Audio tidak dapat diputar: ' + error.message, 'danger');
            });
        }

        function showToast(title, message, type = 'medical') {
            const container = document.getElementById('toastContainer');
            if (!container) return;
            // Ensure toast isn't hidden behind the sticky header
            try {
                const header = document.getElementById('appHeader');
                const headerVisible = header && !header.classList.contains('hidden');
                const headerH = headerVisible ? Math.ceil(header.getBoundingClientRect().height || 0) : 0;
                container.style.top = (headerH ? (headerH + 12) : 20) + 'px';
                container.style.zIndex = '9999';
            } catch (e) {}

            const toast = document.createElement('div');
            toast.className = `${type === 'danger' ? 'bg-alert-danger' : (type === 'success' ? 'bg-alert-success' : (type === 'warning' ? 'bg-alert-warning' : 'bg-slate-800'))} text-white p-4 rounded-xl shadow-lg transition-all duration-300 z-50`;
            toast.innerHTML = `<h4 class="font-bold">${title}</h4><p class="text-sm">${message}</p>`; container.appendChild(toast);
            setTimeout(() => { toast.style.opacity = '0'; setTimeout(() => toast.remove(), 300); }, 4000);
        }

        function initAIModelUI() {
            const providerEl = document.getElementById('selectAIProvider');
            const liteEl = document.getElementById('selectAIModelLite');
            const edukasiEl = document.getElementById('selectAIModelEdukasi');
            const edukasiFallbackEl = document.getElementById('selectAIModelEdukasiFallback');
            const imageEl = document.getElementById('selectAIModelImage');

            if (providerEl) providerEl.value = getAISetting('inkola_aiProvider', DEFAULT_AI_PROVIDER);

            const models = getAIModels();
            if (liteEl) liteEl.value = models.lite;
            if (edukasiEl) edukasiEl.value = models.edukasi;
            if (edukasiFallbackEl) edukasiFallbackEl.value = models.edukasiFallback;
            if (imageEl) imageEl.value = models.image;
        }

        function simpanAIModelConfig() {
            const providerEl = document.getElementById('selectAIProvider');
            const liteEl = document.getElementById('selectAIModelLite');
            const edukasiEl = document.getElementById('selectAIModelEdukasi');
            const edukasiFallbackEl = document.getElementById('selectAIModelEdukasiFallback');
            const imageEl = document.getElementById('selectAIModelImage');

            const provider = (providerEl?.value || DEFAULT_AI_PROVIDER).trim();
            if (provider !== 'gemini') {
                showToast('Info', 'Provider ini belum didukung. Saat ini hanya Gemini yang aktif.', 'warning');
                if (providerEl) providerEl.value = 'gemini';
                return;
            }

            localStorage.setItem('inkola_aiProvider', 'gemini');
            if (liteEl?.value) localStorage.setItem('inkola_aiModelLite', liteEl.value);
            if (edukasiEl?.value) localStorage.setItem('inkola_aiModelEdukasi', edukasiEl.value);
            if (edukasiFallbackEl?.value) localStorage.setItem('inkola_aiModelEdukasiFallback', edukasiFallbackEl.value);
            if (imageEl?.value) localStorage.setItem('inkola_aiModelImage', imageEl.value);

            showToast('Berhasil', 'Pengaturan model AI disimpan.', 'success');
        }

        function initApiKeyUI() {
            const input = document.getElementById('inputApiKey');
            if(input) input.value = localStorage.getItem('inkola_apiKey') || '';
            initAIModelUI();
        }

        async function simpanApiKey() {
            const val = document.getElementById('inputApiKey').value.trim();
            if (!val) return showToast('Peringatan', 'Kunci API tidak boleh kosong.', 'warning');

            localStorage.setItem('inkola_apiKey', val);
            apiKey = val;
            try {
                // Store as per-session override on server (only for non-pasien).
                const r = await fetch('https://inkola.polkesban.online/api.php?action=set_ai_key', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    credentials: 'include',
                    body: JSON.stringify({ api_key: val })
                });
                if (!r.ok) {
                    // Pasien will be rejected (403). Keep local key saved but show info.
                    if (r.status === 403) showToast('Info', 'Kunci API tersimpan di perangkat ini. Override server hanya untuk Nakes/Admin.', 'warning');
                    else showToast('Info', 'Kunci API tersimpan di perangkat ini. Override server belum tersimpan.', 'warning');
                    return;
                }
            } catch (e) {}
            showToast('Berhasil', 'Kunci API Gemini diperbarui.', 'success');
        }

        async function resetApiKey() {
            localStorage.removeItem('inkola_apiKey');
            apiKey = "";
            document.getElementById('inputApiKey').value = '';
            try {
                await fetch('https://inkola.polkesban.online/api.php?action=set_ai_key', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    credentials: 'include',
                    body: JSON.stringify({ api_key: "" })
                });
            } catch (e) {}
            showToast('Berhasil', 'Kunci API dikembalikan ke bawaan.', 'success');
        }
