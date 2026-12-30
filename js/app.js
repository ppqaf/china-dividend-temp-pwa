/**
 * 中国红利指数温度仪表盘 - 苹果级丝滑体验主控制器 (iOS PWA)
 * -----------------------------------------------------------
 * 1. 遵循八项产品原则：系统自动判断、此刻无用不出现、自动保存代劳、处处一致、
 *    按下去有回应再按可收回、绝不打断拖动/输入、防误碰可撤销、界面自解释。
 * 2. 遵循统一动效语言：按状态变化设计过渡，全链路可打断、不重排不闪烁、
 *    跟手下拉抽屉、共享滑块指示器、表盘指针与数字原地补间、尊重减少动态效果。
 */
(function () {
  'use strict';

  const TAB_ORDER = ['gauge', 'soe', 'history', 'seesaw', 'fib'];

  const STORAGE_KEYS = {
    THEME: 'divtemp_theme_v1',
    WEIGHT_MODE: 'divtemp_weight_mode_v1',
    MANUAL_OVERRIDE: 'divtemp_manual_override_v1',
    LEDGER: 'divtemp_ledger_v1',
    DUMBBELL: 'divtemp_dumbbell_v1',
    TX_LOG: 'divtemp_tx_log_v1',
    GH_PAT: 'divtemp_gh_pat_v1',
    INSTALL_DISMISSED: 'divtemp_ios_install_dismissed_v1',
  };

  const DEFAULT_LEDGER = {
    totalBudget: 200000,
    coreHeld: 11,
    satHeld: 4,
    avgCost: 1.96,
    ytdDividend: 6850,
  };

  const DEFAULT_DUMBBELL = {
    customDividendValue: null,
    techValue: 32000,
  };

  const INFO_TIPS = {
    dual_axis: '传统温度计只看估值，在低利率时代容易钝化。本系统将「长期估值与股债息差（战略轴）」和「短期交易拥挤与风格跷跷板（战术轴）」拆开判断，避免把短期拥挤误判为该清仓底仓。',
    dy2: '中证官方对股息率加权指数发布两套口径，本系统严格锁定「股息率2（计算用股本口径）」，规避总股本加权导致的大型银行失真与派息季跳变。',
    hfq_fib: '中证红利 78% 的分红集中在每年 5–7 月除权除息，价格指数（000922）会因除息自然回落而虚增 13%–38% 回撤深度。锁定 515080 后复权可完全消除除息失真。',
    dumbbell: '证券时报 2019–2026 回测显示：80% 中证红利全收益 + 20% 科创50 全收益按月再平衡，年化回报 9.35%，较纯红利增厚 +0.66% 且回撤几乎不变。',
  };

  const state = {
    rawData: null,
    lastSyncAt: 0,
    pendingSilentRefresh: false,
    activeTab: 'gauge',
    tabScroll: { gauge: 0, soe: 0, history: 0, seesaw: 0, fib: 0 },
    lastGaugeTemp: null,
    activeSheetTab: 'update',
    sheetOpen: false,
    _ledgerChangedInSheet: false,
    weightMode: localStorage.getItem(STORAGE_KEYS.WEIGHT_MODE) || '50_50',
    bondChartMode: 'ratio',
    selectedScenarioIdx: 8,
    fibManual: false,
    fibShowExt: true,
    fibLowIdx: null,
    fibHighIdx: null,
    openDisclosures: new Set(),
    openInfoTips: new Set(),
    indicesWindow: '5y',
    indicesSort: 'steadiness',
    openIndexCards: new Set(),
    indicesGlossaryOpen: false,
    txFormOpen: false,
    pendingBackupData: null,
    manualOverride: loadJSON(STORAGE_KEYS.MANUAL_OVERRIDE, null),
    ledger: loadJSON(STORAGE_KEYS.LEDGER, DEFAULT_LEDGER),
    dumbbell: normalizeDumbbell(loadJSON(STORAGE_KEYS.DUMBBELL, DEFAULT_DUMBBELL)),
    txLog: loadJSON(STORAGE_KEYS.TX_LOG, [
      { id: 1, date: '2026-06-30', type: '买入卫星', amount: 40000, note: '40日超额 -17.22% 极寒击球区接筹' },
      { id: 2, date: '2026-10-18', type: '现金分红', amount: 2450, note: '515080 季度分红到账留存复投' },
    ]),
  };

  function normalizeDumbbell(d) {
    if (!d || typeof d !== 'object') return { ...DEFAULT_DUMBBELL };
    return {
      customDividendValue: d.customDividendValue !== undefined ? d.customDividendValue : null,
      techValue: Number(d.techValue) || 32000,
    };
  }

  function loadJSON(key, fallback) {
    try {
      const raw = localStorage.getItem(key);
      return raw ? JSON.parse(raw) : fallback;
    } catch {
      return fallback;
    }
  }

  function saveJSON(key, val) {
    try {
      if (val === null) localStorage.removeItem(key);
      else localStorage.setItem(key, JSON.stringify(val));
    } catch {
      showToast('本机存储空间已满，请先导出备份并清理');
    }
  }

  function haptic() {
    try {
      if (navigator.vibrate) navigator.vibrate(8);
    } catch {
      // ignore unsupported
    }
  }

  // ---------------- Non-Blocking Spring Undo Toast ----------------
  let toastTimer = null;
  let toastUndoHandler = null;

  function showToast(msg, options = {}) {
    const toast = document.getElementById('app-toast');
    const msgEl = document.getElementById('toast-msg');
    const undoBtn = document.getElementById('toast-undo-btn');
    if (!toast || !msgEl || !undoBtn) return;

    msgEl.textContent = msg;
    toastUndoHandler = typeof options.onUndo === 'function' ? options.onUndo : null;
    if (toastUndoHandler) {
      undoBtn.textContent = options.undoLabel || '撤销';
      undoBtn.classList.remove('hidden');
    } else {
      undoBtn.classList.add('hidden');
    }
    toast.setAttribute('aria-hidden', 'false');
    toast.classList.add('is-visible');

    clearTimeout(toastTimer);
    const ms = options.duration || (toastUndoHandler ? 5000 : 2400);
    toastTimer = setTimeout(() => {
      hideToast();
    }, ms);
  }

  function hideToast() {
    const toast = document.getElementById('app-toast');
    if (!toast) return;
    toast.classList.remove('is-visible');
    toast.setAttribute('aria-hidden', 'true');
    toastUndoHandler = null;
  }

  function fmtMoney(n) {
    return '¥' + Math.round(Number(n) || 0).toLocaleString('zh-CN');
  }

  function esc(str) {
    return String(str ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function isUserEditing() {
    const el = document.activeElement;
    const auditOpen = Boolean(window.DividendConstituents && window.DividendConstituents.isAuditOpen());
    return state.sheetOpen || auditOpen || (el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.tagName === 'SELECT'));
  }

  // ---------------- Reusable Smooth UI Primitives ----------------
  function renderDisclosure(id, title, summary, innerHtml) {
    const isOpen = state.openDisclosures.has(id);
    return `
      <div class="disclosure ${isOpen ? 'open' : ''}" data-disclosure="${id}">
        <button class="disclosure-trigger" type="button" aria-expanded="${isOpen ? 'true' : 'false'}" data-toggle-disclosure="${id}">
          <div class="disclosure-title-wrap">
            <div class="disclosure-title">${title}</div>
            <div class="disclosure-summary">${summary}</div>
          </div>
          <svg class="disclosure-chevron" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">
            <path d="m6 9 6 6 6-6"/>
          </svg>
        </button>
        <div class="disclosure-shell">
          <div class="disclosure-panel">
            <div class="disclosure-panel-body">${innerHtml}</div>
          </div>
        </div>
      </div>
    `;
  }

  function renderInfoBtn(tipKey) {
    const active = state.openInfoTips.has(tipKey);
    return `<button class="info-btn ${active ? 'active' : ''}" type="button" data-info-tip="${tipKey}" aria-label="查看说明" aria-expanded="${active ? 'true' : 'false'}">?</button>`;
  }

  function renderInfoTray(tipKey) {
    const active = state.openInfoTips.has(tipKey);
    return `
      <div class="collapsible-tray ${active ? 'open' : ''}" data-info-tray="${tipKey}">
        <div class="collapsible-inner">
          <div class="info-tip-box">${esc(INFO_TIPS[tipKey] || '')}</div>
        </div>
      </div>`;
  }

  function bindCommonInteractions(root) {
    // 1. 统一折叠抽屉（原地展开/收回，绝不重建页面 DOM）
    root.querySelectorAll('[data-toggle-disclosure]').forEach((btn) => {
      btn.addEventListener('click', () => {
        haptic();
        const id = btn.getAttribute('data-toggle-disclosure');
        const wrap = btn.closest('.disclosure');
        if (state.openDisclosures.has(id)) {
          state.openDisclosures.delete(id);
          if (wrap) wrap.classList.remove('open');
          btn.setAttribute('aria-expanded', 'false');
        } else {
          state.openDisclosures.add(id);
          if (wrap) {
            wrap.classList.add('open');
            if (window.DividendMotion) {
              requestAnimationFrame(() => {
                wrap.querySelectorAll('.segmented').forEach((seg) => window.DividendMotion.syncSegmentedThumb(seg, true));
              });
            }
          }
          btn.setAttribute('aria-expanded', 'true');
        }
      });
    });

    // 2. 原地展开/收回 (?) 说明气泡（零闪烁、零重排、不销毁表盘或表单）
    root.querySelectorAll('[data-info-tip]').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        haptic();
        const key = btn.getAttribute('data-info-tip');
        const tray = root.querySelector(`[data-info-tray="${key}"]`);
        const isOpen = state.openInfoTips.has(key);
        if (isOpen) {
          state.openInfoTips.delete(key);
          btn.classList.remove('active');
          btn.setAttribute('aria-expanded', 'false');
          if (tray) tray.classList.remove('open');
        } else {
          state.openInfoTips.add(key);
          btn.classList.add('active');
          btn.setAttribute('aria-expanded', 'true');
          if (tray) tray.classList.add('open');
        }
      });
    });

    // 3. 初始化页面内所有 iOS 分段滑动滑块
    if (window.DividendMotion) {
      root.querySelectorAll('.segmented').forEach((seg) => {
        window.DividendMotion.syncSegmentedThumb(seg, true);
      });
    }
  }

  // ---------------- Theme & iOS PWA ----------------
  function getTheme() {
    return document.documentElement.getAttribute('data-theme') || 'light';
  }

  function initTheme() {
    const saved = localStorage.getItem(STORAGE_KEYS.THEME);
    const prefersDark = window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches;
    applyTheme(saved || (prefersDark ? 'dark' : 'light'), false, false);
  }

  function applyTheme(theme, persist = true, animate = true) {
    const doApply = () => {
      document.documentElement.setAttribute('data-theme', theme);
      const meta = document.getElementById('meta-theme-color');
      if (meta) meta.setAttribute('content', theme === 'dark' ? '#0D1219' : '#F6F5F0');
      if (persist) localStorage.setItem(STORAGE_KEYS.THEME, theme);
    };

    if (animate && window.DividendMotion) {
      window.DividendMotion.withThemeTransition(doApply);
    } else {
      doApply();
    }

    if (state.rawData && !state.sheetOpen) {
      renderActiveTab(false);
    }
  }

  function initIOSInstallTip() {
    const isIOS = /iPhone|iPad|iPod/i.test(navigator.userAgent);
    const isStandalone = window.navigator.standalone === true || window.matchMedia('(display-mode: standalone)').matches;
    const dismissed = localStorage.getItem(STORAGE_KEYS.INSTALL_DISMISSED) === '1';
    const banner = document.getElementById('ios-install-banner');
    if (banner && isIOS && !isStandalone && !dismissed) {
      banner.classList.remove('hidden');
    }
    const closeBtn = document.getElementById('btn-dismiss-install');
    if (closeBtn) {
      closeBtn.addEventListener('click', () => {
        banner.style.opacity = '0';
        banner.style.transform = 'translate3d(0, -6px, 0)';
        setTimeout(() => banner.classList.add('hidden'), 180);
        localStorage.setItem(STORAGE_KEYS.INSTALL_DISMISSED, '1');
      });
    }
  }

  let swRegistration = null;
  let swReloading = false;

  function registerSW() {
    if (!('serviceWorker' in navigator)) return;
    const hadController = Boolean(navigator.serviceWorker.controller);

    navigator.serviceWorker.addEventListener('controllerchange', () => {
      if (!hadController || swReloading) return;
      swReloading = true;
      showToast('已同步新版界面，正在刷新…', { duration: 1500 });
      setTimeout(() => window.location.reload(), 260);
    });

    navigator.serviceWorker
      .register('./sw.js', { updateViaCache: 'none' })
      .then((reg) => {
        swRegistration = reg;
        reg.update().catch(() => {});
      })
      .catch(() => {});
  }

  function checkAppUpdate() {
    if (swRegistration) {
      swRegistration.update().catch(() => {});
    }
  }

  // ---------------- Cloud Data Loading ----------------
  async function loadDashboardData(mode = 'init') {
    const refreshBtn = document.getElementById('btn-refresh-cloud');
    if (mode === 'manual') {
      checkAppUpdate();
      if (refreshBtn) {
        refreshBtn.classList.remove('is-done');
        refreshBtn.classList.add('spinning');
      }
    }
    try {
      const bypass = mode !== 'init';
      const url = bypass ? `./data/dashboard_data.json?t=${Date.now()}` : './data/dashboard_data.json';
      const resp = await fetch(url, { cache: bypass ? 'no-store' : 'default' });
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      const json = await resp.json();
      const prevStamp = state.rawData ? state.rawData.meta.updated_at_iso : null;
      const isNewer = prevStamp && json.meta.updated_at_iso !== prevStamp;

      state.rawData = json;
      state.lastSyncAt = Date.now();
      if (state.fibLowIdx === null && json.fibonacci_auto) {
        state.fibLowIdx = json.fibonacci_auto.low_idx;
        state.fibHighIdx = json.fibonacci_auto.high_idx;
      }

      if (mode === 'silent' && isUserEditing()) {
        state.pendingSilentRefresh = true;
        return;
      }

      if (mode === 'manual') {
        const effNow = getEffectiveViewData();
        const r10 = Number(effNow.inputs.cn10y);
        const r30Raw = Number(effNow.inputs.cn30y);
        const r30 = Number.isFinite(r30Raw) ? r30Raw : null;
        if (window.DividendConstituents) {
          if (window.DividendConstituents.setRates) window.DividendConstituents.setRates(r10, r30);
          window.DividendConstituents.load(true)
            .then(() => {
              if (state.activeTab === 'seesaw') {
                const host = document.getElementById('seesaw-constituents-host');
                if (host) window.DividendConstituents.mount(host, r10);
              }
            })
            .catch(() => {});
        }
        if (window.DividendSoe) {
          window.DividendSoe.load(true)
            .then(() => {
              if (state.activeTab === 'soe') {
                const host = document.getElementById('soe-content');
                if (host) window.DividendSoe.mount(host, r10, r30);
              }
            })
            .catch(() => {});
        }
      } else if (mode === 'init') {
        const prefetch = () => {
          if (window.DividendConstituents) window.DividendConstituents.load(false).catch(() => {});
          if (window.DividendSoe) window.DividendSoe.load(false).catch(() => {});
        };
        if ('requestIdleCallback' in window) window.requestIdleCallback(prefetch, { timeout: 2500 });
        else setTimeout(prefetch, 1800);
      }

      updateHeaderMeta();
      renderActiveTab(true);

      if (mode === 'manual') {
        haptic();
        if (window.DividendMotion) window.DividendMotion.flashRefreshSuccess(refreshBtn);
        showToast(isNewer ? `已更新至最新交易日（${json.meta.trade_date}）` : `已是最新数据（${json.meta.trade_date}）`);
      } else if (mode === 'silent' && isNewer) {
        showToast(`后台已自动同步最新数据（${json.meta.trade_date}）`);
      }
    } catch {
      if (refreshBtn) refreshBtn.classList.remove('spinning');
      if (mode === 'init' && !state.rawData) {
        const g = document.getElementById('gauge-content');
        if (g) {
          g.innerHTML = `
            <div class="card" style="text-align:center;padding:28px 16px">
              <div style="font-weight:700;margin-bottom:6px">暂时无法获取行情数据</div>
              <div class="card-subtitle" style="margin-bottom:14px">请检查网络连接后重试（离线缓存暂未建立）</div>
              <button class="btn btn-primary" id="btn-retry-init" type="button">重新加载</button>
            </div>`;
          document.getElementById('btn-retry-init').addEventListener('click', () => loadDashboardData('manual'));
        }
      } else if (mode === 'manual') {
        showToast('同步失败，当前继续展示本机已缓存数据');
      }
    } finally {
      if (mode !== 'manual' && refreshBtn) refreshBtn.classList.remove('spinning');
    }
  }

  // ---------------- Effective Derived Model ----------------
  function macroStatusPreset(code, baseMacro) {
    if (code === 'red') {
      return { status: 'red', status_label: '紧缩红灯', quadrant_name: '警惕：信用紧缩或熊市初期破位', bear_market_warning: true };
    }
    if (code === 'yellow') {
      return { status: 'yellow', status_label: '震荡黄灯', quadrant_name: '震荡分化：通胀与利率拉锯', bear_market_warning: false };
    }
    return {
      status: 'green',
      status_label: '顺风绿灯',
      quadrant_name: baseMacro.quadrant_name || '象限Ⅲ：温和再通胀 + 利率下行',
      bear_market_warning: false,
    };
  }

  function getEffectiveViewData() {
    const raw = state.rawData;
    const baseInputs = raw.current.inputs;
    const ov = state.manualOverride;
    const inputs = ov
      ? {
          ...baseInputs,
          ...ov,
          macro: {
            ...baseInputs.macro,
            ...(ov.macro_status ? macroStatusPreset(ov.macro_status, baseInputs.macro) : {}),
          },
          _manual_excess_recalc: ov.excess_40d !== undefined && Number(ov.excess_40d) !== Number(baseInputs.excess_40d),
        }
      : baseInputs;

    const temp = window.DividendEngine.computeDualAxis(inputs, raw.calibration_reference, state.weightMode);
    const directive = window.DividendEngine.generateDirective(temp, inputs);

    let ohlc = raw.daily_ohlc;
    if (ov && ov.latest_price && Number(ov.latest_price) > 0) {
      const last = ohlc[ohlc.length - 1];
      const p = Number(ov.latest_price);
      if (ov.date && ov.date > last.date) {
        ohlc = [
          ...ohlc,
          { ...last, date: ov.date, open: last.close, high: Math.max(last.close, p), low: Math.min(last.close, p), close: p },
        ];
      } else {
        ohlc = ohlc.slice(0, -1).concat([{ ...last, close: p, high: Math.max(last.high, p), low: Math.min(last.low, p) }]);
      }
    }

    return { raw, inputs, temp, directive, ohlc, isManual: Boolean(ov) };
  }

  function getAutoDividendValue() {
    const L = state.ledger;
    const unitSize = (Number(L.totalBudget) || 0) / 20;
    return Math.round((Number(L.coreHeld) + Number(L.satHeld)) * unitSize);
  }

  function updateHeaderMeta() {
    if (!state.rawData) return;
    const eff = getEffectiveViewData();
    const el = document.getElementById('header-updated-line');
    const dot = document.getElementById('header-status-dot');
    if (dot) dot.classList.toggle('manual', eff.isManual);
    if (el) {
      const modeText = eff.isManual ? '已手动校准' : '云端自动同步';
      el.textContent = `${eff.inputs.date} · ${modeText}`;
    }
  }

  // ---------------- TAB 1: 核心温度计（指针丝滑补间 + 原地折叠） ----------------
  function renderGaugeTab(animateGauge = false) {
    const container = document.getElementById('gauge-content');
    if (!container || !state.rawData) return;
    const eff = getEffectiveViewData();
    const { temp, directive, inputs, raw, isManual } = eff;
    const stratBand = window.DividendEngine.getTempBand(temp.strategic);
    const tactBand = window.DividendEngine.getTempBand(temp.tactical);

    // 决定表盘初始起始帧，让首次载入/校准/权重切换时指针有来有去
    const startTemp = animateGauge
      ? (state.lastGaugeTemp || { total: 50, strategic: 50, tactical: 50 })
      : temp;

    const overrideHtml = isManual
      ? `<div class="override-banner">
           <span>正在使用手动校准数据（${esc(inputs.date)}）</span>
           <button class="override-reset-btn" id="btn-reset-override" type="button">恢复云端</button>
         </div>`
      : '';

    const monthNum = Number((inputs.date || '').slice(5, 7));
    let seasonalHtml = '';
    if (raw.meta.is_rebalance_window) {
      seasonalHtml = `<div class="rebalance-notice"><span class="rebalance-tag">12月调样</span><span>${esc(raw.meta.rebalance_note)}</span></div>`;
    } else if (monthNum >= 5 && monthNum <= 7) {
      seasonalHtml = `<div class="rebalance-notice"><span class="rebalance-tag">分红除息季</span><span>中证红利 78% 分红集中在 5–7 月，价格指数回落含自然除息，请以全收益基准研判。</span></div>`;
    }

    const triggeredHtml = directive.triggeredGuardrails.length
      ? `<div class="active-alert-strip">
           ${directive.triggeredGuardrails
             .map((g) => `<div class="active-alert-item ${g.severity}"><span>!</span><span>${esc(g.shortAlert)}</span></div>`)
             .join('')}
         </div>`
      : '';

    const factors = [
      { name: '股债利率锚', weight: '30%', val: temp.bond_equity, detail: `股债比值 ${temp.ratio.toFixed(2)}x · 股债利差 +${temp.spread.toFixed(2)}%` },
      { name: '绝对估值锚', weight: '20%', val: temp.abs_valuation, detail: `股息率2 ${Number(inputs.dy2).toFixed(2)}% · PB ${Number(inputs.pb).toFixed(2)} · PE ${Number(inputs.pe_ttm).toFixed(2)}` },
      { name: '微观交易拥挤', weight: '30%', val: temp.crowding, detail: `成交占比3年分位 ${Number(inputs.turnover_pct_3y).toFixed(1)}% · 量价综合 ${Number(inputs.composite_crowding).toFixed(1)}%` },
      { name: '跷跷板强弱', weight: '20%', val: temp.seesaw, detail: `40日超额 ${Number(inputs.excess_40d) >= 0 ? '+' : ''}${Number(inputs.excess_40d).toFixed(2)}% · 红利/双创乖离 ${temp.seesaw.toFixed(1)}°` },
    ];

    const breakdownHtml = `
      <div class="kpi-grid kpi-grid-4" style="margin-bottom:10px">
        <div class="kpi-tile">
          <div class="kpi-label">股息率2 ${renderInfoBtn('dy2')}</div>
          <div class="kpi-value num">${Number(inputs.dy2).toFixed(2)}%</div>
          <div class="kpi-sub">近10年 ${temp.percentiles.dy_10y}% 分位</div>
        </div>
        <div class="kpi-tile">
          <div class="kpi-label">股债比值 / 利差</div>
          <div class="kpi-value num" style="color:${temp.ratio < 1 ? '#DC2626' : '#0D9488'}">${temp.ratio.toFixed(2)}x</div>
          <div class="kpi-sub">10Y国债 ${Number(inputs.cn10y).toFixed(2)}% · +${temp.spread.toFixed(2)}%</div>
        </div>
        <div class="kpi-tile">
          <div class="kpi-label">PE-TTM / PB</div>
          <div class="kpi-value num">${Number(inputs.pe_ttm).toFixed(2)} / ${Number(inputs.pb).toFixed(2)}</div>
          <div class="kpi-sub">PE ${temp.percentiles.pe_10y}% · PB ${temp.percentiles.pb_10y}%</div>
        </div>
        <div class="kpi-tile">
          <div class="kpi-label">成交拥挤分位</div>
          <div class="kpi-value num" style="color:${inputs.turnover_pct_3y >= 90 ? '#EA580C' : 'inherit'}">${Number(inputs.turnover_pct_3y).toFixed(1)}%</div>
          <div class="kpi-sub">40日超额 ${Number(inputs.excess_40d) >= 0 ? '+' : ''}${Number(inputs.excess_40d).toFixed(2)}%</div>
        </div>
      </div>
      ${renderInfoTray('dy2')}
      <div class="factor-list" style="margin-top:6px">
        ${factors
          .map((f) => {
            const col = window.DividendEngine.getTempColor(f.val);
            return `
              <div class="factor-row">
                <div class="factor-head">
                  <span class="factor-name">${f.name} <span class="factor-meta">(${f.weight})</span></span>
                  <strong class="num" style="color:${col}">${f.val.toFixed(1)}°</strong>
                </div>
                <div class="progress-track">
                  <div class="progress-fill" style="width:${f.val}%;background:${col}"></div>
                </div>
                <div class="factor-meta">${f.detail}</div>
              </div>`;
          })
          .join('')}
      </div>`;

    const macro = inputs.macro;
    const macroSev = macro.status === 'red' ? 'sev-danger' : macro.status === 'yellow' ? 'sev-warn' : 'sev-ok';
    const safeCount = directive.guardrails.filter((g) => !g.triggered).length;
    const trigCount = directive.triggeredGuardrails.length;
    const guardrailSummary = `${trigCount > 0 ? trigCount + ' 项风控触发 · ' : ''}${safeCount} 项安全 · 宏观${macro.status_label}`;

    const guardrailDetailHtml = `
      <div class="guardrail-list">
        ${directive.guardrails
          .map(
            (g) => `
            <div class="guardrail-item">
              <span class="guardrail-badge sev-${g.severity}">${g.triggered ? '触发' : '安全'}</span>
              <div>
                <div class="guardrail-title">${esc(g.title)}</div>
                <div class="guardrail-desc">${esc(g.detail)}</div>
              </div>
            </div>`
          )
          .join('')}
        <div class="guardrail-item">
          <span class="guardrail-badge ${macroSev}">${esc(macro.status_label)}</span>
          <div>
            <div class="guardrail-title">${esc(macro.quadrant_name)}</div>
            <div class="guardrail-desc">PMI ${macro.pmi} · PPI ${macro.ppi_yoy}% · M1-M2 ${macro.m1_m2_scissors}% · 期限利差 ${macro.term_spread_bp}bp · 美债10Y ${macro.us10y}%</div>
          </div>
        </div>
      </div>`;

    container.innerHTML = `
      <div class="card hero-gauge-card">
        ${overrideHtml}
        <div class="card-header" style="margin-bottom:2px">
          <div>
            <h2 class="card-title">中证红利综合温度 ${renderInfoBtn('dual_axis')}</h2>
            <p class="card-subtitle">${state.weightMode === '60_40' ? '纯收息偏好（战略60% × 战术40%）' : '均衡模式（战略50% × 战术50%）'} · 温度越低越便宜</p>
          </div>
        </div>
        ${renderInfoTray('dual_axis')}

        <div class="gauge-wrap">
          ${window.DividendCharts.renderGaugeSVG(startTemp)}
          <div class="gauge-legend-dots">
            <span class="legend-dot-item"><span class="dot" style="background:#0D9488"></span>战略估值 <strong class="num" id="legend-strat-val">${temp.strategic.toFixed(1)}°</strong></span>
            <span class="legend-dot-item"><span class="dot" style="background:#EA580C"></span>战术拥挤 <strong class="num" id="legend-tact-val">${temp.tactical.toFixed(1)}°</strong></span>
          </div>
        </div>

        <div class="grid-2-compact" style="margin-top:8px">
          <div class="axis-card">
            <div class="axis-top">
              <span class="axis-name">战略估值轴</span>
              <span class="axis-weight">管底仓</span>
            </div>
            <div class="axis-val-row">
              <span class="axis-temp num" style="color:${stratBand.color}">${temp.strategic.toFixed(1)}°</span>
              <span class="axis-tag" style="background:${stratBand.bg};color:${stratBand.color}">${stratBand.shortLabel}</span>
            </div>
            <div class="progress-track">
              <div class="progress-fill" style="width:${temp.strategic}%;background:${stratBand.color}"></div>
            </div>
            <div class="axis-desc">股债比值 ${temp.ratio.toFixed(2)}x · 股息率2 ${Number(inputs.dy2).toFixed(2)}%</div>
          </div>

          <div class="axis-card">
            <div class="axis-top">
              <span class="axis-name">战术交易轴</span>
              <span class="axis-weight">管波段</span>
            </div>
            <div class="axis-val-row">
              <span class="axis-temp num" style="color:${tactBand.color}">${temp.tactical.toFixed(1)}°</span>
              <span class="axis-tag" style="background:${tactBand.bg};color:${tactBand.color}">${tactBand.shortLabel}</span>
            </div>
            <div class="progress-track">
              <div class="progress-fill" style="width:${temp.tactical}%;background:${tactBand.color}"></div>
            </div>
            <div class="axis-desc">成交分位 ${Number(inputs.turnover_pct_3y).toFixed(1)}% · 40日超额 ${Number(inputs.excess_40d) >= 0 ? '+' : ''}${Number(inputs.excess_40d).toFixed(1)}%</div>
          </div>
        </div>
      </div>

      <!-- 今日唯一核心结论卡（首屏一屏完整可见） -->
      <div class="card directive-card" style="border-left-color:${directive.band.color}">
        <span class="directive-regime" style="background:${directive.band.bg};color:${directive.band.color}">${esc(directive.regime)}</span>
        <h3 class="directive-headline">${esc(directive.headline)}</h3>
        <div class="unit-target-strip">
          <div class="unit-pill">
            <div class="unit-pill-label">建议核心底仓</div>
            <div class="unit-pill-val num" style="color:#0F4C5C">${directive.recommended_core_units}/12 份</div>
          </div>
          <div class="unit-pill">
            <div class="unit-pill-label">建议卫星波段</div>
            <div class="unit-pill-val num" style="color:#EA580C">${directive.recommended_sat_units}/8 份</div>
          </div>
          <div class="unit-pill">
            <div class="unit-pill-label">当前总上限</div>
            <div class="unit-pill-val num">${directive.max_allowed_units}/20 份</div>
          </div>
        </div>
        ${triggeredHtml}
        <p class="directive-detail" style="margin-top:10px">${esc(directive.action_detail)}</p>
        ${seasonalHtml}
        <div class="directive-ledger-row">
          <span class="directive-ledger-status">我的账本：核心 <strong class="num">${state.ledger.coreHeld}</strong> 份 · 卫星 <strong class="num">${state.ledger.satHeld}</strong> 份</span>
          <button class="directive-ledger-link" id="btn-open-ledger-quick" type="button">打开仓位账本 ↗</button>
        </div>
      </div>

      ${renderDisclosure(
        'gauge_factors',
        '四维因子与估值明细',
        `股息率2 ${Number(inputs.dy2).toFixed(2)}% · 10Y国债 ${Number(inputs.cn10y).toFixed(2)}% · PE ${Number(inputs.pe_ttm).toFixed(2)}`,
        breakdownHtml
      )}
      ${renderDisclosure('gauge_guardrails', '风控铁律与宏观滤网', guardrailSummary, guardrailDetailHtml)}
    `;

    bindCommonInteractions(container);

    if (animateGauge) {
      requestAnimationFrame(() => {
        window.DividendCharts.animateGaugeSVG(startTemp, temp, 460);
      });
    }
    state.lastGaugeTemp = { total: temp.total, strategic: temp.strategic, tactical: temp.tactical };

    const resetBtn = document.getElementById('btn-reset-override');
    if (resetBtn) {
      resetBtn.addEventListener('click', () => resetManualOverrideWithUndo());
    }
    const ledgerQuickBtn = document.getElementById('btn-open-ledger-quick');
    if (ledgerQuickBtn) {
      ledgerQuickBtn.addEventListener('click', () => openUpdateSheet('ledger'));
    }
  }

  function resetManualOverrideWithUndo() {
    const prev = state.manualOverride;
    if (!prev) return;
    haptic();
    state.manualOverride = null;
    saveJSON(STORAGE_KEYS.MANUAL_OVERRIDE, null);
    updateHeaderMeta();
    renderActiveTab(true);
    showToast('已恢复云端最新数据', {
      onUndo: () => {
        state.manualOverride = prev;
        saveJSON(STORAGE_KEYS.MANUAL_OVERRIDE, prev);
        updateHeaderMeta();
        renderActiveTab(true);
        showToast('已恢复刚才的手动校准');
      },
    });
  }

  // ---------------- TAB 2: A+H 纯净国央企红利专属模块 ----------------
  function renderSoeTab() {
    const container = document.getElementById('soe-content');
    if (!container || !state.rawData || !window.DividendSoe) return;
    const eff = getEffectiveViewData();
    const r10 = Number(eff.inputs.cn10y);
    const r30Raw = Number(eff.inputs.cn30y);
    const r30 = Number.isFinite(r30Raw) ? r30Raw : null;
    window.DividendSoe.mount(container, r10, r30);
  }

  // ---------------- TAB 3: 双轴历史走势与股债锚（零闪烁局部切换） ----------------
  function renderHistoryTab() {
    const container = document.getElementById('history-content');
    if (!container || !state.rawData) return;
    const raw = state.rawData;
    const scenarios = raw.historical_scenarios || [];

    container.innerHTML = `
      <div class="card">
        <div class="card-header">
          <div>
            <h2 class="card-title">双轴历史温度走势 (2015–2026)</h2>
            <p class="card-subtitle">蓝区为历史极寒击球买点，红区为过热撤退区</p>
          </div>
        </div>
        <div class="chart-readout" id="hist-temp-readout"></div>
        <div class="chart-container">
          <canvas class="chart-canvas" id="chart-hist-temp"></canvas>
        </div>
        <div class="chart-legend">
          <span class="legend-chip"><span class="legend-line" style="background:var(--ink-primary)"></span>综合温度</span>
          <span class="legend-chip"><span class="legend-line" style="background:#0D9488"></span>战略估值轴</span>
          <span class="legend-chip"><span class="legend-line" style="background:#EA580C"></span>战术交易轴</span>
        </div>
      </div>

      <div class="card">
        <div class="card-header">
          <div>
            <h3 class="card-title">股债类债定价锚</h3>
            <p class="card-subtitle">高于 1.5x 为机会区，跌破 1.0x 无条件清仓</p>
          </div>
          <div class="segmented" id="seg-bond-mode">
            <button class="seg-btn ${state.bondChartMode === 'ratio' ? 'active' : ''}" data-bond-mode="ratio" type="button">比值 (x)</button>
            <button class="seg-btn ${state.bondChartMode === 'spread' ? 'active' : ''}" data-bond-mode="spread" type="button">利差 (%)</button>
          </div>
        </div>
        <div class="chart-readout" id="hist-bond-readout"></div>
        <div class="chart-container">
          <canvas class="chart-canvas" id="chart-hist-bond"></canvas>
        </div>
      </div>

      <div class="card">
        <div class="card-header">
          <div>
            <h3 class="card-title">九大历史拐点检验</h3>
            <p class="card-subtitle">点选任意拐点，对比纯估值方案为何失效、双轴如何补盲</p>
          </div>
        </div>
        <div class="scenario-pills" id="scenario-pills">
          ${scenarios
            .map(
              (s, idx) =>
                `<button class="scenario-pill ${idx === state.selectedScenarioIdx ? 'active' : ''}" data-sc-idx="${idx}" type="button">${s.date} ${esc(s.event)}</button>`
            )
            .join('')}
        </div>
        <div class="scenario-compare-grid">
          <div class="scenario-box">
            <div class="unit-pill-label">传统纯估值</div>
            <div class="unit-pill-val num" id="sc-val-a">—</div>
            <div class="kpi-sub">PE+PB+股息率</div>
          </div>
          <div class="scenario-box">
            <div class="unit-pill-label">股债估值</div>
            <div class="unit-pill-val num" id="sc-val-b">—</div>
            <div class="kpi-sub">股债锚+PB+股息</div>
          </div>
          <div class="scenario-box recommended">
            <div class="unit-pill-label">双轴四维</div>
            <div class="unit-pill-val num" id="sc-val-c">—</div>
            <div class="kpi-sub" id="sc-sub-c">—</div>
          </div>
        </div>
        <div class="card-subtle scenario-verdict-box" id="sc-verdict"></div>
      </div>
    `;

    bindCommonInteractions(container);
    updateScenarioInPlace(false);

    window.DividendCharts.renderHistoryTempChart(
      document.getElementById('chart-hist-temp'),
      document.getElementById('hist-temp-readout'),
      raw.monthly_history
    );
    window.DividendCharts.renderBondAnchorChart(
      document.getElementById('chart-hist-bond'),
      document.getElementById('hist-bond-readout'),
      raw.monthly_history,
      state.bondChartMode,
      false
    );

    // 切换比值/利差：滑动胶囊 + 原地曲线过渡，绝不重绘上方图！
    const segBond = document.getElementById('seg-bond-mode');
    container.querySelectorAll('[data-bond-mode]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const nextMode = btn.getAttribute('data-bond-mode');
        if (nextMode === state.bondChartMode) return;
        haptic();
        state.bondChartMode = nextMode;
        container.querySelectorAll('[data-bond-mode]').forEach((b) => {
          b.classList.toggle('active', b.getAttribute('data-bond-mode') === nextMode);
        });
        if (window.DividendMotion) window.DividendMotion.syncSegmentedThumb(segBond, false);
        window.DividendCharts.renderBondAnchorChart(
          document.getElementById('chart-hist-bond'),
          document.getElementById('hist-bond-readout'),
          raw.monthly_history,
          state.bondChartMode,
          true
        );
      });
    });

    // 切换历史拐点：原地补间 3 个温度数字 + 平滑滚动标签入视野，零闪烁！
    container.querySelectorAll('[data-sc-idx]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const idx = Number(btn.getAttribute('data-sc-idx'));
        if (idx === state.selectedScenarioIdx) return;
        haptic();
        state.selectedScenarioIdx = idx;
        container.querySelectorAll('[data-sc-idx]').forEach((b) => {
          b.classList.toggle('active', Number(b.getAttribute('data-sc-idx')) === idx);
        });
        btn.scrollIntoView({ behavior: window.DividendMotion && window.DividendMotion.prefersReduced() ? 'auto' : 'smooth', inline: 'nearest', block: 'nearest' });
        updateScenarioInPlace(true);
      });
    });
  }

  let prevScenarioVals = null;
  function updateScenarioInPlace(animate = false) {
    const scenarios = state.rawData && state.rawData.historical_scenarios ? state.rawData.historical_scenarios : [];
    const sc = scenarios[state.selectedScenarioIdx] || scenarios[scenarios.length - 1];
    if (!sc) return;

    const elA = document.getElementById('sc-val-a');
    const elB = document.getElementById('sc-val-b');
    const elC = document.getElementById('sc-val-c');
    const subC = document.getElementById('sc-sub-c');
    const verd = document.getElementById('sc-verdict');

    const applyNum = (el, v) => {
      if (!el) return;
      el.textContent = v.toFixed(1) + '°';
      el.style.color = window.DividendEngine.getTempColor(v);
    };

    if (animate && prevScenarioVals && window.DividendMotion) {
      window.DividendMotion.tween('sc-a', prevScenarioVals.a, sc.plan_a, 280, (v) => applyNum(elA, v));
      window.DividendMotion.tween('sc-b', prevScenarioVals.b, sc.plan_b, 280, (v) => applyNum(elB, v));
      window.DividendMotion.tween('sc-c', prevScenarioVals.c, sc.plan_c, 280, (v) => applyNum(elC, v));
    } else {
      applyNum(elA, sc.plan_a);
      applyNum(elB, sc.plan_b);
      applyNum(elC, sc.plan_c);
    }
    prevScenarioVals = { a: sc.plan_a, b: sc.plan_b, c: sc.plan_c };

    if (subC) subC.textContent = `战 ${sc.plan_c_strat}° · 术 ${sc.plan_c_tact}°`;
    if (verd) {
      verd.innerHTML = `<strong>${sc.date} ${esc(sc.event)}：</strong>${esc(sc.verdict)}`;
    }
  }

  // ---------------- TAB 3: 市场跷跷板与高切低雷达 ----------------
  function renderSeesawTab() {
    const container = document.getElementById('seesaw-content');
    if (!container || !state.rawData) return;
    const eff = getEffectiveViewData();
    const { raw, inputs } = eff;
    const tmtVal = Number(inputs.tmt_share);
    const tmtAlert = tmtVal >= 40;

    const etfCount = raw.etf_flows.length;
    const etfSum5d = raw.etf_flows.reduce((acc, e) => acc + (Number(e.flow_5d_mn) || 0), 0);
    const etfSum20d = raw.etf_flows.reduce((acc, e) => acc + (Number(e.flow_20d_mn) || 0), 0);
    const etfSummaryLine = `${etfCount} 只旗舰合计 · 近5日 ${etfSum5d >= 0 ? '+' : ''}${etfSum5d.toFixed(2)}亿 · 近20日 ${etfSum20d >= 0 ? '+' : ''}${etfSum20d.toFixed(2)}亿`;

    const etfFlowsHtml = `
      <div class="guardrail-list">
        ${raw.etf_flows
          .map((e) => {
            const c5 = e.flow_5d_mn >= 0 ? 'up-text' : 'down-text';
            const c20 = e.flow_20d_mn >= 0 ? 'up-text' : 'down-text';
            const hasChg = typeof e.change_pct === 'number' && Number.isFinite(e.change_pct);
            const chgCls = e.change_pct > 0 ? 'up-text' : e.change_pct < 0 ? 'down-text' : '';
            const chgPart = hasChg ? ` · 日涨跌 <span class="num ${chgCls}" style="font-weight:700">${e.change_pct > 0 ? '+' : ''}${e.change_pct.toFixed(2)}%</span>` : '';
            const turnPart = e.turnover_yi ? ` · 成交 ${Number(e.turnover_yi).toFixed(2)}亿` : '';
            return `
              <div class="card-subtle">
                <div class="factor-head">
                  <span class="factor-name">${esc(e.name)} (${esc(e.code)})</span>
                  <span class="kpi-sub">规模 ${Number(e.scale_bn).toFixed(1)} 亿</span>
                </div>
                ${e.index ? `<div class="sector-sub" style="margin-top:2px">${esc(e.index)}${chgPart}${turnPart}</div>` : ''}
                <div class="grid-2-compact" style="margin:6px 0">
                  <div style="font-size:12px">近5日：<strong class="num ${c5}">${e.flow_5d_mn >= 0 ? '+' : ''}${Number(e.flow_5d_mn).toFixed(2)} 亿</strong></div>
                  <div style="font-size:12px">近20日：<strong class="num ${c20}">${e.flow_20d_mn >= 0 ? '+' : ''}${Number(e.flow_20d_mn).toFixed(2)} 亿</strong></div>
                </div>
                <div class="sector-sub">${esc(e.note)}</div>
              </div>`;
          })
          .join('')}
      </div>`;

    // ---------------- 七大主流红利指数：跨领域全收益稳健度对比模块 ----------------
    function mmScore(val, halfPoint) {
      if (val <= 0) return Math.max(4, Math.min(15, 15 + val * 32));
      return Math.max(15, Math.min(100, 15 + 85 * (val / (val + halfPoint))));
    }

    function getIndexMetrics(idx, winKey, cn10yVal) {
      const rm = idx.risk_metrics || {};
      const base = rm[winKey] || rm['5y'] || {
        cagr: 0,
        ann_vol: 16,
        down_dev: 11,
        max_dd: Number(idx.max_dd_6y) || -20,
        sharpe: 0,
        sortino: 0,
        calmar: 0,
        steadiness: 50,
        rf_used: cn10yVal,
        span: '',
      };
      const rfClamped = Math.max(1.0, Math.min(3.5, Number(cn10yVal) || 1.55));
      const rfBase = Number(base.rf_used) || rfClamped;
      let sharpe = Number(base.sharpe) || 0;
      let sortino = Number(base.sortino) || 0;
      const calmar = Number(base.calmar) || 0;
      const cagr = Number(base.cagr) || 0;
      const annVol = Number(base.ann_vol) || 16;
      const downDev = Number(base.down_dev) || 11;
      const maxDd = Number(base.max_dd);
      let steadiness = Number(base.steadiness) || 50;

      // 当用户手动校准 10Y 国债收益率时，同步重算夏普/索提诺与稳健分，保持全局口径一致
      if (Math.abs(rfClamped - rfBase) >= 0.05) {
        sharpe = annVol > 0.1 ? Math.round(((cagr - rfClamped) / annVol) * 100) / 100 : 0;
        sortino = downDev > 0.1 ? Math.round(((cagr - rfClamped) / downDev) * 100) / 100 : 0;
        const sCa = mmScore(calmar, 0.28);
        const sSo = mmScore(sortino, 0.40);
        const sSh = mmScore(sharpe, 0.28);
        const sDd = Math.max(12, Math.min(100, 100 - Math.max(0, Math.abs(maxDd) - 10) * 2.8));
        steadiness = Math.round(0.35 * sCa + 0.25 * sSo + 0.20 * sSh + 0.20 * sDd);
      }

      const spread = Number(idx.dy_after_tax) - Number(cn10yVal);
      let tier = { cls: 'tier-weak', label: '偏弱/左侧' };
      if (steadiness >= 75) tier = { cls: 'tier-best', label: '稳健首选' };
      else if (steadiness >= 65) tier = { cls: 'tier-good', label: '均衡稳健' };
      else if (steadiness >= 45) tier = { cls: 'tier-mid', label: '高波权衡' };

      return {
        cagr,
        annVol,
        downDev,
        maxDd,
        sharpe,
        sortino,
        calmar,
        steadiness,
        rfUsed: rfClamped,
        span: base.span || '',
        spread,
        tier,
      };
    }

    function ratioTone(key, val) {
      if (key === 'sharpe') return val >= 0.7 ? 'ok' : val >= 0.45 ? 'cool' : val >= 0.2 ? 'warn' : 'danger';
      if (key === 'sortino') return val >= 1.0 ? 'ok' : val >= 0.65 ? 'cool' : val >= 0.3 ? 'warn' : 'danger';
      return val >= 0.7 ? 'ok' : val >= 0.5 ? 'cool' : val >= 0.25 ? 'warn' : 'danger';
    }

    function buildIndicesDynamicParts(winKey, sortKey, cn10yVal) {
      const enriched = raw.indices_comparison.map((idx) => ({
        idx,
        m: getIndexMetrics(idx, winKey, cn10yVal),
      }));

      const bestSteadiness = enriched.slice().sort((a, b) => b.m.steadiness - a.m.steadiness || b.m.calmar - a.m.calmar)[0];
      const shallowestDd = enriched.slice().sort((a, b) => b.m.maxDd - a.m.maxDd)[0];
      const maxSharpe = Math.max(...enriched.map((x) => x.m.sharpe));
      const maxSortino = Math.max(...enriched.map((x) => x.m.sortino));
      const maxCalmar = Math.max(...enriched.map((x) => x.m.calmar));
      const barBaseSh = Math.max(0.6, maxSharpe);
      const barBaseSo = Math.max(0.85, maxSortino);
      const barBaseCa = Math.max(0.75, maxCalmar);

      const hkItem = enriched.find((x) => x.idx.code === '930914');
      const winLabel = winKey === '5y' ? '近5年全周期' : '近3年阶段';
      const verdictHint =
        winKey === '5y'
          ? hkItem && hkItem.m.maxDd <= -25
            ? `${bestSteadiness.idx.name}综合稳健居首（卡玛 ${bestSteadiness.m.calmar.toFixed(2)}）；${hkItem.idx.name}虽年化更高，但5年回撤 ${hkItem.m.maxDd.toFixed(1)}% 拉低卡玛至 ${hkItem.m.calmar.toFixed(2)}，宜作卫星仓分批配置。`
            : `${bestSteadiness.idx.name}在完整牛熊与风格切换周期中风险收益比最优，适合作为压舱底仓参考。`
          : `近3年${bestSteadiness.idx.name}领跑（夏普 ${bestSteadiness.m.sharpe.toFixed(2)} · 卡玛 ${bestSteadiness.m.calmar.toFixed(2)}）；阶段弹性偏强，建议切回「近5年全周期」交叉检验深回撤承压能力。`;

      const verdictHtml = `
        <div class="idx-verdict-top">
          <span class="idx-verdict-pill">${winLabel}系统结论</span>
          <span class="idx-verdict-rf num">Rf = 10Y国债 ${Number(cn10yVal).toFixed(2)}%</span>
        </div>
        <div class="idx-verdict-headline">
          稳健榜首 <strong>${esc(bestSteadiness.idx.name)}</strong>（${bestSteadiness.m.steadiness}分）· 回撤最浅 <strong>${esc(shallowestDd.idx.name)}</strong>（${shallowestDd.m.maxDd.toFixed(1)}%）
        </div>
        <div class="idx-verdict-note">${esc(verdictHint)}</div>`;

      const sorted = enriched.slice().sort((a, b) => {
        const getVal = (x) => {
          if (sortKey === 'sharpe') return x.m.sharpe;
          if (sortKey === 'sortino') return x.m.sortino;
          if (sortKey === 'calmar') return x.m.calmar;
          if (sortKey === 'dy') return Number(x.idx.dy_after_tax) || 0;
          return x.m.steadiness;
        };
        const diff = getVal(b) - getVal(a);
        if (Math.abs(diff) > 1e-6) return diff;
        return b.m.calmar - a.m.calmar;
      });

      const listHtml = sorted
        .map(({ idx, m }, rankIdx) => {
          const isOpen = state.openIndexCards.has(idx.code);
          const isHK = idx.code === '930914';
          const shBest = m.sharpe >= maxSharpe - 0.005 && maxSharpe > 0;
          const soBest = m.sortino >= maxSortino - 0.005 && maxSortino > 0;
          const caBest = m.calmar >= maxCalmar - 0.005 && maxCalmar > 0;
          const barW = (val, base) => (val <= 0 ? 4 : Math.max(8, Math.min(100, (val / base) * 100))).toFixed(1);

          const renderRatioCell = (key, label, val, base, isBest) => {
            const safeVal = Math.abs(val) < 0.005 ? 0 : val;
            const tone = ratioTone(key, safeVal);
            const isFocus = sortKey === key;
            return `
              <div class="idx-ratio-tile ${isFocus ? 'is-focus' : ''}">
                <div class="idx-ratio-head">
                  <span class="idx-ratio-lbl">${label}</span>
                  ${isBest ? '<span class="idx-best-tag">最高</span>' : ''}
                </div>
                <div class="idx-ratio-val num tone-${tone}">${safeVal.toFixed(2)}</div>
                <div class="idx-ratio-track">
                  <div class="idx-ratio-fill tone-${tone}" style="width:${barW(safeVal, base)}%"></div>
                </div>
              </div>`;
          };

          return `
            <div class="idx-card ${rankIdx === 0 ? 'is-leader' : ''} ${isOpen ? 'is-open' : ''}" data-idx-card="${esc(idx.code)}">
              <button class="idx-card-trigger" type="button" data-toggle-idx-card="${esc(idx.code)}" aria-expanded="${isOpen ? 'true' : 'false'}">
                <div class="idx-card-head">
                  <div class="idx-card-title-group">
                    <span class="idx-rank-num num ${rankIdx === 0 ? 'is-top1' : ''}">#${rankIdx + 1}</span>
                    <div style="min-width:0">
                      <div class="idx-card-name-row">
                        <span class="idx-card-name">${esc(idx.name)}</span>
                        ${isHK ? '<span class="stock-hk-tag">港股通</span>' : ''}
                      </div>
                      <div class="idx-card-sub">ETF ${esc(idx.etf)} · ${esc(idx.role)}</div>
                    </div>
                  </div>
                  <div class="idx-score-group">
                    <span class="idx-tier-badge ${m.tier.cls}">${m.tier.label} <strong class="num">${m.steadiness}</strong></span>
                    <svg class="idx-chevron" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="m6 9 6 6 6-6"/></svg>
                  </div>
                </div>

                <div class="idx-ratio-grid">
                  ${renderRatioCell('sharpe', '夏普', m.sharpe, barBaseSh, shBest)}
                  ${renderRatioCell('sortino', '索提诺', m.sortino, barBaseSo, soBest)}
                  ${renderRatioCell('calmar', '卡玛', m.calmar, barBaseCa, caBest)}
                </div>

                <div class="idx-anchor-strip">
                  <div class="idx-anchor-item ${sortKey === 'dy' ? 'is-focus' : ''}">
                    <span class="idx-anchor-lbl">${isHK ? '税后股息' : '实得股息'}</span>
                    <strong class="num">${Number(idx.dy_after_tax).toFixed(2)}%</strong>
                  </div>
                  <div class="idx-anchor-item">
                    <span class="idx-anchor-lbl">股债利差</span>
                    <strong class="num" style="color:#0D9488">+${m.spread.toFixed(2)}%</strong>
                  </div>
                  <div class="idx-anchor-item">
                    <span class="idx-anchor-lbl">年化全收益</span>
                    <strong class="num ${m.cagr >= 0 ? 'up-text' : 'down-text'}">${m.cagr >= 0 ? '+' : ''}${m.cagr.toFixed(1)}%</strong>
                  </div>
                  <div class="idx-anchor-item">
                    <span class="idx-anchor-lbl">区间回撤</span>
                    <strong class="num down-text">${m.maxDd.toFixed(1)}%</strong>
                  </div>
                </div>
              </button>

              <div class="collapsible-tray ${isOpen ? 'open' : ''}" data-idx-tray="${esc(idx.code)}">
                <div class="collapsible-inner">
                  <div class="idx-detail-body">
                    <div class="idx-detail-grid">
                      <div><span>年化波动率</span><strong class="num">${m.annVol.toFixed(1)}%</strong></div>
                      <div><span>下行波动率</span><strong class="num">${m.downDev.toFixed(1)}%</strong></div>
                      <div><span>PE / PB</span><strong class="num">${Number(idx.pe).toFixed(1)} / ${Number(idx.pb).toFixed(2)}</strong></div>
                      <div><span>6年深回撤</span><strong class="num down-text">${Number(idx.max_dd_6y).toFixed(1)}%</strong></div>
                    </div>
                    ${idx.fit_advice ? `<div class="idx-detail-line"><strong>配置定位：</strong>${esc(idx.fit_advice)}</div>` : ''}
                    <div class="idx-detail-line"><strong>结构看点：</strong>${esc(idx.highlight)}</div>
                    <div class="idx-detail-meta">
                      口径：${esc(idx.tr_source || idx.tr_code || idx.code)}${m.span ? ` · 统计区间 ${esc(m.span)}` : ''}${isHK ? ` · 税前股息 ${Number(idx.dy_raw).toFixed(2)}%（已扣20%–28%税）` : ''}
                    </div>
                  </div>
                </div>
              </div>
            </div>`;
        })
        .join('');

      return { verdictHtml, listHtml, bestSteadiness };
    }

    const cn10yNum = Number(inputs.cn10y);
    const init5ySummary = buildIndicesDynamicParts('5y', 'steadiness', cn10yNum).bestSteadiness;
    const indicesSummaryLine = `近5年稳健榜首：${init5ySummary.idx.name}（卡玛 ${init5ySummary.m.calmar.toFixed(2)} · 夏普 ${init5ySummary.m.sharpe.toFixed(2)} · 索提诺 ${init5ySummary.m.sortino.toFixed(2)}）`;
    const initParts = buildIndicesDynamicParts(state.indicesWindow, state.indicesSort, cn10yNum);

    const sortOptions = [
      { id: 'steadiness', label: '综合稳健' },
      { id: 'calmar', label: '卡玛' },
      { id: 'sortino', label: '索提诺' },
      { id: 'sharpe', label: '夏普' },
      { id: 'dy', label: '实得股息' },
    ];

    const indicesHtml = `
      <div class="idx-cmp-wrap" id="indices-cmp-wrap">
        <div class="idx-verdict-box" id="indices-cmp-verdict">${initParts.verdictHtml}</div>

        <div class="idx-toolbar">
          <div class="segmented idx-win-seg" id="seg-indices-win">
            <button class="seg-btn ${state.indicesWindow === '5y' ? 'active' : ''}" type="button" data-idx-win="5y">近5年全周期</button>
            <button class="seg-btn ${state.indicesWindow === '3y' ? 'active' : ''}" type="button" data-idx-win="3y">近3年</button>
          </div>
          <button class="idx-help-trigger ${state.indicesGlossaryOpen ? 'active' : ''}" id="btn-idx-glossary" type="button" aria-expanded="${state.indicesGlossaryOpen ? 'true' : 'false'}">
            <span>指标说明</span>
            <span class="info-btn ${state.indicesGlossaryOpen ? 'active' : ''}" aria-hidden="true">?</span>
          </button>
        </div>

        <div class="collapsible-tray ${state.indicesGlossaryOpen ? 'open' : ''}" id="indices-glossary-tray">
          <div class="collapsible-inner">
            <div class="info-tip-box idx-glossary-box">
              <div><strong>夏普比率 (Sharpe)｜总性价比</strong>：<code>(年化全收益 − 无风险利率) ÷ 年化波动率</code>。衡量每承受 1 份总波动换回多少超额收益（≥0.5 良好，≥0.8 优秀）。</div>
              <div><strong>索提诺比率 (Sortino)｜抗跌性价比</strong>：<code>(年化全收益 − 无风险利率) ÷ 下行波动率</code>。<strong>只惩罚下跌波动、不惩罚上涨拉升</strong>，比夏普更贴合红利长期持有体感（≥0.7 良好，≥1.0 优秀）。</div>
              <div><strong>卡玛比率 (Calmar)｜抗回撤性价比</strong>：<code>年化全收益 ÷ 区间最大回撤</code>。衡量“最惨挨那一刀”换来的复利效率，挑选稳健底仓最硬核指标（≥0.6 稳健，≥0.8 极佳）。</div>
              <div class="idx-glossary-foot">统一基于中证官方<strong>全收益指数</strong>（含分红再投资）及 159758 后复权日线计算，无风险利率实时锚定 10Y 国债收益率；综合稳健分由卡玛(35%)+索提诺(25%)+夏普(20%)+回撤防线(20%)非饱和合成。</div>
            </div>
          </div>
        </div>

        <div class="idx-sort-row" id="indices-sort-row" role="group" aria-label="排序维度">
          ${sortOptions
            .map(
              (o) =>
                `<button class="filter-pill idx-sort-pill ${state.indicesSort === o.id ? 'active' : ''}" type="button" data-idx-sort="${o.id}" aria-pressed="${state.indicesSort === o.id ? 'true' : 'false'}">${o.label}</button>`
            )
            .join('')}
        </div>

        <div class="idx-card-list" id="indices-cmp-list">${initParts.listHtml}</div>
      </div>`;

    const rivalsSummaryLine = `TMT 成交占比 ${tmtVal.toFixed(1)}%（${tmtAlert ? '虹吸警报' : '占比正常'} · 警戒线 40%）· 含 ${raw.counterparties.length} 大对手盘`;
    const rivalsHtml = `
      <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;margin-bottom:10px">
        <p class="card-subtitle" style="margin:0">科技成交占比超过 40% 时警惕短期抽血，不急于抄底红利</p>
        <span class="guardrail-badge ${tmtAlert ? 'sev-danger' : 'sev-ok'}" style="flex-shrink:0">${tmtAlert ? '虹吸警报' : '占比正常'}</span>
      </div>
      <div class="card-subtle" style="margin-bottom:10px">
        <div class="factor-head" style="margin-bottom:6px">
          <span class="factor-name">TMT / 泛科技成交占比</span>
          <strong class="num" style="color:${tmtAlert ? '#DC2626' : 'var(--ink-primary)'}">${tmtVal.toFixed(1)}% / 警戒线 40%</strong>
        </div>
        <div class="progress-track">
          <div class="progress-fill" style="width:${Math.min(100, (tmtVal / 55) * 100)}%;background:${tmtAlert ? '#DC2626' : '#0D9488'}"></div>
        </div>
      </div>
      <div class="scroll-table-wrap">
        <table class="data-table">
          <thead>
            <tr>
              <th>对手盘指数</th>
              <th class="table-num">相关性</th>
              <th class="table-num">近20日</th>
              <th class="table-num">下半年</th>
            </tr>
          </thead>
          <tbody>
            ${raw.counterparties
              .map((cp) => {
                const c20 = cp.chg_20d >= 0 ? 'up-text' : 'down-text';
                const ch2 = cp.chg_h2 >= 0 ? 'up-text' : 'down-text';
                return `
                  <tr>
                    <td>
                      <div style="font-weight:700">${esc(cp.name)}</div>
                      <div class="sector-sub">${esc(cp.tier)}</div>
                    </td>
                    <td class="table-num">${cp.corr.toFixed(2)}</td>
                    <td class="table-num ${c20}">${cp.chg_20d >= 0 ? '+' : ''}${cp.chg_20d.toFixed(2)}%</td>
                    <td class="table-num ${ch2}">${cp.chg_h2 >= 0 ? '+' : ''}${cp.chg_h2.toFixed(1)}%</td>
                  </tr>`;
              })
              .join('')}
          </tbody>
        </table>
      </div>`;

    container.innerHTML = `
      <div class="card">
        <div class="card-header">
          <div>
            <h2 class="card-title">40日超额收益 × 交易拥挤度</h2>
            <p class="card-subtitle">红利相对全市场跌破 -10% 往往是科技虹吸砸出的黄金坑</p>
          </div>
        </div>
        <div class="chart-readout" id="seesaw-readout"></div>
        <div class="chart-container">
          <canvas class="chart-canvas" id="chart-seesaw"></canvas>
        </div>
        <div class="chart-legend">
          <span class="legend-chip"><span class="legend-line" style="background:var(--accent)"></span>40日超额收益 (左)</span>
          <span class="legend-chip"><span class="legend-line" style="background:#EA580C"></span>成交拥挤分位 (右)</span>
        </div>
      </div>

      <div id="seesaw-constituents-host" class="view-stack"></div>

      ${renderDisclosure('seesaw_rivals', '科技主线虹吸与四大对手盘', rivalsSummaryLine, rivalsHtml)}
      ${renderDisclosure('seesaw_indices', '七大主流红利指数对比', indicesSummaryLine, indicesHtml)}
      ${renderDisclosure('seesaw_etf', '头部红利 ETF 资金流监测', etfSummaryLine, etfFlowsHtml)}
    `;

    bindCommonInteractions(container);

    // 绑定七大红利指数稳健对比交互（全程原地更新，绝不跳滚动条或收起抽屉）
    const bindIndexCards = () => {
      container.querySelectorAll('[data-toggle-idx-card]').forEach((btn) => {
        btn.addEventListener('click', () => {
          haptic();
          const code = btn.getAttribute('data-toggle-idx-card');
          const card = btn.closest('.idx-card');
          const tray = container.querySelector(`[data-idx-tray="${code}"]`);
          const isOpen = state.openIndexCards.has(code);
          if (isOpen) {
            state.openIndexCards.delete(code);
            if (card) card.classList.remove('is-open');
            if (tray) tray.classList.remove('open');
            btn.setAttribute('aria-expanded', 'false');
          } else {
            state.openIndexCards.add(code);
            if (card) card.classList.add('is-open');
            if (tray) tray.classList.add('open');
            btn.setAttribute('aria-expanded', 'true');
          }
        });
      });
    };

    const refreshIndicesInPlace = () => {
      const parts = buildIndicesDynamicParts(state.indicesWindow, state.indicesSort, cn10yNum);
      const vEl = document.getElementById('indices-cmp-verdict');
      const lEl = document.getElementById('indices-cmp-list');
      if (vEl) vEl.innerHTML = parts.verdictHtml;
      if (lEl) {
        lEl.innerHTML = parts.listHtml;
        bindIndexCards();
      }
    };

    bindIndexCards();

    const segWin = document.getElementById('seg-indices-win');
    container.querySelectorAll('[data-idx-win]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const nextWin = btn.getAttribute('data-idx-win');
        if (nextWin === state.indicesWindow) return;
        haptic();
        state.indicesWindow = nextWin;
        container.querySelectorAll('[data-idx-win]').forEach((b) => {
          b.classList.toggle('active', b.getAttribute('data-idx-win') === nextWin);
        });
        if (window.DividendMotion && segWin) {
          window.DividendMotion.syncSegmentedThumb(segWin, false);
        }
        refreshIndicesInPlace();
      });
    });

    container.querySelectorAll('[data-idx-sort]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const nextSort = btn.getAttribute('data-idx-sort');
        if (nextSort === state.indicesSort) return;
        haptic();
        state.indicesSort = nextSort;
        container.querySelectorAll('[data-idx-sort]').forEach((b) => {
          const act = b.getAttribute('data-idx-sort') === nextSort;
          b.classList.toggle('active', act);
          b.setAttribute('aria-pressed', act ? 'true' : 'false');
        });
        refreshIndicesInPlace();
      });
    });

    const glossaryBtn = document.getElementById('btn-idx-glossary');
    const glossaryTray = document.getElementById('indices-glossary-tray');
    if (glossaryBtn && glossaryTray) {
      glossaryBtn.addEventListener('click', () => {
        haptic();
        state.indicesGlossaryOpen = !state.indicesGlossaryOpen;
        glossaryBtn.classList.toggle('active', state.indicesGlossaryOpen);
        glossaryBtn.setAttribute('aria-expanded', state.indicesGlossaryOpen ? 'true' : 'false');
        const qDot = glossaryBtn.querySelector('.info-btn');
        if (qDot) qDot.classList.toggle('active', state.indicesGlossaryOpen);
        glossaryTray.classList.toggle('open', state.indicesGlossaryOpen);
      });
    }

    window.DividendCharts.renderSeesawChart(
      document.getElementById('chart-seesaw'),
      document.getElementById('seesaw-readout'),
      raw.daily_seesaw
    );
    if (window.DividendConstituents) {
      const r10 = Number(inputs.cn10y);
      const r30Raw = Number(inputs.cn30y);
      if (window.DividendConstituents.setRates) {
        window.DividendConstituents.setRates(r10, Number.isFinite(r30Raw) ? r30Raw : null);
      }
      window.DividendConstituents.mount(
        document.getElementById('seesaw-constituents-host'),
        r10
      );
    }
  }

  // ---------------- TAB 4: 全收益斐波那契（零重绘展开滑块 + 60fps 跟手） ----------------
  function renderFibTab() {
    const container = document.getElementById('fib-content');
    if (!container || !state.rawData) return;
    const eff = getEffectiveViewData();
    const { ohlc, raw } = eff;
    const n = ohlc.length;
    const autoLow = Math.min(raw.fibonacci_auto.low_idx, n - 1);
    const autoHigh = Math.min(raw.fibonacci_auto.high_idx, n - 1);
    const lowIdx = state.fibManual && state.fibLowIdx != null ? Math.max(0, Math.min(state.fibLowIdx, n - 1)) : autoLow;
    const highIdx = state.fibManual && state.fibHighIdx != null ? Math.max(0, Math.min(state.fibHighIdx, n - 1)) : autoHigh;

    container.innerHTML = `
      <div class="card">
        <div class="card-header">
          <div>
            <h2 class="card-title">全收益斐波那契共振图 ${renderInfoBtn('hfq_fib')}</h2>
            <p class="card-subtitle">已锁定 515080 后复权（等价 H00922），自动消除除息失真</p>
          </div>
        </div>
        ${renderInfoTray('hfq_fib')}

        <div class="fib-controls">
          <div class="segmented" id="seg-fib-mode">
            <button class="seg-btn ${!state.fibManual ? 'active' : ''}" data-fib-mode="auto" type="button">自动波段</button>
            <button class="seg-btn ${state.fibManual ? 'active' : ''}" data-fib-mode="manual" type="button">手动选点</button>
          </div>
          <span class="fib-auto-pill" id="fib-scale-badge"></span>
        </div>

        <!-- 原地平滑展开/收起的手动选点托盘，绝不销毁画布 -->
        <div class="collapsible-tray ${state.fibManual ? 'open' : ''}" id="fib-manual-tray">
          <div class="collapsible-inner">
            <div class="fib-manual-row">
              <div class="form-field">
                <label class="form-label" id="fib-low-label" for="fib-low-range"></label>
                <input id="fib-low-range" type="range" min="0" max="${n - 1}" value="${lowIdx}">
              </div>
              <div class="form-field">
                <label class="form-label" id="fib-high-label" for="fib-high-range"></label>
                <input id="fib-high-range" type="range" min="0" max="${n - 1}" value="${highIdx}">
              </div>
            </div>
          </div>
        </div>

        <div class="chart-readout" id="fib-readout"></div>
        <div class="chart-container">
          <canvas class="chart-canvas" id="chart-fib-k"></canvas>
          <canvas class="chart-canvas" id="chart-fib-rsi" style="margin-top:4px"></canvas>
        </div>
        <div class="chart-legend" id="fib-legend"></div>
      </div>

      <div class="grid-2-compact" id="fib-focus-pair"></div>
      <div class="card" id="fib-resonance-card"></div>

      ${renderDisclosure('fib_all_levels', '查看全部斐波那契挂单参考位', '含 23.6%–78.6% 回撤支撑与 1.272/1.618 延伸阻力', '<div class="fib-level-grid" id="fib-all-grid"></div>')}
    `;

    bindCommonInteractions(container);
    updateFibInPlace(lowIdx, highIdx);

    const segFib = document.getElementById('seg-fib-mode');
    const tray = document.getElementById('fib-manual-tray');
    const lowRange = document.getElementById('fib-low-range');
    const highRange = document.getElementById('fib-high-range');

    container.querySelectorAll('[data-fib-mode]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const nextManual = btn.getAttribute('data-fib-mode') === 'manual';
        if (nextManual === state.fibManual) return;
        haptic();
        state.fibManual = nextManual;
        container.querySelectorAll('[data-fib-mode]').forEach((b) => {
          b.classList.toggle('active', (b.getAttribute('data-fib-mode') === 'manual') === nextManual);
        });
        if (window.DividendMotion) window.DividendMotion.syncSegmentedThumb(segFib, false);
        if (tray) tray.classList.toggle('open', nextManual);

        if (nextManual) {
          state.fibLowIdx = Number(lowRange.value);
          state.fibHighIdx = Number(highRange.value);
          updateFibInPlace(state.fibLowIdx, state.fibHighIdx);
        } else {
          lowRange.value = String(autoLow);
          highRange.value = String(autoHigh);
          updateFibInPlace(autoLow, autoHigh);
        }
      });
    });

    const throttledSlide = window.DividendMotion
      ? window.DividendMotion.rafThrottle((lo, hi) => updateFibInPlace(lo, hi))
      : (lo, hi) => updateFibInPlace(lo, hi);

    const onSlide = () => {
      state.fibLowIdx = Number(lowRange.value);
      state.fibHighIdx = Number(highRange.value);
      throttledSlide(state.fibLowIdx, state.fibHighIdx);
    };
    lowRange.addEventListener('input', onSlide);
    highRange.addEventListener('input', onSlide);
  }

  function updateFibInPlace(lowIdx, highIdx) {
    const eff = getEffectiveViewData();
    const { ohlc, temp } = eff;
    const lowBar = ohlc[lowIdx];
    const highBar = ohlc[highIdx];
    const lastBar = ohlc[ohlc.length - 1];
    const fibInfo = window.DividendEngine.computeFibonacciLevels(lowBar.low, highBar.high, lastBar.close, 'auto');

    const scaleBadge = document.getElementById('fib-scale-badge');
    if (scaleBadge) {
      scaleBadge.textContent = `${fibInfo.effectiveScale === 'log' ? '自动对数坐标' : '自动算术坐标'} · 涨幅 +${fibInfo.swingGainPct.toFixed(1)}%`;
    }

    const lowLbl = document.getElementById('fib-low-label');
    if (lowLbl) lowLbl.textContent = `波段低点：${lowBar.date} (${lowBar.low.toFixed(3)})`;
    const highLbl = document.getElementById('fib-high-label');
    if (highLbl) highLbl.textContent = `波段高点：${highBar.date} (${highBar.high.toFixed(3)})`;

    const legend = document.getElementById('fib-legend');
    if (legend) {
      legend.innerHTML = `
        <span class="legend-chip"><span class="legend-line" style="background:#D97706"></span>MA50</span>
        <span class="legend-chip"><span class="legend-line" style="background:#0284C7"></span>MA120</span>
        <span class="legend-chip"><span class="legend-line" style="background:#7C3AED"></span>MA250</span>
        <span class="legend-chip">波段 ${lowBar.date.slice(5)} → ${highBar.date.slice(5)}</span>
      `;
    }

    window.DividendCharts.renderFibCandlestickChart(
      document.getElementById('chart-fib-k'),
      document.getElementById('chart-fib-rsi'),
      document.getElementById('fib-readout'),
      ohlc,
      fibInfo,
      lowIdx,
      highIdx,
      state.fibShowExt
    );

    const pairEl = document.getElementById('fib-focus-pair');
    if (pairEl) {
      const res = fibInfo.nearestResistance;
      const sup = fibInfo.nearestSupport;
      pairEl.innerHTML = `
        <div class="card" style="padding:13px">
          <div class="kpi-label">上方最近阻力</div>
          <div class="kpi-value num" style="color:#EA580C">${res.price.toFixed(4)}</div>
          <div class="kpi-sub">${res.label}（距现价 ${res.distPct >= 0 ? '+' : ''}${res.distPct.toFixed(1)}%）</div>
        </div>
        <div class="card" style="padding:13px">
          <div class="kpi-label">下方最近支撑</div>
          <div class="kpi-value num" style="color:#0D9488">${sup.price.toFixed(4)}</div>
          <div class="kpi-sub">${sup.label}（距现价 ${sup.distPct >= 0 ? '+' : ''}${sup.distPct.toFixed(1)}%）</div>
        </div>`;
    }

    const resCard = document.getElementById('fib-resonance-card');
    if (resCard) {
      const step1 =
        temp.total < 35
          ? { sev: 'ok', text: `买入许可开启（综合 ${temp.total}° < 35°）` }
          : temp.total >= 65 || temp.tactical > 80
          ? { sev: 'warn', text: `卖出警戒（综合 ${temp.total}° / 战术 ${temp.tactical}°）` }
          : { sev: 'ok', text: `中性观望持有（综合 ${temp.total}°）` };

      const step2 =
        fibInfo.retrDepthPct >= 35 && fibInfo.retrDepthPct <= 68
          ? { sev: 'ok', text: `当前回撤 ${fibInfo.retrDepthPct.toFixed(1)}%，正处 38.2%–61.8% 黄金买点带` }
          : fibInfo.retrDepthPct < 15
          ? { sev: 'warn', text: `距前高仅回撤 ${fibInfo.retrDepthPct.toFixed(1)}%，贴近前高阻力区` }
          : { sev: 'ok', text: `当前回撤深度 ${fibInfo.retrDepthPct.toFixed(1)}%，观察下方 ${fibInfo.nearestSupport.label}` };

      const curRsi = lastBar.rsi14 != null ? lastBar.rsi14 : 50;
      const step3 =
        curRsi <= 32
          ? { sev: 'ok', text: `RSI(14)=${curRsi.toFixed(1)} 进入超卖，结合红利 ETF 净流入确认左侧反转` }
          : curRsi >= 68
          ? { sev: 'warn', text: `RSI(14)=${curRsi.toFixed(1)} 偏热，配合前高/1.272 阻力分批止盈卫星仓` }
          : { sev: 'ok', text: `RSI(14)=${curRsi.toFixed(1)} 正常，关注 MA50 (${lastBar.ma50 ? lastBar.ma50.toFixed(3) : '—'}) 支撑` };

      resCard.innerHTML = `
        <div class="card-header" style="margin-bottom:10px">
          <div>
            <h3 class="card-title">三步共振判断</h3>
            <p class="card-subtitle">温度定权限 → 斐波那契定挂单 → RSI/均线确认</p>
          </div>
        </div>
        <div class="guardrail-list">
          <div class="guardrail-item"><span class="guardrail-badge sev-${step1.sev}">① 温度</span><div class="guardrail-desc" style="margin:0;color:var(--ink-primary)">${step1.text}</div></div>
          <div class="guardrail-item"><span class="guardrail-badge sev-${step2.sev}">② 位置</span><div class="guardrail-desc" style="margin:0;color:var(--ink-primary)">${step2.text}</div></div>
          <div class="guardrail-item"><span class="guardrail-badge sev-${step3.sev}">③ 动量</span><div class="guardrail-desc" style="margin:0;color:var(--ink-primary)">${step3.text}</div></div>
        </div>`;
    }

    const gridEl = document.getElementById('fib-all-grid');
    if (gridEl) {
      gridEl.innerHTML = fibInfo.levels
        .map((lv) => {
          const isFocus = lv.label === fibInfo.nearestResistance.label || lv.label === fibInfo.nearestSupport.label;
          const dCls = lv.distPct >= 0 ? 'up-text' : 'down-text';
          return `
            <div class="fib-level-chip ${isFocus ? 'nearest' : ''}">
              <div style="font-size:11px;font-weight:700;color:${lv.kind === 'ext' ? '#EA580C' : '#0D9488'}">${lv.label}</div>
              <div class="num" style="font-size:16px;font-weight:800;margin:2px 0">${lv.price.toFixed(4)}</div>
              <div style="font-size:11px;color:var(--ink-secondary)">距现价 <span class="num ${dCls}">${lv.distPct >= 0 ? '+' : ''}${lv.distPct.toFixed(1)}%</span></div>
            </div>`;
        })
        .join('');
    }
  }

  // ---------------- TAB 5: 20 份仓位账本（丝滑步进 + 单行增删动画 + 原地保存） ----------------
  function renderTxRowHtml(tx, entering = false) {
    return `
      <div class="tx-row-shell ${entering ? 'is-entering' : ''}" data-tx-row="${tx.id}">
        <div class="tx-row-inner">
          <div class="guardrail-item" style="justify-content:space-between;align-items:center">
            <div style="min-width:0">
              <div class="guardrail-title">${esc(tx.type)} · <span class="num">${fmtMoney(tx.amount)}</span></div>
              <div class="guardrail-desc">${esc(tx.date)}${tx.note ? ' · ' + esc(tx.note) : ''}</div>
            </div>
            <button class="tx-del-btn" data-del-tx="${tx.id}" type="button">删除</button>
          </div>
        </div>
      </div>`;
  }

  function renderTxListInPlace(enteringId = null) {
    const wrap = document.getElementById('tx-list-wrap');
    if (!wrap) return;
    if (!state.txLog.length) {
      wrap.innerHTML = '<div class="card-subtle" style="font-size:12.5px;color:var(--ink-secondary);text-align:center">还没有记录，点右上角「＋ 记一笔」即可追踪每次加减仓与分红复利。</div>';
      return;
    }
    wrap.innerHTML = state.txLog.slice(0, 15).map((tx) => renderTxRowHtml(tx, tx.id === enteringId)).join('');
    bindTxDeleteButtons(wrap);
  }

  function bindTxDeleteButtons(wrap) {
    wrap.querySelectorAll('[data-del-tx]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const id = Number(btn.getAttribute('data-del-tx'));
        const idx = state.txLog.findIndex((t) => t.id === id);
        if (idx === -1) return;
        haptic();
        const removed = state.txLog[idx];
        const rowShell = wrap.querySelector(`[data-tx-row="${id}"]`);
        const reduced = window.DividendMotion && window.DividendMotion.prefersReduced();

        const finalize = () => {
          state.txLog = state.txLog.filter((t) => t.id !== id);
          saveJSON(STORAGE_KEYS.TX_LOG, state.txLog);
          renderTxListInPlace(null);
          showToast(`已删除「${removed.type}」记录`, {
            onUndo: () => {
              state.txLog.splice(Math.min(idx, state.txLog.length), 0, removed);
              saveJSON(STORAGE_KEYS.TX_LOG, state.txLog);
              renderTxListInPlace(removed.id);
              showToast('已恢复该笔流水');
            },
          });
        };

        if (rowShell && !reduced) {
          rowShell.classList.add('is-removing');
          setTimeout(finalize, 220);
        } else {
          finalize();
        }
      });
    });
  }

  function renderLedgerTab(targetEl = null) {
    const container = targetEl || document.getElementById('sheet-body');
    if (!container || !state.rawData) return;
    const L = state.ledger;
    const D = state.dumbbell;
    const effDivVal = D.customDividendValue !== null ? Number(D.customDividendValue) : getAutoDividendValue();

    container.innerHTML = `
      <div class="sheet-ledger-stack">
      <div class="card">
        <div class="card-header">
          <div>
            <h2 class="card-title">20 份分层仓位账本</h2>
            <p class="card-subtitle">点 ＋/− 即时生效自动保存，无需反复点确定</p>
          </div>
          <span class="fib-auto-pill num" id="ledger-unit-size-pill"></span>
        </div>

        <div class="units-visual-grid" id="ledger-grid" aria-label="20份仓位状态网格"></div>
        <div class="chart-legend" id="ledger-legend" style="margin-bottom:12px"></div>

        <div class="grid-2-compact" style="margin-bottom:12px">
          <div class="stepper-card">
            <div class="stepper-head"><span>核心底仓</span><span class="kpi-sub">上限 12 份</span></div>
            <div class="stepper-control">
              <button class="stepper-btn" id="step-core-minus" type="button" aria-label="减少1份核心底仓">−</button>
              <span class="stepper-val num" id="val-core-held">${L.coreHeld}</span>
              <button class="stepper-btn" id="step-core-plus" type="button" aria-label="增加1份核心底仓">+</button>
            </div>
          </div>
          <div class="stepper-card">
            <div class="stepper-head"><span>卫星波段</span><span class="kpi-sub">上限 8 份</span></div>
            <div class="stepper-control">
              <button class="stepper-btn" id="step-sat-minus" type="button" aria-label="减少1份卫星波段">−</button>
              <span class="stepper-val num" id="val-sat-held">${L.satHeld}</span>
              <button class="stepper-btn" id="step-sat-plus" type="button" aria-label="增加1份卫星波段">+</button>
            </div>
          </div>
        </div>

        <div class="card-subtle" id="ledger-advice-box" style="margin-bottom:12px"></div>

        <div class="form-grid">
          <div class="form-field full">
            <label class="form-label" for="in-budget">红利总预算资金（元，自动等分 20 份）</label>
            <input class="form-input" id="in-budget" type="number" step="1000" min="0" value="${L.totalBudget}">
          </div>
          <div class="form-field">
            <label class="form-label" for="in-cost">持仓均价 (元/份)</label>
            <input class="form-input" id="in-cost" type="number" step="0.001" min="0" value="${L.avgCost}">
          </div>
          <div class="form-field">
            <label class="form-label" for="in-ytd-div">年度累计分红 (元)</label>
            <input class="form-input" id="in-ytd-div" type="number" step="100" min="0" value="${L.ytdDividend}">
          </div>
        </div>
      </div>

      <div class="card">
        <div class="card-header">
          <div>
            <h3 class="card-title">80/20 红利—科创哑铃再平衡 ${renderInfoBtn('dumbbell')}</h3>
            <p class="card-subtitle">红利端默认按上方 20 份账本自动折算，也可手动微调</p>
          </div>
        </div>
        ${renderInfoTray('dumbbell')}
        <div class="form-grid" style="margin-bottom:10px">
          <div class="form-field">
            <label class="form-label" id="lbl-dumb-div" for="in-dumb-div"></label>
            <input class="form-input" id="in-dumb-div" type="number" step="1000" min="0" value="${effDivVal}">
          </div>
          <div class="form-field">
            <label class="form-label" for="in-dumb-tech">科创/科技端市值 (元)</label>
            <input class="form-input" id="in-dumb-tech" type="number" step="1000" min="0" value="${D.techValue}">
          </div>
        </div>
        <div class="card-subtle" id="dumbbell-result-box" style="font-size:12.5px;line-height:1.6"></div>
      </div>

      <div class="card">
        <div class="card-header" style="margin-bottom:10px">
          <div>
            <h3 class="card-title">调仓与分红流水</h3>
            <p class="card-subtitle">所有删改均支持 5 秒内一键撤销</p>
          </div>
          <button class="btn btn-sm ${state.txFormOpen ? '' : 'btn-primary'}" id="btn-toggle-tx-form" type="button">
            ${state.txFormOpen ? '收起' : '＋ 记一笔'}
          </button>
        </div>

        <div class="collapsible-tray ${state.txFormOpen ? 'open' : ''}" id="tx-form-tray" style="margin-bottom:${state.txFormOpen ? '12px' : '0'}">
          <div class="collapsible-inner">
            <form id="form-tx" class="form-grid card-subtle">
              <div class="form-field">
                <label class="form-label" for="tx-type">类型</label>
                <select class="form-select" id="tx-type">
                  <option value="买入核心">买入核心</option>
                  <option value="买入卫星">买入卫星</option>
                  <option value="止盈卫星">止盈卫星</option>
                  <option value="现金分红">现金分红</option>
                </select>
              </div>
              <div class="form-field">
                <label class="form-label" for="tx-amount">金额 (元)</label>
                <input class="form-input" id="tx-amount" type="number" placeholder="如 10000" required>
              </div>
              <div class="form-field full">
                <label class="form-label" for="tx-note">备注（可选）</label>
                <input class="form-input" id="tx-note" type="text" placeholder="如：战术过热，卫星止盈落袋">
              </div>
              <div class="form-field full">
                <button class="btn btn-primary" type="submit">保存这笔记录</button>
              </div>
            </form>
          </div>
        </div>

        <div class="guardrail-list" id="tx-list-wrap"></div>
      </div>
      </div>
    `;

    bindCommonInteractions(container);
    updateLedgerLiveInPlace(null);
    renderTxListInPlace(null);

    const animateBump = (el, dir) => {
      if (!el || (window.DividendMotion && window.DividendMotion.prefersReduced())) return;
      el.classList.remove('bump-up', 'bump-down');
      void el.offsetWidth;
      el.classList.add(dir > 0 ? 'bump-up' : 'bump-down');
    };

    const bindStep = (id, key, delta, min, max) => {
      const btn = document.getElementById(id);
      if (!btn) return;
      btn.addEventListener('click', () => {
        const prev = state.ledger[key];
        const next = Math.max(min, Math.min(max, prev + delta));
        if (next === prev) return;
        haptic();
        state.ledger[key] = next;
        state._ledgerChangedInSheet = true;
        saveJSON(STORAGE_KEYS.LEDGER, state.ledger);
        if (state.dumbbell.customDividendValue === null) {
          const divIn = document.getElementById('in-dumb-div');
          if (divIn) divIn.value = getAutoDividendValue();
        }
        const changedCell = key === 'coreHeld' ? Math.max(prev, next) : 12 + Math.max(prev, next);
        updateLedgerLiveInPlace(changedCell);
        animateBump(document.getElementById(key === 'coreHeld' ? 'val-core-held' : 'val-sat-held'), delta);
        showToast(`${key === 'coreHeld' ? '核心底仓' : '卫星波段'}已调至 ${next} 份`, {
          onUndo: () => {
            state.ledger[key] = prev;
            state._ledgerChangedInSheet = true;
            saveJSON(STORAGE_KEYS.LEDGER, state.ledger);
            if (state.dumbbell.customDividendValue === null) {
              const divIn = document.getElementById('in-dumb-div');
              if (divIn) divIn.value = getAutoDividendValue();
            }
            updateLedgerLiveInPlace(changedCell);
            animateBump(document.getElementById(key === 'coreHeld' ? 'val-core-held' : 'val-sat-held'), -delta);
          },
        });
      });
    };
    bindStep('step-core-minus', 'coreHeld', -1, 0, 12);
    bindStep('step-core-plus', 'coreHeld', 1, 0, 12);
    bindStep('step-sat-minus', 'satHeld', -1, 0, 8);
    bindStep('step-sat-plus', 'satHeld', 1, 0, 8);

    document.getElementById('in-budget').addEventListener('input', (e) => {
      state.ledger.totalBudget = Math.max(0, Number(e.target.value) || 0);
      saveJSON(STORAGE_KEYS.LEDGER, state.ledger);
      if (state.dumbbell.customDividendValue === null) {
        const divIn = document.getElementById('in-dumb-div');
        if (divIn) divIn.value = getAutoDividendValue();
      }
      updateLedgerLiveInPlace(null);
    });
    document.getElementById('in-cost').addEventListener('input', (e) => {
      state.ledger.avgCost = Math.max(0, Number(e.target.value) || 0);
      saveJSON(STORAGE_KEYS.LEDGER, state.ledger);
    });
    document.getElementById('in-ytd-div').addEventListener('input', (e) => {
      state.ledger.ytdDividend = Math.max(0, Number(e.target.value) || 0);
      saveJSON(STORAGE_KEYS.LEDGER, state.ledger);
    });

    document.getElementById('in-dumb-div').addEventListener('input', (e) => {
      const v = Number(e.target.value);
      state.dumbbell.customDividendValue = Number.isFinite(v) && v >= 0 ? v : null;
      saveJSON(STORAGE_KEYS.DUMBBELL, state.dumbbell);
      updateLedgerLiveInPlace(null);
    });
    document.getElementById('in-dumb-tech').addEventListener('input', (e) => {
      state.dumbbell.techValue = Math.max(0, Number(e.target.value) || 0);
      saveJSON(STORAGE_KEYS.DUMBBELL, state.dumbbell);
      updateLedgerLiveInPlace(null);
    });

    // 原地平滑展开/收起「＋ 记一笔」表单（绝不重绘账本！）
    const toggleTxBtn = document.getElementById('btn-toggle-tx-form');
    const txTray = document.getElementById('tx-form-tray');
    toggleTxBtn.addEventListener('click', () => {
      haptic();
      state.txFormOpen = !state.txFormOpen;
      txTray.classList.toggle('open', state.txFormOpen);
      txTray.style.marginBottom = state.txFormOpen ? '12px' : '0';
      toggleTxBtn.textContent = state.txFormOpen ? '收起' : '＋ 记一笔';
      toggleTxBtn.classList.toggle('btn-primary', !state.txFormOpen);
      if (state.txFormOpen) {
        setTimeout(() => {
          const amt = document.getElementById('tx-amount');
          if (amt) amt.focus({ preventScroll: true });
        }, 160);
      }
    });

    document.getElementById('form-tx').addEventListener('submit', (e) => {
      e.preventDefault();
      const amountIn = document.getElementById('tx-amount');
      const noteIn = document.getElementById('tx-note');
      const amount = Number(amountIn.value);
      if (!amount || amount <= 0) return;
      haptic();
      const entry = {
        id: Date.now(),
        date: new Date().toISOString().slice(0, 10),
        type: document.getElementById('tx-type').value,
        amount,
        note: noteIn.value.trim(),
      };
      state.txLog.unshift(entry);
      saveJSON(STORAGE_KEYS.TX_LOG, state.txLog);

      amountIn.value = '';
      noteIn.value = '';
      state.txFormOpen = false;
      txTray.classList.remove('open');
      txTray.style.marginBottom = '0';
      toggleTxBtn.textContent = '＋ 记一笔';
      toggleTxBtn.classList.add('btn-primary');

      renderTxListInPlace(entry.id);
      showToast('已记入流水', {
        onUndo: () => {
          state.txLog = state.txLog.filter((t) => t.id !== entry.id);
          saveJSON(STORAGE_KEYS.TX_LOG, state.txLog);
          renderTxListInPlace(null);
        },
      });
    });
  }

  function updateLedgerLiveInPlace(changedCellIdx = null) {
    const eff = getEffectiveViewData();
    const { directive, temp } = eff;
    const L = state.ledger;
    const D = state.dumbbell;
    const unitSize = (Number(L.totalBudget) || 0) / 20;
    const curTotal = Number(L.coreHeld) + Number(L.satHeld);
    const diffCore = directive.recommended_core_units - Number(L.coreHeld);
    const diffSat = directive.recommended_sat_units - Number(L.satHeld);
    const maxAllowed = directive.max_allowed_units;

    const pill = document.getElementById('ledger-unit-size-pill');
    if (pill) pill.textContent = `每份 ${fmtMoney(unitSize)}`;

    const coreValEl = document.getElementById('val-core-held');
    const satValEl = document.getElementById('val-sat-held');
    if (coreValEl) coreValEl.textContent = String(L.coreHeld);
    if (satValEl) satValEl.textContent = String(L.satHeld);

    const mCore = document.getElementById('step-core-minus');
    const pCore = document.getElementById('step-core-plus');
    const mSat = document.getElementById('step-sat-minus');
    const pSat = document.getElementById('step-sat-plus');
    if (mCore) mCore.disabled = L.coreHeld <= 0;
    if (pCore) pCore.disabled = L.coreHeld >= 12;
    if (mSat) mSat.disabled = L.satHeld <= 0;
    if (pSat) pSat.disabled = L.satHeld >= 8;

    const lblDumbDiv = document.getElementById('lbl-dumb-div');
    if (lblDumbDiv) {
      lblDumbDiv.textContent = `红利端市值 ${D.customDividendValue === null ? '(已自动联动)' : '(自定义)'}`;
    }

    const gridEl = document.getElementById('ledger-grid');
    if (gridEl) {
      let html = '';
      for (let i = 1; i <= 20; i++) {
        const isCoreSlot = i <= 12;
        const k = isCoreSlot ? i : i - 12;
        const isHeld = isCoreSlot ? k <= L.coreHeld : k <= L.satHeld;
        const isTarget = isCoreSlot ? k <= directive.recommended_core_units : k <= directive.recommended_sat_units;
        const isCapped = i > maxAllowed;
        const cls = [
          'unit-cell',
          isHeld ? (isCoreSlot ? 'held-core' : 'held-sat') : '',
          !isHeld && isTarget && !isCapped ? 'target-outline' : '',
          isCapped ? 'capped' : '',
          changedCellIdx === i ? 'just-changed' : '',
        ].join(' ');
        html += `<div class="${cls}">${i}</div>`;
      }
      gridEl.innerHTML = html;
    }

    const legEl = document.getElementById('ledger-legend');
    if (legEl) {
      legEl.innerHTML = `
        <span class="legend-chip"><span class="dot" style="background:#0F4C5C"></span>核心 ${L.coreHeld}/12</span>
        <span class="legend-chip"><span class="dot" style="background:#EA580C"></span>卫星 ${L.satHeld}/8</span>
        <span class="legend-chip">总仓位 <strong class="num">${curTotal * 5}%</strong></span>
        ${maxAllowed < 20 ? '<span class="legend-chip" style="color:var(--status-warn)">斜线格为PE封顶预留</span>' : ''}
      `;
    }

    const advEl = document.getElementById('ledger-advice-box');
    if (advEl) {
      const lines = [];
      if (diffCore > 0) lines.push(`核心底仓可补足 <strong>+${diffCore} 份</strong>（${fmtMoney(diffCore * unitSize)}）`);
      else if (diffCore < 0) lines.push(`核心底仓建议减持 <strong>${Math.abs(diffCore)} 份</strong>（${fmtMoney(Math.abs(diffCore) * unitSize)}）`);
      else lines.push(`核心底仓 <strong>${L.coreHeld} 份</strong> 正合建议，继续持有收息`);

      if (diffSat > 0) lines.push(`卫星仓可逢跌加仓 <strong>+${diffSat} 份</strong>（${fmtMoney(diffSat * unitSize)}）`);
      else if (diffSat < 0) lines.push(`卫星仓建议逢高止盈 <strong>${Math.abs(diffSat)} 份</strong>（${fmtMoney(Math.abs(diffSat) * unitSize)}）`);
      else lines.push(`卫星仓 <strong>${L.satHeld} 份</strong> 已与当前战术信号对齐`);

      const needAlign = diffCore !== 0 || diffSat !== 0;
      advEl.innerHTML = `
        <div style="font-size:12.5px;line-height:1.6">
          <div>• ${lines[0]}</div>
          <div>• ${lines[1]}</div>
        </div>
        ${
          needAlign
            ? `<div style="margin-top:9px">
                 <button class="btn btn-sm btn-accent" id="btn-align-units" type="button">按今日建议一键对齐并记流水</button>
               </div>`
            : ''
        }`;

      const alignBtn = document.getElementById('btn-align-units');
      if (alignBtn) {
        alignBtn.addEventListener('click', () => {
          haptic();
          const prevCore = state.ledger.coreHeld;
          const prevSat = state.ledger.satHeld;
          const prevLog = state.txLog.slice();

          state.ledger.coreHeld = directive.recommended_core_units;
          state.ledger.satHeld = directive.recommended_sat_units;
          state._ledgerChangedInSheet = true;
          saveJSON(STORAGE_KEYS.LEDGER, state.ledger);
          if (state.dumbbell.customDividendValue === null) {
            const divIn = document.getElementById('in-dumb-div');
            if (divIn) divIn.value = getAutoDividendValue();
          }

          const totalDiffUnits = Math.abs(diffCore) + Math.abs(diffSat);
          const actionLabel = diffSat < 0 ? '止盈卫星' : diffSat > 0 ? '买入卫星' : diffCore > 0 ? '买入核心' : '调整底仓';
          const newEntry = {
            id: Date.now(),
            date: new Date().toISOString().slice(0, 10),
            type: actionLabel,
            amount: Math.round(totalDiffUnits * unitSize),
            note: `按温度 ${temp.total}°（战略${temp.strategic}°/战术${temp.tactical}°）一键对齐至核心${directive.recommended_core_units}份+卫星${directive.recommended_sat_units}份`,
          };
          state.txLog.unshift(newEntry);
          saveJSON(STORAGE_KEYS.TX_LOG, state.txLog);

          updateLedgerLiveInPlace(null);
          renderTxListInPlace(newEntry.id);
          showToast('已按建议对齐仓位并记入流水', {
            onUndo: () => {
              state.ledger.coreHeld = prevCore;
              state.ledger.satHeld = prevSat;
              state.txLog = prevLog;
              state._ledgerChangedInSheet = true;
              saveJSON(STORAGE_KEYS.LEDGER, state.ledger);
              saveJSON(STORAGE_KEYS.TX_LOG, state.txLog);
              if (state.dumbbell.customDividendValue === null) {
                const divIn = document.getElementById('in-dumb-div');
                if (divIn) divIn.value = getAutoDividendValue();
              }
              updateLedgerLiveInPlace(null);
              renderTxListInPlace(null);
              showToast('已撤销一键对齐');
            },
          });
        });
      }
    }

    const dumbEl = document.getElementById('dumbbell-result-box');
    if (dumbEl) {
      const divVal = D.customDividendValue !== null ? Number(D.customDividendValue) : getAutoDividendValue();
      const techVal = Number(D.techValue) || 0;
      const tot = divVal + techVal;
      const divPct = tot > 0 ? (divVal / tot) * 100 : 80;
      const techPct = tot > 0 ? (techVal / tot) * 100 : 20;
      const deltaDiv = tot * 0.8 - divVal;

      dumbEl.innerHTML = `
        <div>当前比例：<strong class="num">红利 ${divPct.toFixed(1)}% / 科技 ${techPct.toFixed(1)}%</strong>（合计 ${fmtMoney(tot)}）</div>
        <div>
          月初再平衡：
          ${
            Math.abs(deltaDiv) < 500
              ? '<strong style="color:var(--status-ok)">偏离小于 ¥500，本月无需操作</strong>'
              : deltaDiv < 0
              ? `<strong style="color:#EA580C">止盈红利 ${fmtMoney(Math.abs(deltaDiv))} → 补仓科创/科技</strong>`
              : `<strong style="color:#0D9488">止盈科技 ${fmtMoney(deltaDiv)} → 回补红利至 80%</strong>`
          }
        </div>
        ${
          D.customDividendValue !== null
            ? `<div style="margin-top:6px"><button class="btn btn-sm" id="btn-resync-dumb" type="button">恢复联动 20 份账本 (${fmtMoney(getAutoDividendValue())})</button></div>`
            : ''
        }`;

      const resyncBtn = document.getElementById('btn-resync-dumb');
      if (resyncBtn) {
        resyncBtn.addEventListener('click', () => {
          haptic();
          state.dumbbell.customDividendValue = null;
          saveJSON(STORAGE_KEYS.DUMBBELL, state.dumbbell);
          const divIn = document.getElementById('in-dumb-div');
          if (divIn) divIn.value = getAutoDividendValue();
          updateLedgerLiveInPlace(null);
        });
      }
    }
  }

  // ---------------- Two-Phase Spring Bottom Sheet (with 1:1 Swipe) ----------------
  function openUpdateSheet(tabName = 'update') {
    haptic();
    state.activeSheetTab = tabName;
    state.sheetOpen = true;
    state.pendingBackupData = null;

    const backdrop = document.getElementById('update-sheet-backdrop');
    const sheet = document.getElementById('update-sheet');
    if (sheet) sheet.classList.toggle('bottom-sheet-tall', tabName === 'ledger');
    backdrop.setAttribute('aria-hidden', 'false');
    backdrop.classList.add('is-open');
    document.body.style.overflow = 'hidden';

    renderSheetTabs(true);
    renderSheetBody(false);
    // Double rAF guarantees layout width is measured cleanly for the sliding sheet-tab thumb
    requestAnimationFrame(() => {
      if (window.DividendMotion) window.DividendMotion.syncSegmentedThumb(document.getElementById('sheet-tabs'), true);
    });
  }

  function closeUpdateSheet() {
    if (!state.sheetOpen) return;
    state.sheetOpen = false;
    state.pendingBackupData = null;

    const backdrop = document.getElementById('update-sheet-backdrop');
    backdrop.classList.remove('is-open');
    backdrop.setAttribute('aria-hidden', 'true');
    document.body.style.overflow = '';

    if (state.pendingSilentRefresh) {
      state.pendingSilentRefresh = false;
      state._themeChangedInSheet = false;
      state._ledgerChangedInSheet = false;
      updateHeaderMeta();
      renderActiveTab(true);
    } else if (state._themeChangedInSheet) {
      state._themeChangedInSheet = false;
      state._ledgerChangedInSheet = false;
      renderActiveTab(false);
    } else if (state._ledgerChangedInSheet) {
      state._ledgerChangedInSheet = false;
      if (state.activeTab === 'gauge') renderGaugeTab(false);
    }
  }

  function renderSheetTabs(immediate = false) {
    document.querySelectorAll('[data-sheet-tab]').forEach((btn) => {
      btn.classList.toggle('active', btn.getAttribute('data-sheet-tab') === state.activeSheetTab);
    });
    const sheet = document.getElementById('update-sheet');
    if (sheet) sheet.classList.toggle('bottom-sheet-tall', state.activeSheetTab === 'ledger');
    const subMap = {
      update: '工作日 18:30 自动更新，也可随时手动校准',
      ledger: '20 份分层仓位、80/20 哑铃与调仓流水（自动保存）',
      prefs: '深色外观、双轴投资风格与手机端远程采集',
      backup: '个人账本换机备份与最新云端数据源状态',
    };
    const subEl = document.getElementById('sheet-subtitle');
    if (subEl && subMap[state.activeSheetTab]) subEl.textContent = subMap[state.activeSheetTab];
    if (window.DividendMotion) {
      window.DividendMotion.syncSegmentedThumb(document.getElementById('sheet-tabs'), immediate);
    }
  }

  function humanizeSourceStatus(key, info) {
    const names = {
      csindex_valuation: '中证官方估值（股息率2 / 市盈率2）',
      bond_yields: '中美国债收益率曲线（10Y / 30Y）',
      etf_hfq_ohlc: '515080 后复权日线（全收益基准）',
      seesaw_indices: '跷跷板对手盘与成交拥挤度',
      indices_risk_metrics: '七大红利指数夏普/索提诺/卡玛比率',
      constituents_100: 'A+H 红利核心成分股与排雷体检',
      soe_constituents: 'A+H 纯净国央企红利池与 AH 实时比价',
      manual_override: '云端手动校准参数',
    };
    const title = names[key] || info.source || key;
    if (info.ok) return { ok: true, title, desc: info.msg };
    return { ok: false, title, desc: '本次未拉取到最新值，系统已自动沿用上期可靠数据' };
  }

  function renderSheetBody(animatePane = true) {
    const body = document.getElementById('sheet-body');
    if (!body || !state.rawData) return;
    const eff = getEffectiveViewData();
    const { inputs, raw, ohlc, isManual } = eff;
    const lastPrice = ohlc[ohlc.length - 1].close;
    const repo = raw.meta.repo || 'ppqaf/china-dividend-temp-pwa';
    const cn30Val = Number.isFinite(Number(inputs.cn30y)) ? Number(inputs.cn30y) : Math.round((Number(inputs.cn10y) + 0.36) * 100) / 100;

    if (animatePane) {
      body.classList.remove('sheet-pane-enter');
      requestAnimationFrame(() => body.classList.add('sheet-pane-enter'));
    }

    if (state.activeSheetTab === 'update') {
      const advFieldsHtml = `
        <div class="form-grid">
          <div class="form-field">
            <label class="form-label" for="cal-date">数据日期</label>
            <input class="form-input" id="cal-date" type="date" value="${esc(inputs.date)}">
          </div>
          <div class="form-field">
            <label class="form-label" for="cal-price">515080 后复权价</label>
            <input class="form-input" id="cal-price" type="number" step="0.0001" value="${lastPrice.toFixed(4)}">
          </div>
          <div class="form-field">
            <label class="form-label" for="cal-cn30y">30Y超长国债 (%)</label>
            <input class="form-input" id="cal-cn30y" type="number" step="0.01" value="${cn30Val.toFixed(2)}">
          </div>
          <div class="form-field">
            <label class="form-label" for="cal-pb">市净率 PB</label>
            <input class="form-input" id="cal-pb" type="number" step="0.01" value="${inputs.pb}">
          </div>
          <div class="form-field">
            <label class="form-label" for="cal-crowd">量价综合拥挤 (%)</label>
            <input class="form-input" id="cal-crowd" type="number" step="0.1" min="0" max="100" value="${inputs.composite_crowding}">
          </div>
          <div class="form-field">
            <label class="form-label" for="cal-ex40">40日超额收益 (%)</label>
            <input class="form-input" id="cal-ex40" type="number" step="0.1" value="${inputs.excess_40d}">
          </div>
          <div class="form-field">
            <label class="form-label" for="cal-tmt">TMT 成交占比 (%)</label>
            <input class="form-input" id="cal-tmt" type="number" step="0.1" value="${inputs.tmt_share}">
          </div>
          <div class="form-field full">
            <label class="form-label" for="cal-macro">外置宏观滤网状态</label>
            <select class="form-select" id="cal-macro">
              <option value="green" ${inputs.macro.status === 'green' ? 'selected' : ''}>绿灯 · 象限Ⅲ顺风（利率下行）</option>
              <option value="yellow" ${inputs.macro.status === 'yellow' ? 'selected' : ''}>黄灯 · 震荡分化</option>
              <option value="red" ${inputs.macro.status === 'red' ? 'selected' : ''}>红灯 · 熊市初期/信用紧缩</option>
            </select>
          </div>
        </div>`;

      body.innerHTML = `
        <div class="card-subtle" style="display:flex;flex-direction:column;gap:9px">
          <div style="font-size:12.5px;color:var(--ink-secondary)">
            最新云端同步：<strong style="color:var(--ink-primary)">${esc(raw.meta.trade_date)}</strong>（工作日 18:30 自动采集）
          </div>
          <div class="btn-row">
            <button class="btn btn-primary" id="btn-pull-json" type="button">立即同步云端数据</button>
            <a class="btn" href="https://github.com/${esc(repo)}/actions/workflows/update-data.yml" target="_blank" rel="noopener">云端采集页</a>
          </div>
        </div>

        <form id="form-manual-cal" style="display:flex;flex-direction:column;gap:10px">
          <div style="font-size:13.5px;font-weight:700">手动快速校准（改完立刻重算温度）</div>
          <div class="form-grid">
            <div class="form-field">
              <label class="form-label" for="cal-dy2">股息率2 (%)</label>
              <input class="form-input" id="cal-dy2" type="number" step="0.01" value="${inputs.dy2}">
            </div>
            <div class="form-field">
              <label class="form-label" for="cal-cn10y">10Y国债 (%)</label>
              <input class="form-input" id="cal-cn10y" type="number" step="0.01" value="${inputs.cn10y}">
            </div>
            <div class="form-field">
              <label class="form-label" for="cal-pe">PE-TTM (市盈率2)</label>
              <input class="form-input" id="cal-pe" type="number" step="0.01" value="${inputs.pe_ttm}">
            </div>
            <div class="form-field">
              <label class="form-label" for="cal-turn">成交占比分位 (%)</label>
              <input class="form-input" id="cal-turn" type="number" step="0.1" min="0" max="100" value="${inputs.turnover_pct_3y}">
            </div>
          </div>

          ${renderDisclosure('sheet_adv_cal', '展开更多高级指标', '30Y国债 · PB · 综合拥挤度 · 40日超额 · 515080价格 · 宏观滤网', advFieldsHtml)}

          <button class="btn btn-accent" type="submit">保存校准并即时重算</button>
          ${
            isManual
              ? '<button class="btn btn-muted-danger" id="btn-sheet-reset" type="button">放弃手动校准，恢复云端数据</button>'
              : ''
          }
        </form>
      `;

      bindCommonInteractions(body);

      document.getElementById('btn-pull-json').addEventListener('click', async () => {
        closeUpdateSheet();
        await loadDashboardData('manual');
      });

      document.getElementById('form-manual-cal').addEventListener('submit', (e) => {
        e.preventDefault();
        haptic();
        const prev = state.manualOverride;
        state.manualOverride = {
          date: document.getElementById('cal-date').value || inputs.date,
          latest_price: Number(document.getElementById('cal-price').value),
          dy2: Number(document.getElementById('cal-dy2').value),
          cn10y: Number(document.getElementById('cal-cn10y').value),
          cn30y: Number(document.getElementById('cal-cn30y').value),
          pe_ttm: Number(document.getElementById('cal-pe').value),
          pb: Number(document.getElementById('cal-pb').value),
          turnover_pct_3y: Number(document.getElementById('cal-turn').value),
          composite_crowding: Number(document.getElementById('cal-crowd').value),
          excess_40d: Number(document.getElementById('cal-ex40').value),
          tmt_share: Number(document.getElementById('cal-tmt').value),
          macro_status: document.getElementById('cal-macro').value,
        };
        saveJSON(STORAGE_KEYS.MANUAL_OVERRIDE, state.manualOverride);
        updateHeaderMeta();
        closeUpdateSheet();
        renderActiveTab(true);
        showToast('已应用手动校准并重算温度', {
          onUndo: () => {
            state.manualOverride = prev;
            saveJSON(STORAGE_KEYS.MANUAL_OVERRIDE, prev);
            updateHeaderMeta();
            renderActiveTab(true);
            showToast('已撤销手动校准');
          },
        });
      });

      const resetBtn = document.getElementById('btn-sheet-reset');
      if (resetBtn) {
        resetBtn.addEventListener('click', () => {
          closeUpdateSheet();
          resetManualOverrideWithUndo();
        });
      }
    } else if (state.activeSheetTab === 'ledger') {
      renderLedgerTab(body);
    } else if (state.activeSheetTab === 'prefs') {
      const savedPat = localStorage.getItem(STORAGE_KEYS.GH_PAT) || '';
      const isDark = getTheme() === 'dark';

      const patInnerHtml = `
        <div style="display:flex;flex-direction:column;gap:9px">
          <div style="font-size:12px;color:var(--ink-secondary);line-height:1.5">
            填入仅具备该仓库 <code>Actions 写权限</code> 的 GitHub Token（仅存本机浏览器，不上传第三方），即可直接在这里远程触发云端采集。
          </div>
          <input class="form-input" id="in-gh-pat" type="password" placeholder="github_pat_..." value="${esc(savedPat)}">
          <div class="btn-row">
            <button class="btn btn-accent btn-sm" id="btn-trigger-gha" type="button">触发云端立即抓取</button>
            <button class="btn btn-sm" id="btn-save-pat" type="button">保存 Token</button>
          </div>
        </div>`;

      body.innerHTML = `
        <div class="card-subtle" style="display:flex;flex-direction:column;gap:14px">
          <div class="toggle-row">
            <div>
              <div style="font-weight:700">深色外观</div>
              <div class="kpi-sub">夜间看盘更护眼，随时可切回浅色</div>
            </div>
            <label class="switch">
              <input type="checkbox" id="pref-dark-mode" ${isDark ? 'checked' : ''}>
              <span class="slider"></span>
            </label>
          </div>

          <div style="border-top:1px solid var(--border);padding-top:12px">
            <div style="font-weight:700;font-size:13.5px;margin-bottom:4px">投资风格（双轴权重）</div>
            <div class="kpi-sub" style="margin-bottom:8px">长期收息选 60/40，兼顾波段止盈选 50/50</div>
            <div class="segmented" id="seg-pref-weight" style="width:100%;display:grid;grid-template-columns:1fr 1fr">
              <button class="seg-btn ${state.weightMode === '50_50' ? 'active' : ''}" data-pref-weight="50_50" type="button">均衡 50/50</button>
              <button class="seg-btn ${state.weightMode === '60_40' ? 'active' : ''}" data-pref-weight="60_40" type="button">纯收息 60/40</button>
            </div>
          </div>
        </div>

        ${renderDisclosure('pref_gha_remote', '高级：手机端远程触发云端采集', savedPat ? '已配置本机 Token，可一键远程触发' : '可选配置，不配置也可直接去 Actions 页面触发', patInnerHtml)}
      `;

      bindCommonInteractions(body);

      document.getElementById('pref-dark-mode').addEventListener('change', (e) => {
        haptic();
        state._themeChangedInSheet = true;
        applyTheme(e.target.checked ? 'dark' : 'light', true, true);
      });

      const segWeight = document.getElementById('seg-pref-weight');
      body.querySelectorAll('[data-pref-weight]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const nextW = btn.getAttribute('data-pref-weight');
          if (nextW === state.weightMode) return;
          haptic();
          state.weightMode = nextW;
          localStorage.setItem(STORAGE_KEYS.WEIGHT_MODE, nextW);
          body.querySelectorAll('[data-pref-weight]').forEach((b) => {
            b.classList.toggle('active', b.getAttribute('data-pref-weight') === nextW);
          });
          if (window.DividendMotion) window.DividendMotion.syncSegmentedThumb(segWeight, false);
          renderActiveTab(true);
          showToast(nextW === '60_40' ? '已切换为纯收息偏好 (60/40)' : '已切换为均衡模式 (50/50)');
        });
      });

      const savePatBtn = document.getElementById('btn-save-pat');
      if (savePatBtn) {
        savePatBtn.addEventListener('click', () => {
          const v = document.getElementById('in-gh-pat').value.trim();
          const prev = localStorage.getItem(STORAGE_KEYS.GH_PAT) || '';
          if (v) {
            localStorage.setItem(STORAGE_KEYS.GH_PAT, v);
            showToast('Token 已保存在本机');
          } else {
            localStorage.removeItem(STORAGE_KEYS.GH_PAT);
            showToast('已清除本机 Token', {
              onUndo: () => {
                if (prev) localStorage.setItem(STORAGE_KEYS.GH_PAT, prev);
              },
            });
          }
        });
      }

      const trigBtn = document.getElementById('btn-trigger-gha');
      if (trigBtn) {
        trigBtn.addEventListener('click', async () => {
          const pat = document.getElementById('in-gh-pat').value.trim();
          if (!pat) {
            showToast('请先填入 Token，或切回「更新数据」打开云端采集页');
            return;
          }
          localStorage.setItem(STORAGE_KEYS.GH_PAT, pat);
          try {
            const resp = await fetch(`https://api.github.com/repos/${repo}/actions/workflows/update-data.yml/dispatches`, {
              method: 'POST',
              headers: {
                Accept: 'application/vnd.github+json',
                Authorization: `Bearer ${pat}`,
                'X-GitHub-Api-Version': '2022-11-28',
              },
              body: JSON.stringify({ ref: 'main' }),
            });
            if (resp.status === 204) {
              closeUpdateSheet();
              showToast('已触发云端采集，约 50 秒后点顶栏刷新获取最新数据', { duration: 4500 });
            } else {
              showToast(`触发未通过 (${resp.status})，请检查 Token 权限`);
            }
          } catch {
            showToast('网络请求失败，请稍后重试');
          }
        });
      }
    } else {
      const srcStatus = raw.meta.source_status || {};
      const statusHtml = Object.entries(srcStatus)
        .map(([k, info]) => {
          const h = humanizeSourceStatus(k, info);
          return `
            <div class="guardrail-item">
              <span class="guardrail-badge ${h.ok ? 'sev-ok' : 'sev-warn'}">${h.ok ? '已同步' : '已兜底'}</span>
              <div>
                <div class="guardrail-title">${esc(h.title)}</div>
                <div class="guardrail-desc">${esc(h.desc)}</div>
              </div>
            </div>`;
        })
        .join('');

      const confirmHtml = state.pendingBackupData
        ? `<div class="inline-confirm">
             <div><strong>确认导入备份？</strong>将覆盖当前设备的 20 份账本、流水与校准参数（导入后仍可 5 秒内撤销）。</div>
             <div class="btn-row">
               <button class="btn btn-primary btn-sm" id="btn-confirm-import" type="button">确认覆盖恢复</button>
               <button class="btn btn-sm" id="btn-cancel-import" type="button">取消</button>
             </div>
           </div>`
        : '';

      body.innerHTML = `
        <div class="card-subtle" style="display:flex;flex-direction:column;gap:9px">
          <div style="font-size:13.5px;font-weight:700">个人数据备份与换机恢复</div>
          <div style="font-size:12px;color:var(--ink-secondary)">完整保存你的 20 份账本、哑铃配置、流水与校准参数。</div>
          <div class="btn-row">
            <button class="btn btn-primary" id="btn-export-backup" type="button">导出备份文件</button>
            <label class="btn" style="cursor:pointer">
              选择文件恢复
              <input id="in-import-backup" type="file" accept=".json,application/json" style="display:none">
            </label>
          </div>
          ${confirmHtml}
        </div>

        <div style="font-size:13.5px;font-weight:700">最近一次云端采集状态</div>
        <div class="guardrail-list">${statusHtml}</div>
      `;

      document.getElementById('btn-export-backup').addEventListener('click', () => {
        haptic();
        const bundle = {
          exported_at: new Date().toISOString(),
          weightMode: state.weightMode,
          manualOverride: state.manualOverride,
          ledger: state.ledger,
          dumbbell: state.dumbbell,
          txLog: state.txLog,
        };
        const blob = new Blob([JSON.stringify(bundle, null, 2)], { type: 'application/json' });
        const a = document.createElement('a');
        a.href = URL.createObjectURL(blob);
        a.download = `红利温度计备份-${new Date().toISOString().slice(0, 10)}.json`;
        a.click();
        URL.revokeObjectURL(a.href);
        showToast('备份文件已导出');
      });

      document.getElementById('in-import-backup').addEventListener('change', (e) => {
        const file = e.target.files && e.target.files[0];
        if (!file) return;
        const reader = new FileReader();
        reader.onload = () => {
          try {
            const parsed = JSON.parse(String(reader.result));
            if (!parsed || typeof parsed !== 'object') throw new Error('invalid');
            state.pendingBackupData = parsed;
            renderSheetBody(false);
          } catch {
            showToast('该文件不是有效的备份 JSON');
          }
        };
        reader.readAsText(file);
      });

      const confirmBtn = document.getElementById('btn-confirm-import');
      if (confirmBtn) {
        confirmBtn.addEventListener('click', () => {
          haptic();
          const parsed = state.pendingBackupData;
          if (!parsed) return;
          const snapshot = {
            ledger: { ...state.ledger },
            dumbbell: { ...state.dumbbell },
            txLog: state.txLog.slice(),
            manualOverride: state.manualOverride,
          };
          if (parsed.ledger) { state.ledger = parsed.ledger; saveJSON(STORAGE_KEYS.LEDGER, state.ledger); }
          if (parsed.dumbbell) { state.dumbbell = normalizeDumbbell(parsed.dumbbell); saveJSON(STORAGE_KEYS.DUMBBELL, state.dumbbell); }
          if (parsed.txLog) { state.txLog = parsed.txLog; saveJSON(STORAGE_KEYS.TX_LOG, state.txLog); }
          if ('manualOverride' in parsed) { state.manualOverride = parsed.manualOverride; saveJSON(STORAGE_KEYS.MANUAL_OVERRIDE, state.manualOverride); }
          closeUpdateSheet();
          updateHeaderMeta();
          renderActiveTab(true);
          showToast('备份已恢复', {
            onUndo: () => {
              state.ledger = snapshot.ledger;
              state.dumbbell = snapshot.dumbbell;
              state.txLog = snapshot.txLog;
              state.manualOverride = snapshot.manualOverride;
              saveJSON(STORAGE_KEYS.LEDGER, state.ledger);
              saveJSON(STORAGE_KEYS.DUMBBELL, state.dumbbell);
              saveJSON(STORAGE_KEYS.TX_LOG, state.txLog);
              saveJSON(STORAGE_KEYS.MANUAL_OVERRIDE, state.manualOverride);
              updateHeaderMeta();
              renderActiveTab(true);
              showToast('已撤销备份导入');
            },
          });
        });
      }

      const cancelBtn = document.getElementById('btn-cancel-import');
      if (cancelBtn) {
        cancelBtn.addEventListener('click', () => {
          state.pendingBackupData = null;
          renderSheetBody(false);
        });
      }
    }
  }

  // ---------------- Directional Tab Navigation + Shared Sliding Pill ----------------
  function switchTab(tabName) {
    haptic();
    if (tabName === state.activeTab) {
      window.scrollTo({
        top: 0,
        behavior: window.DividendMotion && window.DividendMotion.prefersReduced() ? 'auto' : 'smooth',
      });
      return;
    }

    const prevIdx = TAB_ORDER.indexOf(state.activeTab);
    const nextIdx = TAB_ORDER.indexOf(tabName);
    const enterClass = nextIdx > prevIdx ? 'enter-right' : 'enter-left';

    state.tabScroll[state.activeTab] = window.scrollY || 0;
    state.activeTab = tabName;

    document.querySelectorAll('.tab-view').forEach((sec) => {
      const isTarget = sec.getAttribute('data-tab') === tabName;
      sec.classList.remove('enter-right', 'enter-left', 'enter-fade');
      sec.classList.toggle('active', isTarget);
      if (isTarget) {
        void sec.offsetWidth;
        sec.classList.add(enterClass);
      }
    });

    const tabBar = document.querySelector('.tab-bar');
    document.querySelectorAll('.tab-item').forEach((btn) => {
      const isAct = btn.getAttribute('data-tab') === tabName;
      btn.classList.toggle('active', isAct);
      btn.setAttribute('aria-selected', isAct ? 'true' : 'false');
    });
    if (window.DividendMotion) window.DividendMotion.syncTabIndicator(tabBar, false);

    renderActiveTab(false);
    const savedY = state.tabScroll[tabName] || 0;
    requestAnimationFrame(() => window.scrollTo({ top: savedY, behavior: 'instant' }));
  }

  function renderActiveTab(animateGauge = false) {
    if (!state.rawData) return;
    if (state.activeTab === 'gauge') renderGaugeTab(animateGauge);
    else if (state.activeTab === 'soe') renderSoeTab();
    else if (state.activeTab === 'history') renderHistoryTab();
    else if (state.activeTab === 'seesaw') renderSeesawTab();
    else if (state.activeTab === 'fib') renderFibTab();
  }

  function bindGlobalEvents() {
    const tabBar = document.querySelector('.tab-bar');
    document.querySelectorAll('.tab-item').forEach((btn) => {
      btn.addEventListener('click', () => switchTab(btn.getAttribute('data-tab')));
    });

    if (window.DividendMotion) {
      requestAnimationFrame(() => window.DividendMotion.syncTabIndicator(tabBar, true));
      window.DividendMotion.bindSheetSwipe(
        document.getElementById('update-sheet-backdrop'),
        document.getElementById('update-sheet'),
        closeUpdateSheet
      );
    }

    document.getElementById('btn-refresh-cloud').addEventListener('click', () => loadDashboardData('manual'));
    document.getElementById('btn-open-update').addEventListener('click', () => openUpdateSheet('update'));
    document.getElementById('btn-close-sheet').addEventListener('click', closeUpdateSheet);

    document.getElementById('update-sheet-backdrop').addEventListener('click', (e) => {
      if (e.target.id === 'update-sheet-backdrop') closeUpdateSheet();
    });

    document.addEventListener('keydown', (e) => {
      if (e.key !== 'Escape') return;
      if (window.DividendConstituents && window.DividendConstituents.isAuditOpen()) {
        window.DividendConstituents.closeAudit();
      } else if (state.sheetOpen) {
        closeUpdateSheet();
      }
    });

    document.querySelectorAll('[data-sheet-tab]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const nextTab = btn.getAttribute('data-sheet-tab');
        if (nextTab === state.activeSheetTab) return;
        haptic();
        state.activeSheetTab = nextTab;
        renderSheetTabs(false);
        renderSheetBody(true);
      });
    });

    document.getElementById('toast-undo-btn').addEventListener('click', () => {
      if (typeof toastUndoHandler === 'function') {
        const fn = toastUndoHandler;
        hideToast();
        haptic();
        fn();
      }
    });

    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') {
        checkAppUpdate();
        if (Date.now() - state.lastSyncAt > 15 * 60 * 1000) {
          loadDashboardData('silent');
        }
      }
    });

    let resizeTimer = null;
    window.addEventListener('resize', () => {
      clearTimeout(resizeTimer);
      resizeTimer = setTimeout(() => {
        if (window.DividendMotion) {
          window.DividendMotion.syncTabIndicator(tabBar, true);
          document.querySelectorAll('.segmented, .sheet-tabs').forEach((el) => {
            window.DividendMotion.syncSegmentedThumb(el, true);
          });
        }
        if (!isUserEditing() && (state.activeTab === 'history' || state.activeTab === 'seesaw' || state.activeTab === 'fib')) {
          renderActiveTab(false);
        }
      }, 150);
    });
  }

  document.addEventListener('DOMContentLoaded', () => {
    initTheme();
    initIOSInstallTip();
    registerSW();
    bindGlobalEvents();
    loadDashboardData('init');
  });
})();
