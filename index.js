const MODULE_NAME = 'paipaigou';
const APP_VERSION = '2.2.7';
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

    if (srvState && lsState) {
        return Number(srvState._savedAt || 0) >= Number(lsState._savedAt || 0) ? srvState : lsState;
    }
    return srvState || lsState || null;
}

function persistAppStateToHost(st) {
    if (!st || typeof st !== 'object') return;
    try { localStorage.setItem(PARENT_STATE_BACKUP_KEY, JSON.stringify(st)); } catch (e) {}
    try {
        const ctx = SillyTavern.getContext();
        if (ctx && ctx.extensionSettings) {
            if (!ctx.extensionSettings[MODULE_NAME]) ctx.extensionSettings[MODULE_NAME] = {};
            ctx.extensionSettings[MODULE_NAME].appState = st;
            if (typeof ctx.saveSettingsDebounced === 'function') ctx.saveSettingsDebounced();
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
        const ctx = SillyTavern.getContext();
        const ch = (ctx?.characters && ctx.characterId !== undefined) ? ctx.characters[ctx.characterId] : null;
        if (ch?.name) name = ch.name;
        else if (ctx?.name2) name = ctx.name2;
        if (ch?.avatar) {
            avatarUrl = `/characters/${encodeURIComponent(ch.avatar)}`;
        }
    } catch (e) {}
    if (!avatarUrl || !name) {
        try {
            const aiMsgs = document.querySelectorAll('#chat .mes[is_user="false"]');
            const lastAi = aiMsgs[aiMsgs.length - 1];
            if (lastAi) {
                if (!name) name = lastAi.querySelector('.name_text')?.textContent?.trim() || '';
                if (!avatarUrl) avatarUrl = lastAi.querySelector('.avatar img')?.src || '';
            }
        } catch (e) {}
    }
    const avatarDataUrl = avatarUrl ? await imageUrlToDataUrl(avatarUrl) : '';
    return { name, avatarDataUrl };
}


let importModalEl = null;
let currentImportMode = 'backup';

function ensureImportModal() {
    if (importModalEl) return importModalEl;

    importModalEl = document.createElement('div');
    importModalEl.id = 'paipaigou-import-modal';
    importModalEl.className = 'paipaigou-hidden';
    importModalEl.innerHTML = `
        <div id="paipaigou-import-dialog">
            <div class="paipaigou-imp-head">
                <span class="paipaigou-imp-title" id="paipaigou-imp-title">导入文件</span>
                <button type="button" id="paipaigou-imp-close" title="关闭" aria-label="关闭"><i class="fa-solid fa-xmark"></i></button>
            </div>
            <label class="paipaigou-pick-label" id="paipaigou-pick-label">
                <i class="fa-solid fa-folder-open" style="font-size:22px;opacity:0.75;pointer-events:none;"></i>
                <span class="paipaigou-pick-main">点这里打开手机/电脑文件选择</span>
                <span class="paipaigou-pick-sub" id="paipaigou-pick-sub">支持 .json 备份文件</span>
                <input type="file" id="paipaigou-top-file-input" />
            </label>
            <div class="paipaigou-imp-paste-box">
                <textarea id="paipaigou-imp-textarea" placeholder="或者直接把备份 JSON / 模板 HTML 粘贴到这里导入..."></textarea>
                <button type="button" id="paipaigou-imp-paste-btn">粘贴导入</button>
            </div>
        </div>
    `;

    document.body.appendChild(importModalEl);

    const closeImp = () => {
        importModalEl.classList.add('paipaigou-hidden');
        const ta = importModalEl.querySelector('#paipaigou-imp-textarea');
        if (ta) ta.value = '';
    };

    importModalEl.querySelector('#paipaigou-imp-close').addEventListener('click', closeImp);
    importModalEl.addEventListener('click', (e) => {
        if (e.target === importModalEl) closeImp();
    });

    const fileInput = importModalEl.querySelector('#paipaigou-top-file-input');
    fileInput.addEventListener('change', async () => {
        const files = Array.from(fileInput.files || []);
        fileInput.value = '';
        if (!files.length) return;
        const items = [];
        for (const f of files) {
            try {
                const text = await new Promise((resolve, reject) => {
                    const r = new FileReader();
                    r.onload = () => resolve(typeof r.result === 'string' ? r.result : '');
                    r.onerror = () => reject(r.error || new Error('读取失败'));
                    r.readAsText(f);
                });
                items.push({ name: f.name || 'file', text });
            } catch (err) {
                console.warn('读取文件失败:', f?.name, err);
            }
        }
        closeImp();
        if (items.length && iframeEl?.contentWindow) {
            iframeEl.contentWindow.postMessage({
                type: 'PAIPAIGOU_DO_IMPORT',
                mode: currentImportMode,
                items
            }, window.location.origin);
        }
    });

    importModalEl.querySelector('#paipaigou-imp-paste-btn').addEventListener('click', () => {
        const ta = importModalEl.querySelector('#paipaigou-imp-textarea');
        const txt = (ta?.value || '').trim();
        if (!txt) return;
        const fname = currentImportMode === 'template' ? '粘贴模板.html' : 'backup.json';
        closeImp();
        if (iframeEl?.contentWindow) {
            iframeEl.contentWindow.postMessage({
                type: 'PAIPAIGOU_DO_IMPORT',
                mode: currentImportMode,
                items: [{ name: fname, text: txt }]
            }, window.location.origin);
        }
    });

    return importModalEl;
}

function openImportModal(mode) {
    ensureImportModal();
    applyHostTheme(importModalEl);
    currentImportMode = mode === 'template' ? 'template' : 'backup';
    const titleEl = importModalEl.querySelector('#paipaigou-imp-title');
    const subEl = importModalEl.querySelector('#paipaigou-pick-sub');
    const fileInput = importModalEl.querySelector('#paipaigou-top-file-input');
    if (currentImportMode === 'template') {
        if (titleEl) titleEl.textContent = '导入自定义模板';
        if (subEl) subEl.textContent = '支持多选 .html / .txt / .json 模板文件';
        if (fileInput) fileInput.multiple = true;
    } else {
        if (titleEl) titleEl.textContent = '导入全站备份';
        if (subEl) subEl.textContent = '请选择排排狗导出的 .json 备份文件';
        if (fileInput) fileInput.multiple = false;
    }
    importModalEl.classList.remove('paipaigou-hidden');
}

let modalEl = null;
let iframeEl = null;
let iframeLoaded = false;
let floatBarEl = null;
let imgModalEl = null;
let pendingSelection = { text: '', authorName: '' };
let collectedSegments = [];
let lastExportImage = { dataUrl: '', fileName: '' };

function ensureModal() {
    if (modalEl) return modalEl;

    modalEl = document.createElement('div');
    modalEl.id = 'paipaigou-st-modal';
    modalEl.className = /Android/i.test(navigator.userAgent) ? 'paipaigou-hidden paipaigou-android' : 'paipaigou-hidden';
    modalEl.innerHTML = `
        <div id="paipaigou-st-dialog">
            <iframe id="paipaigou-st-iframe" allow="clipboard-read; clipboard-write"></iframe>
        </div>
    `;

    document.body.appendChild(modalEl);
    iframeEl = modalEl.querySelector('#paipaigou-st-iframe');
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

    if (iframeLoaded && iframeEl && iframeEl.contentWindow) {
        iframeEl.contentWindow.postMessage(
            { type: 'PAIPAIGOU_APPLY_TEMPLATE', ...payload },
            window.location.origin
        );
    }
}

function openModal(payload = null) {
    ensureModal();
    if (payload) {
        sendPayloadToApp(payload);
    }
    if (!iframeEl.getAttribute('src')) {
        iframeLoaded = false;
        iframeEl.src = APP_URL;
    }
    modalEl.classList.remove('paipaigou-hidden');
}

function closeModal() {
    if (modalEl) modalEl.classList.add('paipaigou-hidden');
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

    document.body.appendChild(imgModalEl);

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

    imgModalEl.querySelector('#paipaigou-img-close').addEventListener('click', () => {
        imgModalEl.classList.add('paipaigou-hidden');
    });
    imgModalEl.addEventListener('click', (e) => {
        if (e.target === imgModalEl) imgModalEl.classList.add('paipaigou-hidden');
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
    imgModalEl.classList.remove('paipaigou-hidden');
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
        <div class="paipaigou-float-head">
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

    document.body.appendChild(floatBarEl);

    floatBarEl.querySelector('#paipaigou-float-close').addEventListener('click', hideFloatBar);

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

function showFloatBar(text, authorName = '') {
    if (!text || !text.trim()) return;
    pendingSelection = { text: text.trim(), authorName };
    ensureFloatBar();
    updateFloatBarUI();
    applyHostTheme(floatBarEl);
    floatBarEl.classList.remove('paipaigou-hidden');
}

function hideFloatBar() {
    if (floatBarEl) floatBarEl.classList.add('paipaigou-hidden');
}

function getMessageAuthorFromNode(node) {
    if (!node) return '';
    const el = node.nodeType === 1 ? node : node.parentElement;
    const mesEl = el?.closest?.('.mes');
    if (!mesEl) return '';
    const mesId = Number(mesEl.getAttribute('mesid'));
    const context = SillyTavern.getContext();
    return context?.chat?.[mesId]?.name || '';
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
    const chatEl = document.getElementById('chat');
    if (!chatEl || chatEl.dataset.paipaiBound) return;
    chatEl.dataset.paipaiBound = '1';

    let selTimer = null;
    const checkSelection = () => {
        clearTimeout(selTimer);
        selTimer = setTimeout(() => {
            const sel = window.getSelection();
            if (!sel || sel.isCollapsed) return;
            const text = sel.toString().trim();
            if (!text) return;
            const anchorEl = sel.anchorNode?.nodeType === 1 ? sel.anchorNode : sel.anchorNode?.parentElement;
            if (!anchorEl?.closest?.('#chat .mes_text')) return;
            showFloatBar(text, getMessageAuthorFromNode(anchorEl));
        }, 120);
    };

    document.addEventListener('selectionchange', () => {
        const sel = window.getSelection();
        if (!sel || sel.isCollapsed || !sel.toString().trim()) return;
        checkSelection();
    });
    chatEl.addEventListener('mouseup', checkSelection);
    chatEl.addEventListener('touchend', checkSelection);

    const triggerParagraph = (targetEl) => {
        const mesTextEl = targetEl.closest('.mes_text');
        if (!mesTextEl) return;
        const blockEl = targetEl.closest('.mes_text p, .mes_text li, .mes_text blockquote');
        const text = (blockEl ? blockEl.innerText : mesTextEl.innerText || '').trim();
        if (!text) return;
        try { window.getSelection()?.removeAllRanges(); } catch (e) {}
        showFloatBar(text, getMessageAuthorFromNode(targetEl));
    };

    const isBarOpen = () => !!(floatBarEl && !floatBarEl.classList.contains('paipaigou-hidden'));

    chatEl.addEventListener('dblclick', (e) => {
        if (!e.target.closest('.mes_text')) return;
        if (getTriggerMode() === 'double_tap' || isBarOpen()) {
            triggerParagraph(e.target);
        }
    });

    let tapCount = 0;
    let lastTap = 0;
    let lastTarget = null;
    chatEl.addEventListener('touchend', (e) => {
        if (!e.target.closest('.mes_text')) return;
        const sel = window.getSelection();
        if (sel && !sel.isCollapsed && sel.toString().trim()) return;

        const mode = getTriggerMode();
        const now = Date.now();
        if (lastTarget === e.target && now - lastTap < 380 && now - lastTap > 0) {
            tapCount++;
        } else {
            tapCount = 1;
        }
        lastTap = now;
        lastTarget = e.target;

        if (mode === 'triple_tap' && !isBarOpen()) {
            if (tapCount >= 3) {
                e.preventDefault();
                triggerParagraph(e.target);
                tapCount = 0;
                lastTap = 0;
                lastTarget = null;
            }
        } else if ((mode === 'double_tap' || isBarOpen()) && tapCount >= 2) {
            e.preventDefault();
            triggerParagraph(e.target);
            tapCount = 0;
            lastTap = 0;
            lastTarget = null;
        }
    });

    let lpTimer = null;
    let lpMoved = false;
    chatEl.addEventListener('touchstart', (e) => {
        if (getTriggerMode() !== 'long_press') return;
        if (e.touches.length !== 1 || !e.target.closest('.mes_text')) return;
        lpMoved = false;
        const target = e.target;
        clearTimeout(lpTimer);
        lpTimer = setTimeout(() => {
            if (lpMoved) return;
            const sel = window.getSelection();
            if (sel && !sel.isCollapsed && sel.toString().trim()) return;
            triggerParagraph(target);
        }, 500);
    }, { passive: true });
    chatEl.addEventListener('touchmove', () => {
        lpMoved = true;
        clearTimeout(lpTimer);
    }, { passive: true });
    chatEl.addEventListener('touchend', () => clearTimeout(lpTimer), { passive: true });
    chatEl.addEventListener('touchcancel', () => clearTimeout(lpTimer), { passive: true });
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
    const context = SillyTavern.getContext();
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
    const container = document.getElementById('extensions_settings2');
    if (!container) return;

    const wrapper = document.createElement('div');
    wrapper.id = 'paipaigou-st-settings';
    wrapper.className = 'inline-drawer';
    wrapper.innerHTML = `
        <div class="inline-drawer-toggle inline-drawer-header">
            <b>排排狗</b>
            <div class="inline-drawer-icon fa-solid fa-circle-chevron-down down"></div>
        </div>
        <div class="inline-drawer-content">
            <div style="display: flex; flex-direction: column; gap: 10px; padding: 10px 12px;">
                <button type="button" id="paipaigou-open-btn" class="menu_button">打开排排狗工作台</button>
                <div style="display: flex; align-items: center; justify-content: space-between; gap: 10px;">
                    <label for="paipaigou-trigger-mode" style="font-size: 13px; white-space: nowrap; flex-shrink: 0;">快捷召唤</label>
                    <select id="paipaigou-trigger-mode" class="text_pole" style="flex: 1; min-width: 0; margin: 0;">
                        <option value="double_tap">双击段落</option>
                        <option value="triple_tap">三击段落</option>
                        <option value="long_press">长按整段</option>
                        <option value="selection_only">仅划选文字</option>
                    </select>
                </div>
                <div style="display: flex; gap: 8px; align-items: center;">
                    <button type="button" id="paipaigou-check-update-btn" class="menu_button" style="flex:1;">检查更新</button>
                    <button type="button" id="paipaigou-do-update-btn" class="menu_button" style="flex:1; display:none;">立即更新</button>
                </div>
                <div id="paipaigou-update-status" style="font-size: 11px; opacity: 0.75;">当前版本 v${APP_VERSION}</div>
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
        modeSel.addEventListener('change', () => setTriggerMode(modeSel.value));
    }
    wrapper.querySelector('#paipaigou-open-btn').addEventListener('click', () => openModal());
    checkBtn.addEventListener('click', () => checkExtensionUpdate(statusEl, updateNowBtn, checkBtn));
    updateNowBtn.addEventListener('click', () => performExtensionUpdate(statusEl));
}

function mountExtensionsMenuButton() {
    const menu = document.getElementById('extensionsMenu');
    if (!menu || document.getElementById('paipaigou-wand-btn')) return;

    const item = document.createElement('div');
    item.id = 'paipaigou-wand-btn';
    item.className = 'list-group-item flex-container flexGap5 interactable';
    item.tabIndex = 0;
    item.innerHTML = `
        <div class="fa-solid fa-paw extensionsMenuExtensionButton"></div>
        <span>排排狗</span>
    `;
    item.addEventListener('click', () => {
        const sel = window.getSelection();
        const text = sel ? sel.toString().trim() : '';
        if (text) {
            const anchorEl = sel.anchorNode?.nodeType === 1 ? sel.anchorNode : sel.anchorNode?.parentElement;
            showFloatBar(text, getMessageAuthorFromNode(anchorEl));
        } else {
            openModal();
        }
    });
    menu.appendChild(item);
}

function registerSlashCommand() {
    const context = SillyTavern.getContext();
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
}

window.addEventListener('message', (event) => {
    if (event.origin !== window.location.origin) return;
    const d = event.data;
    if (!d) return;
    if (d.type === 'PAIPAIGOU_EXPORT_IMAGE' && d.dataUrl) {
        showImageSaveModal(d.dataUrl, d.fileName, d.ratio, d.format);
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
    } else if (d.type === 'PAIPAIGOU_OPEN_IMPORT_SHEET') {
        openImportModal(d.mode || 'backup');
    } else if (d.type === 'PAIPAIGOU_CLOSE_MODAL') {
        closeModal();
    } else if (d.type === 'PAIPAIGOU_RELOAD_APP') {
        if (iframeEl) {
            iframeLoaded = false;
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

jQuery(async () => {
    const context = SillyTavern.getContext();
    context.eventSource.on(context.event_types.APP_READY, () => {
        mountSettingsPanel();
        mountExtensionsMenuButton();
        registerSlashCommand();
        bindChatSelectionAndDoubleTap();
    });
});

window.addEventListener('pagehide', () => {
    try {
        const ctx = SillyTavern.getContext();
        if (typeof ctx?.saveSettingsDebounced === 'function') ctx.saveSettingsDebounced();
    } catch (e) {}
});
