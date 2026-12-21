/**
 * 中国红利指数温度仪表盘 - 主应用状态与视图控制器 (iOS PWA)
 */
(function () {
  'use strict';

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
    dividendValue: 168000,
    techValue: 32000,
  };

  const state = {
    rawData: null,
    activeTab: 'gauge',
    activeSheetTab: 'manual',
    weightMode: localStorage.getItem(STORAGE_KEYS.WEIGHT_MODE) || '50_50',
    bondChartMode: 'ratio', // 'ratio' | 'spread'
    selectedScenarioIdx: 8, // default 2026-12
    hkAfterTax: true,
    fibManual: false,
    fibScale: 'arith', // 'arith' | 'log'
    fibShowExt: true,
    fibLowIdx: null,
    fibHighIdx: null,
    manualOverride: loadJSON(STORAGE_KEYS.MANUAL_OVERRIDE, null),
    ledger: loadJSON(STORAGE_KEYS.LEDGER, DEFAULT_LEDGER),
    dumbbell: loadJSON(STORAGE_KEYS.DUMBBELL, DEFAULT_DUMBBELL),
    txLog: loadJSON(STORAGE_KEYS.TX_LOG, [
      { id: 1, date: '2026-06-30', type: '买入卫星', units: 4, amount: 40000, note: '40日超额-17.22% 极寒击球区接筹' },
      { id: 2, date: '2026-10-18', type: '现金分红', units: 0, amount: 2450, note: '515080 季度分红到账留存复投' },
    ]),
  };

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
      showToast('本地存储空间不足，请清理缓存');
    }
  }

  let toastTimer = null;
  function showToast(msg, duration = 2600) {
    const el = document.getElementById('app-toast');
    if (!el) return;
    el.textContent = msg;
    el.classList.remove('hidden');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.add('hidden'), duration);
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

  // ---------------- Theme & iOS PWA Registration ----------------
  function initTheme() {
    const saved = localStorage.getItem(STORAGE_KEYS.THEME);
    const prefersDark = window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches;
    const theme = saved || (prefersDark ? 'dark' : 'light');
    applyTheme(theme, false);
  }

  function applyTheme(theme, persist = true) {
    document.documentElement.setAttribute('data-theme', theme);
    const meta = document.getElementById('meta-theme-color');
    if (meta) meta.setAttribute('content', theme === 'dark' ? '#0D1219' : '#F6F5F0');
    const icon = document.getElementById('icon-theme');
    if (icon) {
      icon.innerHTML =
        theme === 'dark'
          ? '<circle cx="12" cy="12" r="4"/><path d="M12 2v2"/><path d="M12 20v2"/><path d="m4.93 4.93 1.41 1.41"/><path d="m17.66 17.66 1.41 1.41"/><path d="M2 12h2"/><path d="M20 12h2"/><path d="m6.34 17.66-1.41 1.41"/><path d="m19.07 4.93-1.41 1.41"/>'
          : '<path d="M12 3a6 6 0 0 0 9 9 9 9 0 1 1-9-9Z"/>';
    }
    if (persist) localStorage.setItem(STORAGE_KEYS.THEME, theme);
    if (state.rawData) renderActiveTab();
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
        banner.classList.add('hidden');
        localStorage.setItem(STORAGE_KEYS.INSTALL_DISMISSED, '1');
      });
    }
  }

  function registerSW() {
    if ('serviceWorker' in navigator) {
      navigator.serviceWorker.register('./sw.js').catch(() => {});
    }
  }

  // ---------------- Data Loading & Effective State ----------------
  async function loadDashboardData(bypassCache = false) {
    const refreshBtn = document.getElementById('btn-refresh-cloud');
    if (refreshBtn) refreshBtn.classList.add('spinning');
    try {
      const url = bypassCache ? `./data/dashboard_data.json?t=${Date.now()}` : './data/dashboard_data.json';
      const resp = await fetch(url, { cache: bypassCache ? 'no-store' : 'default' });
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      const json = await resp.json();
      state.rawData = json;
      if (state.fibLowIdx === null && json.fibonacci_auto) {
        state.fibLowIdx = json.fibonacci_auto.low_idx;
        state.fibHighIdx = json.fibonacci_auto.high_idx;
      }
      updateHeaderMeta();
      renderActiveTab();
      if (bypassCache) {
        showToast(`已同步最新云端数据（交易日 ${json.meta.trade_date}）`);
      }
    } catch (err) {
      showToast(`数据拉取失败：${err.message}`);
    } finally {
      if (refreshBtn) refreshBtn.classList.remove('spinning');
    }
  }

  /**
   * 合并云端数据与用户手机端手动校准数据，实时计算当前温度与指令
   */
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

    // If user manually supplied a newer ETF close price, append a virtual live bar for Fibonacci chart
    let ohlc = raw.daily_ohlc;
    if (ov && ov.latest_price && Number(ov.latest_price) > 0) {
      const last = ohlc[ohlc.length - 1];
      const p = Number(ov.latest_price);
      if (ov.date && ov.date > last.date) {
        ohlc = [
          ...ohlc,
          {
            date: ov.date,
            open: last.close,
            high: Math.max(last.close, p),
            low: Math.min(last.close, p),
            close: p,
            volume: last.volume,
            ma50: last.ma50,
            ma120: last.ma120,
            ma250: last.ma250,
            rsi14: last.rsi14,
          },
        ];
      } else {
        ohlc = ohlc.slice(0, -1).concat([{ ...last, close: p, high: Math.max(last.high, p), low: Math.min(last.low, p) }]);
      }
    }

    return {
      raw,
      inputs,
      temp,
      directive,
      ohlc,
      isManual: Boolean(ov),
    };
  }

  function macroStatusPreset(code, baseMacro) {
    if (code === 'red') {
      return { status: 'red', status_label: '熊市/紧缩红灯', quadrant_name: '警惕：信用紧缩或熊市初期破位', bear_market_warning: true };
    }
    if (code === 'yellow') {
      return { status: 'yellow', status_label: '震荡分化黄灯', quadrant_name: '震荡分化：通胀与利率拉锯', bear_market_warning: false };
    }
    return {
      status: 'green',
      status_label: '顺风绿灯',
      quadrant_name: baseMacro.quadrant_name || '象限Ⅲ：温和再通胀 + 利率下行',
      bear_market_warning: false,
    };
  }

  function updateHeaderMeta() {
    if (!state.rawData) return;
    const eff = getEffectiveViewData();
    const el = document.getElementById('header-updated-line');
    if (!el) return;
    const modeTag = eff.isManual ? '手动校准' : (state.rawData.meta.update_mode === 'live_actions' ? '自动同步' : '研究基线');
    el.textContent = `${eff.inputs.date} · ${modeTag}`;
  }

  // ---------------- TAB 1: 核心温度计与双轴决策卡 ----------------
  function renderGaugeTab() {
    const container = document.getElementById('gauge-content');
    if (!container || !state.rawData) return;
    const eff = getEffectiveViewData();
    const { temp, directive, inputs, raw, isManual } = eff;
    const stratBand = window.DividendEngine.getTempBand(temp.strategic);
    const tactBand = window.DividendEngine.getTempBand(temp.tactical);

    const overrideHtml = isManual
      ? `<div class="override-banner">
           <span>当前为手动校准数据（${esc(inputs.date)}），已实时重算温度</span>
           <button class="override-reset-btn" id="btn-reset-override" type="button">恢复云端</button>
         </div>`
      : '';

    const rebalHtml = raw.meta.is_rebalance_window
      ? `<div class="rebalance-notice">
           <span class="rebalance-tag">12月调样</span>
           <span>${esc(raw.meta.rebalance_note)}</span>
         </div>`
      : '';

    const factors = [
      { name: '1. 股债利率锚', weight: '占总 30%', val: temp.bond_equity, detail: `利差 ${temp.spread >= 0 ? '+' : ''}${temp.spread.toFixed(2)}pp (逆温${temp.spread_inv}°) · 比值 ${temp.ratio.toFixed(2)}x (${temp.ratio_anchor}°)` },
      { name: '2. 绝对估值锚', weight: '占总 20%', val: temp.abs_valuation, detail: `DY2 ${inputs.dy2}% (${temp.t_dy}°) · PB ${inputs.pb} (${temp.t_pb}°) · PE ${inputs.pe_ttm} (${temp.t_pe}°)` },
      { name: '3. 微观交易拥挤度', weight: '占总 30%', val: temp.crowding, detail: `成交占比3Y分位 ${inputs.turnover_pct_3y}% · 量价综合拥挤 ${inputs.composite_crowding}%` },
      { name: '4. 跷跷板相对强弱', weight: '占总 20%', val: temp.seesaw, detail: `40日超额 ${inputs.excess_40d >= 0 ? '+' : ''}${Number(inputs.excess_40d).toFixed(2)}% · 红利/双创乖离 ${inputs.seesaw_bias_temp}°` },
    ];

    const macro = inputs.macro;
    const macroSev = macro.status === 'red' ? 'sev-danger' : macro.status === 'yellow' ? 'sev-warn' : 'sev-ok';

    container.innerHTML = `
      <div class="card hero-gauge-card">
        ${overrideHtml}
        <div class="card-header" style="margin-bottom:4px">
          <div>
            <h2 class="card-title">双轴综合温度计</h2>
            <p class="card-subtitle">战略估值 ${temp.weights.strat}% × 战术交易 ${temp.weights.tact}%</p>
          </div>
          <div class="segmented" role="group" aria-label="双轴权重配比">
            <button class="seg-btn ${state.weightMode === '50_50' ? 'active' : ''}" data-weight="50_50" type="button">50/50 均衡</button>
            <button class="seg-btn ${state.weightMode === '60_40' ? 'active' : ''}" data-weight="60_40" type="button">60/40 收息</button>
          </div>
        </div>

        <div class="gauge-wrap">
          ${window.DividendCharts.renderGaugeSVG(temp)}
          <div class="gauge-legend-dots">
            <span class="legend-dot-item"><span class="dot" style="background:#0D9488"></span>战略轴 <strong class="num">${temp.strategic.toFixed(1)}°</strong></span>
            <span class="legend-dot-item"><span class="dot" style="background:#EA580C"></span>战术轴 <strong class="num">${temp.tactical.toFixed(1)}°</strong></span>
          </div>
        </div>

        <div class="grid-2-compact" style="margin-top:12px">
          <div class="axis-card">
            <div class="axis-top">
              <span class="axis-name">战略估值轴</span>
              <span class="axis-weight">${temp.weights.strat}% 权重</span>
            </div>
            <div class="axis-val-row">
              <span class="axis-temp num" style="color:${stratBand.color}">${temp.strategic.toFixed(1)}°</span>
              <span class="axis-tag" style="background:${stratBand.bg};color:${stratBand.color}">${stratBand.label.slice(0, 2)}</span>
            </div>
            <div class="progress-track">
              <div class="progress-fill" style="width:${temp.strategic}%;background:${stratBand.color}"></div>
            </div>
            <div class="axis-desc">股债锚 ${temp.bond_equity}° · 绝对估值 ${temp.abs_valuation}°</div>
          </div>

          <div class="axis-card">
            <div class="axis-top">
              <span class="axis-name">战术交易轴</span>
              <span class="axis-weight">${temp.weights.tact}% 权重</span>
            </div>
            <div class="axis-val-row">
              <span class="axis-temp num" style="color:${tactBand.color}">${temp.tactical.toFixed(1)}°</span>
              <span class="axis-tag" style="background:${tactBand.bg};color:${tactBand.color}">${tactBand.label.slice(0, 2)}</span>
            </div>
            <div class="progress-track">
              <div class="progress-fill" style="width:${temp.tactical}%;background:${tactBand.color}"></div>
            </div>
            <div class="axis-desc">拥挤度 ${temp.crowding}° · 跷跷板 ${temp.seesaw}°</div>
          </div>
        </div>

        ${rebalHtml}
      </div>

      <!-- 双轴解耦行动指令卡 -->
      <div class="card directive-card" style="border-left-color:${directive.band.color}">
        <span class="directive-regime" style="background:${directive.band.bg};color:${directive.band.color}">${esc(directive.regime)}</span>
        <h3 class="directive-headline">${esc(directive.headline)}</h3>
        <p class="directive-detail">${esc(directive.action_detail)}</p>
        <div class="unit-target-strip">
          <div class="unit-pill">
            <div class="unit-pill-label">建议核心底仓</div>
            <div class="unit-pill-val num" style="color:#0F4C5C">${directive.recommended_core_units} / 12 份</div>
          </div>
          <div class="unit-pill">
            <div class="unit-pill-label">建议卫星波段</div>
            <div class="unit-pill-val num" style="color:#EA580C">${directive.recommended_sat_units} / 8 份</div>
          </div>
          <div class="unit-pill">
            <div class="unit-pill-label">风控总上限</div>
            <div class="unit-pill-val num">${directive.max_allowed_units} / 20 份</div>
          </div>
        </div>
      </div>

      <!-- 核心读数速览 -->
      <div class="kpi-grid kpi-grid-4">
        <div class="kpi-tile">
          <div class="kpi-label"><span>股息率2 (000922)</span></div>
          <div class="kpi-value num">${Number(inputs.dy2).toFixed(2)}%</div>
          <div class="kpi-sub">近10年 ${temp.percentiles.dy_10y}% 分位</div>
        </div>
        <div class="kpi-tile">
          <div class="kpi-label"><span>红利/10Y国债</span></div>
          <div class="kpi-value num" style="color:${temp.ratio < 1 ? '#DC2626' : '#0D9488'}">${temp.ratio.toFixed(2)}x</div>
          <div class="kpi-sub">国债 ${Number(inputs.cn10y).toFixed(2)}% · 利差 +${temp.spread.toFixed(2)}pp</div>
        </div>
        <div class="kpi-tile">
          <div class="kpi-label"><span>PE-TTM / PB</span></div>
          <div class="kpi-value num">${Number(inputs.pe_ttm).toFixed(2)} / ${Number(inputs.pb).toFixed(2)}</div>
          <div class="kpi-sub">PE ${temp.percentiles.pe_10y}% · PB ${temp.percentiles.pb_10y}%</div>
        </div>
        <div class="kpi-tile">
          <div class="kpi-label"><span>成交占比 3Y 分位</span></div>
          <div class="kpi-value num" style="color:${inputs.turnover_pct_3y >= 90 ? '#EA580C' : 'inherit'}">${Number(inputs.turnover_pct_3y).toFixed(1)}%</div>
          <div class="kpi-sub">40日超额 ${Number(inputs.excess_40d) >= 0 ? '+' : ''}${Number(inputs.excess_40d).toFixed(2)}%</div>
        </div>
      </div>

      <div class="grid-2">
        <!-- 四维因子温度拆解 -->
        <div class="card">
          <div class="card-header">
            <div>
              <h3 class="card-title">四维因子温度拆解</h3>
              <p class="card-subtitle">30% : 20% : 30% : 20% 映射结构</p>
            </div>
          </div>
          <div class="factor-list">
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
                  </div>
                `;
              })
              .join('')}
          </div>
        </div>

        <!-- 三条刚性风控铁律 + 宏观外置滤网 -->
        <div class="card">
          <div class="card-header">
            <div>
              <h3 class="card-title">风控铁律与宏观滤网</h3>
              <p class="card-subtitle">独立于日频读数之外的硬性风控开关</p>
            </div>
            <span class="guardrail-badge ${macroSev}">${esc(macro.status_label)}</span>
          </div>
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
                  </div>
                `
              )
              .join('')}
            <div class="guardrail-item">
              <span class="guardrail-badge ${macroSev}">宏观</span>
              <div>
                <div class="guardrail-title">${esc(macro.quadrant_name)}</div>
                <div class="guardrail-desc">PMI ${macro.pmi} · PPI ${macro.ppi_yoy}% · M1-M2 ${macro.m1_m2_scissors}% · 10Y-1Y ${macro.term_spread_bp}bp · 美债10Y ${macro.us10y}%</div>
              </div>
            </div>
          </div>
        </div>
      </div>
    `;

    // Bind weight toggle & reset override
    container.querySelectorAll('[data-weight]').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.weightMode = btn.getAttribute('data-weight');
        localStorage.setItem(STORAGE_KEYS.WEIGHT_MODE, state.weightMode);
        renderGaugeTab();
      });
    });

    const resetBtn = document.getElementById('btn-reset-override');
    if (resetBtn) {
      resetBtn.addEventListener('click', () => {
        state.manualOverride = null;
        saveJSON(STORAGE_KEYS.MANUAL_OVERRIDE, null);
        updateHeaderMeta();
        renderActiveTab();
        showToast('已恢复云端最新数据');
      });
    }
  }

  // ---------------- TAB 2: 双轴历史走势与股债锚 ----------------
  function renderHistoryTab() {
    const container = document.getElementById('history-content');
    if (!container || !state.rawData) return;
    const raw = state.rawData;
    const scenarios = raw.historical_scenarios || [];
    const sc = scenarios[state.selectedScenarioIdx] || scenarios[scenarios.length - 1];

    container.innerHTML = `
      <div class="card">
        <div class="card-header">
          <div>
            <h2 class="card-title">双轴历史温度走势 (2015–2026)</h2>
            <p class="card-subtitle">手指左右滑动查看历史月度双轴读数（底部蓝标为12月调样月）</p>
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
            <h3 class="card-title">低利率类债定价锚</h3>
            <p class="card-subtitle">双锚合璧：比值抗低利率钝化，利差守绝对安全垫</p>
          </div>
          <div class="segmented">
            <button class="seg-btn ${state.bondChartMode === 'ratio' ? 'active' : ''}" data-bond-mode="ratio" type="button">比值 (倍)</button>
            <button class="seg-btn ${state.bondChartMode === 'spread' ? 'active' : ''}" data-bond-mode="spread" type="button">利差 (pp)</button>
          </div>
        </div>
        <div class="chart-readout" id="hist-bond-readout"></div>
        <div class="chart-container">
          <canvas class="chart-canvas" id="chart-hist-bond"></canvas>
        </div>
        <div class="chart-legend">
          <span class="legend-chip">清仓红线：比值 &lt; 1.0x</span>
          <span class="legend-chip">机会区：&gt; 1.5x</span>
          <span class="legend-chip">极值安全锚：≥ 3.0x (对应 0°)</span>
        </div>
      </div>

      <div class="card">
        <div class="card-header">
          <div>
            <h3 class="card-title">历史九大周期节点：三方案情景检验</h3>
            <p class="card-subtitle">点击时间节点，检验双轴模型如何补齐传统纯估值盲区</p>
          </div>
        </div>
        <div class="scenario-pills">
          ${scenarios
            .map(
              (s, idx) =>
                `<button class="scenario-pill ${idx === state.selectedScenarioIdx ? 'active' : ''}" data-sc-idx="${idx}" type="button">${s.date} ${esc(s.event)}</button>`
            )
            .join('')}
        </div>
        ${
          sc
            ? `
            <div class="scenario-compare-grid">
              <div class="scenario-box">
                <div class="unit-pill-label">方案A · 传统纯估值</div>
                <div class="unit-pill-val num" style="color:${window.DividendEngine.getTempColor(sc.plan_a)}">${sc.plan_a.toFixed(1)}°</div>
                <div class="kpi-sub">PE+PB+股息率</div>
              </div>
              <div class="scenario-box">
                <div class="unit-pill-label">方案B · 股债估值</div>
                <div class="unit-pill-val num" style="color:${window.DividendEngine.getTempColor(sc.plan_b)}">${sc.plan_b.toFixed(1)}°</div>
                <div class="kpi-sub">股债锚+PB+DY</div>
              </div>
              <div class="scenario-box recommended">
                <div class="unit-pill-label">方案C · 双轴推荐</div>
                <div class="unit-pill-val num" style="color:${window.DividendEngine.getTempColor(sc.plan_c)}">${sc.plan_c.toFixed(1)}°</div>
                <div class="kpi-sub">战${sc.plan_c_strat}° / 术${sc.plan_c_tact}°</div>
              </div>
            </div>
            <div class="card-subtle" style="font-size:12.5px;line-height:1.55">
              <strong>${sc.date} ${esc(sc.event)}：</strong>${esc(sc.verdict)}
            </div>
          `
            : ''
        }
      </div>
    `;

    window.DividendCharts.renderHistoryTempChart(
      document.getElementById('chart-hist-temp'),
      document.getElementById('hist-temp-readout'),
      raw.monthly_history
    );
    window.DividendCharts.renderBondAnchorChart(
      document.getElementById('chart-hist-bond'),
      document.getElementById('hist-bond-readout'),
      raw.monthly_history,
      state.bondChartMode
    );

    container.querySelectorAll('[data-bond-mode]').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.bondChartMode = btn.getAttribute('data-bond-mode');
        renderHistoryTab();
      });
    });

    container.querySelectorAll('[data-sc-idx]').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.selectedScenarioIdx = Number(btn.getAttribute('data-sc-idx'));
        renderHistoryTab();
      });
    });
  }

  // ---------------- TAB 3: 市场跷跷板与拥挤度雷达 ----------------
  function renderSeesawTab() {
    const container = document.getElementById('seesaw-content');
    if (!container || !state.rawData) return;
    const eff = getEffectiveViewData();
    const { raw, inputs } = eff;
    const tmtVal = Number(inputs.tmt_share);
    const tmtAlert = tmtVal >= 40;

    container.innerHTML = `
      <div class="card">
        <div class="card-header">
          <div>
            <h2 class="card-title">40日超额收益差 × 成交拥挤度</h2>
            <p class="card-subtitle">蓝区(&lt;-10%)为历史高胜率左侧击球区，橙虚线(&gt;90%)预警筹码过热</p>
          </div>
        </div>
        <div class="chart-readout" id="seesaw-readout"></div>
        <div class="chart-container">
          <canvas class="chart-canvas" id="chart-seesaw"></canvas>
        </div>
        <div class="chart-legend">
          <span class="legend-chip"><span class="legend-line" style="background:var(--accent)"></span>40日超额收益差 (左轴)</span>
          <span class="legend-chip"><span class="legend-line" style="background:#EA580C"></span>成交占比3Y分位 (右轴)</span>
        </div>
      </div>

      <!-- 科技主线虹吸警报 + 对手盘 -->
      <div class="card">
        <div class="card-header">
          <div>
            <h3 class="card-title">科技主线虹吸警报与四大对手盘</h3>
            <p class="card-subtitle">TMT/泛科技成交占比 &gt; 40% 亮起资金分流警报</p>
          </div>
          <span class="guardrail-badge ${tmtAlert ? 'sev-danger' : 'sev-ok'}">${tmtAlert ? '虹吸警报' : '占比正常'}</span>
        </div>
        <div class="card-subtle" style="margin-bottom:12px">
          <div class="factor-head" style="margin-bottom:6px">
            <span class="factor-name">TMT / 中证信息成交占比</span>
            <strong class="num" style="color:${tmtAlert ? '#DC2626' : 'var(--ink-primary)'}">${tmtVal.toFixed(1)}% / 警戒线 40%</strong>
          </div>
          <div class="progress-track">
            <div class="progress-fill" style="width:${Math.min(100, (tmtVal / 55) * 100)}%;background:${tmtAlert ? '#DC2626' : '#0D9488'}"></div>
          </div>
          <div class="kpi-sub" style="margin-top:6px">中证信息成交占比历史分位 ${inputs.tmt_share_pct}%（2026年6月曾逼近 50% 砸出年内黄金坑）</div>
        </div>

        <div class="scroll-table-wrap">
          <table class="data-table">
            <thead>
              <tr>
                <th>对手盘指数</th>
                <th class="table-num">相关性</th>
                <th class="table-num">近20日</th>
                <th class="table-num">2026H2</th>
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
                        <div style="font-weight:700">${esc(cp.name)} <span style="font-weight:500;color:var(--ink-tertiary)">${esc(cp.code)}</span></div>
                        <div class="sector-sub">${esc(cp.tier)}</div>
                      </td>
                      <td class="table-num">${cp.corr.toFixed(2)}</td>
                      <td class="table-num ${c20}">${cp.chg_20d >= 0 ? '+' : ''}${cp.chg_20d.toFixed(2)}%</td>
                      <td class="table-num ${ch2}">${cp.chg_h2 >= 0 ? '+' : ''}${cp.chg_h2.toFixed(1)}%</td>
                    </tr>
                  `;
                })
                .join('')}
            </tbody>
          </table>
        </div>
      </div>

      <div class="grid-2">
        <!-- 红利内部子板块高切低热力排行 -->
        <div class="card">
          <div class="card-header">
            <div>
              <h3 class="card-title">红利内部「高切低」拥挤度排行</h3>
              <p class="card-subtitle">含广发经验公式「应有股息率 = 2.1 + 0.9×ROE标准差」防伪高息</p>
            </div>
          </div>
          <div>
            ${raw.subsectors
              .map((s) => {
                const col = window.DividendEngine.getTempColor(s.crowding);
                const passReq = s.dy >= s.required_dy;
                return `
                  <div class="sector-row">
                    <div>
                      <div class="sector-name">${esc(s.name)}</div>
                      <div class="sector-sub">${esc(s.zone)}</div>
                    </div>
                    <div>
                      <div class="progress-track" style="margin-bottom:4px">
                        <div class="progress-fill" style="width:${s.crowding}%;background:${col}"></div>
                      </div>
                      <div class="sector-sub">股息 ${s.dy.toFixed(2)}% vs 应有 ${s.required_dy.toFixed(1)}% (${passReq ? '达标' : '偏紧'})</div>
                    </div>
                    <div class="table-num" style="font-weight:700;color:${col}">${s.crowding.toFixed(1)}%</div>
                  </div>
                `;
              })
              .join('')}
          </div>
        </div>

        <!-- 头部红利 ETF 资金流监测 -->
        <div class="card">
          <div class="card-header">
            <div>
              <h3 class="card-title">头部红利 ETF 份额净流入</h3>
              <p class="card-subtitle">暴跌连流验托底 · 高位连出防阶段止盈</p>
            </div>
          </div>
          <div class="guardrail-list">
            ${raw.etf_flows
              .map((e) => {
                const c5 = e.flow_5d_mn >= 0 ? 'up-text' : 'down-text';
                const c20 = e.flow_20d_mn >= 0 ? 'up-text' : 'down-text';
                return `
                  <div class="card-subtle">
                    <div class="factor-head">
                      <span class="factor-name">${esc(e.name)} (${esc(e.code)})</span>
                      <span class="kpi-sub">规模 ${e.scale_bn} 亿</span>
                    </div>
                    <div class="grid-2-compact" style="margin:6px 0">
                      <div style="font-size:12px">近5日：<strong class="num ${c5}">${e.flow_5d_mn >= 0 ? '+' : ''}${e.flow_5d_mn.toFixed(2)} 亿</strong></div>
                      <div style="font-size:12px">近20日：<strong class="num ${c20}">${e.flow_20d_mn >= 0 ? '+' : ''}${e.flow_20d_mn.toFixed(2)} 亿</strong></div>
                    </div>
                    <div class="sector-sub">${esc(e.note)}</div>
                  </div>
                `;
              })
              .join('')}
          </div>
        </div>
      </div>

      <!-- 主流红利指数横向对比（含港股通红利税开关） -->
      <div class="card">
        <div class="card-header">
          <div>
            <h3 class="card-title">七大主流中国红利指数对比</h3>
            <p class="card-subtitle">港股通个人分红须扣除 20%–28% 红利税，避免高估安全边际</p>
          </div>
        </div>
        <div class="toggle-row card-subtle" style="margin-bottom:10px">
          <span><strong>启用港股通税后股息率折算</strong>（H股 -20% / 红筹 -28%）</span>
          <label class="switch">
            <input type="checkbox" id="toggle-hk-tax" ${state.hkAfterTax ? 'checked' : ''}>
            <span class="slider"></span>
          </label>
        </div>
        <div class="scroll-table-wrap">
          <table class="data-table">
            <thead>
              <tr>
                <th>指数 / ETF</th>
                <th class="table-num">股息率</th>
                <th class="table-num">相对国债</th>
                <th class="table-num">6年回撤</th>
                <th>定位</th>
              </tr>
            </thead>
            <tbody>
              ${raw.indices_comparison
                .map((idx) => {
                  const dy = state.hkAfterTax ? idx.dy_after_tax : idx.dy_raw;
                  const sp = dy - Number(inputs.cn10y);
                  const isHK = idx.code === '930914';
                  return `
                    <tr>
                      <td>
                        <div style="font-weight:700">${esc(idx.name)}</div>
                        <div class="sector-sub">${esc(idx.code)} · ETF ${esc(idx.etf)}</div>
                      </td>
                      <td class="table-num" style="font-weight:700">${dy.toFixed(2)}%${isHK && state.hkAfterTax ? '<div class="sector-sub">税后</div>' : ''}</td>
                      <td class="table-num" style="color:#0D9488">+${sp.toFixed(2)}pp</td>
                      <td class="table-num down-text">${idx.max_dd_6y.toFixed(1)}%</td>
                      <td><div style="font-size:11.5px">${esc(idx.role)}</div></td>
                    </tr>
                  `;
                })
                .join('')}
            </tbody>
          </table>
        </div>
      </div>
    `;

    window.DividendCharts.renderSeesawChart(
      document.getElementById('chart-seesaw'),
      document.getElementById('seesaw-readout'),
      raw.daily_seesaw
    );

    const hkToggle = document.getElementById('toggle-hk-tax');
    if (hkToggle) {
      hkToggle.addEventListener('change', (e) => {
        state.hkAfterTax = e.target.checked;
        renderSeesawTab();
      });
    }
  }

  // ---------------- TAB 4: 全收益斐波那契共振 K 线 ----------------
  function renderFibTab() {
    const container = document.getElementById('fib-content');
    if (!container || !state.rawData) return;
    const eff = getEffectiveViewData();
    const { ohlc, temp, raw } = eff;
    const n = ohlc.length;
    const autoLow = Math.min(raw.fibonacci_auto.low_idx, n - 1);
    const autoHigh = Math.min(raw.fibonacci_auto.high_idx, n - 1);

    const lowIdx = state.fibManual && state.fibLowIdx != null ? Math.max(0, Math.min(state.fibLowIdx, n - 1)) : autoLow;
    const highIdx = state.fibManual && state.fibHighIdx != null ? Math.max(0, Math.min(state.fibHighIdx, n - 1)) : autoHigh;

    const lowBar = ohlc[lowIdx];
    const highBar = ohlc[highIdx];
    const lastBar = ohlc[n - 1];
    const fibInfo = window.DividendEngine.computeFibonacciLevels(lowBar.low, highBar.high, lastBar.close, state.fibScale);

    // Find nearest Fibonacci level to current price
    let nearest = fibInfo.levels[0];
    let minAbs = Infinity;
    fibInfo.levels.forEach((lv) => {
      const d = Math.abs(lv.distPct);
      if (d < minAbs) { minAbs = d; nearest = lv; }
    });

    // Three-step resonance status
    const step1 =
      temp.total < 35
        ? { sev: 'ok', text: `买入许可开启（综合 ${temp.total}° < 35°）` }
        : temp.total >= 65 || temp.tactical > 80
        ? { sev: 'warn', text: `卖出警戒（综合 ${temp.total}° / 战术 ${temp.tactical}°）` }
        : { sev: 'ok', text: `中性观望持有（综合 ${temp.total}°）` };

    const step2 =
      fibInfo.retrDepthPct >= 35 && fibInfo.retrDepthPct <= 68
        ? { sev: 'ok', text: `价格回撤 ${fibInfo.retrDepthPct.toFixed(1)}%，正处 38.2%–61.8% 黄金支撑带` }
        : fibInfo.retrDepthPct < 15
        ? { sev: 'warn', text: `距前高仅回撤 ${fibInfo.retrDepthPct.toFixed(1)}%，逼近前高/延伸阻力区` }
        : { sev: 'ok', text: `当前回撤深度 ${fibInfo.retrDepthPct.toFixed(1)}%，临近 ${nearest.label}` };

    const curRsi = lastBar.rsi14 != null ? lastBar.rsi14 : 50;
    const step3 =
      curRsi <= 32
        ? { sev: 'ok', text: `RSI(14)=${curRsi.toFixed(1)} 进入超卖，结合 ETF 净流入确认左侧反转` }
        : curRsi >= 68
        ? { sev: 'warn', text: `RSI(14)=${curRsi.toFixed(1)} 偏热滞涨，配合前高阻力分批止盈卫星仓` }
        : { sev: 'ok', text: `RSI(14)=${curRsi.toFixed(1)} 中性，关注 MA50 (${lastBar.ma50 ? lastBar.ma50.toFixed(3) : '—'}) 支撑` };

    const manualControlsHtml = state.fibManual
      ? `<div class="fib-manual-row">
           <div class="form-field">
             <label class="form-label" for="fib-low-range">波段低点 L：${lowBar.date} (${lowBar.low.toFixed(3)})</label>
             <input id="fib-low-range" type="range" min="0" max="${n - 1}" value="${lowIdx}">
           </div>
           <div class="form-field">
             <label class="form-label" for="fib-high-range">波段高点 H：${highBar.date} (${highBar.high.toFixed(3)})</label>
             <input id="fib-high-range" type="range" min="0" max="${n - 1}" value="${highIdx}">
           </div>
         </div>`
      : '';

    container.innerHTML = `
      <div class="card">
        <div class="card-header">
          <div>
            <h2 class="card-title">全收益斐波那契共振 K 线</h2>
            <p class="card-subtitle">锁定 515080 后复权（等价 H00922），彻底规避 5–7 月 78% 集中除息失真</p>
          </div>
        </div>

        <div class="fib-controls">
          <div class="segmented">
            <button class="seg-btn ${!state.fibManual ? 'active' : ''}" data-fib-mode="auto" type="button">自动 ZigZag</button>
            <button class="seg-btn ${state.fibManual ? 'active' : ''}" data-fib-mode="manual" type="button">手动选点</button>
          </div>
          <div class="segmented">
            <button class="seg-btn ${state.fibScale === 'arith' ? 'active' : ''}" data-fib-scale="arith" type="button">算术坐标</button>
            <button class="seg-btn ${state.fibScale === 'log' ? 'active' : ''}" data-fib-scale="log" type="button">对数坐标</button>
          </div>
          <button class="seg-btn ${state.fibShowExt ? 'active' : ''}" id="btn-fib-ext" type="button" style="border:1px solid var(--border)">延伸位 1.272/1.618</button>
        </div>

        ${manualControlsHtml}

        <div class="chart-readout" id="fib-readout"></div>
        <div class="chart-container">
          <canvas class="chart-canvas" id="chart-fib-k"></canvas>
          <canvas class="chart-canvas" id="chart-fib-rsi" style="margin-top:4px"></canvas>
        </div>
        <div class="chart-legend">
          <span class="legend-chip"><span class="legend-line" style="background:#D97706"></span>MA50</span>
          <span class="legend-chip"><span class="legend-line" style="background:#0284C7"></span>MA120</span>
          <span class="legend-chip"><span class="legend-line" style="background:#7C3AED"></span>MA250</span>
          <span class="legend-chip">波段涨幅 <strong class="num">+${fibInfo.swingGainPct.toFixed(1)}%</strong> (${lowBar.date} → ${highBar.date})</span>
        </div>
      </div>

      <!-- 三步共振交易闭环 -->
      <div class="card">
        <div class="card-header">
          <div>
            <h3 class="card-title">三步共振交易闭环诊断</h3>
            <p class="card-subtitle">温度定权限 → 全收益斐波那契定挂单点位 → 微观价格确认</p>
          </div>
        </div>
        <div class="guardrail-list">
          <div class="guardrail-item">
            <span class="guardrail-badge sev-${step1.sev}">步骤①</span>
            <div><div class="guardrail-title">双轴温度权限</div><div class="guardrail-desc">${step1.text}</div></div>
          </div>
          <div class="guardrail-item">
            <span class="guardrail-badge sev-${step2.sev}">步骤②</span>
            <div><div class="guardrail-title">全收益斐波那契坐标</div><div class="guardrail-desc">${step2.text}</div></div>
          </div>
          <div class="guardrail-item">
            <span class="guardrail-badge sev-${step3.sev}">步骤③</span>
            <div><div class="guardrail-title">微观动量确认</div><div class="guardrail-desc">${step3.text}</div></div>
          </div>
        </div>
      </div>

      <!-- 关键挂单价位表 -->
      <div class="card">
        <div class="card-header">
          <div>
            <h3 class="card-title">全收益关键支撑与延伸阻力价位</h3>
            <p class="card-subtitle">参考标的：515080 后复权（当前 ${lastBar.close.toFixed(4)}）</p>
          </div>
        </div>
        <div class="fib-level-grid">
          ${fibInfo.levels
            .filter((lv) => state.fibShowExt || lv.kind !== 'ext')
            .map((lv) => {
              const isNear = lv.label === nearest.label;
              const dCls = lv.distPct >= 0 ? 'up-text' : 'down-text';
              return `
                <div class="fib-level-chip ${isNear ? 'nearest' : ''}">
                  <div style="font-size:11px;font-weight:700;color:${lv.kind === 'ext' ? '#EA580C' : '#0D9488'}">${lv.label}</div>
                  <div class="num" style="font-size:16px;font-weight:800;margin:3px 0">${lv.price.toFixed(4)}</div>
                  <div style="font-size:11px;color:var(--ink-secondary)">距现价 <span class="num ${dCls}">${lv.distPct >= 0 ? '+' : ''}${lv.distPct.toFixed(1)}%</span> · ${lv.role}</div>
                </div>
              `;
            })
            .join('')}
        </div>
      </div>
    `;

    window.DividendCharts.renderFibCandlestickChart(
      document.getElementById('chart-fib-k'),
      document.getElementById('chart-fib-rsi'),
      document.getElementById('fib-readout'),
      ohlc,
      fibInfo,
      lowIdx,
      highIdx,
      state.fibScale,
      state.fibShowExt
    );

    container.querySelectorAll('[data-fib-mode]').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.fibManual = btn.getAttribute('data-fib-mode') === 'manual';
        if (state.fibManual) {
          state.fibLowIdx = lowIdx;
          state.fibHighIdx = highIdx;
        }
        renderFibTab();
      });
    });

    container.querySelectorAll('[data-fib-scale]').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.fibScale = btn.getAttribute('data-fib-scale');
        renderFibTab();
      });
    });

    const extBtn = document.getElementById('btn-fib-ext');
    if (extBtn) {
      extBtn.addEventListener('click', () => {
        state.fibShowExt = !state.fibShowExt;
        renderFibTab();
      });
    }

    const lowRange = document.getElementById('fib-low-range');
    const highRange = document.getElementById('fib-high-range');
    if (lowRange) {
      lowRange.addEventListener('input', (e) => {
        state.fibLowIdx = Number(e.target.value);
        renderFibTab();
      });
    }
    if (highRange) {
      highRange.addEventListener('input', (e) => {
        state.fibHighIdx = Number(e.target.value);
        renderFibTab();
      });
    }
  }

  // ---------------- TAB 5: 20 份仓位账本 & 80/20 哑铃 ----------------
  function renderLedgerTab() {
    const container = document.getElementById('ledger-content');
    if (!container || !state.rawData) return;
    const eff = getEffectiveViewData();
    const { directive, temp } = eff;
    const L = state.ledger;
    const D = state.dumbbell;

    const unitSize = (Number(L.totalBudget) || 0) / 20;
    const curTotalUnits = Number(L.coreHeld) + Number(L.satHeld);
    const diffCore = directive.recommended_core_units - Number(L.coreHeld);
    const diffSat = directive.recommended_sat_units - Number(L.satHeld);
    const maxAllowed = directive.max_allowed_units;

    // 20-block visual grid (1..12 Core, 13..20 Satellite)
    let blocksHtml = '';
    for (let i = 1; i <= 20; i++) {
      const isCoreSlot = i <= 12;
      const idxInGroup = isCoreSlot ? i : i - 12;
      const isHeld = isCoreSlot ? idxInGroup <= Number(L.coreHeld) : idxInGroup <= Number(L.satHeld);
      const isTarget = isCoreSlot ? idxInGroup <= directive.recommended_core_units : idxInGroup <= directive.recommended_sat_units;
      const isCapped = i > maxAllowed;
      const cls = [
        'unit-cell',
        isHeld ? (isCoreSlot ? 'held-core' : 'held-sat') : '',
        !isHeld && isTarget && !isCapped ? 'target-outline' : '',
        isCapped ? 'capped' : '',
      ].join(' ');
      blocksHtml += `<div class="${cls}" title="${isCoreSlot ? '核心底仓' : '卫星波段'} 第${i}份">${i}</div>`;
    }

    // Action recommendation sentence
    const actionLines = [];
    if (diffCore > 0) actionLines.push(`核心底仓可补足 <strong>+${diffCore} 份</strong>（约 ${fmtMoney(diffCore * unitSize)}）`);
    else if (diffCore < 0) actionLines.push(`核心底仓需减持 <strong>${diffCore} 份</strong>（约 ${fmtMoney(Math.abs(diffCore) * unitSize)}）`);
    else actionLines.push(`核心底仓 <strong>${L.coreHeld} 份</strong> 正合建议区间，继续持有收息`);

    if (diffSat > 0) actionLines.push(`卫星仓预留加仓空间 <strong>+${diffSat} 份</strong>（约 ${fmtMoney(diffSat * unitSize)}，结合斐波那契分批执行）`);
    else if (diffSat < 0) actionLines.push(`卫星仓建议逢高止盈 <strong>${Math.abs(diffSat)} 份</strong>（约 ${fmtMoney(Math.abs(diffSat) * unitSize)}），锁定拥挤溢价`);
    else actionLines.push(`卫星仓 <strong>${L.satHeld} 份</strong> 已与当前战术信号对齐`);

    // 80/20 Dumbbell calculation
    const dumbTotal = (Number(D.dividendValue) || 0) + (Number(D.techValue) || 0);
    const curDivPct = dumbTotal > 0 ? (Number(D.dividendValue) / dumbTotal) * 100 : 80;
    const curTechPct = dumbTotal > 0 ? (Number(D.techValue) / dumbTotal) * 100 : 20;
    const targetDiv = dumbTotal * 0.8;
    const targetTech = dumbTotal * 0.2;
    const deltaDiv = targetDiv - Number(D.dividendValue); // >0 buy div, <0 sell div -> tech

    container.innerHTML = `
      <div class="card">
        <div class="card-header">
          <div>
            <h2 class="card-title">20 份子弹分层仓位账本</h2>
            <p class="card-subtitle">12 份核心底仓锚定战略轴（${temp.strategic}°）· 8 份卫星仓锚定战术轴（${temp.tactical}°）</p>
          </div>
          <span class="badge-benchmark">每份 ${fmtMoney(unitSize)}</span>
        </div>

        <div class="units-visual-grid" aria-label="20份仓位状态网格">${blocksHtml}</div>
        <div class="chart-legend" style="margin-bottom:12px">
          <span class="legend-chip"><span class="dot" style="background:#0F4C5C"></span>已持核心 (${L.coreHeld}/12)</span>
          <span class="legend-chip"><span class="dot" style="background:#EA580C"></span>已持卫星 (${L.satHeld}/8)</span>
          <span class="legend-chip">总持仓 <strong class="num">${curTotalUnits}/20 份 (${curTotalUnits * 5}%)</strong></span>
          ${maxAllowed < 20 ? '<span class="legend-chip" style="color:var(--status-warn)">斜线格为PE≥50%封顶预留</span>' : ''}
        </div>

        <div class="card-subtle" style="margin-bottom:12px;font-size:12.5px;line-height:1.6">
          <div><strong>今日调仓测算：</strong></div>
          <div>• ${actionLines[0]}</div>
          <div>• ${actionLines[1]}</div>
        </div>

        <form id="form-ledger" class="form-grid">
          <div class="form-field full">
            <label class="form-label" for="in-budget">红利总预算资金 (元，自动等分20份)</label>
            <input class="form-input" id="in-budget" type="number" step="1000" min="0" value="${L.totalBudget}">
          </div>
          <div class="form-field">
            <label class="form-label" for="in-core">核心底仓 (0–12份)</label>
            <input class="form-input" id="in-core" type="number" min="0" max="12" step="1" value="${L.coreHeld}">
          </div>
          <div class="form-field">
            <label class="form-label" for="in-sat">卫星波段 (0–8份)</label>
            <input class="form-input" id="in-sat" type="number" min="0" max="8" step="1" value="${L.satHeld}">
          </div>
          <div class="form-field">
            <label class="form-label" for="in-cost">持仓均价 (元/份)</label>
            <input class="form-input" id="in-cost" type="number" step="0.001" min="0" value="${L.avgCost}">
          </div>
          <div class="form-field">
            <label class="form-label" for="in-ytd-div">年度累计现金分红 (元)</label>
            <input class="form-input" id="in-ytd-div" type="number" step="100" min="0" value="${L.ytdDividend}">
          </div>
          <div class="form-field full">
            <button class="btn btn-primary" type="submit">保存仓位账本</button>
          </div>
        </form>
      </div>

      <!-- 80/20 哑铃再平衡计算器 -->
      <div class="card">
        <div class="card-header">
          <div>
            <h3 class="card-title">80/20 红利—科创哑铃再平衡计算器</h3>
            <p class="card-subtitle">证券时报 2019–2026 回测：月度再平衡年化 9.35%（较纯红利 +0.66pp）</p>
          </div>
        </div>
        <div class="form-grid" style="margin-bottom:12px">
          <div class="form-field">
            <label class="form-label" for="in-dumb-div">当前红利端市值 (元)</label>
            <input class="form-input" id="in-dumb-div" type="number" step="1000" min="0" value="${D.dividendValue}">
          </div>
          <div class="form-field">
            <label class="form-label" for="in-dumb-tech">当前科创/双创端市值 (元)</label>
            <input class="form-input" id="in-dumb-tech" type="number" step="1000" min="0" value="${D.techValue}">
          </div>
        </div>
        <div class="card-subtle" style="font-size:12.5px;line-height:1.6">
          <div>当前比例：<strong class="num">红利 ${curDivPct.toFixed(1)}% / 科技 ${curTechPct.toFixed(1)}%</strong>（总资产 ${fmtMoney(dumbTotal)}）</div>
          <div>
            月初再平衡指令：
            ${
              Math.abs(deltaDiv) < 500
                ? '<strong style="color:var(--status-ok)">偏离极小（&lt;¥500），本月无需调仓</strong>'
                : deltaDiv < 0
                ? `<strong style="color:#EA580C">止盈红利端 ${fmtMoney(Math.abs(deltaDiv))} → 补仓科创/科技端</strong>`
                : `<strong style="color:#0D9488">止盈科技端 ${fmtMoney(deltaDiv)} → 回补红利端至 80%</strong>`
            }
          </div>
          <div class="kpi-sub">目标配置：红利 ${fmtMoney(targetDiv)} (80%) · 科创50/科技 ${fmtMoney(targetTech)} (20%)</div>
        </div>
      </div>

      <!-- 交易与分红流水 -->
      <div class="card">
        <div class="card-header">
          <div>
            <h3 class="card-title">个人调仓与分红备忘</h3>
            <p class="card-subtitle">保存在当前设备本地，可在「更新数据 → 备份」中随时导出</p>
          </div>
        </div>
        <form id="form-tx" class="form-grid" style="margin-bottom:12px">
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
            <label class="form-label" for="tx-note">备注（如温度或斐波那契点位）</label>
            <input class="form-input" id="tx-note" type="text" placeholder="如：战术91°卫星分批止盈2份">
          </div>
          <div class="form-field full">
            <button class="btn" type="submit">＋ 记一笔流水</button>
          </div>
        </form>
        <div class="guardrail-list">
          ${
            state.txLog.length
              ? state.txLog
                  .slice(0, 15)
                  .map(
                    (tx) => `
                    <div class="guardrail-item" style="justify-content:space-between;align-items:center">
                      <div>
                        <div class="guardrail-title">${esc(tx.type)} · <span class="num">${fmtMoney(tx.amount)}</span></div>
                        <div class="guardrail-desc">${esc(tx.date)} ${tx.note ? '· ' + esc(tx.note) : ''}</div>
                      </div>
                      <button class="sheet-close-btn" data-del-tx="${tx.id}" type="button" aria-label="删除">✕</button>
                    </div>
                  `
                  )
                  .join('')
              : '<div class="kpi-sub">暂无记录</div>'
          }
        </div>
      </div>
    `;

    document.getElementById('form-ledger').addEventListener('submit', (e) => {
      e.preventDefault();
      state.ledger = {
        totalBudget: Math.max(0, Number(document.getElementById('in-budget').value) || 0),
        coreHeld: Math.max(0, Math.min(12, Number(document.getElementById('in-core').value) || 0)),
        satHeld: Math.max(0, Math.min(8, Number(document.getElementById('in-sat').value) || 0)),
        avgCost: Math.max(0, Number(document.getElementById('in-cost').value) || 0),
        ytdDividend: Math.max(0, Number(document.getElementById('in-ytd-div').value) || 0),
      };
      saveJSON(STORAGE_KEYS.LEDGER, state.ledger);
      renderLedgerTab();
      showToast('20 份仓位账本已保存');
    });

    const onDumbChange = () => {
      state.dumbbell = {
        dividendValue: Math.max(0, Number(document.getElementById('in-dumb-div').value) || 0),
        techValue: Math.max(0, Number(document.getElementById('in-dumb-tech').value) || 0),
      };
      saveJSON(STORAGE_KEYS.DUMBBELL, state.dumbbell);
      renderLedgerTab();
    };
    document.getElementById('in-dumb-div').addEventListener('change', onDumbChange);
    document.getElementById('in-dumb-tech').addEventListener('change', onDumbChange);

    document.getElementById('form-tx').addEventListener('submit', (e) => {
      e.preventDefault();
      const amount = Number(document.getElementById('tx-amount').value);
      if (!amount || amount <= 0) return;
      const today = new Date().toISOString().slice(0, 10);
      state.txLog.unshift({
        id: Date.now(),
        date: today,
        type: document.getElementById('tx-type').value,
        amount,
        note: document.getElementById('tx-note').value.trim(),
      });
      saveJSON(STORAGE_KEYS.TX_LOG, state.txLog);
      renderLedgerTab();
      showToast('已记录一笔流水');
    });

    container.querySelectorAll('[data-del-tx]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const id = Number(btn.getAttribute('data-del-tx'));
        state.txLog = state.txLog.filter((t) => t.id !== id);
        saveJSON(STORAGE_KEYS.TX_LOG, state.txLog);
        renderLedgerTab();
      });
    });
  }

  // ---------------- Bottom Sheet: 随时更新数据 ----------------
  function openUpdateSheet(tabName = 'manual') {
    state.activeSheetTab = tabName;
    const backdrop = document.getElementById('update-sheet-backdrop');
    backdrop.classList.remove('hidden');
    document.body.style.overflow = 'hidden';
    renderSheetTabs();
    renderSheetBody();
  }

  function closeUpdateSheet() {
    document.getElementById('update-sheet-backdrop').classList.add('hidden');
    document.body.style.overflow = '';
  }

  function renderSheetTabs() {
    document.querySelectorAll('[data-sheet-tab]').forEach((btn) => {
      btn.classList.toggle('active', btn.getAttribute('data-sheet-tab') === state.activeSheetTab);
    });
  }

  function renderSheetBody() {
    const body = document.getElementById('sheet-body');
    if (!body || !state.rawData) return;
    const eff = getEffectiveViewData();
    const { inputs, raw, ohlc } = eff;
    const lastPrice = ohlc[ohlc.length - 1].close;
    const repo = raw.meta.repo || 'ppqaf/china-dividend-temp-pwa';

    if (state.activeSheetTab === 'manual') {
      body.innerHTML = `
        <div class="card-subtle" style="font-size:12px;color:var(--ink-secondary);line-height:1.5">
          输入最新收盘指标，系统立即按<strong>双轴四维公式</strong>重算 0°–100° 温度、风控红线与 20 份调仓指令，并保存在手机本地。
        </div>
        <form id="form-manual-cal" class="form-grid">
          <div class="form-field">
            <label class="form-label" for="cal-date">数据日期</label>
            <input class="form-input" id="cal-date" type="date" value="${esc(inputs.date)}">
          </div>
          <div class="form-field">
            <label class="form-label" for="cal-price">515080 后复权价 (可选)</label>
            <input class="form-input" id="cal-price" type="number" step="0.0001" value="${lastPrice.toFixed(4)}">
          </div>
          <div class="form-field">
            <label class="form-label" for="cal-dy2">000922 股息率2 (%)</label>
            <input class="form-input" id="cal-dy2" type="number" step="0.01" value="${inputs.dy2}">
          </div>
          <div class="form-field">
            <label class="form-label" for="cal-cn10y">中国 10Y 国债 (%)</label>
            <input class="form-input" id="cal-cn10y" type="number" step="0.01" value="${inputs.cn10y}">
          </div>
          <div class="form-field">
            <label class="form-label" for="cal-pe">PE-TTM (市盈率2)</label>
            <input class="form-input" id="cal-pe" type="number" step="0.01" value="${inputs.pe_ttm}">
          </div>
          <div class="form-field">
            <label class="form-label" for="cal-pb">市净率 PB</label>
            <input class="form-input" id="cal-pb" type="number" step="0.01" value="${inputs.pb}">
          </div>
          <div class="form-field">
            <label class="form-label" for="cal-turn">成交占比 3Y 分位 (%)</label>
            <input class="form-input" id="cal-turn" type="number" step="0.1" min="0" max="100" value="${inputs.turnover_pct_3y}">
          </div>
          <div class="form-field">
            <label class="form-label" for="cal-crowd">量价综合拥挤度 (%)</label>
            <input class="form-input" id="cal-crowd" type="number" step="0.1" min="0" max="100" value="${inputs.composite_crowding}">
          </div>
          <div class="form-field">
            <label class="form-label" for="cal-ex40">40日超额收益差 (%)</label>
            <input class="form-input" id="cal-ex40" type="number" step="0.1" value="${inputs.excess_40d}">
          </div>
          <div class="form-field">
            <label class="form-label" for="cal-tmt">TMT 成交占比 (%)</label>
            <input class="form-input" id="cal-tmt" type="number" step="0.1" value="${inputs.tmt_share}">
          </div>
          <div class="form-field full">
            <label class="form-label" for="cal-macro">外置宏观滤网状态灯</label>
            <select class="form-select" id="cal-macro">
              <option value="green" ${inputs.macro.status === 'green' ? 'selected' : ''}>绿灯 · 象限Ⅲ顺风（温和再通胀+利率下行）</option>
              <option value="yellow" ${inputs.macro.status === 'yellow' ? 'selected' : ''}>黄灯 · 震荡分化</option>
              <option value="red" ${inputs.macro.status === 'red' ? 'selected' : ''}>红灯 · 熊市初期/信用紧缩（触发减半加仓过滤）</option>
            </select>
          </div>
          <div class="form-field full btn-row">
            <button class="btn btn-primary" type="submit">保存并即时重算</button>
            <button class="btn" id="btn-sheet-reset" type="button">恢复云端默认</button>
          </div>
        </form>
      `;

      document.getElementById('form-manual-cal').addEventListener('submit', (e) => {
        e.preventDefault();
        state.manualOverride = {
          date: document.getElementById('cal-date').value || inputs.date,
          latest_price: Number(document.getElementById('cal-price').value),
          dy2: Number(document.getElementById('cal-dy2').value),
          cn10y: Number(document.getElementById('cal-cn10y').value),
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
        renderActiveTab();
        closeUpdateSheet();
        showToast('已更新手动校准数据并重算温度');
      });

      document.getElementById('btn-sheet-reset').addEventListener('click', () => {
        state.manualOverride = null;
        saveJSON(STORAGE_KEYS.MANUAL_OVERRIDE, null);
        updateHeaderMeta();
        renderActiveTab();
        closeUpdateSheet();
        showToast('已恢复 GitHub Actions 云端数据');
      });
    } else if (state.activeSheetTab === 'cloud') {
      const savedPat = localStorage.getItem(STORAGE_KEYS.GH_PAT) || '';
      body.innerHTML = `
        <div class="card-subtle" style="font-size:12.5px;line-height:1.55">
          <div><strong>自动定时更新机制：</strong></div>
          <div>GitHub Actions 每个工作日北京时间 <strong>18:30</strong>（A 股收盘且中证估值发布后）自动抓取最新数据并部署至 GitHub Pages。</div>
          <div style="margin-top:6px;color:var(--ink-secondary)">当前云端时间戳：${esc(raw.meta.updated_at_bj)}</div>
        </div>

        <div class="btn-row">
          <button class="btn btn-primary" id="btn-pull-json" type="button">立即拉取最新云端数据</button>
          <a class="btn" href="https://github.com/${esc(repo)}/actions/workflows/update-data.yml" target="_blank" rel="noopener" style="text-decoration:none">打开 Actions 页面</a>
        </div>

        <div class="card-subtle" style="display:flex;flex-direction:column;gap:8px">
          <div style="font-size:13px;font-weight:700">高级：在手机端一键远程触发 GitHub Actions 抓取</div>
          <div style="font-size:12px;color:var(--ink-secondary);line-height:1.5">
            填入仅具备该仓库 <code>Actions: Read &amp; Write</code> 权限的 Fine-Grained Token（仅保存在本机浏览器，不上传任何第三方），即可随时点下方按钮触发云端重新抓取。
          </div>
          <input class="form-input" id="in-gh-pat" type="password" placeholder="github_pat_..." value="${esc(savedPat)}">
          <div class="btn-row">
            <button class="btn btn-accent" id="btn-trigger-gha" type="button">触发云端立即抓取</button>
            <button class="btn" id="btn-save-pat" type="button">保存 Token</button>
          </div>
        </div>
      `;

      document.getElementById('btn-pull-json').addEventListener('click', async () => {
        await loadDashboardData(true);
        closeUpdateSheet();
      });

      document.getElementById('btn-save-pat').addEventListener('click', () => {
        const v = document.getElementById('in-gh-pat').value.trim();
        if (v) {
          localStorage.setItem(STORAGE_KEYS.GH_PAT, v);
          showToast('Token 已保存在本机');
        } else {
          localStorage.removeItem(STORAGE_KEYS.GH_PAT);
          showToast('已清除本机 Token');
        }
      });

      document.getElementById('btn-trigger-gha').addEventListener('click', async () => {
        const pat = document.getElementById('in-gh-pat').value.trim();
        if (!pat) {
          showToast('请先输入 GitHub Fine-Grained Token，或点「打开 Actions 页面」手动运行');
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
            showToast('已触发云端抓取！约 45–60 秒后点击右上角刷新按钮即可获取新数据', 4500);
            closeUpdateSheet();
          } else {
            const txt = await resp.text();
            showToast(`触发失败 (${resp.status})：请检查 Token 是否具有 Actions 写权限`);
            console.error(txt);
          }
        } catch (err) {
          showToast(`请求失败：${err.message}`);
        }
      });
    } else {
      const srcStatus = raw.meta.source_status || {};
      const statusHtml = Object.entries(srcStatus)
        .map(
          ([, info]) => `
          <div class="guardrail-item">
            <span class="guardrail-badge ${info.ok ? 'sev-ok' : 'sev-warn'}">${info.ok ? '正常' : '降级'}</span>
            <div>
              <div class="guardrail-title">${esc(info.source)}</div>
              <div class="guardrail-desc">${esc(info.msg)}</div>
            </div>
          </div>
        `
        )
        .join('');

      body.innerHTML = `
        <div class="guardrail-list">${statusHtml}</div>
        <div class="card-subtle" style="display:flex;flex-direction:column;gap:8px">
          <div style="font-size:13px;font-weight:700">个人数据备份与迁移（换机不丢失）</div>
          <div style="font-size:12px;color:var(--ink-secondary)">包含你的 20 份仓位账本、80/20 哑铃数据、手动校准参数与交易流水。</div>
          <div class="btn-row">
            <button class="btn btn-primary" id="btn-export-backup" type="button">导出 JSON 备份</button>
            <label class="btn" style="cursor:pointer">
              导入恢复
              <input id="in-import-backup" type="file" accept=".json,application/json" style="display:none">
            </label>
          </div>
        </div>
      `;

      document.getElementById('btn-export-backup').addEventListener('click', () => {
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
        a.download = `dividend-temp-backup-${new Date().toISOString().slice(0, 10)}.json`;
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
            if (parsed.ledger) { state.ledger = parsed.ledger; saveJSON(STORAGE_KEYS.LEDGER, state.ledger); }
            if (parsed.dumbbell) { state.dumbbell = parsed.dumbbell; saveJSON(STORAGE_KEYS.DUMBBELL, state.dumbbell); }
            if (parsed.txLog) { state.txLog = parsed.txLog; saveJSON(STORAGE_KEYS.TX_LOG, state.txLog); }
            if ('manualOverride' in parsed) { state.manualOverride = parsed.manualOverride; saveJSON(STORAGE_KEYS.MANUAL_OVERRIDE, state.manualOverride); }
            updateHeaderMeta();
            renderActiveTab();
            closeUpdateSheet();
            showToast('个人数据备份已恢复');
          } catch {
            showToast('备份文件格式无效');
          }
        };
        reader.readAsText(file);
      });
    }
  }

  // ---------------- Tab Navigation & Bootstrap ----------------
  function switchTab(tabName) {
    state.activeTab = tabName;
    document.querySelectorAll('.tab-view').forEach((sec) => {
      sec.classList.toggle('active', sec.getAttribute('data-tab') === tabName);
    });
    document.querySelectorAll('.tab-item').forEach((btn) => {
      const isAct = btn.getAttribute('data-tab') === tabName;
      btn.classList.toggle('active', isAct);
      btn.setAttribute('aria-selected', isAct ? 'true' : 'false');
    });
    window.scrollTo({ top: 0, behavior: 'instant' });
    renderActiveTab();
  }

  function renderActiveTab() {
    if (!state.rawData) return;
    if (state.activeTab === 'gauge') renderGaugeTab();
    else if (state.activeTab === 'history') renderHistoryTab();
    else if (state.activeTab === 'seesaw') renderSeesawTab();
    else if (state.activeTab === 'fib') renderFibTab();
    else if (state.activeTab === 'ledger') renderLedgerTab();
  }

  function bindGlobalEvents() {
    document.querySelectorAll('.tab-item').forEach((btn) => {
      btn.addEventListener('click', () => switchTab(btn.getAttribute('data-tab')));
    });

    document.getElementById('btn-refresh-cloud').addEventListener('click', () => loadDashboardData(true));
    document.getElementById('btn-open-update').addEventListener('click', () => openUpdateSheet('manual'));
    document.getElementById('btn-close-sheet').addEventListener('click', closeUpdateSheet);

    document.getElementById('update-sheet-backdrop').addEventListener('click', (e) => {
      if (e.target.id === 'update-sheet-backdrop') closeUpdateSheet();
    });

    document.querySelectorAll('[data-sheet-tab]').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.activeSheetTab = btn.getAttribute('data-sheet-tab');
        renderSheetTabs();
        renderSheetBody();
      });
    });

    document.getElementById('btn-theme-toggle').addEventListener('click', () => {
      const cur = document.documentElement.getAttribute('data-theme');
      applyTheme(cur === 'dark' ? 'light' : 'dark', true);
    });

    let resizeTimer = null;
    window.addEventListener('resize', () => {
      clearTimeout(resizeTimer);
      resizeTimer = setTimeout(() => {
        if (state.activeTab === 'history' || state.activeTab === 'seesaw' || state.activeTab === 'fib') {
          renderActiveTab();
        }
      }, 160);
    });
  }

  document.addEventListener('DOMContentLoaded', () => {
    initTheme();
    initIOSInstallTip();
    registerSW();
    bindGlobalEvents();
    loadDashboardData(false);
  });
})();
