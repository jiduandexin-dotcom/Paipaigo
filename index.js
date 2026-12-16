const MODULE_NAME = 'paipaigou';
const APP_VERSION = '2.4.1';
const APP_URL = new URL('./app.html?v=' + APP_VERSION, import.meta.url).href;
const MANIFEST_URL = new URL('./manifest.json', import.meta.url).href;
const REMOTE_MANIFEST_URLS = [
    'https://raw.githubusercontent.com/jiduandexin-dotcom/Paipaigo/main/manifest.json',
    'https://cdn.jsdelivr.net/gh/jiduandexin-dotcom/Paipaigo@main/manifest.json',
    'https://raw.githubusercontent.com/jiduandexin-dotcom/Paipaigo/master/manifest.json'
];
const PENDING_IMPORT_KEY = 'paipaigou_pending_import';

const PARENT_STATE_BACKUP_KEY = 'paipaigou_parent_state_backup';

function getBestSavedAppState() {
    let srvState = null;
    try {
        const ctx = SillyTavern.getContext();
        const s = ctx?.extensionSettings?.[MODULE_NAME]?.appState;
        if (s && typeof s === 'object') srvState = s;
    } catch (e) {}

    let lsState = null;
    try {
        const raw = localStorage.getItem(PARENT_STATE_BACKUP_KEY);
        if (raw) {
            const parsed = JSON.parse(raw);
            if (parsed && typeof parsed === 'object') lsState = parsed;
        }
    } catch (e) {}

    let best = null;
    if (srvState && lsState) {
        best = Number(srvState._savedAt || 0) >= Number(lsState._savedAt || 0) ? srvState : lsState;
    } else {
        best = srvState || lsState || null;
    }

    // 一次性无损迁移旧 localStorage 备份到酒馆独立设置，并释放浏览器 localStorage 空间
    if (lsState) {
        try {
            const ctx = SillyTavern.getContext();
            if (ctx && ctx.extensionSettings) {
                if (!ctx.extensionSettings[MODULE_NAME]) ctx.extensionSettings[MODULE_NAME] = {};
                ctx.extensionSettings[MODULE_NAME].appState = best;
                if (typeof ctx.saveSettingsDebounced === 'function') ctx.saveSettingsDebounced();
                localStorage.removeItem(PARENT_STATE_BACKUP_KEY);
            }
        } catch (e) {}
    }
    return best;
}

function persistAppStateToHost(st) {
    if (!st || typeof st !== 'object') return;
    try {
        const ctx = SillyTavern.getContext();
        if (ctx && ctx.extensionSettings) {
            if (!ctx.extensionSettings[MODULE_NAME]) ctx.extensionSettings[MODULE_NAME] = {};
            ctx.extensionSettings[MODULE_NAME].appState = st;
            if (typeof ctx.saveSettingsDebounced === 'function') ctx.saveSettingsDebounced();
            try { localStorage.removeItem(PARENT_STATE_BACKUP_KEY); } catch (e) {}
        }
    } catch (e) {}
}


function isHostDarkTheme() {
    try {
        const probe = document.getElementById('chat') || document.body;
        const bg = getComputedStyle(probe).backgroundColor || getComputedStyle(document.body).backgroundColor || '';
        const m = bg.match(/rgba?\((\d+),\s*(\d+),\s*(\d+)(?:,\s*([\d.]+))?/);
        if (m) {
            const a = m[4] !== undefined ? parseFloat(m[4]) : 1;
            if (a > 0.15) {
                const lum = 0.299 * parseInt(m[1], 10) + 0.587 * parseInt(m[2], 10) + 0.114 * parseInt(m[3], 10);
                return lum < 145;
            }
        }
        const txt = getComputedStyle(document.body).color || '';
        const tm = txt.match(/rgba?\((\d+),\s*(\d+),\s*(\d+)/);
        if (tm) {
            const lum = 0.299 * parseInt(tm[1], 10) + 0.587 * parseInt(tm[2], 10) + 0.114 * parseInt(tm[3], 10);
            return lum > 160;
        }
    } catch (e) {}
    return window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches;
}

function applyHostTheme(el) {
    if (!el) return;
    const dark = isHostDarkTheme();
    el.classList.toggle('paipaigou-dark', dark);
    el.classList.toggle('paipaigou-light', !dark);
}

async function imageUrlToDataUrl(url) {
    if (!url) return '';
    if (url.startsWith('data:')) return url;
    try {
        const res = await fetch(url);
        if (!res.ok) return '';
        const blob = await res.blob();
        const bmpUrl = URL.createObjectURL(blob);
        try {
            const img = new Image();
            img.src = bmpUrl;
            await new Promise((resolve, reject) => {
                img.onload = resolve;
                img.onerror = reject;
            });
            const maxSide = 256;
            const scale = Math.min(1, maxSide / Math.max(img.naturalWidth || 1, img.naturalHeight || 1));
            const canvas = document.createElement('canvas');
            canvas.width = Math.max(1, Math.round((img.naturalWidth || 128) * scale));
            canvas.height = Math.max(1, Math.round((img.naturalHeight || 128) * scale));
            const ctx = canvas.getContext('2d');
            ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
            return canvas.toDataURL('image/jpeg', 0.9);
        } finally {
            URL.revokeObjectURL(bmpUrl);
        }
    } catch (e) {
        return '';
    }
}

async function getActiveCharacterInfo() {
    let name = '';
    let avatarUrl = '';
    try {
        const aiMsgs = document.querySelectorAll('#chat .mes[is_user="false"]');
        const lastAi = aiMsgs[aiMsgs.length - 1];
        if (lastAi) {
            name = lastAi.querySelector('.name_text')?.textContent?.trim() || '';
            avatarUrl = lastAi.querySelector('.avatar img')?.src || '';
        }
    } catch (e) {}
    try {
        const ctx = typeof SillyTavern !== 'undefined' ? SillyTavern.getContext() : null;
        const ch = (ctx?.characters && ctx.characterId !== undefined) ? ctx.characters[ctx.characterId] : null;
        if (!name) name = ch?.name || ctx?.name2 || '';
        if (!avatarUrl && ch?.avatar) {
            if (typeof ctx.getThumbnailUrl === 'function') {
                avatarUrl = ctx.getThumbnailUrl('avatar', ch.avatar);
            } else {
                avatarUrl = `/thumbnail?type=avatar&file=${encodeURIComponent(ch.avatar)}`;
            }
        }
    } catch (e) {}
    const avatarDataUrl = avatarUrl ? await imageUrlToDataUrl(avatarUrl) : '';
    return { name, avatarDataUrl };
}



let modalEl = null;
let iframeEl = null;
let iframeLoaded = false;
let appReady = false;
let fallbackCloseTimer = null;
let floatBarEl = null;
let imgModalEl = null;
let pendingSelection = { text: '', authorName: '' };
let collectedSegments = [];
let lastExportImage = { dataUrl: '', fileName: '' };

function setFallbackCloseVisible(show) {
    const btn = modalEl?.querySelector('#paipaigou-fallback-close');
    if (btn) btn.classList.toggle('show', !!show);
}

function ensureModal() {
    const hostRoot = document.documentElement || document.body;
    if (modalEl && hostRoot.contains(modalEl)) return modalEl;

    modalEl = document.createElement('div');
    modalEl.id = 'paipaigou-st-modal';
    modalEl.className = /Android/i.test(navigator.userAgent) ? 'paipaigou-hidden paipaigou-android' : 'paipaigou-hidden';
    modalEl.style.cssText = 'position:fixed;top:0;left:0;right:0;bottom:0;width:100%;min-width:100vw;height:auto;min-height:100vh;min-height:100dvh;z-index:2147483640;background:#ffffff;display:none;flex-direction:column;padding:env(safe-area-inset-top, 0px) 0 0 0;margin:0;box-sizing:border-box;overflow:hidden;';
    modalEl.innerHTML = `
        <button type="button" id="paipaigou-fallback-close" title="关闭" aria-label="关闭">✕</button>
        <div id="paipaigou-st-dialog" style="width:100%;flex:1 1 0%;min-height:0;display:flex;flex-direction:column;background:#ffffff;">
            <iframe id="paipaigou-st-iframe" allow="clipboard-read; clipboard-write" style="width:100%;flex:1 1 0%;min-height:0;height:100%;display:block;border:none;background:#ffffff;"></iframe>
        </div>
    `;

    hostRoot.appendChild(modalEl);
    iframeEl = modalEl.querySelector('#paipaigou-st-iframe');
    modalEl.querySelector('#paipaigou-fallback-close')?.addEventListener('click', closeModal);
    iframeEl.addEventListener('load', () => {
        iframeLoaded = true;
        const savedAppState = getBestSavedAppState();
        if (savedAppState && iframeEl.contentWindow) {
            iframeEl.contentWindow.postMessage({ type: 'PAIPAIGOU_RESTORE_STATE', state: savedAppState }, window.location.origin);
        }
    });

    modalEl.addEventListener('click', (e) => {
        if (e.target === modalEl) closeModal();
    });

    return modalEl;
}

function sendPayloadToApp(payload) {
    if (!payload) return;
    try {
        localStorage.setItem(PENDING_IMPORT_KEY, JSON.stringify(payload));
    } catch (e) {}

    if (iframeLoaded && iframeEl?.contentWindow) {
        iframeEl.contentWindow.postMessage(payload, window.location.origin);
    } else if (iframeEl) {
        iframeEl.addEventListener('load', () => {
            setTimeout(() => {
                iframeEl?.contentWindow?.postMessage(payload, window.location.origin);
            }, 150);
        }, { once: true });
    }
}

function openModal(payload = null) {
    try {
        ensureModal();
        if (payload) {
            sendPayloadToApp(payload);
        }
        if (!iframeEl.getAttribute('src')) {
            iframeLoaded = false;
            appReady = false;
            iframeEl.src = APP_URL;
        }
        modalEl.classList.remove('paipaigou-hidden');
        modalEl.style.setProperty('display', 'flex', 'important');
        modalEl.style.setProperty('visibility', 'visible', 'important');
        modalEl.style.setProperty('opacity', '1', 'important');
        modalEl.style.setProperty('pointer-events', 'auto', 'important');
        clearTimeout(fallbackCloseTimer);
        if (!appReady) {
            fallbackCloseTimer = setTimeout(() => {
                if (!appReady && modalEl && !modalEl.classList.contains('paipaigou-hidden')) {
                    setFallbackCloseVisible(true);
                }
            }, 1200);
        } else {
            setFallbackCloseVisible(false);
        }
    } catch (err) {
        console.error('[排排狗] 打开工作台失败:', err);
    }
}

function closeModal() {
    clearTimeout(fallbackCloseTimer);
    setFallbackCloseVisible(false);
    if (modalEl) {
        modalEl.classList.add('paipaigou-hidden');
        modalEl.style.setProperty('display', 'none', 'important');
    }
}

function dataUrlToFile(dataUrl, fileName) {
    const arr = dataUrl.split(',');
    const mime = arr[0].match(/:(.*?);/)[1];
    const bstr = atob(arr[1]);
    let n = bstr.length;
    const u8arr = new Uint8Array(n);
    while (n--) u8arr[n] = bstr.charCodeAt(n);
    return new File([u8arr], fileName, { type: mime });
}

let lastExportBlobUrl = '';
let currentExportRatio = '2';
let currentExportFormat = 'jpeg';

function dataUrlToBlob(dataUrl) {
    const parts = dataUrl.split(',');
    const mimeMatch = parts[0].match(/:(.*?);/);
    const mime = mimeMatch ? mimeMatch[1] : 'image/jpeg';
    const bstr = atob(parts[1] || '');
    let n = bstr.length;
    const u8arr = new Uint8Array(n);
    while (n--) u8arr[n] = bstr.charCodeAt(n);
    return new Blob([u8arr], { type: mime });
}

function requestReexportFromApp(ratio, format) {
    currentExportRatio = String(ratio || currentExportRatio);
    currentExportFormat = format || currentExportFormat;
    updateImgControlChips();
    const imgEl = imgModalEl?.querySelector('#paipaigou-img-preview');
    if (imgEl) imgEl.style.opacity = '0.45';
    if (iframeEl && iframeEl.contentWindow) {
        iframeEl.contentWindow.postMessage({
            type: 'PAIPAIGOU_REEXPORT',
            ratio: parseFloat(currentExportRatio),
            format: currentExportFormat
        }, window.location.origin);
    }
}

function updateImgControlChips() {
    if (!imgModalEl) return;
    imgModalEl.querySelectorAll('.paipaigou-ratio-chip').forEach(btn => {
        btn.classList.toggle('active', btn.dataset.ratio === String(currentExportRatio));
    });
    imgModalEl.querySelectorAll('.paipaigou-fmt-chip').forEach(btn => {
        btn.classList.toggle('active', btn.dataset.fmt === currentExportFormat);
    });
}

function formatBytes(bytes) {
    if (!bytes || bytes <= 0) return '';
    if (bytes < 1024) return bytes + 'B';
    if (bytes < 1024 * 1024) return Math.round(bytes / 1024) + 'KB';
    return (bytes / (1024 * 1024)).toFixed(1) + 'MB';
}

function ensureImageSaveModal() {
    if (imgModalEl) return imgModalEl;

    imgModalEl = document.createElement('div');
    imgModalEl.id = 'paipaigou-img-modal';
    imgModalEl.className = 'paipaigou-hidden';
    imgModalEl.style.cssText = 'position:fixed;top:0;left:0;right:0;bottom:0;width:100%;min-width:100vw;height:auto;min-height:100vh;min-height:100dvh;z-index:2147483645;display:none;align-items:center;justify-content:center;';
    imgModalEl.innerHTML = `
        <div id="paipaigou-img-dialog">
            <div class="paipaigou-img-head">
                <div class="paipaigou-img-title-wrap">
                    <span class="paipaigou-img-title">保存图片</span>
                    <span id="paipaigou-img-meta"></span>
                </div>
                <button type="button" id="paipaigou-img-close" title="关闭" aria-label="关闭"><i class="fa-solid fa-xmark"></i></button>
            </div>
            <div id="paipaigou-img-controls">
                <div class="paipaigou-img-group">
                    <span class="paipaigou-img-label">清晰度</span>
                    <div class="paipaigou-seg-track">
                        <button type="button" class="paipaigou-img-chip paipaigou-ratio-chip" data-ratio="1.5">1.5x</button>
                        <button type="button" class="paipaigou-img-chip paipaigou-ratio-chip active" data-ratio="2">2x</button>
                        <button type="button" class="paipaigou-img-chip paipaigou-ratio-chip" data-ratio="3">3x</button>
                    </div>
                </div>
                <div class="paipaigou-img-group">
                    <span class="paipaigou-img-label">格式</span>
                    <div class="paipaigou-seg-track">
                        <button type="button" class="paipaigou-img-chip paipaigou-fmt-chip active" data-fmt="jpeg">JPG</button>
                        <button type="button" class="paipaigou-img-chip paipaigou-fmt-chip" data-fmt="png">PNG</button>
                    </div>
                </div>
            </div>
            <div class="paipaigou-img-body">
                <img id="paipaigou-img-preview" src="" alt="排排狗出图" />
            </div>
            <div class="paipaigou-img-foot">
                <button type="button" id="paipaigou-img-download"><i class="fa-solid fa-download"></i> 下载文件</button>
                <button type="button" id="paipaigou-img-share"><i class="fa-regular fa-images"></i> 存到相册</button>
            </div>
        </div>
    `;

    (document.documentElement || document.body).appendChild(imgModalEl);

    const previewImg = imgModalEl.querySelector('#paipaigou-img-preview');
    if (previewImg) {
        ['touchstart', 'touchend', 'contextmenu'].forEach(evt => {
            previewImg.addEventListener(evt, (e) => e.stopPropagation(), { passive: true });
        });
    }

    imgModalEl.querySelectorAll('.paipaigou-ratio-chip').forEach(btn => {
        btn.addEventListener('click', () => requestReexportFromApp(btn.dataset.ratio, currentExportFormat));
    });
    imgModalEl.querySelectorAll('.paipaigou-fmt-chip').forEach(btn => {
        btn.addEventListener('click', () => requestReexportFromApp(currentExportRatio, btn.dataset.fmt));
    });

    const hideImgModal = () => {
        imgModalEl.classList.add('paipaigou-hidden');
        imgModalEl.style.setProperty('display', 'none', 'important');
    };
    imgModalEl.querySelector('#paipaigou-img-close').addEventListener('click', hideImgModal);
    imgModalEl.addEventListener('click', (e) => {
        if (e.target === imgModalEl) hideImgModal();
    });

    imgModalEl.querySelector('#paipaigou-img-share').addEventListener('click', () => {
        const file = lastExportImage.file;
        if (file && navigator.canShare && navigator.canShare({ files: [file] })) {
            navigator.share({ files: [file] }).catch(() => {});
        }
    });

    imgModalEl.querySelector('#paipaigou-img-download').addEventListener('click', () => {
        if (!lastExportBlobUrl && !lastExportImage.dataUrl) return;
        triggerParentDownload(lastExportBlobUrl || lastExportImage.dataUrl, lastExportImage.fileName || 'paipaigou.jpg');
    });

    return imgModalEl;
}

function showImageSaveModal(dataUrl, fileName, ratio, format) {
    ensureImageSaveModal();
    applyHostTheme(imgModalEl);
    if (ratio) currentExportRatio = String(ratio);
    if (format) currentExportFormat = format;
    updateImgControlChips();

    if (lastExportBlobUrl) {
        try { URL.revokeObjectURL(lastExportBlobUrl); } catch (e) {}
        lastExportBlobUrl = '';
    }
    const fname = fileName || (currentExportFormat === 'png' ? 'paipaigou.png' : 'paipaigou.jpg');
    let fileObj = null;
    let byteSize = 0;
    try {
        const blob = dataUrlToBlob(dataUrl);
        byteSize = blob.size;
        lastExportBlobUrl = URL.createObjectURL(blob);
        fileObj = new File([blob], fname, { type: blob.type || 'image/jpeg' });
    } catch (e) {
        lastExportBlobUrl = dataUrl;
    }
    lastExportImage = { dataUrl, fileName: fname, file: fileObj };
    const imgEl = imgModalEl.querySelector('#paipaigou-img-preview');
    const metaEl = imgModalEl.querySelector('#paipaigou-img-meta');
    const isIOSStandalone = /iPhone|iPad|iPod/i.test(navigator.userAgent) && (window.navigator.standalone === true || window.matchMedia('(display-mode: standalone)').matches);
    imgEl.style.webkitTouchCallout = isIOSStandalone ? 'none' : 'default';
    imgEl.style.opacity = '1';
    imgEl.onload = () => {
        if (metaEl) {
            const dim = (imgEl.naturalWidth && imgEl.naturalHeight) ? `${imgEl.naturalWidth}×${imgEl.naturalHeight}` : '';
            const sz = formatBytes(byteSize);
            metaEl.textContent = [dim, sz].filter(Boolean).join(' · ');
            metaEl.style.display = metaEl.textContent ? '' : 'none';
        }
    };
    imgEl.src = lastExportBlobUrl || dataUrl;
    const shareBtn = imgModalEl.querySelector('#paipaigou-img-share');
    const canShareFile = !!(fileObj && navigator.canShare && navigator.canShare({ files: [fileObj] }));
    if (shareBtn) shareBtn.style.display = canShareFile ? '' : 'none';
    const imgHost = document.documentElement || document.body;
    if (!imgHost.contains(imgModalEl)) imgHost.appendChild(imgModalEl);
    imgModalEl.classList.remove('paipaigou-hidden');
    imgModalEl.style.setProperty('display', 'flex', 'important');
    imgModalEl.style.setProperty('visibility', 'visible', 'important');
    imgModalEl.style.setProperty('opacity', '1', 'important');
}

const SAVE_MODAL_KEY = 'paipaigou_save_modal_enabled';

function isSaveModalEnabled() {
    try {
        const ctx = SillyTavern.getContext();
        const saved = ctx?.extensionSettings?.[MODULE_NAME]?.saveModalEnabled;
        if (typeof saved === 'boolean') return saved;
    } catch (e) {}
    const ls = localStorage.getItem(SAVE_MODAL_KEY);
    return ls === null ? true : ls !== '0';
}

function setSaveModalEnabled(enabled) {
    const val = !!enabled;
    try { localStorage.setItem(SAVE_MODAL_KEY, val ? '1' : '0'); } catch (e) {}
    try {
        const ctx = SillyTavern.getContext();
        if (ctx && ctx.extensionSettings) {
            if (!ctx.extensionSettings[MODULE_NAME]) ctx.extensionSettings[MODULE_NAME] = {};
            ctx.extensionSettings[MODULE_NAME].saveModalEnabled = val;
            if (typeof ctx.saveSettingsDebounced === 'function') ctx.saveSettingsDebounced();
        }
    } catch (e) {}
}

function triggerNativeImageSave(dataUrl, fileName) {
    const fname = fileName || 'paipaigou.jpg';
    try {
        const blob = dataUrlToBlob(dataUrl);
        const fileObj = new File([blob], fname, { type: blob.type || 'image/jpeg' });
        if (navigator.canShare && navigator.canShare({ files: [fileObj] })) {
            navigator.share({ files: [fileObj], title: '排排狗分享' }).catch((e) => {
                if (e && e.name !== 'AbortError') triggerParentDownload(dataUrl, fname);
            });
            return;
        }
    } catch (e) {}
    triggerParentDownload(dataUrl, fname);
}

function triggerParentDownload(url, fileName) {
    let href = url;
    let revokeLater = false;
    if (typeof url === 'string' && url.startsWith('data:')) {
        try {
            href = URL.createObjectURL(dataUrlToBlob(url));
            revokeLater = true;
        } catch (e) {}
    }
    const a = document.createElement('a');
    a.href = href;
    a.download = fileName;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    if (revokeLater) setTimeout(() => { try { URL.revokeObjectURL(href); } catch (e) {} }, 5000);
}

function ensureFloatBar() {
    if (floatBarEl) return floatBarEl;

    floatBarEl = document.createElement('div');
    floatBarEl.id = 'paipaigou-float-bar';
    floatBarEl.className = 'paipaigou-hidden';
    floatBarEl.innerHTML = `
        <div class="paipaigou-float-head" title="按住此处可拖动浮条位置">
            <span class="paipaigou-float-grip" aria-hidden="true">⋮⋮</span>
            <span class="paipaigou-float-preview" id="paipaigou-float-preview"></span>
            <button type="button" class="paipaigou-float-close" id="paipaigou-float-close" title="关闭">✕</button>
        </div>
        <div id="paipaigou-collected-list" style="display:none;"></div>
        <div class="paipaigou-float-footer">
            <div class="paipaigou-float-footer-left">
                <button type="button" class="paipaigou-btn-soft" id="paipaigou-collect-btn">+ 攒句</button>
                <button type="button" class="paipaigou-btn-danger" id="paipaigou-clear-collect-btn" style="display:none;">清空</button>
                <button type="button" class="paipaigou-sync-pill" id="paipaigou-sync-char-toggle" title="填入正文时顺便同步当前角色头像和名字">同步角色</button>
            </div>
            <div class="paipaigou-float-footer-right">
                <button type="button" class="paipaigou-btn-primary" id="paipaigou-send-editor-btn">填入正文</button>
            </div>
        </div>
    `;

    (document.documentElement || document.body).appendChild(floatBarEl);

    floatBarEl.querySelector('#paipaigou-float-close').addEventListener('click', hideFloatBar);
    bindFloatBarMove(floatBarEl);

    floatBarEl.querySelector('#paipaigou-collect-btn').addEventListener('click', () => {
        if (!pendingSelection.text) return;
        collectedSegments.push({
            text: pendingSelection.text,
            authorName: pendingSelection.authorName
        });
        pendingSelection = { text: '', authorName: '' };
        window.getSelection()?.removeAllRanges();
        updateFloatBarUI();
    });

    floatBarEl.querySelector('#paipaigou-clear-collect-btn').addEventListener('click', () => {
        collectedSegments = [];
        updateFloatBarUI();
        if (!pendingSelection.text) hideFloatBar();
    });

    let syncCharEnabled = false;
    const syncToggleBtn = floatBarEl.querySelector('#paipaigou-sync-char-toggle');
    if (syncToggleBtn) {
        syncToggleBtn.addEventListener('click', () => {
            syncCharEnabled = !syncCharEnabled;
            syncToggleBtn.classList.toggle('active', syncCharEnabled);
        });
    }

    floatBarEl.querySelector('#paipaigou-send-editor-btn').addEventListener('click', async () => {
        const parts = collectedSegments.map(s => s.text);
        if (pendingSelection.text) parts.push(pendingSelection.text);
        const finalText = parts.join('\n\n').trim();
        if (!finalText) {
            toastr.warning('请先选择文字');
            return;
        }
        const payload = {
            type: 'PAIPAIGOU_IMPORT_TEXT',
            text: finalText
        };
        if (syncCharEnabled) {
            const charInfo = await getActiveCharacterInfo();
            if (charInfo.name) payload.syncCharName = charInfo.name;
            if (charInfo.avatarDataUrl) payload.syncCharAvatar = charInfo.avatarDataUrl;
        }
        collectedSegments = [];
        pendingSelection = { text: '', authorName: '' };
        hideFloatBar();
        openModal(payload);
    });

    return floatBarEl;
}

function bindDragReorder(listEl) {
    let dragIdx = null;
    let draggingEl = null;

    const getTargetIndex = (clientY) => {
        const items = Array.from(listEl.querySelectorAll('.paipaigou-collected-item'));
        for (let i = 0; i < items.length; i++) {
            const rect = items[i].getBoundingClientRect();
            if (clientY >= rect.top && clientY <= rect.bottom) {
                return i;
            }
        }
        return null;
    };

    listEl.querySelectorAll('.paipaigou-drag-handle').forEach(handle => {
        const startDrag = (e) => {
            e.preventDefault();
            const item = handle.closest('.paipaigou-collected-item');
            dragIdx = Number(item.dataset.idx);
            draggingEl = item;
            item.classList.add('dragging');
        };

        handle.addEventListener('pointerdown', startDrag);
    });

    const onMove = (e) => {
        if (dragIdx === null || !draggingEl) return;
        const targetIdx = getTargetIndex(e.clientY);
        if (targetIdx !== null && targetIdx !== dragIdx) {
            const [moved] = collectedSegments.splice(dragIdx, 1);
            collectedSegments.splice(targetIdx, 0, moved);
            dragIdx = targetIdx;
            updateFloatBarUI();
            const newItem = listEl.querySelector(`.paipaigou-collected-item[data-idx="${dragIdx}"]`);
            if (newItem) {
                draggingEl = newItem;
                newItem.classList.add('dragging');
            }
        }
    };

    const onEnd = () => {
        if (draggingEl) draggingEl.classList.remove('dragging');
        dragIdx = null;
        draggingEl = null;
    };

    window.addEventListener('pointermove', onMove, { passive: true });
    window.addEventListener('pointerup', onEnd);
    window.addEventListener('pointercancel', onEnd);
}

function updateFloatBarUI() {
    if (!floatBarEl) return;
    const preview = floatBarEl.querySelector('#paipaigou-float-preview');
    const listEl = floatBarEl.querySelector('#paipaigou-collected-list');
    const clearBtn = floatBarEl.querySelector('#paipaigou-clear-collect-btn');
    const collectBtn = floatBarEl.querySelector('#paipaigou-collect-btn');

    const count = collectedSegments.length;
    clearBtn.style.display = count > 0 ? 'inline-block' : 'none';
    collectBtn.style.display = pendingSelection.text ? 'inline-block' : 'none';
    listEl.style.display = count > 0 ? 'flex' : 'none';

    const clean = (pendingSelection.text || '').replace(/\s+/g, ' ');
    if (clean) {
        preview.textContent = `当前选中：${clean}`;
    } else if (count > 0) {
        preview.textContent = `已攒 ${count} 段，按住左侧 ☰ 可上下拖动排序`;
    } else {
        preview.textContent = '';
    }

    listEl.innerHTML = collectedSegments.map((item, idx) => {
        const safe = item.text.replace(/</g, '&lt;').replace(/>/g, '&gt;');
        return `
            <div class="paipaigou-collected-item" data-idx="${idx}">
                <span class="paipaigou-drag-handle" title="按住拖动排序">☰</span>
                <span class="paipaigou-collected-text">${idx + 1}. ${safe}</span>
                <div class="paipaigou-collected-ops">
                    <button type="button" class="paipaigou-remove-item">✕</button>
                </div>
            </div>
        `;
    }).join('');

    listEl.querySelectorAll('.paipaigou-remove-item').forEach(btn => {
        btn.addEventListener('click', (e) => {
            const idx = Number(e.target.closest('.paipaigou-collected-item').dataset.idx);
            collectedSegments.splice(idx, 1);
            updateFloatBarUI();
            if (collectedSegments.length === 0 && !pendingSelection.text) hideFloatBar();
        });
    });

    bindDragReorder(listEl);
}

const FLOAT_BAR_POS_KEY = 'paipaigou_float_bar_pos';

function applySavedFloatBarPos(el) {
    if (!el) return;
    try {
        const raw = localStorage.getItem(FLOAT_BAR_POS_KEY);
        if (!raw) return;
        const pos = JSON.parse(raw);
        if (typeof pos?.left !== 'number' || typeof pos?.top !== 'number') return;
        const rect = el.getBoundingClientRect();
        const w = rect.width || Math.min(window.innerWidth * 0.92, 460);
        const h = rect.height || 88;
        const maxL = Math.max(8, window.innerWidth - w - 8);
        const maxT = Math.max(8, window.innerHeight - h - 8);
        const left = Math.min(Math.max(8, pos.left), maxL);
        const top = Math.min(Math.max(8, pos.top), maxT);
        el.style.setProperty('left', left + 'px', 'important');
        el.style.setProperty('top', top + 'px', 'important');
        el.style.setProperty('bottom', 'auto', 'important');
        el.style.setProperty('transform', 'none', 'important');
    } catch (e) {}
}

function bindFloatBarMove(el) {
    if (!el || el.dataset.moveBound) return;
    el.dataset.moveBound = '1';
    const head = el.querySelector('.paipaigou-float-head');
    if (!head) return;

    let dragging = false;
    let startX = 0;
    let startY = 0;
    let origLeft = 0;
    let origTop = 0;
    let pid = null;

    const onDown = (e) => {
        if (e.target.closest('button')) return;
        if (e.button !== undefined && e.button !== 0) return;
        const rect = el.getBoundingClientRect();
        dragging = true;
        pid = e.pointerId;
        startX = e.clientX;
        startY = e.clientY;
        origLeft = rect.left;
        origTop = rect.top;
        el.classList.add('paipaigou-float-dragging');
        el.style.setProperty('left', origLeft + 'px', 'important');
        el.style.setProperty('top', origTop + 'px', 'important');
        el.style.setProperty('bottom', 'auto', 'important');
        el.style.setProperty('transform', 'none', 'important');
        try { head.setPointerCapture(pid); } catch (err) {}
    };

    const onMove = (e) => {
        if (!dragging) return;
        const dx = e.clientX - startX;
        const dy = e.clientY - startY;
        const rect = el.getBoundingClientRect();
        const maxL = Math.max(8, window.innerWidth - rect.width - 8);
        const maxT = Math.max(8, window.innerHeight - rect.height - 8);
        const nextL = Math.min(Math.max(8, origLeft + dx), maxL);
        const nextT = Math.min(Math.max(8, origTop + dy), maxT);
        el.style.setProperty('left', nextL + 'px', 'important');
        el.style.setProperty('top', nextT + 'px', 'important');
    };

    const onUp = () => {
        if (!dragging) return;
        dragging = false;
        el.classList.remove('paipaigou-float-dragging');
        try { if (pid !== null) head.releasePointerCapture(pid); } catch (err) {}
        pid = null;
        try {
            const rect = el.getBoundingClientRect();
            localStorage.setItem(FLOAT_BAR_POS_KEY, JSON.stringify({ left: Math.round(rect.left), top: Math.round(rect.top) }));
        } catch (err) {}
    };

    head.addEventListener('pointerdown', onDown);
    window.addEventListener('pointermove', onMove, { passive: true });
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onUp);
    window.addEventListener('resize', () => {
        if (!el.classList.contains('paipaigou-hidden')) applySavedFloatBarPos(el);
    });
}

function showFloatBar(text, authorName = '') {
    if (!text || !text.trim()) return;
    try {
        pendingSelection = { text: text.trim(), authorName };
        ensureFloatBar();
        const fbHost = document.documentElement || document.body;
        if (!fbHost.contains(floatBarEl)) fbHost.appendChild(floatBarEl);
        updateFloatBarUI();
        applyHostTheme(floatBarEl);
        floatBarEl.classList.remove('paipaigou-hidden');
        floatBarEl.style.setProperty('display', 'flex', 'important');
        floatBarEl.style.setProperty('visibility', 'visible', 'important');
        floatBarEl.style.setProperty('opacity', '1', 'important');
        floatBarEl.style.setProperty('pointer-events', 'auto', 'important');
        applySavedFloatBarPos(floatBarEl);
    } catch (err) {
        console.error('[排排狗] 显示浮条失败:', err);
    }
}

function hideFloatBar() {
    if (floatBarEl) {
        floatBarEl.classList.add('paipaigou-hidden');
        floatBarEl.style.setProperty('display', 'none', 'important');
    }
}

function getMessageAuthorFromNode(node) {
    try {
        if (!node) return '';
        const el = node.nodeType === 1 ? node : node.parentElement;
        const mesEl = el?.closest?.('.mes');
        if (!mesEl) return '';
        const mesId = Number(mesEl.getAttribute('mesid'));
        const context = typeof SillyTavern !== 'undefined' ? SillyTavern.getContext() : null;
        return context?.chat?.[mesId]?.name || mesEl.querySelector('.name_text')?.textContent?.trim() || '';
    } catch (e) {
        return '';
    }
}

const TRIGGER_MODE_KEY = 'paipaigou_trigger_mode';

function getTriggerMode() {
    try {
        const ctx = SillyTavern.getContext();
        const saved = ctx?.extensionSettings?.[MODULE_NAME]?.triggerMode;
        if (saved) return saved;
    } catch (e) {}
    return localStorage.getItem(TRIGGER_MODE_KEY) || 'double_tap';
}

function setTriggerMode(mode) {
    try { localStorage.setItem(TRIGGER_MODE_KEY, mode); } catch (e) {}
    try {
        const ctx = SillyTavern.getContext();
        if (ctx && ctx.extensionSettings) {
            if (!ctx.extensionSettings[MODULE_NAME]) ctx.extensionSettings[MODULE_NAME] = {};
            ctx.extensionSettings[MODULE_NAME].triggerMode = mode;
            if (typeof ctx.saveSettingsDebounced === 'function') ctx.saveSettingsDebounced();
        }
    } catch (e) {}
}

function bindChatSelectionAndDoubleTap() {
    if (document.documentElement.dataset.paipaiChatBound) return;
    document.documentElement.dataset.paipaiChatBound = '1';

    const INTERACTIVE_SEL = 'button, a, input, textarea, select, summary, .mes_buttons, .extraMesButtons, .mes_edit_buttons, .swipe_left, .swipe_right, .avatar, .ch_name, .name_text, #paipaigou-float-bar, #paipaigou-st-modal, #paipaigou-img-modal';

    const getMesTextFromTarget = (node, hostMesEl = null) => {
        const el = node?.nodeType === 1 ? node : node?.parentElement;
        if (!el || !el.closest) return null;
        if (el.closest(INTERACTIVE_SEL)) return null;
        if (hostMesEl) {
            return el.closest('p, li, blockquote, div, section, article, body') || el;
        }
        const direct = el.closest('#chat .mes_text, .mes_text');
        if (direct) return direct;
        const mes = el.closest('#chat .mes, .mes');
        if (mes) {
            return mes.querySelector('.mes_text') || mes.querySelector('.mes_block') || null;
        }
        return null;
    };

    const isBarOpen = () => !!(floatBarEl && !floatBarEl.classList.contains('paipaigou-hidden'));

    const attachToDoc = (doc, hostMesEl = null) => {
        if (!doc || !doc.documentElement || doc.documentElement.dataset.paipaiDocBound) return;
        doc.documentElement.dataset.paipaiDocBound = '1';
        const win = doc.defaultView || window;

        let selTimer = null;
        const checkSelection = () => {
            if (getTriggerMode() === 'disabled') return;
            clearTimeout(selTimer);
            selTimer = setTimeout(() => {
                const sel = win.getSelection ? win.getSelection() : null;
                if (!sel || sel.isCollapsed) return;
                const text = sel.toString().trim();
                if (!text) return;
                const anchorEl = sel.anchorNode?.nodeType === 1 ? sel.anchorNode : sel.anchorNode?.parentElement;
                if (!hostMesEl && !anchorEl?.closest?.('#chat .mes_text, .mes_text, #chat .mes, .mes')) return;
                showFloatBar(text, getMessageAuthorFromNode(hostMesEl || anchorEl));
            }, 120);
        };

        doc.addEventListener('selectionchange', () => {
            const sel = win.getSelection ? win.getSelection() : null;
            if (!sel || sel.isCollapsed || !sel.toString().trim()) return;
            checkSelection();
        });
        doc.addEventListener('mouseup', (e) => {
            if (getMesTextFromTarget(e.target, hostMesEl)) checkSelection();
        }, true);
        doc.addEventListener('touchend', (e) => {
            if (getMesTextFromTarget(e.target, hostMesEl)) checkSelection();
        }, { passive: true, capture: true });

        const triggerParagraph = (targetEl) => {
            const mesTextEl = getMesTextFromTarget(targetEl, hostMesEl);
            if (!mesTextEl) return;
            const el = targetEl.nodeType === 1 ? targetEl : targetEl.parentElement;
            const blockEl = hostMesEl
                ? el?.closest?.('p, li, blockquote, div')
                : el?.closest?.('.mes_text p, .mes_text li, .mes_text blockquote');
            const text = ((blockEl && blockEl.innerText?.trim()) ? blockEl.innerText : (mesTextEl.innerText || '')).trim();
            if (!text) return;
            try { win.getSelection?.()?.removeAllRanges(); } catch (e) {}
            showFloatBar(text, getMessageAuthorFromNode(hostMesEl || el));
        };

        let lastTriggerAt = 0;

        // 1. 原生 dblclick（捕获阶段）
        doc.addEventListener('dblclick', (e) => {
            if (getTriggerMode() === 'disabled') return;
            if (Date.now() - lastTriggerAt < 480) return;
            if (!getMesTextFromTarget(e.target, hostMesEl)) return;
            if (getTriggerMode() === 'double_tap' || isBarOpen()) {
                lastTriggerAt = Date.now();
                triggerParagraph(e.target);
            }
        }, true);

        // 2. click 多击兜底（防止部分美化拦截 dblclick，同时支持 PC 双击/三击）
        let clickCount = 0;
        let lastClickAt = 0;
        let lastClickMes = null;
        let lastClickX = 0;
        let lastClickY = 0;
        doc.addEventListener('click', (e) => {
            if (Date.now() - lastTriggerAt < 480) return;
            const mode = getTriggerMode();
            if (mode === 'disabled') return;
            if ((mode === 'selection_only' || mode === 'long_press') && !isBarOpen()) return;
            const mesTextEl = getMesTextFromTarget(e.target, hostMesEl);
            if (!mesTextEl) return;
            const now = Date.now();
            const near = Math.hypot((e.clientX || 0) - lastClickX, (e.clientY || 0) - lastClickY) <= 64;
            if (lastClickMes === mesTextEl && near && now - lastClickAt < 420 && now - lastClickAt > 0) {
                clickCount++;
            } else {
                clickCount = 1;
            }
            lastClickAt = now;
            lastClickMes = mesTextEl;
            lastClickX = e.clientX || 0;
            lastClickY = e.clientY || 0;

            if (mode === 'triple_tap' && !isBarOpen()) {
                if (clickCount >= 3) {
                    lastTriggerAt = now;
                    triggerParagraph(e.target);
                    clickCount = 0;
                    lastClickAt = 0;
                    lastClickMes = null;
                }
            } else if ((mode === 'double_tap' || isBarOpen()) && clickCount >= 2) {
                lastTriggerAt = now;
                triggerParagraph(e.target);
                clickCount = 0;
                lastClickAt = 0;
                lastClickMes = null;
            }
        }, true);

        // 3. 移动端 touch 双击 / 三击 / 长按（不被残留选区阻断）
        let tapCount = 0;
        let lastTap = 0;
        let lastTapMes = null;
        let lastTapX = 0;
        let lastTapY = 0;
        let touchStartX = 0;
        let touchStartY = 0;
        let touchMoved = false;
        let lpTimer = null;
        let lpMoved = false;

        doc.addEventListener('touchstart', (e) => {
            if (e.touches.length !== 1) {
                clearTimeout(lpTimer);
                return;
            }
            const t = e.touches[0];
            touchStartX = t.clientX;
            touchStartY = t.clientY;
            touchMoved = false;
            lpMoved = false;

            if (getTriggerMode() === 'long_press' && getMesTextFromTarget(e.target, hostMesEl)) {
                const target = e.target;
                clearTimeout(lpTimer);
                lpTimer = setTimeout(() => {
                    if (lpMoved) return;
                    lastTriggerAt = Date.now();
                    triggerParagraph(target);
                }, 500);
            }
        }, { passive: true, capture: true });

        doc.addEventListener('touchmove', (e) => {
            if (e.touches.length > 0) {
                const t = e.touches[0];
                if (Math.hypot(t.clientX - touchStartX, t.clientY - touchStartY) > 16) {
                    touchMoved = true;
                    lpMoved = true;
                    clearTimeout(lpTimer);
                }
            }
        }, { passive: true, capture: true });

        doc.addEventListener('touchcancel', () => {
            touchMoved = true;
            lpMoved = true;
            clearTimeout(lpTimer);
        }, { passive: true, capture: true });

        doc.addEventListener('touchend', (e) => {
            clearTimeout(lpTimer);
            if (touchMoved) return;
            const mesTextEl = getMesTextFromTarget(e.target, hostMesEl);
            if (!mesTextEl) return;

            const mode = getTriggerMode();
            if (mode === 'disabled') return;
            if (mode === 'selection_only' && !isBarOpen()) return;
            if (mode === 'long_press' && !isBarOpen()) return;

            const ct = e.changedTouches && e.changedTouches[0];
            const cx = ct ? ct.clientX : touchStartX;
            const cy = ct ? ct.clientY : touchStartY;
            const now = Date.now();
            const isNear = Math.hypot(cx - lastTapX, cy - lastTapY) <= 64;

            if (lastTapMes === mesTextEl && isNear && now - lastTap < 420 && now - lastTap > 0) {
                tapCount++;
            } else {
                tapCount = 1;
            }
            lastTap = now;
            lastTapMes = mesTextEl;
            lastTapX = cx;
            lastTapY = cy;

            if (mode === 'triple_tap' && !isBarOpen()) {
                if (tapCount >= 3) {
                    lastTriggerAt = now;
                    triggerParagraph(e.target);
                    tapCount = 0;
                    lastTap = 0;
                    lastTapMes = null;
                }
            } else if ((mode === 'double_tap' || isBarOpen()) && tapCount >= 2) {
                lastTriggerAt = now;
                triggerParagraph(e.target);
                tapCount = 0;
                lastTap = 0;
                lastTapMes = null;
            }
        }, { passive: true, capture: true });
    };

    // 绑定主文档
    attachToDoc(document, null);

    // 自动监听并绑定前端美化/酒馆助手在聊天消息里渲染的同源 iframe
    const hookChatIframes = () => {
        try {
            document.querySelectorAll('#chat iframe').forEach((fr) => {
                if (fr.id === 'paipaigou-st-iframe' || fr.dataset.paipaiHooked) return;
                const hostMes = fr.closest('.mes');
                const tryAttach = () => {
                    try {
                        if (fr.contentDocument && fr.contentDocument.documentElement) {
                            attachToDoc(fr.contentDocument, hostMes);
                        }
                    } catch (e) {}
                };
                fr.dataset.paipaiHooked = '1';
                fr.addEventListener('load', tryAttach);
                tryAttach();
            });
        } catch (e) {}
    };

    hookChatIframes();
    try {
        const chatEl = document.getElementById('chat') || document.body;
        if (chatEl && typeof MutationObserver !== 'undefined') {
            let moTimer = null;
            const mo = new MutationObserver(() => {
                clearTimeout(moTimer);
                moTimer = setTimeout(hookChatIframes, 250);
            });
            mo.observe(chatEl, { childList: true, subtree: true });
        }
    } catch (e) {}
}

function getFolderNameFromUrl() {
    const parts = new URL('./', import.meta.url).pathname.split('/').filter(Boolean);
    return parts[parts.length - 1] || 'paipaigou-st-extension';
}

async function fetchWithTimeout(url, ms = 4500) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), ms);
    try {
        return await fetch(url, { signal: ctrl.signal });
    } finally {
        clearTimeout(timer);
    }
}

function compareVersions(a, b) {
    const pa = String(a || '0').replace(/^v/i, '').split('.').map(n => parseInt(n, 10) || 0);
    const pb = String(b || '0').replace(/^v/i, '').split('.').map(n => parseInt(n, 10) || 0);
    const len = Math.max(pa.length, pb.length);
    for (let i = 0; i < len; i++) {
        const diff = (pa[i] || 0) - (pb[i] || 0);
        if (diff !== 0) return diff;
    }
    return 0;
}

async function checkExtensionUpdate(statusEl, updateNowBtn, checkBtn) {
    if (checkBtn) {
        checkBtn.disabled = true;
        checkBtn.textContent = '检查中...';
    }
    statusEl.textContent = '正在连接 GitHub 检查更新...';
    updateNowBtn.style.display = 'none';

    const nowTime = () => {
        const d = new Date();
        return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}:${String(d.getSeconds()).padStart(2, '0')}`;
    };

    try {
        let localVer = APP_VERSION;
        try {
            const localRes = await fetchWithTimeout(MANIFEST_URL + '?t=' + Date.now(), 2500);
            if (localRes.ok) {
                const localJson = await localRes.json();
                if (localJson.version) localVer = localJson.version;
            }
        } catch (e) {}

        let remoteJson = null;

        // 1. 优先查 GitHub Contents API（实时无 5 分钟 CDN 缓存）
        try {
            const apiRes = await fetchWithTimeout(
                'https://api.github.com/repos/jiduandexin-dotcom/Paipaigo/contents/manifest.json?t=' + Date.now(),
                4500
            );
            if (apiRes.ok) {
                const apiData = await apiRes.json();
                if (apiData && apiData.content) {
                    const decoded = decodeURIComponent(escape(atob(apiData.content.replace(/\s/g, ''))));
                    const parsed = JSON.parse(decoded);
                    if (parsed && parsed.version) remoteJson = parsed;
                }
            }
        } catch (e) {}

        // 2. 备用直连 raw.githubusercontent.com / jsDelivr
        if (!remoteJson) {
            const primaryUrls = REMOTE_MANIFEST_URLS.filter(u => !u.includes('cdn.jsdelivr.net'));
            const fallbackUrls = REMOTE_MANIFEST_URLS.filter(u => u.includes('cdn.jsdelivr.net'));
            for (const group of [primaryUrls, fallbackUrls]) {
                if (remoteJson || group.length === 0) break;
                try {
                    remoteJson = await Promise.any(
                        group.map(async (url) => {
                            const res = await fetchWithTimeout(url + '?t=' + Date.now(), 4500);
                            if (!res.ok) throw new Error('HTTP ' + res.status);
                            const j = await res.json();
                            if (!j || !j.version) throw new Error('Invalid manifest');
                            return j;
                        })
                    );
                } catch (e) {}
            }
        }

        if (!remoteJson || !remoteJson.version) {
            statusEl.textContent = `当前 v${localVer} · 无法连接 GitHub（${nowTime()}）`;
            return;
        }

        if (compareVersions(remoteJson.version, localVer) > 0) {
            statusEl.textContent = `发现新版本 v${remoteJson.version}，当前 v${localVer}`;
            updateNowBtn.style.display = 'inline-block';
        } else {
            statusEl.textContent = `已是最新版本 v${localVer}（${nowTime()} 已检查）`;
        }
    } finally {
        if (checkBtn) {
            checkBtn.disabled = false;
            checkBtn.textContent = '检查更新';
        }
    }
}

async function performExtensionUpdate(statusEl) {
    const context = typeof SillyTavern !== 'undefined' ? SillyTavern.getContext() : null;
    const folder = getFolderNameFromUrl();
    statusEl.textContent = '正在拉取更新...';

    let targetPayload = null;
    try {
        const discRes = await fetch('/api/extensions/discover', {
            method: 'GET',
            headers: context.getRequestHeaders(),
            cache: 'no-store'
        });
        if (discRes.ok) {
            const list = await discRes.json();
            if (Array.isArray(list)) {
                const hit = list.find(ext => {
                    const n = String(ext?.name || '');
                    return n === folder || n === `third-party/${folder}` || n.endsWith(`/${folder}`);
                });
                if (hit) {
                    targetPayload = {
                        extensionName: hit.name,
                        global: hit.type === 'global'
                    };
                }
            }
        }
    } catch (e) {}

    if (!targetPayload) {
        const isThirdParty = new URL('./', import.meta.url).pathname.includes('/third-party/');
        targetPayload = {
            extensionName: isThirdParty ? `third-party/${folder}` : folder,
            global: false
        };
    }

    try {
        const res = await fetch('/api/extensions/update', {
            method: 'POST',
            headers: context.getRequestHeaders(),
            body: JSON.stringify(targetPayload)
        });
        if (res.ok) {
            statusEl.textContent = '更新成功，正在刷新页面...';
            setTimeout(() => location.reload(), 600);
            return;
        }
    } catch (e) {}

    statusEl.textContent = '未能自动拉取，请直接用新压缩包覆盖插件目录或到扩展管理点击 Update';
}

function mountSettingsPanel() {
    if (document.getElementById('paipaigou-st-settings')) return;
    const c2 = document.getElementById('extensions_settings2');
    const c1 = document.getElementById('extensions_settings');
    const isVisible = (el) => el && getComputedStyle(el).display !== 'none';
    const container = (isVisible(c2) ? c2 : (isVisible(c1) ? c1 : (c2 || c1)));
    if (!container) return;

    const wrapper = document.createElement('div');
    wrapper.id = 'paipaigou-st-settings';
    wrapper.className = 'paipaigou-settings';
    wrapper.innerHTML = `
        <div class="inline-drawer">
            <div class="inline-drawer-toggle inline-drawer-header">
                <b>排排狗</b>
                <div class="inline-drawer-icon fa-solid fa-circle-chevron-down down"></div>
            </div>
            <div class="inline-drawer-content">
                <div style="display: flex; flex-direction: column; gap: 10px; padding: 10px 12px;">
                    <button type="button" id="paipaigou-open-btn" class="menu_button" style="width:100%;min-width:100%;white-space:nowrap;display:flex;align-items:center;justify-content:center;box-sizing:border-box;">打开排排狗工作台</button>
                    <div style="display: flex; align-items: center; justify-content: space-between; gap: 10px;">
                        <label for="paipaigou-trigger-mode" style="font-size: 13px; white-space: nowrap; flex-shrink: 0;">快捷召唤</label>
                        <select id="paipaigou-trigger-mode" class="text_pole" style="flex: 1; min-width: 0; margin: 0;">
                            <option value="double_tap">双击段落</option>
                            <option value="triple_tap">三击段落</option>
                            <option value="long_press">长按整段</option>
                            <option value="selection_only">仅划选文字</option>
                            <option value="disabled">关闭</option>
                        </select>
                    </div>
                    <div style="display: flex; align-items: center; justify-content: space-between; gap: 10px;">
                        <label for="paipaigou-save-modal-mode" style="font-size: 13px; white-space: nowrap; flex-shrink: 0;">保存弹窗</label>
                        <select id="paipaigou-save-modal-mode" class="text_pole" style="flex: 1; min-width: 0; margin: 0;">
                            <option value="on">开启</option>
                            <option value="off">关闭</option>
                        </select>
                    </div>
                    <div style="display: flex; gap: 8px; align-items: center;">
                        <button type="button" id="paipaigou-check-update-btn" class="menu_button" style="flex:1;">检查更新</button>
                        <button type="button" id="paipaigou-do-update-btn" class="menu_button" style="flex:1; display:none;">立即更新</button>
                    </div>
                    <div id="paipaigou-update-status" style="font-size: 11px; opacity: 0.75;">当前版本 v${APP_VERSION}</div>
                </div>
            </div>
        </div>
    `;

    container.appendChild(wrapper);
    const statusEl = wrapper.querySelector('#paipaigou-update-status');
    const checkBtn = wrapper.querySelector('#paipaigou-check-update-btn');
    const updateNowBtn = wrapper.querySelector('#paipaigou-do-update-btn');

    const modeSel = wrapper.querySelector('#paipaigou-trigger-mode');
    if (modeSel) {
        modeSel.value = getTriggerMode();
        modeSel.addEventListener('change', () => {
            setTriggerMode(modeSel.value);
            if (modeSel.value === 'disabled') hideFloatBar();
        });
    }
    const saveModalSel = wrapper.querySelector('#paipaigou-save-modal-mode');
    if (saveModalSel) {
        saveModalSel.value = isSaveModalEnabled() ? 'on' : 'off';
        saveModalSel.addEventListener('change', () => setSaveModalEnabled(saveModalSel.value === 'on'));
    }
    wrapper.querySelector('#paipaigou-open-btn').addEventListener('click', () => openModal());
    checkBtn.addEventListener('click', () => checkExtensionUpdate(statusEl, updateNowBtn, checkBtn));
    updateNowBtn.addEventListener('click', () => performExtensionUpdate(statusEl));
}

function mountExtensionsMenuButton() {
    const menu = document.getElementById('extensionsMenu');
    if (!menu) return;
    if (menu.querySelector('#paipaigou-wand-btn')) return;

    const sibling = menu.querySelector('.list-group-item');
    const item = document.createElement('div');
    item.id = 'paipaigou-wand-btn';
    item.className = sibling ? sibling.className : 'list-group-item flex-container flexGap5';
    item.tabIndex = 0;
    item.innerHTML = `
        <div class="fa-solid fa-paw extensionsMenuExtensionButton"></div>
        <span>排排狗</span>
    `;
    let lastFired = 0;
    const handleActivate = (e) => {
        const now = Date.now();
        if (now - lastFired < 350) return;
        lastFired = now;
        const sel = window.getSelection();
        const text = sel ? sel.toString().trim() : '';
        if (text) {
            const anchorEl = sel.anchorNode?.nodeType === 1 ? sel.anchorNode : sel.anchorNode?.parentElement;
            showFloatBar(text, getMessageAuthorFromNode(anchorEl));
        } else {
            openModal();
        }
    };
    item.addEventListener('pointerup', handleActivate);
    item.addEventListener('click', handleActivate);
    menu.appendChild(item);
}

function registerSlashCommand() {
    try {
    const context = typeof SillyTavern !== 'undefined' ? SillyTavern.getContext() : null;
    if (!context?.SlashCommandParser || !context?.SlashCommand) return;

    context.SlashCommandParser.addCommandObject(
        context.SlashCommand.fromProps({
            name: 'paipaigou',
            callback: () => {
                openModal();
                return '';
            },
            helpString: '打开排排狗工作台',
        })
    );
    } catch (e) {}
}

window.addEventListener('message', (event) => {
    if (event.origin !== window.location.origin) return;
    const d = event.data;
    if (!d) return;
    if (d.type === 'PAIPAIGOU_EXPORT_IMAGE' && d.dataUrl) {
        if (isSaveModalEnabled()) {
            showImageSaveModal(d.dataUrl, d.fileName, d.ratio, d.format);
        } else {
            triggerNativeImageSave(d.dataUrl, d.fileName);
        }
    } else if (d.type === 'PAIPAIGOU_DOWNLOAD_FILE' && d.dataUrl) {
        triggerParentDownload(d.dataUrl, d.fileName || 'export.txt');
    } else if (d.type === 'PAIPAIGOU_FULLSCREEN') {
        ensureModal();
        modalEl.classList.toggle('paipaigou-true-fs', !!d.active);
    } else if (d.type === 'PAIPAIGOU_REQUEST_STATE') {
        const savedAppState = getBestSavedAppState();
        if (savedAppState && iframeEl?.contentWindow) {
            iframeEl.contentWindow.postMessage({ type: 'PAIPAIGOU_RESTORE_STATE', state: savedAppState }, window.location.origin);
        }
    } else if (d.type === 'PAIPAIGOU_SAVE_STATE' && d.state && typeof d.state === 'object') {
        persistAppStateToHost(d.state);
    } else if (d.type === 'PAIPAIGOU_APP_READY') {
        appReady = true;
        clearTimeout(fallbackCloseTimer);
        setFallbackCloseVisible(false);
    } else if (d.type === 'PAIPAIGOU_CLOSE_MODAL') {
        closeModal();
    } else if (d.type === 'PAIPAIGOU_RELOAD_APP') {
        if (iframeEl) {
            iframeLoaded = false;
            appReady = false;
            iframeEl.src = new URL('./app.html?v=' + Date.now(), import.meta.url).href;
        }
    } else if (d.type === 'PAIPAIGOU_REQUEST_CHAR') {
        getActiveCharacterInfo().then((info) => {
            if (iframeEl?.contentWindow) {
                iframeEl.contentWindow.postMessage({
                    type: 'PAIPAIGOU_CHAR_INFO',
                    name: info.name,
                    avatarDataUrl: info.avatarDataUrl
                }, window.location.origin);
            }
        });
    }
});

function bindResilientMountWatchers() {
    if (document.documentElement.dataset.paipaiMountWatched) return;
    document.documentElement.dataset.paipaiMountWatched = '1';
    document.addEventListener('click', (e) => {
        const t = e.target?.closest?.('#extensionsMenuButton, #extensions-settings-button');
        if (t) {
            setTimeout(() => {
                mountExtensionsMenuButton();
                mountSettingsPanel();
            }, 30);
        }
    }, true);
}


const CHANGELOG_VERSION_240 = '2.4.0';
const CHANGELOG_SEEN_KEY = 'paipaigou_changelog_seen_ver';

function hasSeenChangelog240() {
    try {
        if (localStorage.getItem(CHANGELOG_SEEN_KEY) === CHANGELOG_VERSION_240) return true;
    } catch (e) {}
    try {
        const ctx = SillyTavern.getContext();
        if (ctx?.extensionSettings?.[MODULE_NAME]?.changelogSeen === CHANGELOG_VERSION_240) return true;
    } catch (e) {}
    return false;
}

function markChangelog240Seen() {
    try { localStorage.setItem(CHANGELOG_SEEN_KEY, CHANGELOG_VERSION_240); } catch (e) {}
    try {
        const ctx = SillyTavern.getContext();
        if (ctx && ctx.extensionSettings) {
            if (!ctx.extensionSettings[MODULE_NAME]) ctx.extensionSettings[MODULE_NAME] = {};
            ctx.extensionSettings[MODULE_NAME].changelogSeen = CHANGELOG_VERSION_240;
            if (typeof ctx.saveSettingsDebounced === 'function') ctx.saveSettingsDebounced();
        }
    } catch (e) {}
}

function showOneTimeChangelog240() {
    if (APP_VERSION !== CHANGELOG_VERSION_240) return;
    if (hasSeenChangelog240()) return;
    if (document.getElementById('paipaigou-changelog-modal')) return;

    const el = document.createElement('div');
    el.id = 'paipaigou-changelog-modal';
    el.innerHTML = `
        <div id="paipaigou-changelog-card">
            <div class="paipaigou-cl-head">
                <span class="paipaigou-cl-title">排排狗 v2.4.0 更新说明</span>
                <button type="button" class="paipaigou-cl-close" id="paipaigou-cl-close" aria-label="关闭">✕</button>
            </div>
            <ul class="paipaigou-cl-list">
                <li>1. 修复部分美化下召唤不出浮条、菜单颜色不一致和顶部白块卡死的问题</li>
                <li>2. 浮条支持按住顶部自由拖动并记住位置，去掉了文字重影</li>
                <li>3. 修复保存弹窗缩在顶部的问题，并修复模板导出卡住和丢图</li>
                <li>4. 扩展设置里新增关闭保存弹窗和关闭快捷召唤浮条的选项</li>
            </ul>
            <div class="paipaigou-cl-foot">
                <button type="button" id="paipaigou-cl-ok">知道了</button>
            </div>
        </div>
    `;
    applyHostTheme(el);
    (document.documentElement || document.body).appendChild(el);
    markChangelog240Seen();

    const closeCl = () => el.remove();
    el.querySelector('#paipaigou-cl-ok')?.addEventListener('click', closeCl);
    el.querySelector('#paipaigou-cl-close')?.addEventListener('click', closeCl);
    el.addEventListener('click', (e) => {
        if (e.target === el) closeCl();
    });
}

function initPaipaiExtension() {
    mountSettingsPanel();
    mountExtensionsMenuButton();
    registerSlashCommand();
    bindChatSelectionAndDoubleTap();
    bindResilientMountWatchers();
    setTimeout(showOneTimeChangelog240, 600);
}

jQuery(async () => {
    initPaipaiExtension();
    try {
        const context = SillyTavern.getContext();
        context?.eventSource?.on?.(context.event_types.APP_READY, initPaipaiExtension);
    } catch (e) {}
    setTimeout(initPaipaiExtension, 1500);
});

window.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && modalEl && !modalEl.classList.contains('paipaigou-hidden')) {
        closeModal();
    }
});

window.addEventListener('pagehide', () => {
    try {
        const ctx = SillyTavern.getContext();
        if (typeof ctx?.saveSettingsDebounced === 'function') ctx.saveSettingsDebounced();
    } catch (e) {}
});
