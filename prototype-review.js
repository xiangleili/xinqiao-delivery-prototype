/**
 * Prototype Review Overlay (投屏原型评审标注工具)
 * 零依赖、Shadow DOM 样式隔离、支持 file:// 离线使用
 * 闭环流程：投屏点选标注 -> 导出独立HTML修改确认单 -> 客户确认 -> AI/研发修改 -> 投屏逐条验收
 *
 * 接入方式：在任意 HTML 原型的 </body> 前引入：
 *   <script src="./prototype-review.js"></script>
 * 修改本文件后，请在项目根目录执行 pnpm prototype-review:sync，给历史原型引用更新版本指纹，避免浏览器缓存旧脚本。
 * 评审清单默认保存在 localStorage，也可以在清单底部绑定独立 .review.json 文件自动保存。
 * 快捷键：
 *   Alt + A : 开启 / 关闭标注模式
 *   Alt + L : 展开 / 收起评审清单抽屉
 *   Esc     : 取消当前标注弹窗或退出标注模式
 */
(function () {
  'use strict';

  if (window.__PROTOTYPE_REVIEW_LOADED__) return;
  window.__PROTOTYPE_REVIEW_LOADED__ = true;

  const STATUS_LIST = [
    { key: 'pending', label: '待确认', color: '#206DF7', bg: '#EEF4FE', border: '#B9D1FC' },
    { key: 'confirmed', label: '已确认待改', color: '#D46B08', bg: '#FFF7E6', border: '#FFD591' },
    { key: 'fixed', label: '已修改待验收', color: '#722ED1', bg: '#F9F0FF', border: '#D3ADF7' },
    { key: 'accepted', label: '验收通过', color: '#389E0D', bg: '#F6FFED', border: '#B7EB8F' },
    { key: 'rework', label: '需返工', color: '#CF1322', bg: '#FFF1F0', border: '#FFA39E' }
  ];

  const CATEGORY_LIST = ['文案修改', '布局样式', '交互逻辑', '字段增减', '新增需求', '问题缺陷'];
  const PRIORITY_LIST = ['高', '中', '低'];

  const STATUS_MAP = Object.fromEntries(STATUS_LIST.map(s => [s.key, s]));

  // 生成按原型文件隔离的存储 Key
  const pageKey = (function () {
    const raw = (location.pathname || document.title || 'default').replace(/[^a-zA-Z0-9\u4e00-\u9fa5_-]/g, '_');
    return 'proto_review_v1_' + raw.slice(-80);
  })();
  const reviewFileDbName = 'prototype_review_file_handles_v1';
  const reviewFileDbStore = 'handles';
  let reviewFileHandle = null;
  let externalSaveChain = Promise.resolve();
  let externalSaveWarned = false;

  function getTodayStr() {
    const d = new Date();
    const pad = n => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  }

  function getNowStr() {
    const d = new Date();
    const pad = n => String(d.getMonth() + 1).padStart(2, '0');
    const p = n => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${pad(d)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
  }

  function defaultData() {
    return {
      meta: {
        projectName: document.title || 'HTML原型评审',
        fileName: decodeURIComponent((location.pathname || '').split('/').pop() || 'prototype.html'),
        round: '第 1 轮评审',
        reviewDate: getTodayStr(),
        reviewer: '客户方',
        owner: ''
      },
      nextSeq: 1,
      items: []
    };
  }

  function getCurrentAuthor() {
    const fromMeta = (data && data.meta && data.meta.reviewer || '').trim();
    if (fromMeta) return fromMeta;
    try {
      return (localStorage.getItem('proto_review_current_author') || '').trim() || '产品方';
    } catch (e) {
      return '产品方';
    }
  }

  function getAuthorBadgeStyle(author) {
    const name = String(author || '产品方');
    const palette = [
      { color: '#1D4ED8', bg: '#EFF6FF', border: '#BFDBFE' },
      { color: '#0F766E', bg: '#F0FDFA', border: '#99F6E4' },
      { color: '#B45309', bg: '#FFFBEB', border: '#FDE68A' },
      { color: '#6D28D9', bg: '#F5F3FF', border: '#DDD6FE' },
      { color: '#BE185D', bg: '#FDF2F8', border: '#FBCFE8' }
    ];
    let hash = 0;
    for (let i = 0; i < name.length; i++) hash = ((hash << 5) - hash) + name.charCodeAt(i);
    return palette[Math.abs(hash) % palette.length];
  }

  function mergeReviewItems(incomingItems, fallbackAuthor) {
    if (!Array.isArray(incomingItems) || !incomingItems.length) return { added: 0, updated: 0 };
    const byId = new Map(data.items.map(it => [it.id, it]));
    let added = 0;
    let updated = 0;
    const usedSeq = new Set(data.items.map(it => Number(it.seq) || 0));
    let maxSeq = Math.max(data.nextSeq - 1, ...Array.from(usedSeq), 0);

    incomingItems.forEach(raw => {
      if (!raw || !raw.id) return;
      const item = {
        ...raw,
        author: (raw.author || fallbackAuthor || '协作者').trim(),
        menuPath: Array.isArray(raw.menuPath) ? raw.menuPath.filter(Boolean).slice(0, 3) : []
      };
      const existing = byId.get(item.id);
      if (existing) {
        const incTime = String(item.updatedAt || item.createdAt || '');
        const extTime = String(existing.updatedAt || existing.createdAt || '');
        if (incTime > extTime) {
          Object.assign(existing, item, { seq: existing.seq });
          updated++;
        }
      } else {
        let seq = Number(item.seq) || 0;
        if (!seq || usedSeq.has(seq)) {
          maxSeq += 1;
          seq = maxSeq;
        }
        usedSeq.add(seq);
        if (seq > maxSeq) maxSeq = seq;
        item.seq = seq;
        data.items.push(item);
        byId.set(item.id, item);
        added++;
      }
    });
    data.nextSeq = Math.max(data.nextSeq, maxSeq + 1);
    return { added, updated };
  }

  function normalizeData(parsed) {
    if (!parsed || !Array.isArray(parsed.items)) return defaultData();
    const normalized = Object.assign(defaultData(), parsed);
    normalized.meta = Object.assign(defaultData().meta, parsed.meta || {});
    const defaultAuthor = (normalized.meta.reviewer || '').trim() || '产品方';
    normalized.items = parsed.items.map(item => ({
      ...item,
      author: (item.author || defaultAuthor).trim(),
      menuPath: Array.isArray(item.menuPath) ? item.menuPath.filter(Boolean).slice(0, 3) : []
    }));
    const lastSeq = normalized.items.reduce((m, it) => Math.max(m, Number(it.seq) || 0), 0);
    normalized.nextSeq = Math.max(lastSeq + 1, Number(parsed.nextSeq) || 1);
    return normalized;
  }

  function loadData() {
    try {
      const str = localStorage.getItem(pageKey);
      if (!str) return defaultData();
      return normalizeData(JSON.parse(str));
    } catch (e) {
      return defaultData();
    }
  }

  let data = loadData();
  let annotateMode = false;
  let drawerOpen = false;
  let showPins = true;
  let filterStatus = 'all';
  let filterCategory = 'all';
  let editingId = null;
  let hoveredEl = null;
  let activeDraft = null; // { targetEl, selector, moduleName, menuPath, snippet }

  function saveData() {
    try {
      localStorage.setItem(pageKey, JSON.stringify(data));
    } catch (e) {
      console.warn('[PrototypeReview] localStorage save failed:', e);
    }
    scheduleExternalSave();
  }

  function getSuggestedReviewFileName() {
    const fileName = decodeURIComponent((location.pathname || '').split('/').pop() || 'prototype.html');
    const baseName = fileName.replace(/\.[^.]*$/, '') || 'prototype';
    return `${baseName}.review.json`;
  }

  function supportsFilePersistence() {
    return typeof window.showOpenFilePicker === 'function' && typeof window.showSaveFilePicker === 'function';
  }

  function openReviewFileDatabase() {
    return new Promise((resolve, reject) => {
      if (!window.indexedDB) {
        resolve(null);
        return;
      }
      const request = indexedDB.open(reviewFileDbName, 1);
      request.onupgradeneeded = () => {
        if (!request.result.objectStoreNames.contains(reviewFileDbStore)) {
          request.result.createObjectStore(reviewFileDbStore);
        }
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
  }

  async function rememberReviewFileHandle(handle) {
    try {
      const db = await openReviewFileDatabase();
      if (!db) return;
      await new Promise((resolve, reject) => {
        const tx = db.transaction(reviewFileDbStore, 'readwrite');
        tx.objectStore(reviewFileDbStore).put(handle, pageKey);
        tx.oncomplete = resolve;
        tx.onerror = () => reject(tx.error);
      });
      db.close();
    } catch (error) {
      console.warn('[PrototypeReview] review file handle save failed:', error);
    }
  }

  async function restoreReviewFileHandle() {
    try {
      const db = await openReviewFileDatabase();
      if (!db) return null;
      const handle = await new Promise((resolve, reject) => {
        const tx = db.transaction(reviewFileDbStore, 'readonly');
        const request = tx.objectStore(reviewFileDbStore).get(pageKey);
        request.onsuccess = () => resolve(request.result || null);
        request.onerror = () => reject(request.error);
      });
      db.close();
      return handle;
    } catch (error) {
      console.warn('[PrototypeReview] review file handle restore failed:', error);
      return null;
    }
  }

  async function ensureReviewFilePermission(handle, mode = 'readwrite') {
    if (!handle) return false;
    const options = { mode };
    if (typeof handle.queryPermission === 'function' && await handle.queryPermission(options) === 'granted') {
      return true;
    }
    if (typeof handle.requestPermission === 'function') {
      return await handle.requestPermission(options) === 'granted';
    }
    return true;
  }

  async function readReviewFile(handle) {
    const file = await handle.getFile();
    return normalizeData(JSON.parse(await file.text()));
  }

  async function writeReviewFile(handle) {
    if (!handle || !(await ensureReviewFilePermission(handle))) return false;
    const writable = await handle.createWritable();
    await writable.write(JSON.stringify(data, null, 2));
    await writable.close();
    return true;
  }

  function scheduleExternalSave() {
    if (!reviewFileHandle) return;
    externalSaveChain = externalSaveChain
      .then(async () => {
        const saved = await writeReviewFile(reviewFileHandle);
        if (saved) externalSaveWarned = false;
      })
      .catch(error => {
        console.warn('[PrototypeReview] review file save failed:', error);
        if (!externalSaveWarned) {
          externalSaveWarned = true;
          showToast('独立存档保存失败，请检查文件权限');
        }
      });
  }

  function refreshAfterExternalLoad() {
    updateCountBadge();
    renderPins();
    if (drawerOpen) renderDrawer();
  }

  async function openReviewFile() {
    if (!supportsFilePersistence()) {
      showToast('当前浏览器不支持直接绑定文件，请使用导入存档');
      return;
    }
    try {
      const [handle] = await window.showOpenFilePicker({
        multiple: false,
        types: [{ description: '原型评审存档', accept: { 'application/json': ['.json'] } }]
      });
      if (!(await ensureReviewFilePermission(handle, 'readwrite'))) return;
      data = await readReviewFile(handle);
      reviewFileHandle = handle;
      await rememberReviewFileHandle(handle);
      localStorage.setItem(pageKey, JSON.stringify(data));
      refreshAfterExternalLoad();
      showToast(`已打开存档：${handle.name}`);
    } catch (error) {
      if (error && error.name !== 'AbortError') {
        console.warn('[PrototypeReview] review file open failed:', error);
        showToast('存档打开失败，请确认 JSON 文件格式正确');
      }
    }
  }

  async function bindReviewFile() {
    if (!supportsFilePersistence()) {
      showToast('当前浏览器不支持直接绑定文件，请使用导出存档');
      return;
    }
    try {
      const handle = await window.showSaveFilePicker({
        suggestedName: getSuggestedReviewFileName(),
        types: [{ description: '原型评审存档', accept: { 'application/json': ['.json'] } }]
      });
      reviewFileHandle = handle;
      await rememberReviewFileHandle(handle);
      await writeReviewFile(handle);
      showToast(`已绑定存档，后续修改会自动保存：${handle.name}`);
    } catch (error) {
      if (error && error.name !== 'AbortError') {
        console.warn('[PrototypeReview] review file bind failed:', error);
        showToast('存档绑定失败，请重试');
      }
    }
  }

  async function restoreBoundReviewFile() {
    try {
      if (!supportsFilePersistence()) return;
      const handle = await restoreReviewFileHandle();
      if (!handle || !(await ensureReviewFilePermission(handle, 'read'))) return;
      reviewFileHandle = handle;
      data = await readReviewFile(handle);
      localStorage.setItem(pageKey, JSON.stringify(data));
      refreshAfterExternalLoad();
    } catch (error) {
      console.warn('[PrototypeReview] bound review file read failed:', error);
    }
  }

  function escapeHtml(str) {
    return String(str == null ? '' : str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function getMenuLabel(el) {
    if (!el) return '';
    const labelEl = el.querySelector(
      ':scope > .menu-text, :scope > .menu-title, :scope > .el-sub-menu__title, :scope > [data-menu-label], .menu-dir > .menu-text'
    );
    const raw = labelEl ? labelEl.textContent : el.textContent;
    return String(raw || '').replace(/\s+/g, ' ').trim().slice(0, 36);
  }

  function addMenuLabel(path, label) {
    const value = String(label || '').replace(/\s+/g, ' ').trim();
    if (value && !path.includes(value)) path.push(value);
  }

  function collectMenuPath(node) {
    if (!node) return [];
    const path = [];
    let current = node;
    while (current && current !== document.body && current !== document.documentElement) {
      if (current.matches && current.matches('.menu-group, .el-sub-menu, [data-menu-level], [role="menuitem"]')) {
        const label = getMenuLabel(current);
        if (label) path.unshift(label);
      }
      current = current.parentElement;
    }
    const currentItem = node.closest && node.closest(
      '.menu-item, .sub-menu-item, .nav-item, .el-menu-item, .tags-view-item, .tag-item, .tab-item, .page-nav-item, .page-nav-tab, .el-tabs__item, [data-menu-item]'
    );
    if (currentItem) addMenuLabel(path, getMenuLabel(currentItem));
    return path.filter((label, index) => index === 0 || label !== path[index - 1]).slice(0, 3);
  }

  function collectBreadcrumbPath() {
    const breadcrumb = document.querySelector('.breadcrumb, [aria-label="breadcrumb"], .el-breadcrumb');
    if (!breadcrumb || !isElementVisible(breadcrumb)) return [];
    const nodes = breadcrumb.querySelectorAll('.breadcrumb-curr, .breadcrumb-item, .el-breadcrumb__item, span');
    const path = [];
    nodes.forEach(node => {
      const text = node.textContent.replace(/\s+/g, ' ').trim();
      if (text && text !== '/' && !path.includes(text)) path.push(text);
    });
    return path.slice(0, 3);
  }

  function detectMenuPath(el) {
    const jump = document.querySelector('#pageJumpGrid .pj-btn.active, .scheme-tab.active');
    if (jump) return [getMenuLabel(jump)];
    if (el?.closest('#page-create')) return [...collectMenuPath(document.querySelector('.menu-item.active')), '新增订单'];
    if (el?.closest('#page-workbench')) {
      const stage = el.closest('#wbTabs .el-tab')?.firstElementChild ||
        document.querySelector('#wbTabs:not(.hidden) .el-tab.active span, #wbSingleHead:not(.hidden) span');
      const path = collectMenuPath(document.querySelector('.menu-item.active'));
      if (stage) addMenuLabel(path, stage.textContent);
      return path.slice(0, 3);
    }
    const menuTarget = el && el.closest && el.closest(
      '.menu-item, .sub-menu-item, .nav-item, .el-menu-item, .el-sub-menu, .tags-view-item, .tag-item, .tab-item, .page-nav-item, .page-nav-tab, .el-tabs__item, [data-menu-item]'
    );
    const activeTarget = document.querySelector(
      '.menu-item.active, .sub-menu-item.active, .nav-item.active, .el-menu-item.is-active, .tags-view-item.active, .tag-item.active, .tab-item.active, [aria-current="page"]'
    );
    const activePath = collectMenuPath(activeTarget);
    const clickedPath = collectMenuPath(menuTarget);
    const isNestedTab = menuTarget && menuTarget.matches && menuTarget.matches(
      '.tab-item, .page-nav-item, .page-nav-tab, .el-tabs__item'
    );
    const menuPath = isNestedTab
      ? activePath.concat(clickedPath.filter(label => !activePath.includes(label)))
      : clickedPath.length ? clickedPath : activePath;
    if (menuPath.length) return menuPath.slice(0, 3);
    return collectBreadcrumbPath();
  }

  // 自动识别当前所处的一级、二级、三级菜单，并补充弹窗名称
  function detectModuleInfo(el) {
    const menuPath = detectMenuPath(el);
    const parts = menuPath.slice();
    const modal = el && el.closest && el.closest('.modal, .dialog, .el-dialog, .drawer, .el-drawer, [role="dialog"]');
    if (modal) {
      const titleEl = modal.querySelector('.modal-title, .dialog-title, .drawer-title, .el-dialog__title, .el-drawer__title, h2, h3');
      if (titleEl && titleEl.textContent.trim()) {
        parts.push('弹窗：' + titleEl.textContent.trim().slice(0, 24));
      }
    }
    return {
      menuPath,
      moduleName: parts.length ? parts.join(' / ') : (document.title || '主页面')
    };
  }

  // 为 DOM 生成尽量稳定的 CSS 选择器
  function buildSelector(el) {
    if (!el || el === document.body || el === document.documentElement) return 'body';
    if (el.id && !/^\d/.test(el.id)) {
      return '#' + CSS.escape(el.id);
    }
    const path = [];
    let cur = el;
    let depth = 0;
    while (cur && cur.nodeType === 1 && cur !== document.body && depth < 6) {
      let part = cur.tagName.toLowerCase();
      if (cur.id && !/^\d/.test(cur.id)) {
        path.unshift('#' + CSS.escape(cur.id));
        break;
      }
      const cls = Array.from(cur.classList || [])
        .filter(c => c && !/^(active|open|show|hover|focus|selected|is-)/.test(c))
        .slice(0, 2);
      if (cls.length) {
        part += '.' + cls.map(c => CSS.escape(c)).join('.');
      }
      const parent = cur.parentElement;
      if (parent) {
        const siblings = Array.from(parent.children).filter(ch => ch.tagName === cur.tagName);
        if (siblings.length > 1) {
          const idx = siblings.indexOf(cur) + 1;
          part += `:nth-of-type(${idx})`;
        }
      }
      path.unshift(part);
      cur = parent;
      depth++;
    }
    return path.join(' > ');
  }

  function extractSnippet(el) {
    if (!el) return '';
    if (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA') {
      return (el.placeholder || el.value || el.name || el.tagName).toString().trim().slice(0, 60);
    }
    const txt = (el.innerText || el.textContent || '').replace(/\s+/g, ' ').trim();
    if (txt) return txt.slice(0, 60);
    const label = el.getAttribute('aria-label') || el.getAttribute('title') || el.tagName.toLowerCase();
    return label.slice(0, 60);
  }

  function isElementVisible(el) {
    if (!el || !el.isConnected) return false;
    const style = window.getComputedStyle(el);
    if (style.display === 'none' || style.visibility === 'hidden' || parseFloat(style.opacity) === 0) {
      return false;
    }
    const rect = el.getBoundingClientRect();
    return rect.width > 0 && rect.height > 0;
  }

  const navigation = window.prototypeReviewNavigation;

  function routeFor(item) {
    return item.route || navigation?.legacy(item) || {};
  }

  function matchesRoute(route, current) {
    if (route.page && !route.timeline && current.timeline) return false;
    return Object.entries(route).every(([key, value]) => value == null || current[key] === value);
  }

  function resolveTargetElement(item, current = navigation?.capture()) {
    if (current && !matchesRoute(routeFor(item), current)) return null;
    try {
      const el = navigation?.resolve?.(item) || (item.selector && document.querySelector(item.selector));
      if (item.rowId && el?.closest('tr[data-item-id]')?.dataset.itemId !== item.rowId) return null;
      if (el?.matches('th') && item.snippet && extractSnippet(el) !== item.snippet) return null;
      return el;
    } catch (e) {
      return null;
    }
  }

  // ================= 创建 Shadow DOM 宿主 =================
  const host = document.createElement('div');
  host.id = 'prototype-review-host';
  host.style.cssText = 'position:fixed;inset:0;pointer-events:none;z-index:2147483640;';
  document.body.appendChild(host);

  const shadow = host.attachShadow({ mode: 'open' });

  const styleEl = document.createElement('style');
  styleEl.textContent = `
    :host {
      all: initial;
      font-family: -apple-system, BlinkMacSystemFont, "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", sans-serif;
      font-size: 13px;
      color: #1D2129;
      box-sizing: border-box;
    }
    *, *::before, *::after { box-sizing: border-box; }

    /* 高亮框 */
    .pr-hover-box {
      position: fixed;
      pointer-events: none;
      border: 2px solid #206DF7;
      background: rgba(32, 109, 247, 0.10);
      border-radius: 4px;
      display: none;
      z-index: 10;
      transition: all 0.05s ease-out;
    }
    .pr-hover-tag {
      position: absolute;
      left: 0;
      top: -24px;
      background: #206DF7;
      color: #fff;
      font-size: 11px;
      line-height: 18px;
      padding: 2px 7px;
      border-radius: 3px;
      white-space: nowrap;
      max-width: 280px;
      overflow: hidden;
      text-overflow: ellipsis;
      box-shadow: 0 2px 6px rgba(0,0,0,0.18);
    }

    /* 定位闪烁框 */
    .pr-pulse-box {
      position: fixed;
      pointer-events: none;
      border: 2px solid #F5222D;
      background: rgba(245, 34, 45, 0.12);
      border-radius: 4px;
      z-index: 15;
      animation: prPulse 0.7s ease-in-out 4;
    }
    .pr-pulse-box::before {
      content: attr(data-label);
      position: absolute;
      bottom: 100%;
      left: -2px;
      font: 600 12px/22px system-ui;
      background: #D92332;
      color: white;
      padding: 0 7px;
      white-space: nowrap;
      border-radius: 4px 4px 0 0;
    }
    .pr-pulse-box.below::before { bottom: auto; top: 100%; }
    @media (prefers-reduced-motion: reduce) { .pr-pulse-box { animation: none; } }
    @keyframes prPulse {
      0%, 100% { transform: scale(1); opacity: 1; }
      50% { transform: scale(1.03); opacity: 0.45; }
    }

    /* 页面上的锚点徽章 */
    .pr-pins-layer {
      position: fixed;
      inset: 0;
      pointer-events: none;
      z-index: 20;
    }
    .pr-pin {
      position: fixed;
      pointer-events: auto;
      width: 24px;
      height: 24px;
      border-radius: 50%;
      color: #fff;
      font-size: 11px;
      font-weight: 700;
      display: flex;
      align-items: center;
      justify-content: center;
      cursor: pointer;
      border: 2px solid #fff;
      box-shadow: 0 2px 8px rgba(0,0,0,0.28);
      transform: translate(-50%, -50%);
      transition: transform 0.15s ease;
      user-select: none;
    }
    .pr-pin:hover {
      transform: translate(-50%, -50%) scale(1.18);
      z-index: 30;
    }
    .pr-pin-tip {
      position: absolute;
      left: 28px;
      top: 50%;
      transform: translateY(-50%);
      background: #1D2129;
      color: #fff;
      font-size: 12px;
      font-weight: 400;
      padding: 6px 10px;
      border-radius: 6px;
      white-space: nowrap;
      max-width: 260px;
      overflow: hidden;
      text-overflow: ellipsis;
      pointer-events: none;
      opacity: 0;
      transition: opacity 0.15s;
      box-shadow: 0 4px 12px rgba(0,0,0,0.22);
    }
    .pr-pin:hover .pr-pin-tip { opacity: 1; }

    /* 顶部标注模式横幅 */
    .pr-banner {
      position: fixed;
      top: 12px;
      left: 50%;
      transform: translateX(-50%);
      background: #1D2129;
      color: #fff;
      padding: 7px 14px;
      border-radius: 999px;
      display: none;
      align-items: center;
      gap: 10px;
      font-size: 12px;
      pointer-events: auto;
      z-index: 60;
      box-shadow: 0 6px 20px rgba(0,0,0,0.25);
    }
    .pr-banner.show { display: flex; }
    .pr-banner-dot {
      width: 8px;
      height: 8px;
      border-radius: 50%;
      background: #52C41A;
      box-shadow: 0 0 0 3px rgba(82, 196, 26, 0.25);
    }
    .pr-banner-btn {
      background: rgba(255,255,255,0.16);
      color: #fff;
      border: none;
      border-radius: 4px;
      padding: 3px 9px;
      font-size: 12px;
      cursor: pointer;
    }
    .pr-banner-btn:hover { background: rgba(255,255,255,0.28); }

    /* 右下角悬浮控制胶囊 */
    .pr-fab {
      position: fixed;
      right: 20px;
      bottom: 20px;
      display: flex;
      align-items: center;
      gap: 6px;
      background: rgba(29, 33, 41, 0.90);
      backdrop-filter: blur(8px);
      color: #fff;
      padding: 6px 10px;
      border-radius: 999px;
      pointer-events: auto;
      z-index: 70;
      box-shadow: 0 6px 20px rgba(0, 0, 0, 0.22);
      user-select: none;
    }
    .pr-fab-drag {
      cursor: grab;
      color: rgba(255,255,255,0.5);
      padding: 0 4px;
      font-size: 12px;
      letter-spacing: -1px;
    }
    .pr-fab-btn {
      border: none;
      background: transparent;
      color: #E5E6EB;
      font-size: 12px;
      padding: 5px 10px;
      border-radius: 999px;
      cursor: pointer;
      display: inline-flex;
      align-items: center;
      gap: 5px;
      transition: background 0.15s, color 0.15s;
      white-space: nowrap;
    }
    .pr-fab-btn:hover { background: rgba(255,255,255,0.14); color: #fff; }
    .pr-fab-btn.active { background: #206DF7; color: #fff; font-weight: 600; }
    .pr-fab-badge {
      background: #F5222D;
      color: #fff;
      font-size: 11px;
      min-width: 18px;
      height: 18px;
      line-height: 18px;
      text-align: center;
      border-radius: 999px;
      padding: 0 5px;
      font-weight: 600;
    }
    .pr-fab-sep {
      width: 1px;
      height: 14px;
      background: rgba(255,255,255,0.2);
    }

    /* 标注弹窗 */
    .pr-popover {
      position: fixed;
      width: 340px;
      background: #fff;
      border-radius: 8px;
      border: 1px solid #E5E6EB;
      box-shadow: 0 12px 32px rgba(0, 0, 0, 0.22);
      pointer-events: auto;
      z-index: 80;
      display: none;
      overflow: hidden;
    }
    .pr-popover.show { display: block; }
    .pr-pop-head {
      padding: 10px 14px;
      background: #F7F8FA;
      border-bottom: 1px solid #E5E6EB;
      display: flex;
      align-items: center;
      justify-content: space-between;
      font-weight: 600;
      font-size: 13px;
    }
    .pr-pop-close {
      border: none;
      background: transparent;
      cursor: pointer;
      font-size: 16px;
      color: #86909C;
      line-height: 1;
      padding: 2px 4px;
    }
    .pr-pop-close:hover { color: #1D2129; }
    .pr-pop-body {
      padding: 12px 14px;
      display: flex;
      flex-direction: column;
      gap: 10px;
    }
    .pr-field label {
      display: block;
      font-size: 11px;
      color: #4E5969;
      margin-bottom: 4px;
      font-weight: 500;
    }
    .pr-input, .pr-select, .pr-textarea {
      width: 100%;
      border: 1px solid #DCDFE6;
      border-radius: 5px;
      padding: 6px 9px;
      font-size: 12px;
      font-family: inherit;
      color: #1D2129;
      background: #fff;
      outline: none;
    }
    .pr-input:focus, .pr-select:focus, .pr-textarea:focus {
      border-color: #206DF7;
      box-shadow: 0 0 0 2px rgba(32,109,247,0.12);
    }
    .pr-textarea {
      min-height: 76px;
      resize: vertical;
      line-height: 1.5;
    }
    .pr-row-2 {
      display: grid;
      grid-template-columns: 1fr 1fr;
      gap: 8px;
    }
    .pr-snippet {
      font-size: 11px;
      color: #86909C;
      background: #F7F8FA;
      border: 1px dashed #DCDFE6;
      padding: 5px 8px;
      border-radius: 4px;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }
    .pr-menu-path {
      display: flex;
      flex-wrap: wrap;
      gap: 5px;
      padding: 6px 8px;
      background: #F7F8FA;
      border: 1px solid #E5E6EB;
      border-radius: 5px;
      color: #4E5969;
      font-size: 11px;
      line-height: 1.5;
    }
    .pr-menu-path:empty { display: none; }
    .pr-menu-path-item { white-space: nowrap; }
    .pr-menu-path-item + .pr-menu-path-item::before {
      content: '/';
      color: #C9CDD4;
      margin-right: 5px;
    }
    .pr-pop-foot {
      padding: 10px 14px;
      border-top: 1px solid #E5E6EB;
      display: flex;
      justify-content: space-between;
      align-items: center;
      background: #FAFAFA;
    }
    .pr-hint { font-size: 11px; color: #86909C; }
    .pr-btn {
      border: 1px solid #DCDFE6;
      background: #fff;
      color: #1D2129;
      border-radius: 5px;
      padding: 5px 11px;
      font-size: 12px;
      cursor: pointer;
      font-family: inherit;
      transition: all 0.15s;
    }
    .pr-btn:hover { border-color: #206DF7; color: #206DF7; }
    .pr-btn-primary {
      background: #206DF7;
      border-color: #206DF7;
      color: #fff;
    }
    .pr-btn-primary:hover { background: #1A5AD0; border-color: #1A5AD0; color: #fff; }
    .pr-btn-danger { color: #CF1322; border-color: #FFA39E; }
    .pr-btn-danger:hover { background: #FFF1F0; border-color: #CF1322; color: #CF1322; }
    .pr-btn-sm { padding: 3px 8px; font-size: 11px; }

    /* 右侧评审抽屉 */
    .pr-drawer {
      position: fixed;
      top: 0;
      right: 0;
      width: 420px;
      max-width: 92vw;
      height: 100vh;
      background: #fff;
      border-left: 1px solid #E5E6EB;
      box-shadow: -8px 0 28px rgba(0,0,0,0.16);
      pointer-events: auto;
      z-index: 75;
      display: flex;
      flex-direction: column;
      transform: translateX(100%);
      transition: transform 0.22s ease;
    }
    .pr-drawer.open { transform: translateX(0); }
    .pr-drawer-head {
      padding: 14px 16px;
      border-bottom: 1px solid #E5E6EB;
      display: flex;
      align-items: center;
      justify-content: space-between;
      background: #F7F8FA;
    }
    .pr-drawer-title { font-size: 14px; font-weight: 600; color: #1D2129; }
    .pr-drawer-sub { font-size: 11px; color: #86909C; margin-top: 2px; }

    .pr-meta-box {
      padding: 10px 16px;
      background: #FAFAFC;
      border-bottom: 1px solid #E5E6EB;
      display: none;
      flex-direction: column;
      gap: 8px;
    }
    .pr-meta-box.show { display: flex; }

    .pr-stats {
      display: grid;
      grid-template-columns: repeat(5, 1fr);
      gap: 6px;
      padding: 10px 16px;
      border-bottom: 1px solid #E5E6EB;
      background: #fff;
    }
    .pr-stat-item {
      text-align: center;
      padding: 6px 2px;
      border-radius: 6px;
      background: #F7F8FA;
      cursor: pointer;
      border: 1px solid transparent;
    }
    .pr-stat-item.active { border-color: #206DF7; background: #EEF4FE; }
    .pr-stat-num { font-size: 15px; font-weight: 700; line-height: 1.2; }
    .pr-stat-lbl { font-size: 10px; color: #4E5969; margin-top: 2px; }

    .pr-toolbar {
      padding: 8px 16px;
      border-bottom: 1px solid #E5E6EB;
      display: flex;
      gap: 6px;
      flex-wrap: wrap;
      align-items: center;
      justify-content: space-between;
    }
    .pr-list {
      flex: 1;
      overflow-y: auto;
      padding: 12px 16px;
      display: flex;
      flex-direction: column;
      gap: 10px;
      background: #F5F7FA;
    }
    .pr-empty {
      text-align: center;
      color: #86909C;
      padding: 40px 16px;
      line-height: 1.8;
    }
    .pr-card {
      background: #fff;
      border: 1px solid #E5E6EB;
      border-radius: 7px;
      padding: 10px 12px;
      cursor: pointer;
      transition: border-color 0.15s, box-shadow 0.15s;
    }
    .pr-card:hover {
      border-color: #B9D1FC;
      box-shadow: 0 3px 10px rgba(32,109,247,0.08);
    }
    .pr-card.located { border-color: #206DF7; background: #F4F8FF; }
    .pr-card-top {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 6px;
      margin-bottom: 6px;
    }
    .pr-card-left {
      display: flex;
      align-items: center;
      gap: 6px;
      flex-wrap: wrap;
    }
    .pr-seq {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      min-width: 22px;
      height: 20px;
      padding: 0 5px;
      border-radius: 4px;
      color: #fff;
      font-size: 11px;
      font-weight: 700;
    }
    .pr-tag {
      font-size: 11px;
      padding: 1px 6px;
      border-radius: 4px;
      background: #F2F3F5;
      color: #4E5969;
    }
    .pr-tag-high { background: #FFF1F0; color: #CF1322; }
    .pr-status-select {
      font-size: 11px;
      padding: 2px 6px;
      border-radius: 4px;
      border: 1px solid;
      cursor: pointer;
      font-weight: 500;
      outline: none;
    }
    .pr-card-mod {
      font-size: 11px;
      color: #86909C;
      margin-bottom: 4px;
    }
    .pr-card-comment {
      font-size: 13px;
      color: #1D2129;
      line-height: 1.5;
      white-space: pre-wrap;
      word-break: break-word;
    }
    .pr-card-note {
      margin-top: 6px;
      padding: 5px 8px;
      background: #F6FFED;
      border: 1px solid #B7EB8F;
      border-radius: 4px;
      font-size: 11px;
      color: #389E0D;
    }
    .pr-card-foot {
      margin-top: 8px;
      padding-top: 6px;
      border-top: 1px dashed #E5E6EB;
      display: flex;
      align-items: center;
      justify-content: space-between;
      font-size: 11px;
      color: #86909C;
    }
    .pr-card-acts { display: flex; gap: 6px; }
    .pr-link-btn {
      border: none;
      background: transparent;
      color: #206DF7;
      cursor: pointer;
      font-size: 11px;
      padding: 0 2px;
    }
    .pr-link-btn:hover { text-decoration: underline; }
    .pr-link-btn.danger { color: #CF1322; }

    .pr-drawer-foot {
      padding: 12px 16px;
      border-top: 1px solid #E5E6EB;
      background: #fff;
      display: flex;
      flex-direction: column;
      gap: 8px;
    }
    .pr-foot-row {
      display: flex;
      gap: 6px;
      flex-wrap: wrap;
    }
    .pr-foot-row .pr-btn { flex: 1; text-align: center; }

    /* Toast */
    .pr-toast {
      position: fixed;
      top: 58px;
      left: 50%;
      transform: translateX(-50%);
      background: rgba(29, 33, 41, 0.92);
      color: #fff;
      padding: 8px 16px;
      border-radius: 6px;
      font-size: 12px;
      z-index: 95;
      pointer-events: none;
      opacity: 0;
      transition: opacity 0.2s;
      box-shadow: 0 4px 16px rgba(0,0,0,0.2);
    }
    .pr-toast.show { opacity: 1; }
  `;
  shadow.appendChild(styleEl);

  // ================= 构建 UI DOM =================
  const root = document.createElement('div');
  root.innerHTML = `
    <div class="pr-hover-box" id="hoverBox">
      <div class="pr-hover-tag" id="hoverTag"></div>
    </div>
    <div class="pr-pins-layer" id="pinsLayer"></div>

    <div class="pr-banner" id="modeBanner">
      <span class="pr-banner-dot"></span>
      <span>评审标注模式已开启：点击页面任意元素添加修改意见（Esc 退出）</span>
      <button class="pr-banner-btn" id="bannerExitBtn">退出标注</button>
    </div>

    <div class="pr-fab" id="fab">
      <span class="pr-fab-drag" id="fabDrag" title="拖动位置">:::</span>
      <button class="pr-fab-btn" id="toggleAnnotateBtn" title="快捷键 Alt+A">标注</button>
      <div class="pr-fab-sep"></div>
      <button class="pr-fab-btn" id="toggleDrawerBtn" title="快捷键 Alt+L">
        <span>清单</span>
        <span class="pr-fab-badge" id="countBadge">0</span>
      </button>
      <button class="pr-fab-btn" id="togglePinsBtn" title="显示/隐藏页面标号">显标</button>
    </div>

    <div class="pr-popover" id="popover">
      <div class="pr-pop-head">
        <span id="popTitle">新增修改标注</span>
        <button class="pr-pop-close" id="popCloseBtn">&times;</button>
      </div>
      <div class="pr-pop-body">
        <div class="pr-snippet" id="popSnippet"></div>
        <div class="pr-menu-path" id="popMenuPath"></div>
        <div class="pr-field">
          <label>所属页面 / 模块（可编辑）</label>
          <input class="pr-input" id="popModule" placeholder="自动识别当前模块" />
        </div>
        <div class="pr-row-2">
          <div class="pr-field">
            <label>修改分类</label>
            <select class="pr-select" id="popCategory">
              ${CATEGORY_LIST.map(c => `<option value="${c}">${c}</option>`).join('')}
            </select>
          </div>
          <div class="pr-field">
            <label>优先级</label>
            <select class="pr-select" id="popPriority">
              ${PRIORITY_LIST.map(p => `<option value="${p}" ${p === '中' ? 'selected' : ''}>${p}</option>`).join('')}
            </select>
          </div>
        </div>
        <div class="pr-field">
          <label>修改意见（必填）</label>
          <textarea class="pr-textarea" id="popComment" placeholder="请描述客户提出的修改要求..."></textarea>
        </div>
        <div class="pr-field" id="popNoteField" style="display:none;">
          <label>修改说明 / 验收备注</label>
          <input class="pr-input" id="popNote" placeholder="可记录修改结果或客户验收意见" />
        </div>
      </div>
      <div class="pr-pop-foot">
        <span class="pr-hint">Ctrl/Cmd + Enter 保存</span>
        <div style="display:flex;gap:6px;">
          <button class="pr-btn" id="popCancelBtn">取消</button>
          <button class="pr-btn pr-btn-primary" id="popSaveBtn">保存标注</button>
        </div>
      </div>
    </div>

    <div class="pr-drawer" id="drawer">
      <div class="pr-drawer-head">
        <div>
          <div class="pr-drawer-title">原型评审与验收清单</div>
          <div class="pr-drawer-sub" id="drawerSub"></div>
        </div>
        <div style="display:flex;gap:6px;align-items:center;">
          <button class="pr-btn pr-btn-sm" id="toggleMetaBtn">评审信息</button>
          <button class="pr-pop-close" id="drawerCloseBtn">&times;</button>
        </div>
      </div>

      <div class="pr-meta-box" id="metaBox">
        <div class="pr-row-2">
          <div class="pr-field">
            <label>项目名称</label>
            <input class="pr-input" id="metaProject" />
          </div>
          <div class="pr-field">
            <label>评审轮次</label>
            <input class="pr-input" id="metaRound" placeholder="如：第 1 轮评审" />
          </div>
        </div>
        <div class="pr-row-2">
          <div class="pr-field">
            <label>评审日期</label>
            <input class="pr-input" id="metaDate" type="date" />
          </div>
          <div class="pr-field">
            <label>客户方/评审人</label>
            <input class="pr-input" id="metaReviewer" placeholder="如：王总 / 业务组" />
          </div>
        </div>
      </div>

      <div class="pr-stats" id="statsBar"></div>

      <div class="pr-toolbar">
        <select class="pr-select" id="filterCatSelect" style="width:auto;min-width:110px;">
          <option value="all">全部分类</option>
          ${CATEGORY_LIST.map(c => `<option value="${c}">${c}</option>`).join('')}
        </select>
        <div style="display:flex;gap:6px;">
          <button class="pr-btn pr-btn-sm" id="batchConfirmBtn" title="将全部待确认项设为已确认待改">全部确认</button>
          <button class="pr-btn pr-btn-sm pr-btn-danger" id="clearAllBtn">清空</button>
        </div>
      </div>

      <div class="pr-list" id="listContainer"></div>

      <div class="pr-drawer-foot">
        <div class="pr-foot-row">
          <button class="pr-btn pr-btn-primary" id="exportHtmlBtn">导出确认单网页 (.html)</button>
          <button class="pr-btn" id="copyAiBtn">复制修改指令</button>
        </div>
        <div class="pr-foot-row">
          <button class="pr-btn pr-btn-sm" id="exportJsonBtn">导出存档 (.json)</button>
          <button class="pr-btn pr-btn-sm" id="importJsonBtn">导入存档 (.json)</button>
        </div>
        <div class="pr-foot-row">
          <button class="pr-btn pr-btn-sm" id="openReviewFileBtn">打开独立存档</button>
          <button class="pr-btn pr-btn-sm" id="bindReviewFileBtn">绑定自动保存</button>
        </div>
        <input type="file" id="importFileInput" accept=".json" style="display:none;" />
      </div>
    </div>

    <div class="pr-toast" id="toast"></div>
  `;
  shadow.appendChild(root);

  const $ = id => shadow.getElementById(id);

  // ================= Toast 提示 =================
  let toastTimer = null;
  function showToast(msg) {
    const el = $('toast');
    el.textContent = msg;
    el.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.remove('show'), 2200);
  }

  // ================= 悬浮胶囊拖动 =================
  (function initFabDrag() {
    const fab = $('fab');
    const handle = $('fabDrag');
    let dragging = false, startX = 0, startY = 0, initRight = 20, initBottom = 20;
    handle.addEventListener('mousedown', e => {
      dragging = true;
      startX = e.clientX;
      startY = e.clientY;
      const rect = fab.getBoundingClientRect();
      initRight = window.innerWidth - rect.right;
      initBottom = window.innerHeight - rect.bottom;
      e.preventDefault();
    });
    window.addEventListener('mousemove', e => {
      if (!dragging) return;
      const dx = e.clientX - startX;
      const dy = e.clientY - startY;
      const nextRight = Math.max(8, Math.min(window.innerWidth - fab.offsetWidth - 8, initRight - dx));
      const nextBottom = Math.max(8, Math.min(window.innerHeight - fab.offsetHeight - 8, initBottom - dy));
      fab.style.right = nextRight + 'px';
      fab.style.bottom = nextBottom + 'px';
    });
    window.addEventListener('mouseup', () => { dragging = false; });
  })();

  // ================= 状态切换 =================
  function setAnnotateMode(flag) {
    annotateMode = !!flag;
    $('toggleAnnotateBtn').classList.toggle('active', annotateMode);
    $('modeBanner').classList.toggle('show', annotateMode);
    if (!annotateMode) {
      $('hoverBox').style.display = 'none';
      hoveredEl = null;
    }
  }

  function setDrawerOpen(flag) {
    drawerOpen = !!flag;
    $('drawer').classList.toggle('open', drawerOpen);
    $('toggleDrawerBtn').classList.toggle('active', drawerOpen);
    if (drawerOpen) {
      renderDrawer();
    }
  }

  function updateCountBadge() {
    $('countBadge').textContent = String(data.items.length);
    $('togglePinsBtn').textContent = showPins ? '显标' : '隐标';
    $('togglePinsBtn').classList.toggle('active', showPins && data.items.length > 0);
  }

  // ================= 渲染锚点徽章 =================
  let pinRaf = null;
  function scheduleRenderPins() {
    if (pinRaf) return;
    pinRaf = requestAnimationFrame(() => {
      pinRaf = null;
      renderPins();
    });
  }

  function renderPins() {
    const layer = $('pinsLayer');
    layer.innerHTML = '';
    if (!showPins || !data.items.length) return;

    const current = navigation?.capture();
    const placed = [];
    data.items.forEach(item => {
      const target = resolveTargetElement(item, current);
      if (!target || !isElementVisible(target)) return;

      const rect = target.getBoundingClientRect();
      // 超出可视区域时不渲染
      if (rect.bottom < 0 || rect.top > window.innerHeight || rect.right < 0 || rect.left > window.innerWidth) {
        return;
      }

      const st = STATUS_MAP[item.status] || STATUS_LIST[0];
      const pin = document.createElement('div');
      pin.className = 'pr-pin';
      pin.style.background = st.color;
      let x = Math.min(window.innerWidth - 16, Math.max(16, rect.right - 4));
      let y = Math.min(window.innerHeight - 16, Math.max(16, rect.top + 4));
      // 同一位置/相近坐标有多条标注时自动错开，避免多人打点重叠遮挡
      let guard = 0;
      while (placed.some(p => Math.abs(p.x - x) < 24 && Math.abs(p.y - y) < 24) && guard < 12) {
        guard++;
        if (x - 26 >= 16) x -= 26;
        else { x = Math.min(window.innerWidth - 16, Math.max(16, rect.right - 4)); y = Math.min(window.innerHeight - 16, y + 26); }
      }
      placed.push({ x, y });
      pin.style.left = x + 'px';
      pin.style.top = y + 'px';
      const authorTag = item.author ? `${escapeHtml(item.author)} · ` : '';
      pin.innerHTML = `${item.seq}<span class="pr-pin-tip">#${item.seq} [${authorTag}${st.label}] ${escapeHtml(item.comment)}</span>`;
      pin.addEventListener('click', e => {
        e.stopPropagation();
        openPopoverForEdit(item, x, y);
      });
      layer.appendChild(pin);
    });
  }

  // ================= 标注弹窗逻辑 =================
  function positionPopover(clientX, clientY) {
    const pop = $('popover');
    pop.classList.add('show');
    const pw = 340;
    const ph = pop.offsetHeight || 360;
    let left = clientX + 16;
    let top = clientY + 12;
    if (left + pw > window.innerWidth - 16) left = clientX - pw - 16;
    if (left < 16) left = 16;
    if (top + ph > window.innerHeight - 16) top = window.innerHeight - ph - 16;
    if (top < 16) top = 16;
    pop.style.left = left + 'px';
    pop.style.top = top + 'px';
  }

  function renderMenuPath(path) {
    const menuPathEl = $('popMenuPath');
    const labels = ['一级菜单', '二级菜单', '三级菜单'];
    menuPathEl.innerHTML = (Array.isArray(path) ? path : []).slice(0, 3).map((label, index) =>
      `<span class="pr-menu-path-item">${labels[index]}：${escapeHtml(label)}</span>`
    ).join('');
  }

  function openPopoverForNew(targetEl, clientX, clientY) {
    editingId = null;
    const moduleInfo = detectModuleInfo(targetEl);
    const moduleName = moduleInfo.moduleName;
    const snippet = extractSnippet(targetEl);
    const selector = buildSelector(targetEl);
    activeDraft = { targetEl, selector, moduleName, menuPath: moduleInfo.menuPath, snippet,
      route: navigation?.capture(targetEl), rowId: targetEl.closest('tr[data-item-id]')?.dataset.itemId };

    $('popTitle').textContent = `新增修改标注 #${data.nextSeq}`;
    $('popSnippet').textContent = `锚定元素：${snippet || selector}`;
    renderMenuPath(moduleInfo.menuPath);
    $('popModule').value = moduleName;
    $('popCategory').value = CATEGORY_LIST[0];
    $('popPriority').value = '中';
    $('popComment').value = '';
    $('popNote').value = '';
    $('popNoteField').style.display = 'none';
    $('popSaveBtn').textContent = '保存标注';

    positionPopover(clientX, clientY);
    setTimeout(() => $('popComment').focus(), 20);
  }

  function openPopoverForEdit(item, clientX, clientY) {
    editingId = item.id;
    activeDraft = null;
    const resolvedTarget = resolveTargetElement(item);
    const menuPath = Array.isArray(item.menuPath) && item.menuPath.length
      ? item.menuPath
      : isElementVisible(resolvedTarget) ? detectMenuPath(resolvedTarget) : [];
    $('popTitle').textContent = `编辑标注 #${item.seq}`;
    $('popSnippet').textContent = `锚定元素：${item.snippet || item.selector}`;
    renderMenuPath(menuPath);
    $('popModule').value = item.moduleName || '';
    $('popCategory').value = item.category || CATEGORY_LIST[0];
    $('popPriority').value = item.priority || '中';
    $('popComment').value = item.comment || '';
    $('popNote').value = item.note || '';
    $('popNoteField').style.display = 'block';
    $('popSaveBtn').textContent = '更新标注';

    positionPopover(clientX || window.innerWidth / 2, clientY || window.innerHeight / 3);
    setTimeout(() => $('popComment').focus(), 20);
  }

  function closePopover() {
    $('popover').classList.remove('show');
    editingId = null;
    activeDraft = null;
  }

  function savePopover() {
    const comment = $('popComment').value.trim();
    if (!comment) {
      showToast('请填写修改意见');
      $('popComment').focus();
      return;
    }
    const moduleName = $('popModule').value.trim() || '主页面';
    const category = $('popCategory').value;
    const priority = $('popPriority').value;
    const note = $('popNote').value.trim();

    if (editingId) {
      const it = data.items.find(x => x.id === editingId);
      if (it) {
        it.moduleName = moduleName;
        const target = resolveTargetElement(it);
        if (!it.menuPath?.length && isElementVisible(target)) it.menuPath = detectMenuPath(target);
        it.category = category;
        it.priority = priority;
        it.comment = comment;
        it.note = note;
        it.updatedAt = getNowStr();
      }
      showToast('标注已更新');
    } else if (activeDraft) {
      const item = {
        id: 'rv_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6),
        seq: data.nextSeq++,
        author: getCurrentAuthor(),
        moduleName,
        menuPath: activeDraft.menuPath || [],
        route: activeDraft.route,
        rowId: activeDraft.rowId,
        category,
        priority,
        comment,
        note: '',
        status: 'pending',
        selector: activeDraft.selector,
        snippet: activeDraft.snippet,
        createdAt: getNowStr(),
        updatedAt: getNowStr()
      };
      data.items.push(item);
      showToast(`已记录标注 #${item.seq}`);
    }

    saveData();
    closePopover();
    updateCountBadge();
    renderPins();
    if (drawerOpen) renderDrawer();
  }

  // ================= 渲染抽屉 =================
  function renderDrawer() {
    $('drawerSub').textContent = `${data.meta.projectName} · ${data.meta.round} · ${data.meta.reviewDate}`;
    $('metaProject').value = data.meta.projectName || '';
    $('metaRound').value = data.meta.round || '';
    $('metaDate').value = data.meta.reviewDate || getTodayStr();
    $('metaReviewer').value = data.meta.reviewer || '';

    // 统计栏
    const counts = { all: data.items.length };
    STATUS_LIST.forEach(s => { counts[s.key] = 0; });
    data.items.forEach(it => {
      if (counts[it.status] !== undefined) counts[it.status]++;
    });

    const statsItems = [
      { key: 'all', label: '全部', num: counts.all, color: '#1D2129' },
      { key: 'pending', label: '待确认', num: counts.pending, color: STATUS_MAP.pending.color },
      { key: 'confirmed', label: '待修改', num: counts.confirmed, color: STATUS_MAP.confirmed.color },
      { key: 'fixed', label: '待验收', num: counts.fixed, color: STATUS_MAP.fixed.color },
      { key: 'accepted', label: '已通过', num: counts.accepted, color: STATUS_MAP.accepted.color }
    ];

    $('statsBar').innerHTML = statsItems.map(st => `
      <div class="pr-stat-item ${filterStatus === st.key ? 'active' : ''}" data-status="${st.key}">
        <div class="pr-stat-num" style="color:${st.color}">${st.num}</div>
        <div class="pr-stat-lbl">${st.label}</div>
      </div>
    `).join('');

    $('statsBar').querySelectorAll('.pr-stat-item').forEach(node => {
      node.addEventListener('click', () => {
        filterStatus = node.dataset.status;
        renderDrawer();
      });
    });

    // 列表过滤
    const filtered = data.items.filter(it => {
      if (filterStatus !== 'all' && it.status !== filterStatus) return false;
      if (filterCategory !== 'all' && it.category !== filterCategory) return false;
      return true;
    });

    const listEl = $('listContainer');
    if (!filtered.length) {
      listEl.innerHTML = `
        <div class="pr-empty">
          ${data.items.length === 0
            ? '暂无评审标注<br/>点击右下角「标注」或按 <b>Alt + A</b> 开始在页面上点选记录'
            : '当前筛选条件下没有标注项'}
        </div>
      `;
      return;
    }

    const previousScroll = listEl.scrollTop;
    listEl.innerHTML = filtered.map(it => {
      const st = STATUS_MAP[it.status] || STATUS_LIST[0];
      const aSty = getAuthorBadgeStyle(it.author);
      const authorHtml = it.author
        ? `<span class="pr-tag" style="color:${aSty.color};background:${aSty.bg};border:1px solid ${aSty.border};">${escapeHtml(it.author)}</span>`
        : '';
      return `
        <div class="pr-card${it.id === locatedId ? ' located' : ''}" data-id="${it.id}">
          <div class="pr-card-top">
            <div class="pr-card-left">
              <span class="pr-seq" style="background:${st.color}">#${it.seq}</span>
              ${authorHtml}
              <span class="pr-tag">${escapeHtml(it.category)}</span>
              <span class="pr-tag ${it.priority === '高' ? 'pr-tag-high' : ''}">${escapeHtml(it.priority)}优</span>
            </div>
            <select class="pr-status-select" data-action="status" data-id="${it.id}"
              style="color:${st.color};background:${st.bg};border-color:${st.border};">
              ${STATUS_LIST.map(s => `<option value="${s.key}" ${s.key === it.status ? 'selected' : ''}>${s.label}</option>`).join('')}
            </select>
          </div>
          <div class="pr-card-mod">菜单：${escapeHtml((it.menuPath && it.menuPath.length ? it.menuPath.join(' / ') : it.moduleName) || '主页面')}${it.snippet ? ' · 位置：' + escapeHtml(it.snippet.slice(0, 26)) : ''}</div>
          <div class="pr-card-comment">${escapeHtml(it.comment)}</div>
          ${it.note ? `<div class="pr-card-note">备注：${escapeHtml(it.note)}</div>` : ''}
          <div class="pr-card-foot">
            <span>${escapeHtml(it.createdAt || '')}</span>
            <div class="pr-card-acts">
              <button class="pr-link-btn" data-action="locate" data-id="${it.id}">定位</button>
              <button class="pr-link-btn" data-action="edit" data-id="${it.id}">编辑</button>
              <button class="pr-link-btn danger" data-action="delete" data-id="${it.id}">删除</button>
            </div>
          </div>
        </div>
      `;
    }).join('');

    listEl.scrollTop = previousScroll;
    // 绑定卡片事件
    listEl.querySelectorAll('.pr-status-select').forEach(sel => {
      sel.addEventListener('click', e => e.stopPropagation());
      sel.addEventListener('change', e => {
        const it = data.items.find(x => x.id === sel.dataset.id);
        if (it) {
          it.status = sel.value;
          it.updatedAt = getNowStr();
          saveData();
          renderPins();
          renderDrawer();
        }
      });
    });

    listEl.querySelectorAll('.pr-card').forEach(card => {
      card.addEventListener('click', e => {
        const actionBtn = e.target.closest('[data-action]');
        const id = card.dataset.id;
        const it = data.items.find(x => x.id === id);
        if (!it) return;

        if (actionBtn) {
          e.stopPropagation();
          const act = actionBtn.dataset.action;
          if (act === 'edit') {
            openPopoverForEdit(it, window.innerWidth - 780, 120);
          } else if (act === 'delete') {
            if (confirm(`确认删除标注 #${it.seq} 吗？`)) {
              data.items = data.items.filter(x => x.id !== id);
              saveData();
              updateCountBadge();
              renderPins();
              renderDrawer();
            }
          } else if (act === 'locate') {
            locateItem(it);
          }
          return;
        }
        locateItem(it);
      });
    });
  }

  let locatedId = null;
  let locateRequest = 0;
  const nextFrame = () => new Promise(resolve => requestAnimationFrame(resolve));

  function findReviewTarget(item, route) {
    if (navigation && !matchesRoute(route, navigation.capture())) return null;
    const target = resolveTargetElement(item);
    const collapsed = target?.closest('.order-extra-filter.is-collapsed, .wb-extra-filter.is-collapsed');
    if (collapsed) {
      const toggle = collapsed.matches('.order-extra-filter') ? 'ordersFilterToggleBtn' : 'wbFilterToggleBtn';
      document.getElementById(toggle)?.click();
    }
    if (target?.closest('#sidebar .menu-item')) {
      target.closest('.menu-group')?.classList.add('open');
      target.closest('#sidebar').classList.remove('collapsed');
    }
    if (isElementVisible(target)) return target;

    // 历史原型调整布局后，只在当前页面内查找唯一的同名元素。
    if (!item.snippet || item.rowId || /弹窗[:：]/.test(item.moduleName || '')) return null;
    const root = document.querySelector('main.content section:not(.hidden), #wxBody, section[id^="scheme-"]:not(.hidden)') || document.body;
    const tag = item.selector?.split(' > ').pop().match(/^[a-z][a-z0-9-]*/i)?.[0];
    const candidates = Array.from(root.querySelectorAll(tag || 'h1,h2,h3,h4,span,th,label,button'))
      .filter(el => el.textContent.trim().replace(/\s+/g, ' ') === item.snippet && isElementVisible(el));
    const editable = candidates.filter(el => el.matches('#wbThead th:not(.wb-th-ro)'));
    return editable.length === 1 ? editable[0] : candidates.length === 1 ? candidates[0] : null;
  }

  function scrollToTarget(target) {
    target.scrollIntoView({ behavior: 'instant', block: 'center', inline: 'center' });
    // 宽表两侧有固定列，目标应居中于剩余可见区域。
    const wrap = target.closest('.table-wrap');
    const cell = target.closest('th,td');
    if (!wrap || !cell || getComputedStyle(cell).position === 'sticky') return;
    const bounds = wrap.getBoundingClientRect();
    let left = bounds.left, right = bounds.right;
    for (const th of wrap.querySelectorAll('thead th')) {
      const style = getComputedStyle(th);
      if (style.position !== 'sticky') continue;
      const rect = th.getBoundingClientRect();
      if (style.left !== 'auto') left = Math.max(left, rect.right);
      if (style.right !== 'auto') right = Math.min(right, rect.left);
    }
    const rect = target.getBoundingClientRect();
    if (right > left) wrap.scrollLeft += (rect.left + rect.right - left - right) / 2;
  }

  function highlightTarget(target, item) {
    const pulse = document.createElement('div');
    pulse.className = 'pr-pulse-box';
    pulse.dataset.label = '标注 #' + item.seq;
    shadow.appendChild(pulse);
    const finish = performance.now() + 3000;
    function follow() {
      if (!pulse.isConnected) return;
      if (performance.now() >= finish || !isElementVisible(target)) {
        pulse.remove();
        return;
      }
      const rect = target.getBoundingClientRect();
      pulse.classList.toggle('below', rect.top < 30);
      pulse.style.left = rect.left - 3 + 'px';
      pulse.style.top = rect.top - 3 + 'px';
      pulse.style.width = rect.width + 6 + 'px';
      pulse.style.height = rect.height + 6 + 'px';
      requestAnimationFrame(follow);
    }
    follow();
  }

  async function locateItem(item) {
    const request = ++locateRequest;
    shadow.querySelector('.pr-pulse-box')?.remove();
    if ($('popover').classList.contains('show')) return showToast('请先保存或取消正在编辑的标注');
    setAnnotateMode(false);
    try {
      const route = routeFor(item);
      if (navigation && !matchesRoute(route, navigation.capture())) navigation.navigate(route);
      // 等页面重绘及原型自己的表格滚动完成，快速连续点击时仅处理最后一条。
      await nextFrame();
      if (request !== locateRequest) return;
      const target = findReviewTarget(item, route);
      if (!target) {
        showToast(`未找到标注 #${item.seq} · ${item.snippet || item.moduleName}，请检查页面、筛选或弹窗`);
        return;
      }
      scrollToTarget(target);
      await nextFrame();
      if (request !== locateRequest) return;
      const rect = target.getBoundingClientRect();
      if (drawerOpen && rect.right + 20 > window.innerWidth - $('drawer').offsetWidth) setDrawerOpen(false);
      locatedId = item.id;
      $('listContainer').querySelectorAll('.pr-card').forEach(card => {
        card.classList.toggle('located', card.dataset.id === locatedId);
      });
      highlightTarget(target, item);
      renderPins();
    } catch (error) {
      showToast(error.message || '定位失败，请检查标注所在页面');
    }
  }

  // ================= 导出：复制给 AI 的结构化修改指令 =================
  function buildAiPromptText() {
    const lines = [
      `# ${data.meta.projectName} - 原型修改清单（${data.meta.round} / ${data.meta.reviewDate}）`,
      `原型文件：${data.meta.fileName}`,
      '',
      '请根据以下已确认的修改意见，逐条修改原型页面：',
      ''
    ];
    data.items.forEach(it => {
      const st = STATUS_MAP[it.status] || STATUS_LIST[0];
      lines.push(`## #${it.seq} [${it.category} | ${it.priority}优 | ${st.label}] ${it.moduleName}`);
      if (it.menuPath && it.menuPath.length) lines.push(`- 菜单路径：${it.menuPath.join(' / ')}`);
      if (it.snippet) lines.push(`- 涉及位置/原内容：${it.snippet}`);
      if (it.selector) lines.push(`- DOM定位：\`${it.selector}\``);
      lines.push(`- 修改要求：${it.comment}`);
      if (it.note) lines.push(`- 补充/验收备注：${it.note}`);
      lines.push('');
    });
    return lines.join('\n');
  }

  // ================= 导出：独立可打开的 HTML 修改确认单网页 =================
  function buildConfirmationHtml() {
    const jsonPayload = JSON.stringify(data, null, 2).replace(/<\/script>/gi, '<\\/script>');
    const aiText = buildAiPromptText();
    const total = data.items.length;
    const countBy = key => data.items.filter(x => x.status === key).length;
    const highCount = data.items.filter(x => x.priority === '高').length;

    const rowsHtml = data.items.map(it => {
      const st = STATUS_MAP[it.status] || STATUS_LIST[0];
      return `
        <tr data-status="${it.status}" data-cat="${escapeHtml(it.category)}">
          <td class="col-seq"><span class="seq-badge" style="background:${st.color}">#${it.seq}</span></td>
          <td class="col-mod">
            <div class="mod-name">${escapeHtml(it.moduleName)}</div>
            ${it.menuPath && it.menuPath.length ? `<div class="snippet-txt">菜单路径：${escapeHtml(it.menuPath.join(' / '))}</div>` : ''}
            ${it.snippet ? `<div class="snippet-txt">原内容：${escapeHtml(it.snippet)}</div>` : ''}
          </td>
          <td class="col-meta">
            <span class="pill">${escapeHtml(it.category)}</span>
            <span class="pill ${it.priority === '高' ? 'pill-high' : ''}">${escapeHtml(it.priority)}优</span>
          </td>
          <td class="col-comment">
            <div class="comment-txt">${escapeHtml(it.comment)}</div>
            ${it.note ? `<div class="note-txt">备注：${escapeHtml(it.note)}</div>` : ''}
          </td>
          <td class="col-status">
            <span class="status-pill" style="color:${st.color};background:${st.bg};border-color:${st.border};">${st.label}</span>
          </td>
          <td class="col-check">
            <label class="check-wrap"><input type="checkbox" ${it.status === 'accepted' ? 'checked' : ''} /> <span>确认</span></label>
          </td>
        </tr>
      `;
    }).join('');

    return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>${escapeHtml(data.meta.projectName)} - 原型修改确认单（${escapeHtml(data.meta.reviewDate)}）</title>
  <style>
    * { box-sizing: border-box; margin: 0; padding: 0; }
    body {
      font-family: -apple-system, BlinkMacSystemFont, "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", sans-serif;
      background: #F3F6FA;
      color: #1D2129;
      font-size: 13px;
      line-height: 1.6;
      padding: 24px 16px 48px;
    }
    .page {
      max-width: 1120px;
      margin: 0 auto;
      background: #fff;
      border-radius: 10px;
      box-shadow: 0 4px 20px rgba(0,0,0,0.06);
      overflow: hidden;
      border: 1px solid #E5E6EB;
    }
    .header {
      padding: 24px 28px 20px;
      background: linear-gradient(135deg, #1E56C5 0%, #206DF7 100%);
      color: #fff;
      display: flex;
      justify-content: space-between;
      align-items: flex-start;
      gap: 16px;
      flex-wrap: wrap;
    }
    .header h1 { font-size: 20px; font-weight: 600; margin-bottom: 6px; }
    .meta-row {
      display: flex;
      flex-wrap: wrap;
      gap: 16px;
      font-size: 12px;
      color: rgba(255,255,255,0.88);
    }
    .header-actions {
      display: flex;
      gap: 8px;
      flex-wrap: wrap;
    }
    .btn {
      border: 1px solid rgba(255,255,255,0.35);
      background: rgba(255,255,255,0.14);
      color: #fff;
      padding: 7px 14px;
      border-radius: 6px;
      font-size: 12px;
      cursor: pointer;
      transition: background 0.15s;
    }
    .btn:hover { background: rgba(255,255,255,0.26); }
    .btn-solid { background: #fff; color: #206DF7; border-color: #fff; font-weight: 600; }
    .btn-solid:hover { background: #EEF4FE; }

    .summary {
      display: grid;
      grid-template-columns: repeat(6, 1fr);
      gap: 12px;
      padding: 18px 28px;
      background: #FAFBFD;
      border-bottom: 1px solid #E5E6EB;
    }
    .sum-card {
      background: #fff;
      border: 1px solid #E5E6EB;
      border-radius: 8px;
      padding: 10px 12px;
      text-align: center;
    }
    .sum-num { font-size: 20px; font-weight: 700; line-height: 1.2; }
    .sum-lbl { font-size: 11px; color: #86909C; margin-top: 4px; }

    .filter-bar {
      padding: 14px 28px;
      border-bottom: 1px solid #E5E6EB;
      display: flex;
      align-items: center;
      justify-content: space-between;
      flex-wrap: wrap;
      gap: 10px;
    }
    .filter-tabs { display: flex; gap: 6px; flex-wrap: wrap; }
    .ftab {
      border: 1px solid #DCDFE6;
      background: #fff;
      color: #4E5969;
      padding: 4px 11px;
      border-radius: 999px;
      font-size: 12px;
      cursor: pointer;
    }
    .ftab.active { background: #206DF7; color: #fff; border-color: #206DF7; }

    .table-wrap { padding: 18px 28px 24px; overflow-x: auto; }
    table { width: 100%; border-collapse: collapse; }
    th, td {
      border: 1px solid #E5E6EB;
      padding: 10px 12px;
      text-align: left;
      vertical-align: top;
    }
    th {
      background: #F7F8FA;
      color: #4E5969;
      font-weight: 600;
      font-size: 12px;
      white-space: nowrap;
    }
    tr:hover td { background: #FAFBFD; }
    .col-seq { width: 56px; text-align: center; }
    .col-mod { width: 220px; }
    .col-meta { width: 130px; white-space: nowrap; }
    .col-status { width: 112px; text-align: center; white-space: nowrap; }
    .col-check { width: 82px; text-align: center; white-space: nowrap; }
    .seq-badge {
      display: inline-block;
      color: #fff;
      font-size: 11px;
      font-weight: 700;
      padding: 2px 7px;
      border-radius: 4px;
    }
    .mod-name { font-weight: 600; color: #1D2129; margin-bottom: 3px; }
    .snippet-txt { font-size: 11px; color: #86909C; word-break: break-all; }
    .pill {
      display: inline-block;
      font-size: 11px;
      padding: 2px 7px;
      border-radius: 4px;
      background: #F2F3F5;
      color: #4E5969;
      margin-right: 4px;
      margin-bottom: 3px;
    }
    .pill-high { background: #FFF1F0; color: #CF1322; font-weight: 600; }
    .comment-txt { white-space: pre-wrap; word-break: break-word; color: #1D2129; }
    .note-txt {
      margin-top: 6px;
      padding: 5px 8px;
      background: #F6FFED;
      border: 1px solid #B7EB8F;
      border-radius: 4px;
      font-size: 11px;
      color: #389E0D;
    }
    .status-pill {
      display: inline-block;
      font-size: 11px;
      padding: 2px 8px;
      border-radius: 4px;
      border: 1px solid;
      font-weight: 500;
    }
    .check-wrap { display: inline-flex; align-items: center; gap: 4px; cursor: pointer; font-size: 12px; color: #4E5969; }

    .sign-area {
      margin: 0 28px 28px;
      padding: 16px 20px;
      background: #FAFBFD;
      border: 1px dashed #C9CDD4;
      border-radius: 8px;
      display: grid;
      grid-template-columns: repeat(3, 1fr);
      gap: 16px;
      font-size: 12px;
      color: #4E5969;
    }
    .sign-line {
      margin-top: 22px;
      border-bottom: 1px solid #C9CDD4;
    }

    @media (max-width: 768px) {
      .summary { grid-template-columns: repeat(3, 1fr); }
      .sign-area { grid-template-columns: 1fr; }
    }
    @media print {
      body { background: #fff; padding: 0; }
      .page { box-shadow: none; border: none; border-radius: 0; }
      .no-print { display: none !important; }
      .header { background: #206DF7 !important; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
    }
  </style>
</head>
<body>
  <div class="page">
    <div class="header">
      <div>
        <h1>${escapeHtml(data.meta.projectName)} · 原型修改确认单</h1>
        <div class="meta-row">
          <span>评审轮次：${escapeHtml(data.meta.round)}</span>
          <span>评审日期：${escapeHtml(data.meta.reviewDate)}</span>
          <span>评审客户：${escapeHtml(data.meta.reviewer || '-')}</span>
          <span>导出时间：${escapeHtml(getNowStr())}</span>
        </div>
      </div>
      <div class="header-actions no-print">
        <button class="btn btn-solid" onclick="window.print()">打印 / 存为 PDF</button>
        <button class="btn" onclick="copyAiPrompt()">复制修改指令</button>
        <button class="btn" onclick="downloadJson()">下载 JSON 存档</button>
      </div>
    </div>

    <div class="summary">
      <div class="sum-card"><div class="sum-num">${total}</div><div class="sum-lbl">修改项总数</div></div>
      <div class="sum-card"><div class="sum-num" style="color:#CF1322">${highCount}</div><div class="sum-lbl">高优先级</div></div>
      <div class="sum-card"><div class="sum-num" style="color:#206DF7">${countBy('pending')}</div><div class="sum-lbl">待确认</div></div>
      <div class="sum-card"><div class="sum-num" style="color:#D46B08">${countBy('confirmed')}</div><div class="sum-lbl">已确认待改</div></div>
      <div class="sum-card"><div class="sum-num" style="color:#722ED1">${countBy('fixed')}</div><div class="sum-lbl">已修改待验收</div></div>
      <div class="sum-card"><div class="sum-num" style="color:#389E0D">${countBy('accepted')}</div><div class="sum-lbl">验收通过</div></div>
    </div>

    <div class="filter-bar no-print">
      <div class="filter-tabs" id="filterTabs">
        <button class="ftab active" data-st="all">全部 (${total})</button>
        ${STATUS_LIST.map(s => `<button class="ftab" data-st="${s.key}">${s.label} (${countBy(s.key)})</button>`).join('')}
      </div>
      <div style="font-size:12px;color:#86909C;">提示：确认无误后可直接回复确认，或点击右上角保存为 PDF 归档</div>
    </div>

    <div class="table-wrap">
      <table>
        <thead>
          <tr>
            <th class="col-seq">编号</th>
            <th class="col-mod">所属模块 / 涉及位置</th>
            <th class="col-meta">分类 / 优先级</th>
            <th>修改意见与备注</th>
            <th class="col-status">当前状态</th>
            <th class="col-check">客户确认</th>
          </tr>
        </thead>
        <tbody id="tbody">
          ${rowsHtml || '<tr><td colspan="6" style="text-align:center;color:#86909C;padding:32px;">暂无修改标注记录</td></tr>'}
        </tbody>
      </table>
    </div>

    <div class="sign-area">
      <div>客户方确认签字：<div class="sign-line"></div></div>
      <div>项目/产品负责人：<div class="sign-line"></div></div>
      <div>确认日期：<div class="sign-line"></div></div>
    </div>
  </div>

  <script id="reviewDataJson" type="application/json">${jsonPayload}</script>
  <script>
    const AI_PROMPT = ${JSON.stringify(aiText)};
    document.querySelectorAll('#filterTabs .ftab').forEach(btn => {
      btn.addEventListener('click', () => {
        document.querySelectorAll('#filterTabs .ftab').forEach(b => b.classList.remove('active'));
        btn.classList.add('active');
        const st = btn.dataset.st;
        document.querySelectorAll('#tbody tr').forEach(tr => {
          tr.style.display = (st === 'all' || tr.dataset.status === st) ? '' : 'none';
        });
      });
    });
    function copyAiPrompt() {
      navigator.clipboard.writeText(AI_PROMPT).then(() => {
        alert('已复制结构化修改指令到剪贴板');
      }).catch(() => {
        const ta = document.createElement('textarea');
        ta.value = AI_PROMPT;
        document.body.appendChild(ta);
        ta.select();
        document.execCommand('copy');
        ta.remove();
        alert('已复制结构化修改指令到剪贴板');
      });
    }
    function downloadJson() {
      const txt = document.getElementById('reviewDataJson').textContent;
      const blob = new Blob([txt], { type: 'application/json;charset=utf-8' });
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = ${JSON.stringify(`${data.meta.projectName}-评审存档-${data.meta.reviewDate}.json`)};
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 1000);
    }
  </script>
</body>
</html>`;
  }

  function downloadFile(filename, content, mime) {
    const blob = new Blob([content], { type: mime });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  // ================= 绑定交互事件 =================
  $('toggleAnnotateBtn').addEventListener('click', () => {
    setAnnotateMode(!annotateMode);
    if (annotateMode) showToast('已开启标注模式，点击页面元素添加修改意见');
  });

  $('bannerExitBtn').addEventListener('click', () => setAnnotateMode(false));

  $('toggleDrawerBtn').addEventListener('click', () => setDrawerOpen(!drawerOpen));
  $('drawerCloseBtn').addEventListener('click', () => setDrawerOpen(false));

  $('togglePinsBtn').addEventListener('click', () => {
    showPins = !showPins;
    updateCountBadge();
    renderPins();
  });

  $('toggleMetaBtn').addEventListener('click', () => {
    $('metaBox').classList.toggle('show');
  });

  ['metaProject', 'metaRound', 'metaDate', 'metaReviewer'].forEach(id => {
    $(id).addEventListener('input', () => {
      data.meta.projectName = $('metaProject').value.trim() || document.title || 'HTML原型评审';
      data.meta.round = $('metaRound').value.trim() || '第 1 轮评审';
      data.meta.reviewDate = $('metaDate').value || getTodayStr();
      data.meta.reviewer = $('metaReviewer').value.trim();
      try { if (data.meta.reviewer) localStorage.setItem('proto_review_current_author', data.meta.reviewer); } catch (e) {}
      saveData();
      $('drawerSub').textContent = `${data.meta.projectName} · ${data.meta.round} · ${data.meta.reviewDate}`;
    });
  });

  $('filterCatSelect').addEventListener('change', e => {
    filterCategory = e.target.value;
    renderDrawer();
  });

  $('batchConfirmBtn').addEventListener('click', () => {
    let changed = 0;
    data.items.forEach(it => {
      if (it.status === 'pending') {
        it.status = 'confirmed';
        it.updatedAt = getNowStr();
        changed++;
      }
    });
    if (!changed) {
      showToast('没有“待确认”状态的标注');
      return;
    }
    saveData();
    renderPins();
    renderDrawer();
    showToast(`已将 ${changed} 条标注标记为“已确认待改”`);
  });

  $('clearAllBtn').addEventListener('click', () => {
    if (!data.items.length) return;
    if (confirm(`确定清空全部 ${data.items.length} 条评审标注吗？（建议先导出存档）`)) {
      data.items = [];
      data.nextSeq = 1;
      saveData();
      updateCountBadge();
      renderPins();
      renderDrawer();
      showToast('已清空所有标注');
    }
  });

  $('popCloseBtn').addEventListener('click', closePopover);
  $('popCancelBtn').addEventListener('click', closePopover);
  $('popSaveBtn').addEventListener('click', savePopover);
  $('popComment').addEventListener('keydown', e => {
    if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
      e.preventDefault();
      savePopover();
    }
  });

  $('exportHtmlBtn').addEventListener('click', () => {
    if (!data.items.length) {
      showToast('当前还没有标注记录');
      return;
    }
    const safeName = (data.meta.projectName || '原型').replace(/[\\/:*?"<>|]/g, '_');
    const filename = `${safeName}-修改确认单-${data.meta.reviewDate || getTodayStr()}.html`;
    downloadFile(filename, buildConfirmationHtml(), 'text/html;charset=utf-8');
    showToast('已导出独立确认单网页');
  });

  $('copyAiBtn').addEventListener('click', () => {
    if (!data.items.length) {
      showToast('当前还没有标注记录');
      return;
    }
    const text = buildAiPromptText();
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).then(() => showToast('已复制结构化修改指令'));
    } else {
      const ta = document.createElement('textarea');
      ta.value = text;
      document.body.appendChild(ta);
      ta.select();
      document.execCommand('copy');
      ta.remove();
      showToast('已复制结构化修改指令');
    }
  });

  $('exportJsonBtn').addEventListener('click', () => {
    const safeName = (data.meta.projectName || '原型').replace(/[\\/:*?"<>|]/g, '_');
    const safeAuthor = getCurrentAuthor().replace(/[\\/:*?"<>|\s]/g, '_');
    const filename = `${safeName}-评审存档-${safeAuthor}-${data.meta.reviewDate || getTodayStr()}.json`;
    downloadFile(filename, JSON.stringify(data, null, 2), 'application/json;charset=utf-8');
    showToast(`已导出 ${safeAuthor} 的 JSON 评审存档`);
  });

  $('openReviewFileBtn').addEventListener('click', openReviewFile);
  $('bindReviewFileBtn').addEventListener('click', bindReviewFile);

  $('importJsonBtn').addEventListener('click', () => $('importFileInput').click());
  $('importFileInput').addEventListener('change', e => {
    const file = e.target.files && e.target.files[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      try {
        const parsed = JSON.parse(String(reader.result || '{}'));
        if (!parsed || !Array.isArray(parsed.items)) throw new Error('invalid');
        const fallbackAuthor = (parsed.meta && parsed.meta.reviewer) || file.name.replace(/\.json$/i, '');
        if (data.items.length === 0) {
          data = normalizeData(parsed);
          saveData();
          updateCountBadge();
          renderPins();
          renderDrawer();
          showToast(`已导入 ${data.items.length} 条评审标注`);
        } else {
          const res = mergeReviewItems(parsed.items, fallbackAuthor);
          saveData();
          updateCountBadge();
          renderPins();
          renderDrawer();
          showToast(`已合并导入：新增 ${res.added} 条、更新 ${res.updated} 条（保留已有标注）`);
        }
      } catch (err) {
        showToast('存档文件格式无效');
      }
    };
    reader.readAsText(file, 'utf-8');
    e.target.value = '';
  });

  // 若通过 HTTP/GitHub Pages 访问，自动合并同目录 ./reviews/manifest.json 中已提交的多人标注（不覆盖本地标注）
  if (/^https?:$/.test(location.protocol)) {
    const currentFile = decodeURIComponent((location.pathname || '').split('/').pop() || '');
    fetch('./reviews/manifest.json?t=' + Date.now())
      .then(r => (r.ok ? r.json() : null))
      .then(async manifest => {
        if (!manifest || !Array.isArray(manifest.files)) return;
        let totalAdded = 0;
        for (const entry of manifest.files) {
          const filePath = typeof entry === 'string' ? entry : entry.file;
          const targetProto = typeof entry === 'object' ? entry.prototype : '';
          if (targetProto && currentFile && targetProto !== currentFile) continue;
          try {
            const resp = await fetch('./reviews/' + filePath + '?t=' + Date.now());
            if (!resp.ok) continue;
            const parsed = await resp.json();
            if (parsed && Array.isArray(parsed.items)) {
              const res = mergeReviewItems(parsed.items, (entry && entry.author) || (parsed.meta && parsed.meta.reviewer) || filePath.replace(/\.json$/i, ''));
              totalAdded += res.added;
            }
          } catch (e) {}
        }
        if (totalAdded > 0) {
          saveData();
          updateCountBadge();
          renderPins();
          if (drawerOpen) renderDrawer();
        }
      })
      .catch(() => {});
  }

  // ================= 全局页面捕获：悬停高亮与点击标注 =================
  function isOwnElement(el) {
    return !el || el === host || host.contains(el);
  }

  document.addEventListener('mousemove', e => {
    if (!annotateMode) return;
    if ($('popover').classList.contains('show')) return;
    const el = document.elementFromPoint(e.clientX, e.clientY);
    if (isOwnElement(el) || el === document.body || el === document.documentElement) {
      $('hoverBox').style.display = 'none';
      hoveredEl = null;
      return;
    }
    hoveredEl = el;
    const rect = el.getBoundingClientRect();
    const box = $('hoverBox');
    box.style.display = 'block';
    box.style.left = rect.left + 'px';
    box.style.top = rect.top + 'px';
    box.style.width = rect.width + 'px';
    box.style.height = rect.height + 'px';
    const snip = extractSnippet(el);
    $('hoverTag').textContent = `${el.tagName.toLowerCase()}${snip ? ' · ' + snip.slice(0, 28) : ''}`;
  }, true);

  document.addEventListener('click', e => {
    if (!annotateMode) return;
    if (isOwnElement(e.target)) return;
    e.preventDefault();
    e.stopPropagation();
    const target = hoveredEl || e.target;
    openPopoverForNew(target, e.clientX, e.clientY);
  }, true);

  // 快捷键支持
  document.addEventListener('keydown', e => {
    if (e.altKey && (e.key === 'a' || e.key === 'A' || e.code === 'KeyA')) {
      e.preventDefault();
      setAnnotateMode(!annotateMode);
      if (annotateMode) showToast('已开启标注模式');
    } else if (e.altKey && (e.key === 'l' || e.key === 'L' || e.code === 'KeyL')) {
      e.preventDefault();
      setDrawerOpen(!drawerOpen);
    } else if (e.key === 'Escape') {
      if ($('popover').classList.contains('show')) {
        closePopover();
      } else if (annotateMode) {
        setAnnotateMode(false);
      }
    }
  });

  // 页面滚动、窗口缩放、DOM 切换时同步刷新锚点位置
  window.addEventListener('scroll', scheduleRenderPins, true);
  window.addEventListener('resize', scheduleRenderPins);

  const observer = new MutationObserver(() => {
    if (data.items.length > 0 && showPins) {
      scheduleRenderPins();
    }
  });
  observer.observe(document.body, {
    childList: true,
    subtree: true,
    attributes: true,
    attributeFilter: ['class', 'style']
  });

  // 初始化
  updateCountBadge();
  renderPins();
  restoreBoundReviewFile();
})();
