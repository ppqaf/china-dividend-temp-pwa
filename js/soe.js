/**
 * A+H 纯净国央企红利专属模块 (window.DividendSoe)
 * =====================================================================
 * - 严格门禁：仅收纳中央央企与地方国企，100% 剔除民企/公众/外资/港资；
 * - 联动温度表盘：切换「全部 / A股 / 港股通」或「全部 / 央企 / 地方国企」或点选子板块，
 *   温度指针、数字与四维拆解原地丝滑弹簧补间重算，零页面跳动；
 * - 6 项核心字段零滚动呈现：手机端双层紧凑苹果卡片行（零左右滑动），宽屏自动展开完整 6 列表格；
 * - 复用统一排雷体检抽屉（含 AH 实时比价一键互跳、10Y/30Y 利差安全垫、破净市值管理雷达、国资层级与分红频次）。
 */
(function (global) {
  'use strict';

  const DEFAULT_VISIBLE_LIMIT = 18;

  const SIX_NETS_FALLBACK = [
    { id: 'water', name: '水网', full_name: '国家水网', short: '水网', color: '#0284C7', desc: '国家骨干水网、流域水利枢纽、调水防洪与原水供排水设施' },
    { id: 'grid', name: '新型电网', full_name: '新型电网', short: '电网', color: '#D97706', desc: '源网荷储一体化、流域水电/火电灵活调峰电源、绿电并网与储能装备' },
    { id: 'compute', name: '算力网', full_name: '全国一体化算力网', short: '算力', color: '#7C3AED', desc: '智算中心、国家级云底座、东数西算骨干节点与边缘算力机房' },
    { id: 'telecom', name: '通信网', full_name: '新一代通信网', short: '通信', color: '#2563EB', desc: '5G-A、万兆光网、6G 前沿通信、铁塔站址与轨交专网通信信号' },
    { id: 'pipe', name: '地下管网', full_name: '城市地下管网', short: '管网', color: '#0D9488', desc: '城市供水/排水/污水/燃气/供热市政管网、地下综合管廊与盾构改造' },
    { id: 'logistics', name: '物流网', full_name: '现代物流网', short: '物流', color: '#4F46E5', desc: '国家枢纽港口、干线航运、重载铁路、核心高速公路与多式联运枢纽' },
  ];

  const uiState = {
    data: null,
    loadingPromise: null,
    cn10y: null,
    cn30y: null,
    marketFilter: 'all', // 'all' | 'A' | 'HK'
    ownFilter: 'all', // 'all' | 'central_soe' | 'local_soe'
    netFilter: null, // null | 'water' | 'grid' | 'compute' | 'telecom' | 'pipe' | 'logistics' | 'multi'
    selectedSectorId: null,
    signalFilter: 'all', // 'all' | 'low_crowd_safe' | 'safe' | 'pb_quality' | 'ah_pair' | 'ex_soon' | 'warning' | 'danger' | 'anomalous'
    searchQuery: '',
    sortKey: 'safety_score', // 'safety_score' | 'dividend_yield' | 'spread_30y' | 'payout_ratio' | 'change_pct'
    sortDir: 'desc',
    expanded: false,
    lastTemp: null,
    rulesOpen: false,
    sixNetTipOpen: false,
  };

  function getSixNetsMeta() {
    return (uiState.data && Array.isArray(uiState.data.six_networks_meta) && uiState.data.six_networks_meta.length)
      ? uiState.data.six_networks_meta
      : SIX_NETS_FALLBACK;
  }

  function getNetMetaById(id) {
    return getSixNetsMeta().find((m) => m.id === id) || null;
  }

  function matchesNetFilter(item, filterId) {
    if (!filterId) return true;
    const nets = Array.isArray(item.six_networks) ? item.six_networks : [];
    if (filterId === 'multi') return nets.length >= 2;
    if (filterId === 'any') return nets.length >= 1;
    return nets.includes(filterId);
  }

  function esc(str) {
    return String(str ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function haptic() {
    try {
      if (navigator.vibrate) navigator.vibrate(8);
    } catch {
      // ignore unsupported
    }
  }

  function effectiveCn10y() {
    if (typeof uiState.cn10y === 'number' && Number.isFinite(uiState.cn10y)) return uiState.cn10y;
    return uiState.data && uiState.data.meta && typeof uiState.data.meta.cn10y === 'number'
      ? uiState.data.meta.cn10y
      : 1.56;
  }

  function effectiveCn30y() {
    if (typeof uiState.cn30y === 'number' && Number.isFinite(uiState.cn30y)) return uiState.cn30y;
    if (uiState.data && uiState.data.meta && typeof uiState.data.meta.cn30y === 'number') {
      return uiState.data.meta.cn30y;
    }
    return Math.round((effectiveCn10y() + 0.36) * 100) / 100;
  }

  function getSpread10(item) {
    return Number(item.dividend_yield) - effectiveCn10y();
  }

  function getSpread30(item) {
    return Number(item.dividend_yield) - effectiveCn30y();
  }

  function hasRealAnomaly(item) {
    return item.anomaly_max_level === 'critical' || item.anomaly_max_level === 'warn';
  }

  function isLowCrowdingSafe(item) {
    return item.safety_level === 'safe' && Number(item.crowding) <= 40;
  }

  function isBrokenPb(item) {
    const pb = Number(item.pb);
    return Number.isFinite(pb) && pb > 0 && pb < 1;
  }

  function isQualityBrokenPb(item) {
    return isBrokenPb(item) && Boolean(item.pb_repair && item.pb_repair.grade === 'quality_repair');
  }

  function hasAhPair(item) {
    return Boolean(item.ah_pair && item.ah_pair.peer_code);
  }

  function hasImminentExDiv(item) {
    if (!global.DividendConstituents || !global.DividendConstituents.evaluateDividendRhythm) return false;
    const r = global.DividendConstituents.evaluateDividendRhythm(item);
    return Boolean(r && r.showInList);
  }

  async function load(bypassCache = false) {
    if (uiState.data && !bypassCache) return uiState.data;
    if (uiState.loadingPromise && !bypassCache) return uiState.loadingPromise;

    const url = bypassCache ? `./data/soe_constituents.json?t=${Date.now()}` : './data/soe_constituents.json';
    const promise = fetch(url, { cache: bypassCache ? 'no-store' : 'default' })
      .then((resp) => {
        if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
        return resp.json();
      })
      .then((json) => {
        // 前端纵深防御门禁：严格禁止任何非国央企标的进入本模块
        if (json && Array.isArray(json.items)) {
          json.items = json.items.filter(
            (x) => x.ownership_type === 'central_soe' || x.ownership_type === 'local_soe'
          );
        }
        uiState.data = json;
        uiState.loadingPromise = null;
        return json;
      })
      .catch((err) => {
        uiState.loadingPromise = null;
        throw err;
      });

    uiState.loadingPromise = promise;
    return promise;
  }

  function getNetBaseItems() {
    const items = (uiState.data && uiState.data.items) || [];
    return items.filter((item) => {
      const mkt = item.market || 'A';
      if (uiState.marketFilter !== 'all' && mkt !== uiState.marketFilter) return false;
      if (uiState.ownFilter !== 'all' && item.ownership_type !== uiState.ownFilter) return false;
      if (uiState.selectedSectorId && item.sector_id !== uiState.selectedSectorId) return false;
      return true;
    });
  }

  function getGaugeScopeItems() {
    const base = getNetBaseItems();
    if (!uiState.netFilter) return base;
    return base.filter((item) => matchesNetFilter(item, uiState.netFilter));
  }

  function getActiveNetLabel() {
    if (!uiState.netFilter) return '';
    if (uiState.netFilter === 'multi') return '多网共振';
    if (uiState.netFilter === 'any') return '六张网全部';
    const m = getNetMetaById(uiState.netFilter);
    return m ? m.name : '';
  }

  function getGaugeScopeLabel(count) {
    const mktTxt = uiState.marketFilter === 'A' ? 'A股' : uiState.marketFilter === 'HK' ? '港股通' : 'A+H';
    const ownTxt = uiState.ownFilter === 'central_soe' ? '中央央企' : uiState.ownFilter === 'local_soe' ? '地方国企' : '国央企';
    const secObj = uiState.selectedSectorId && uiState.data
      ? uiState.data.sectors.find((s) => s.id === uiState.selectedSectorId)
      : null;
    const secTxt = secObj ? ` · ${secObj.name}` : '';
    const netLabel = getActiveNetLabel();
    const netTxt = netLabel ? ` · ${netLabel}` : '';
    return `${mktTxt} ${ownTxt}${netTxt}${secTxt} · ${count} 只`;
  }

  function getScopedSignalCounts() {
    const base = getGaugeScopeItems();
    let safe = 0;
    let warning = 0;
    let danger = 0;
    let lowCrowdSafe = 0;
    let anomalous = 0;
    let exSoon = 0;
    let brokenPb = 0;
    let pbQuality = 0;
    let ahPair = 0;
    for (const x of base) {
      if (x.safety_level === 'safe') safe += 1;
      else if (x.safety_level === 'warning') warning += 1;
      else if (x.safety_level === 'danger') danger += 1;
      if (isLowCrowdingSafe(x)) lowCrowdSafe += 1;
      if (hasRealAnomaly(x)) anomalous += 1;
      if (hasImminentExDiv(x)) exSoon += 1;
      if (isBrokenPb(x)) brokenPb += 1;
      if (isQualityBrokenPb(x)) pbQuality += 1;
      if (hasAhPair(x)) ahPair += 1;
    }
    return {
      total: base.length,
      safe,
      warning,
      danger,
      lowCrowdSafe,
      anomalous,
      exSoon,
      brokenPb,
      pbQuality,
      ahPair,
    };
  }

  function getFilteredItems() {
    const base = getGaugeScopeItems();
    const q = uiState.searchQuery.trim().toLowerCase();
    const list = base.filter((item) => {
      if (uiState.signalFilter === 'low_crowd_safe' && !isLowCrowdingSafe(item)) return false;
      if (uiState.signalFilter === 'safe' && item.safety_level !== 'safe') return false;
      if (uiState.signalFilter === 'warning' && item.safety_level !== 'warning') return false;
      if (uiState.signalFilter === 'danger' && item.safety_level !== 'danger') return false;
      if (uiState.signalFilter === 'anomalous' && !hasRealAnomaly(item)) return false;
      if (uiState.signalFilter === 'ex_soon' && !hasImminentExDiv(item)) return false;
      if (uiState.signalFilter === 'broken_pb' && !isBrokenPb(item)) return false;
      if (uiState.signalFilter === 'pb_quality' && !isQualityBrokenPb(item)) return false;
      if (uiState.signalFilter === 'ah_pair' && !hasAhPair(item)) return false;
      if (q) {
        const netNames = (item.six_networks || [])
          .map((nid) => {
            const m = getNetMetaById(nid);
            return m ? `${m.short} ${m.name} ${m.full_name}` : nid;
          })
          .join(' ');
        const extra = [
          item.name,
          item.code,
          item.sector,
          item.sub_segment || '',
          item.ownership_label || '',
          item.controller_name || '',
          item.soe_tier || '',
          item.div_freq || '',
          item.anomaly_top_tag || '',
          isBrokenPb(item) ? '破净 pb<1' : '',
          item.ah_pair ? 'ah 比价 两地' : '',
          netNames,
          (item.six_networks || []).length >= 2 ? '多网 多网共振 六张网 六网' : (item.six_networks || []).length ? '六张网 六网' : '',
          item.six_net_note || '',
          item.market === 'HK' ? '港股 港股通 hk' : 'a股',
        ]
          .join(' ')
          .toLowerCase();
        if (!extra.includes(q)) return false;
      }
      return true;
    });

    const dir = uiState.sortDir === 'asc' ? 1 : -1;
    const key = uiState.sortKey;
    list.sort((a, b) => {
      let va, vb;
      if (key === 'spread_30y') {
        va = getSpread30(a);
        vb = getSpread30(b);
      } else {
        va = Number(a[key]);
        vb = Number(b[key]);
      }
      if (!Number.isFinite(va)) va = -9999;
      if (!Number.isFinite(vb)) vb = -9999;
      if (va !== vb) return (va - vb) * dir;
      if (b.safety_score !== a.safety_score) return b.safety_score - a.safety_score;
      return b.dividend_yield - a.dividend_yield;
    });

    return list;
  }

  function renderLoadingSkeleton(hostEl) {
    hostEl.innerHTML = `
      <div class="card skeleton-card" aria-busy="true">
        <div class="skeleton-bar" style="width:48%;height:18px"></div>
        <div class="skeleton-bar" style="width:100%;height:166px;margin-top:14px"></div>
        <div class="grid-2-compact" style="margin-top:12px">
          <div class="skeleton-bar" style="height:76px"></div>
          <div class="skeleton-bar" style="height:76px"></div>
        </div>
      </div>
      <div class="card skeleton-card" aria-busy="true">
        <div class="skeleton-bar" style="width:52%;height:18px"></div>
        <div class="skeleton-bar" style="width:100%;height:42px;margin-top:12px"></div>
        <div class="skeleton-bar" style="width:100%;height:42px;margin-top:8px"></div>
      </div>`;
  }

  function renderErrorState(hostEl) {
    hostEl.innerHTML = `
      <div class="card" style="text-align:center;padding:26px 16px">
        <div style="font-weight:700;margin-bottom:6px">暂未加载 A+H 国央企红利数据</div>
        <div class="card-subtitle" style="margin-bottom:12px">请检查网络连接后重试</div>
        <button class="btn btn-primary btn-sm" id="btn-retry-soe" type="button">重新加载国央企池</button>
      </div>`;
    const btn = hostEl.querySelector('#btn-retry-soe');
    if (btn) {
      btn.addEventListener('click', () => {
        haptic();
        mount(hostEl, uiState.cn10y, uiState.cn30y, true);
      });
    }
  }

  function renderSectorInsightHtml() {
    if (!uiState.selectedSectorId || !uiState.data) return '';
    const sec = uiState.data.sectors.find((s) => s.id === uiState.selectedSectorId);
    if (!sec) return '';
    const passReq = sec.dy >= sec.required_dy;
    const totalN = uiState.data.items.length;
    return `
      <div class="sector-insight-card" style="border-left-color:${esc(sec.color)}">
        <div class="sector-insight-head">
          <span class="sector-insight-title">${esc(sec.name)} · 纯国央企 ${sec.count} 只（央企 ${sec.central_count || 0} / 港股 ${sec.hk_count || 0}）</span>
          <button class="sector-clear-link" id="btn-soe-clear-sector" type="button">查看全部 ${totalN} 只</button>
        </div>
        <div>${esc(sec.note)}</div>
        <div style="margin-top:4px;font-size:11px;color:var(--ink-tertiary)">
          板块均息 <strong class="num" style="color:var(--ink-primary)">${sec.dy.toFixed(2)}%</strong>
          （波动补偿需 ≥${sec.required_dy.toFixed(1)}%，${passReq ? '已达标' : '偏紧'}）·
          安全过关 <strong class="num" style="color:var(--status-ok)">${sec.safe_count}/${sec.count}</strong>
          ${sec.red_count > 0 ? ` · 红灯 <strong class="num" style="color:var(--status-danger)">${sec.red_count}</strong>` : ''}
        </div>
      </div>`;
  }

  function renderSignalChipsHtml(counts) {
    const pills = [
      { id: 'all', label: `全部 ${counts.total}`, activeCls: 'active', show: true },
      { id: 'low_crowd_safe', label: `低拥挤高切低 ${counts.lowCrowdSafe}`, activeCls: 'active-cool', show: counts.lowCrowdSafe > 0 && !uiState.selectedSectorId },
      { id: 'safe', label: `安全过关 ${counts.safe}`, activeCls: 'active-ok', show: counts.safe > 0 },
      { id: 'broken_pb', label: `破净 ${counts.brokenPb}`, activeCls: 'active-cool', show: counts.brokenPb > 0 },
      { id: 'pb_quality', label: `优质破净 ${counts.pbQuality}`, activeCls: 'active-ok', show: counts.pbQuality > 0 },
      { id: 'ah_pair', label: `AH同股 ${counts.ahPair}`, activeCls: 'active-central', show: counts.ahPair > 0 },
      { id: 'ex_soon', label: `近期除息 ${counts.exSoon}`, activeCls: 'active-warn', show: counts.exSoon > 0 },
      { id: 'warning', label: `需留意 ${counts.warning}`, activeCls: 'active-warn', show: counts.warning > 0 },
      { id: 'danger', label: `伪高息红灯 ${counts.danger}`, activeCls: 'active-danger', show: counts.danger > 0 },
      { id: 'anomalous', label: `财报异常 ${counts.anomalous}`, activeCls: 'active-warn', show: counts.anomalous > 0 },
    ];
    return pills
      .filter((p) => p.show)
      .map((p) => {
        const isAct = uiState.signalFilter === p.id;
        return `<button class="filter-pill ${isAct ? p.activeCls : ''}" type="button" data-soe-filter="${p.id}" aria-pressed="${isAct ? 'true' : 'false'}">${p.label}</button>`;
      })
      .join('');
  }

  function buildItemTagsHtml(item) {
    const isHK = item.market === 'HK';
    const ownCls = item.ownership_type === 'central_soe' ? 'own-central' : 'own-local';
    const ownTag = `<span class="stock-own-tag ${ownCls}">${esc(item.ownership_label || (item.ownership_type === 'central_soe' ? '央企' : '国企'))}</span>`;
    const hkTag = isHK ? '<span class="stock-hk-tag">港股通</span>' : '';

    const nets = Array.isArray(item.six_networks) ? item.six_networks : [];
    let netTags = '';
    if (nets.length) {
      const visible = nets.slice(0, 2);
      netTags = visible
        .map((nid) => {
          const m = getNetMetaById(nid);
          const lbl = m ? m.short : nid;
          return `<span class="stock-net-tag net-${esc(nid)}">${esc(lbl)}</span>`;
        })
        .join('');
      if (nets.length > 2) {
        netTags += `<span class="stock-net-tag net-more">+${nets.length - 2}</span>`;
      }
    }

    const lowTag = isLowCrowdingSafe(item) ? '<span class="stock-low-tag">低拥挤</span>' : '';
    const pbTag = isBrokenPb(item) ? '<span class="stock-pb-tag">破净</span>' : '';
    const ahTag = item.ah_pair && item.ah_pair.better_market === item.market
      ? `<span class="stock-ah-tag">${item.market === 'HK' ? 'H优' : 'A优'}</span>`
      : '';

    let exTag = '';
    if (global.DividendConstituents && global.DividendConstituents.evaluateDividendRhythm) {
      const rhythm = global.DividendConstituents.evaluateDividendRhythm(item);
      if (rhythm && rhythm.showInList && rhythm.listTag) {
        exTag = `<span class="stock-ex-tag ${rhythm.tone === 'warn' ? 'is-warn' : 'is-info'}">${esc(rhythm.listTag)}</span>`;
      }
    }

    const anomLvl = item.anomaly_max_level || 'none';
    const anomTag =
      anomLvl === 'critical'
        ? `<span class="stock-anom-tag is-critical">! ${esc(item.anomaly_top_tag || '财报异常')}</span>`
        : anomLvl === 'warn'
          ? `<span class="stock-anom-tag is-warn">▲ ${esc(item.anomaly_top_tag || '需核实')}</span>`
          : '';

    return `${ownTag}${hkTag}${netTags}${lowTag}${pbTag}${ahTag}${exTag}${anomTag}`;
  }

  function getSafetyBadge(item) {
    if (item.safety_level === 'danger') {
      return { cls: 'danger', text: `红灯 ${item.safety_red}` };
    }
    if (item.safety_level === 'warning') {
      return { cls: 'warning', text: `留意 ${item.safety_score}` };
    }
    return { cls: 'safe', text: `过关 ${item.safety_score}` };
  }

  function renderStockItemsHtml(items) {
    if (!items.length) {
      return `
        <div class="const-empty-box">
          <div style="font-weight:700;color:var(--ink-primary);margin-bottom:4px">没有符合当前条件的国央企红利股</div>
          <div>可尝试清除搜索词或切换上方筛选标签</div>
          <button class="btn btn-sm" id="btn-soe-reset-filters" type="button" style="margin-top:10px">重置全部筛选</button>
        </div>`;
    }

    const limit = uiState.expanded ? items.length : DEFAULT_VISIBLE_LIMIT;
    const slice = items.slice(0, limit);

    // 1. 手机窄屏 (<720px)：双层紧凑苹果卡片行，零横向滚动，6 项指标一眼全见
    const mobileCardsHtml = slice
      .map((item) => {
        const isHK = item.market === 'HK';
        const sp10 = getSpread10(item);
        const sp30 = getSpread30(item);
        const chg = Number(item.change_pct) || 0;
        const chgCls = chg > 0 ? 'up-text' : chg < 0 ? 'down-text' : '';
        const chgStr = `${chg > 0 ? '+' : ''}${chg.toFixed(2)}%`;
        const priceDisplay = isHK ? `HK$${Number(item.price).toFixed(2)}` : Number(item.price).toFixed(2);
        const codeDisplay = isHK ? `${item.code}.HK` : item.code;
        const badge = getSafetyBadge(item);
        const tags = buildItemTagsHtml(item);

        return `
          <div class="soe-stock-card clickable-row" data-soe-code="${esc(item.code)}" tabindex="0" role="button" aria-label="查看 ${esc(item.name)} 国央企红利排雷体检">
            <div class="soe-card-top">
              <div class="soe-card-title-col">
                <div class="stock-name-main">
                  <span>${esc(item.name)}</span>
                  ${tags}
                </div>
                <div class="stock-sub-line">
                  <span class="num">${esc(codeDisplay)}</span>
                  <span>·</span>
                  <span>${esc(item.sector)}</span>
                  ${item.div_freq && item.div_freq !== '年度分红' ? `<span>· ${esc(item.div_freq.replace('分红', ''))}</span>` : ''}
                </div>
              </div>
              <div class="soe-card-right-col">
                <div class="soe-price-stack num">
                  <div class="soe-price-main">${priceDisplay}</div>
                  <div class="soe-price-chg ${chgCls}">${chgStr}</div>
                </div>
                <span class="safety-badge ${badge.cls}">${badge.text}</span>
              </div>
            </div>
            <div class="soe-data-ribbon">
              <div class="soe-ribbon-cell">
                <span class="soe-ribbon-lbl">${isHK ? '税后股息' : '实得股息'}</span>
                <strong class="soe-ribbon-val num">${Number(item.dividend_yield).toFixed(2)}%</strong>
              </div>
              <div class="soe-ribbon-cell">
                <span class="soe-ribbon-lbl">10Y利差</span>
                <strong class="soe-ribbon-val num" style="color:${sp10 >= 2.2 ? '#0D9488' : 'var(--ink-primary)'}">${sp10 >= 0 ? '+' : ''}${sp10.toFixed(2)}%</strong>
              </div>
              <div class="soe-ribbon-cell">
                <span class="soe-ribbon-lbl">30Y利差</span>
                <strong class="soe-ribbon-val num" style="color:${sp30 >= 1.8 ? '#0D9488' : sp30 < 0.8 ? 'var(--status-warn)' : 'var(--ink-primary)'}">${sp30 >= 0 ? '+' : ''}${sp30.toFixed(2)}%</strong>
              </div>
              <div class="soe-ribbon-cell">
                <span class="soe-ribbon-lbl">分红率</span>
                <strong class="soe-ribbon-val num">${Math.round(item.payout_ratio)}%</strong>
              </div>
            </div>
          </div>`;
      })
      .join('');

    // 2. 平板/电脑宽屏 (>=720px)：完整 6 列表格，全部指定字段清晰平铺
    const desktopRowsHtml = slice
      .map((item) => {
        const isHK = item.market === 'HK';
        const sp10 = getSpread10(item);
        const sp30 = getSpread30(item);
        const chg = Number(item.change_pct) || 0;
        const chgCls = chg > 0 ? 'up-text' : chg < 0 ? 'down-text' : '';
        const chgStr = `${chg > 0 ? '+' : ''}${chg.toFixed(2)}%`;
        const priceDisplay = isHK ? `HK$${Number(item.price).toFixed(2)}` : Number(item.price).toFixed(2);
        const codeDisplay = isHK ? `${item.code}.HK` : item.code;
        const badge = getSafetyBadge(item);
        const tags = buildItemTagsHtml(item);

        return `
          <tr class="clickable-row" data-soe-code="${esc(item.code)}" tabindex="0" role="button" aria-label="查看 ${esc(item.name)} 国央企红利排雷体检">
            <td>
              <div class="stock-name-main">
                <span>${esc(item.name)}</span>
                ${tags}
              </div>
              <div class="stock-sub-line">
                <span class="num">${esc(codeDisplay)}</span>
                <span>·</span>
                <span>${esc(item.sector)}</span>
                ${item.soe_tier ? `<span>· ${esc(item.soe_tier)}</span>` : ''}
              </div>
            </td>
            <td class="num-col">
              <div style="font-weight:700">${priceDisplay}</div>
              <div class="stock-sub-line ${chgCls}" style="justify-content:flex-end;font-weight:600">${chgStr}</div>
            </td>
            <td class="num-col">
              <div style="font-weight:800;color:var(--ink-primary)">${Number(item.dividend_yield).toFixed(2)}%</div>
              <div class="stock-sub-line" style="justify-content:flex-end">${isHK ? `税前 ${Number(item.dy_pre_tax || item.dividend_yield).toFixed(2)}%` : (item.div_freq || '年度分红')}</div>
            </td>
            <td class="num-col">
              <div style="font-weight:700;color:${sp10 >= 2.2 ? '#0D9488' : 'var(--ink-primary)'}">10Y ${sp10 >= 0 ? '+' : ''}${sp10.toFixed(2)}%</div>
              <div class="stock-sub-line" style="justify-content:flex-end;color:${sp30 >= 1.8 ? '#0D9488' : 'var(--ink-tertiary)'}">30Y ${sp30 >= 0 ? '+' : ''}${sp30.toFixed(2)}%</div>
            </td>
            <td class="num-col">
              <div style="font-weight:700">${Math.round(item.payout_ratio)}%</div>
              <div class="stock-sub-line" style="justify-content:flex-end">PB ${Number(item.pb).toFixed(2)}x</div>
            </td>
            <td class="num-col">
              <span class="safety-badge ${badge.cls}">${badge.text}</span>
            </td>
          </tr>`;
      })
      .join('');

    return `
      <div class="soe-mobile-list">${mobileCardsHtml}</div>
      <div class="soe-desktop-table-wrap">
        <table class="stock-table soe-desktop-table">
          <thead>
            <tr>
              <th>名称 / 板块</th>
              <th class="num-col"><button class="th-sort" type="button" data-soe-sort="change_pct">最新 / 涨跌 <span class="sort-arrow">▼</span></button></th>
              <th class="num-col"><button class="th-sort" type="button" data-soe-sort="dividend_yield">实得股息 <span class="sort-arrow">▼</span></button></th>
              <th class="num-col"><button class="th-sort" type="button" data-soe-sort="spread_30y">10Y / 30Y利差 <span class="sort-arrow">▼</span></button></th>
              <th class="num-col"><button class="th-sort" type="button" data-soe-sort="payout_ratio">分红率 <span class="sort-arrow">▼</span></button></th>
              <th class="num-col"><button class="th-sort" type="button" data-soe-sort="safety_score">体检分 <span class="sort-arrow">▼</span></button></th>
            </tr>
          </thead>
          <tbody>${desktopRowsHtml}</tbody>
        </table>
      </div>`;
  }

  function updateGaugeInPlace(hostEl, animate = true) {
    if (!hostEl || !uiState.data) return;
    const scopeItems = getGaugeScopeItems();
    const r10 = effectiveCn10y();
    const r30 = effectiveCn30y();
    const temp = global.DividendEngine.computeSoeTemperature(scopeItems, r10, r30);

    const prev = uiState.lastTemp || { total: temp.total, strategic: temp.strategic, tactical: temp.tactical };
    if (animate && global.DividendCharts && global.DividendCharts.animateGaugeSVG) {
      global.DividendCharts.animateGaugeSVG(prev, temp, 420, 'soe');
    } else if (global.DividendCharts && global.DividendCharts.renderGaugeSVG) {
      const wrap = hostEl.querySelector('#soe-gauge-svg-wrap');
      if (wrap) wrap.innerHTML = global.DividendCharts.renderGaugeSVG(temp, 'soe');
    }
    uiState.lastTemp = { total: temp.total, strategic: temp.strategic, tactical: temp.tactical };

    const scopePill = hostEl.querySelector('#soe-gauge-scope-pill');
    if (scopePill) scopePill.textContent = getGaugeScopeLabel(temp.count);

    const regimeEl = hostEl.querySelector('#soe-regime-tag');
    if (regimeEl) {
      regimeEl.textContent = temp.regime;
      regimeEl.style.color = temp.band.color;
      regimeEl.style.background = temp.band.bg;
    }
    const headlineEl = hostEl.querySelector('#soe-directive-headline');
    if (headlineEl) headlineEl.textContent = temp.headline;
    const adviceEl = hostEl.querySelector('#soe-directive-advice');
    if (adviceEl) adviceEl.textContent = temp.advice;
    const directiveBox = hostEl.querySelector('#soe-directive-box');
    if (directiveBox) directiveBox.style.borderLeftColor = temp.band.color;

    // 4 项实时中位锚点
    const setTxt = (sel, txt, color) => {
      const el = hostEl.querySelector(sel);
      if (!el) return;
      el.textContent = txt;
      if (color) el.style.color = color;
    };
    setTxt('#soe-legend-strat-val', `${temp.strategic.toFixed(1)}°`);
    setTxt('#soe-legend-tact-val', `${temp.tactical.toFixed(1)}°`);
    setTxt('#soe-kpi-dy', `${temp.med_dy.toFixed(2)}%`);
    setTxt(
      '#soe-kpi-s30',
      `${temp.med_spread_30y >= 0 ? '+' : ''}${temp.med_spread_30y.toFixed(2)}%`,
      temp.med_spread_30y >= 1.8 ? '#0D9488' : 'var(--ink-primary)'
    );
    setTxt('#soe-kpi-s10-sub', `10Y ${temp.med_spread_10y >= 0 ? '+' : ''}${temp.med_spread_10y.toFixed(2)}%`);
    setTxt('#soe-kpi-pb', `${temp.med_pb.toFixed(2)}x`);
    setTxt('#soe-kpi-pb-sub', `破净占比 ${temp.broken_pb_pct}%`);
    setTxt('#soe-kpi-safe', `${temp.safe_pct}%`);
    setTxt('#soe-kpi-pos-sub', `52周位阶 ${temp.med_pos_52w}%`);

    // 4 维温度进度条原地平滑过渡（CSS transform/width transition）
    const dims = [
      { id: 'spread', val: temp.t_spread },
      { id: 'valpos', val: temp.t_valpos },
      { id: 'crowd', val: temp.t_crowd },
      { id: 'quality', val: temp.t_quality },
    ];
    dims.forEach((d) => {
      const b = global.DividendEngine.getTempBand(d.val);
      const valEl = hostEl.querySelector(`#soe-dim-val-${d.id}`);
      const barEl = hostEl.querySelector(`#soe-dim-bar-${d.id}`);
      if (valEl) {
        valEl.textContent = `${d.val.toFixed(0)}°`;
        valEl.style.color = b.color;
      }
      if (barEl) {
        barEl.style.width = `${Math.max(4, Math.min(100, d.val))}%`;
        barEl.style.background = b.color;
      }
    });

    // 同步 A股 vs 港股通 快捷对比胶囊高亮状态
    hostEl.querySelectorAll('[data-soe-quick-mkt]').forEach((btn) => {
      const m = btn.getAttribute('data-soe-quick-mkt');
      btn.classList.toggle('is-active', uiState.marketFilter === m);
    });
  }

  function updateSixNetMatrixInPlace(hostEl) {
    const gridWrap = hostEl.querySelector('#soe-sixnet-grid');
    const multiBtn = hostEl.querySelector('#btn-soe-net-multi');
    if (!gridWrap || !uiState.data) return;

    const base = getNetBaseItems();
    const r10 = effectiveCn10y();
    const r30 = effectiveCn30y();
    const metas = getSixNetsMeta();

    // 若当前所选网在切换市场/央地/行业后已无标的，系统自动收回避免空表盘
    if (uiState.netFilter) {
      const matchedNow = base.filter((x) => matchesNetFilter(x, uiState.netFilter));
      if (!matchedNow.length) {
        uiState.netFilter = null;
      }
    }

    const multiItems = base.filter((x) => (x.six_networks || []).length >= 2);
    if (multiBtn) {
      const multiAct = uiState.netFilter === 'multi';
      const multiTemp = multiItems.length ? global.DividendEngine.computeSoeTemperature(multiItems, r10, r30) : null;
      multiBtn.disabled = multiItems.length === 0;
      multiBtn.classList.toggle('is-active', multiAct);
      multiBtn.setAttribute('aria-pressed', multiAct ? 'true' : 'false');
      multiBtn.innerHTML = multiTemp
        ? `<span>多网共振</span><strong class="num" style="color:${multiAct ? 'inherit' : multiTemp.band.color}">${multiTemp.total.toFixed(0)}°</strong><span class="num">${multiItems.length}只</span>`
        : `<span>多网共振</span><span class="num">0只</span>`;
    }

    // 计算 6 张网各自实时温度，并自动找出当前最冷（最具左侧性价比）的一张网
    const computed = metas.map((m) => {
      const sub = base.filter((x) => matchesNetFilter(x, m.id));
      const t = sub.length ? global.DividendEngine.computeSoeTemperature(sub, r10, r30) : null;
      return { meta: m, count: sub.length, temp: t };
    });

    let coldestId = null;
    let coldestVal = 999;
    computed.forEach((c) => {
      if (c.temp && c.count >= 2 && c.temp.total < coldestVal) {
        coldestVal = c.temp.total;
        coldestId = c.meta.id;
      }
    });

    gridWrap.innerHTML = computed
      .map(({ meta, count, temp }) => {
        const isAct = uiState.netFilter === meta.id;
        const isEmpty = count === 0;
        const isColdest = meta.id === coldestId && !isEmpty;
        const tempStr = temp ? `${temp.total.toFixed(1)}°` : '—';
        const tempCol = temp ? temp.band.color : 'var(--ink-tertiary)';
        const dyStr = temp ? `息${temp.med_dy.toFixed(1)}%` : '暂无';
        return `
          <button
            class="sixnet-tile ${isAct ? 'is-active' : ''} ${isEmpty ? 'is-empty' : ''}"
            type="button"
            data-soe-net="${esc(meta.id)}"
            aria-pressed="${isAct ? 'true' : 'false'}"
            ${isEmpty ? 'disabled' : ''}
          >
            <div class="sixnet-tile-top">
              <span class="sixnet-tile-name"><span class="sixnet-dot" style="background:${esc(meta.color)}"></span>${esc(meta.name)}</span>
              <span class="sixnet-tile-cnt num">${count}只</span>
            </div>
            <div class="sixnet-tile-bot">
              <strong class="sixnet-tile-temp num" style="color:${tempCol}">${tempStr}</strong>
              <span class="sixnet-tile-dy num">${isColdest ? '<span class="sixnet-cool-badge">最冷</span>' : dyStr}</span>
            </div>
          </button>`;
      })
      .join('');

    gridWrap.querySelectorAll('[data-soe-net]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const nid = btn.getAttribute('data-soe-net');
        if (!nid || btn.disabled) return;
        haptic();
        uiState.netFilter = uiState.netFilter === nid ? null : nid;
        uiState.expanded = false;
        updateAllInPlace(hostEl, true);
      });
    });

    // 同步列表顶部的轻量当前激活网络条（方便向下浏览个股时随时一键收回）
    const activeBanner = hostEl.querySelector('#soe-active-net-banner');
    if (activeBanner) {
      if (uiState.netFilter) {
        const lbl = getActiveNetLabel();
        const m = uiState.netFilter !== 'multi' ? getNetMetaById(uiState.netFilter) : null;
        const desc = m
          ? m.desc
          : '同时命中 ≥2 张国家战略基础设施网络（如 通信+算力、电网+水网、水网+管网）';
        activeBanner.classList.remove('hidden');
        activeBanner.innerHTML = `
          <div style="min-width:0;flex:1">
            <div class="soe-active-net-title">已按「${esc(lbl)}」联动筛选与测温</div>
            <div class="soe-active-net-desc">${esc(desc)}</div>
          </div>
          <button class="sector-clear-link" id="btn-soe-clear-net" type="button">查看全部</button>`;
        const clrNet = activeBanner.querySelector('#btn-soe-clear-net');
        if (clrNet) {
          clrNet.addEventListener('click', () => {
            haptic();
            uiState.netFilter = null;
            uiState.expanded = false;
            updateAllInPlace(hostEl, true);
          });
        }
      } else {
        activeBanner.classList.add('hidden');
        activeBanner.innerHTML = '';
      }
    }
  }

  function updateAllInPlace(hostEl, animateGauge = true) {
    if (!hostEl || !uiState.data) return;

    // 1. 同步分段控件液态滑块
    const syncSeg = (segId, attr, val) => {
      const seg = hostEl.querySelector(segId);
      if (!seg) return;
      seg.querySelectorAll(`[${attr}]`).forEach((b) => {
        b.classList.toggle('active', b.getAttribute(attr) === val);
      });
      if (global.DividendMotion) global.DividendMotion.syncSegmentedThumb(seg, false);
    };
    syncSeg('#seg-soe-mkt', 'data-soe-mkt', uiState.marketFilter);
    syncSeg('#seg-soe-own', 'data-soe-own', uiState.ownFilter);

    // 1b. 更新 2×3「六张网」实时温度矩阵（含自动收回空筛选）
    updateSixNetMatrixInPlace(hostEl);

    // 2. 更新国央企温度表盘（原地弹簧补间）
    updateGaugeInPlace(hostEl, animateGauge);

    // 3. 更新板块选中态与折叠解读抽屉
    hostEl.querySelectorAll('[data-soe-sector]').forEach((btn) => {
      const sid = btn.getAttribute('data-soe-sector');
      const active = sid === uiState.selectedSectorId;
      btn.classList.toggle('is-selected', active);
      btn.setAttribute('aria-pressed', active ? 'true' : 'false');
    });

    const insightTray = hostEl.querySelector('#soe-sector-insight-tray');
    const insightInner = hostEl.querySelector('#soe-sector-insight-inner');
    if (insightTray && insightInner) {
      if (uiState.selectedSectorId) {
        insightInner.innerHTML = renderSectorInsightHtml();
        insightTray.classList.add('open');
        const clr = insightInner.querySelector('#btn-soe-clear-sector');
        if (clr) {
          clr.addEventListener('click', () => {
            haptic();
            uiState.selectedSectorId = null;
            uiState.expanded = false;
            updateAllInPlace(hostEl, true);
          });
        }
      } else {
        insightTray.classList.remove('open');
      }
    }

    // 4. 自动修正失效的信号筛选胶囊
    const counts = getScopedSignalCounts();
    if (
      (uiState.signalFilter === 'low_crowd_safe' && (counts.lowCrowdSafe === 0 || uiState.selectedSectorId)) ||
      (uiState.signalFilter === 'danger' && counts.danger === 0) ||
      (uiState.signalFilter === 'warning' && counts.warning === 0) ||
      (uiState.signalFilter === 'anomalous' && counts.anomalous === 0) ||
      (uiState.signalFilter === 'ex_soon' && counts.exSoon === 0) ||
      (uiState.signalFilter === 'broken_pb' && counts.brokenPb === 0) ||
      (uiState.signalFilter === 'pb_quality' && counts.pbQuality === 0) ||
      (uiState.signalFilter === 'ah_pair' && counts.ahPair === 0)
    ) {
      uiState.signalFilter = 'all';
    }

    // 5. 更新信号筛选胶囊
    const chipWrap = hostEl.querySelector('#soe-filter-chips');
    if (chipWrap) {
      chipWrap.innerHTML = renderSignalChipsHtml(counts);
      chipWrap.querySelectorAll('[data-soe-filter]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const next = btn.getAttribute('data-soe-filter');
          haptic();
          uiState.signalFilter = uiState.signalFilter === next && next !== 'all' ? 'all' : next;
          uiState.expanded = false;
          updateAllInPlace(hostEl, false);
        });
      });
    }

    // 6. 同步搜索清除按钮 & 排序条
    const clearBtn = hostEl.querySelector('#soe-search-clear');
    if (clearBtn) clearBtn.classList.toggle('is-visible', uiState.searchQuery.length > 0);

    // 7. 渲染成分股列表（双端自适应 6 字段）
    const filtered = getFilteredItems();
    const listWrap = hostEl.querySelector('#soe-stock-list-host');
    if (listWrap) {
      listWrap.innerHTML = renderStockItemsHtml(filtered);

      listWrap.querySelectorAll('[data-soe-code]').forEach((el) => {
        const code = el.getAttribute('data-soe-code');
        const openIt = () => {
          const item = uiState.data.items.find((x) => x.code === code);
          if (item && global.DividendConstituents) {
            global.DividendConstituents.setRates(effectiveCn10y(), effectiveCn30y());
            global.DividendConstituents.openAuditItem(item, uiState.data.items);
          }
        };
        el.addEventListener('click', openIt);
        el.addEventListener('keydown', (e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            openIt();
          }
        });
      });

      listWrap.querySelectorAll('[data-soe-sort]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const k = btn.getAttribute('data-soe-sort');
          haptic();
          if (uiState.sortKey === k) {
            uiState.sortDir = uiState.sortDir === 'desc' ? 'asc' : 'desc';
          } else {
            uiState.sortKey = k;
            uiState.sortDir = 'desc';
          }
          updateAllInPlace(hostEl, false);
        });
      });

      const resetBtn = listWrap.querySelector('#btn-soe-reset-filters');
      if (resetBtn) {
        resetBtn.addEventListener('click', () => {
          haptic();
          uiState.marketFilter = 'all';
          uiState.ownFilter = 'all';
          uiState.netFilter = null;
          uiState.selectedSectorId = null;
          uiState.signalFilter = 'all';
          uiState.searchQuery = '';
          uiState.expanded = false;
          const inp = hostEl.querySelector('#soe-search-input');
          if (inp) inp.value = '';
          updateAllInPlace(hostEl, true);
        });
      }
    }

    // 同步全部排序按钮高亮（手机排序条 + 桌面表头）
    hostEl.querySelectorAll('[data-soe-sort]').forEach((btn) => {
      const k = btn.getAttribute('data-soe-sort');
      const isAct = uiState.sortKey === k;
      btn.classList.toggle('is-active', isAct);
      const arrow = btn.querySelector('.sort-arrow');
      if (arrow) {
        arrow.style.opacity = isAct ? '1' : '0.35';
        arrow.classList.toggle('is-asc', isAct && uiState.sortDir === 'asc');
      }
    });

    const countEl = hostEl.querySelector('#soe-count-label');
    if (countEl) {
      countEl.textContent = `${getGaugeScopeLabel(filtered.length)} · 100% 纯国央企 · 点个股看 AH 比价与排雷体检`;
    }

    const expandWrap = hostEl.querySelector('#soe-expand-wrap');
    if (expandWrap) {
      if (filtered.length > DEFAULT_VISIBLE_LIMIT) {
        const remain = filtered.length - DEFAULT_VISIBLE_LIMIT;
        expandWrap.innerHTML = `
          <button class="btn btn-sm" id="btn-soe-toggle-expand" type="button">
            ${uiState.expanded ? `收起列表（仅看前 ${DEFAULT_VISIBLE_LIMIT} 只）` : `展开剩余 ${remain} 只国央企标的（共 ${filtered.length} 只）`}
          </button>`;
        const expBtn = expandWrap.querySelector('#btn-soe-toggle-expand');
        if (expBtn) {
          expBtn.addEventListener('click', () => {
            haptic();
            uiState.expanded = !uiState.expanded;
            updateAllInPlace(hostEl, false);
          });
        }
      } else {
        expandWrap.innerHTML = '';
      }
    }
  }

  function renderMountedView(hostEl) {
    const data = uiState.data;
    if (!data || !Array.isArray(data.items)) return;

    const r10 = effectiveCn10y();
    const r30 = effectiveCn30y();
    const allItems = data.items;
    const aItems = allItems.filter((x) => (x.market || 'A') === 'A');
    const hkItems = allItems.filter((x) => x.market === 'HK');
    const centralCnt = allItems.filter((x) => x.ownership_type === 'central_soe').length;
    const localCnt = allItems.filter((x) => x.ownership_type === 'local_soe').length;

    const tempA = global.DividendEngine.computeSoeTemperature(aItems, r10, r30);
    const tempHK = global.DividendEngine.computeSoeTemperature(hkItems, r10, r30);
    const initTemp = global.DividendEngine.computeSoeTemperature(getGaugeScopeItems(), r10, r30);
    uiState.lastTemp = { total: initTemp.total, strategic: initTemp.strategic, tactical: initTemp.tactical };

    const sectors = (data.sectors || []).slice().sort((a, b) => b.crowding - a.crowding);
    const hottest = sectors[0] || { name: '银行', crowding: 88 };
    const coldest = sectors[sectors.length - 1] || { name: '食品饮料', crowding: 26 };
    const ov = data.safety_overview || { safe: 0, danger: 0 };

    const sectorRowsHtml = sectors
      .map((s) => {
        const band = global.DividendEngine.getTempBand(s.crowding);
        const passReq = s.dy >= s.required_dy;
        const chg = Number(s.avg_chg) || 0;
        const chgCls = chg > 0 ? 'up-text' : chg < 0 ? 'down-text' : '';
        const selected = uiState.selectedSectorId === s.id;
        const hkHint = s.hk_count > 0 ? `·含${s.hk_count}港` : '';
        return `
          <button class="sector-row-btn ${selected ? 'is-selected' : ''}" type="button" data-soe-sector="${esc(s.id)}" aria-pressed="${selected ? 'true' : 'false'}">
            <div style="min-width:0">
              <div class="sector-title-line">
                <span class="sector-dot" style="background:${esc(s.color)}"></span>
                <span class="sector-name-text">${esc(s.name)}</span>
              </div>
              <div class="sector-meta-line">
                <span>${s.count}只${hkHint}</span>
                ${s.red_count > 0 ? `<span class="sector-red-pill">${s.red_count}红灯</span>` : ''}
              </div>
            </div>
            <div style="min-width:0">
              <div class="progress-track">
                <div class="progress-fill" style="width:${s.crowding}%;background:${band.color}"></div>
              </div>
              <div class="sector-bar-meta">
                <span>均息 <strong class="num" style="color:var(--ink-primary)">${s.dy.toFixed(2)}%</strong>（需≥${s.required_dy.toFixed(1)}%）</span>
                <span style="color:${passReq ? '#0D9488' : 'var(--status-warn)'};font-weight:600">${passReq ? '达标' : '偏紧'}</span>
              </div>
            </div>
            <div class="sector-crowd-col">
              <div class="sector-crowd-pct" style="color:${band.color}">${Math.round(s.crowding)}%</div>
              <div class="sector-crowd-chg ${chgCls}">${chg > 0 ? '+' : ''}${chg.toFixed(2)}%</div>
            </div>
          </button>`;
      })
      .join('');

    hostEl.innerHTML = `
      <!-- 1. 国央企红利温度仪表盘（联动重算 + 10Y/30Y 超长债锚） -->
      <div class="card soe-hero-card">
        <div class="card-header" style="margin-bottom:8px">
          <div style="min-width:0">
            <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap">
              <h2 class="card-title">国央企红利温度计</h2>
              <span class="soe-pure-pill">100% 纯国央企</span>
            </div>
            <p class="card-subtitle" id="soe-gauge-scope-pill">${getGaugeScopeLabel(initTemp.count)}</p>
          </div>
          <button class="idx-help-trigger" id="btn-soe-rules" type="button" aria-label="查看国央企温度计规则" aria-expanded="${uiState.rulesOpen ? 'true' : 'false'}">
            <span>温度规则</span>
            <span class="info-btn" aria-hidden="true">?</span>
          </button>
        </div>

        <div class="collapsible-tray ${uiState.rulesOpen ? 'open' : ''}" id="soe-rules-tray">
          <div class="collapsible-inner">
            <div class="info-tip-box anom-rules-box" style="margin-bottom:10px">
              <div style="font-weight:700;color:var(--ink-primary);margin-bottom:3px">国央企红利温度怎么算？（0° 极寒便宜 → 100° 过热警惕）</div>
              <div><strong>1. 超长债利差锚（35%）</strong>：参照险资 FVOCI 类债定价，以篮子中位实得股息率对标 <strong>30Y 超长国债（${r30.toFixed(2)}%）</strong>与 <strong>10Y 国债（${r10.toFixed(2)}%）</strong>利差，利差越厚温度越冷。</div>
              <div><strong>2. 破净与 52 周位阶（25%）</strong>：融合中位市净率 PB 与近一年股价所处高低位阶，严防高位追涨。</div>
              <div><strong>3. 拥挤度与 AH 折价（20%）</strong>：衡量板块资金拥挤热度，并对高 AH 溢价下的港股折价给予安全垫修正。</div>
              <div><strong>4. 排雷质地过滤（20%）</strong>：结合安全过关率与红灯比例，防止“伪高息垃圾股”拉低温度误导抄底。</div>
            </div>
          </div>
        </div>

        <!-- 联动视角切换（切换时上方指针与读数原地丝滑补间！） -->
        <div class="soe-scope-controls">
          <div class="segmented" id="seg-soe-mkt" style="width:100%;display:grid;grid-template-columns:1fr 1fr 1fr">
            <button class="seg-btn ${uiState.marketFilter === 'all' ? 'active' : ''}" type="button" data-soe-mkt="all">A+H (${allItems.length})</button>
            <button class="seg-btn ${uiState.marketFilter === 'A' ? 'active' : ''}" type="button" data-soe-mkt="A">A股 (${aItems.length})</button>
            <button class="seg-btn ${uiState.marketFilter === 'HK' ? 'active' : ''}" type="button" data-soe-mkt="HK">港股通 (${hkItems.length})</button>
          </div>
          <div class="segmented soe-own-seg" id="seg-soe-own" style="width:100%;display:grid;grid-template-columns:1fr 1fr 1fr">
            <button class="seg-btn ${uiState.ownFilter === 'all' ? 'active' : ''}" type="button" data-soe-own="all">全部国央企</button>
            <button class="seg-btn ${uiState.ownFilter === 'central_soe' ? 'active' : ''}" type="button" data-soe-own="central_soe">央企 (${centralCnt})</button>
            <button class="seg-btn ${uiState.ownFilter === 'local_soe' ? 'active' : ''}" type="button" data-soe-own="local_soe">地方国企 (${localCnt})</button>
          </div>
        </div>

        <div class="gauge-wrap">
          <div id="soe-gauge-svg-wrap" style="width:100%;display:flex;justify-content:center">
            ${global.DividendCharts ? global.DividendCharts.renderGaugeSVG(initTemp, 'soe') : ''}
          </div>
          <div class="gauge-legend-dots">
            <span class="legend-dot-item"><span class="dot" style="background:#0D9488"></span>类债估值 <strong class="num" id="soe-legend-strat-val">${initTemp.strategic.toFixed(1)}°</strong></span>
            <span class="legend-dot-item"><span class="dot" style="background:#EA580C"></span>拥挤质地 <strong class="num" id="soe-legend-tact-val">${initTemp.tactical.toFixed(1)}°</strong></span>
          </div>
        </div>

        <!-- A股 vs 港股通 温度快速对比胶囊（点击即切视角，再点收回 A+H） -->
        <div class="soe-compare-strip">
          <button class="soe-cmp-chip ${uiState.marketFilter === 'A' ? 'is-active' : ''}" type="button" data-soe-quick-mkt="A">
            <span class="soe-cmp-lbl">A股国央企</span>
            <strong class="num" style="color:${tempA.band.color}">${tempA.total.toFixed(1)}°</strong>
            <span class="soe-cmp-sub">息 ${tempA.med_dy.toFixed(2)}%</span>
          </button>
          <button class="soe-cmp-chip ${uiState.marketFilter === 'HK' ? 'is-active' : ''}" type="button" data-soe-quick-mkt="HK">
            <span class="soe-cmp-lbl">港股通央企</span>
            <strong class="num" style="color:${tempHK.band.color}">${tempHK.total.toFixed(1)}°</strong>
            <span class="soe-cmp-sub">税后 ${tempHK.med_dy.toFixed(2)}%</span>
          </button>
          <div class="soe-bond-anchor-chip">
            <span class="soe-cmp-lbl">无风险国债锚</span>
            <strong class="num">10Y ${r10.toFixed(2)}%</strong>
            <span class="soe-cmp-sub">30Y ${r30.toFixed(2)}%</span>
          </div>
        </div>

        <!-- 国家「十五五」六张网 2×3 实时温度速览格（点击原地联动上方指针 + 过滤下方个股，再点收回） -->
        <div class="soe-sixnet-section">
          <div class="soe-sixnet-head">
            <div class="soe-sixnet-head-left">
              <span class="soe-sixnet-title">国家「六张网」温度速览</span>
              <button class="info-btn ${uiState.sixNetTipOpen ? 'active' : ''}" id="btn-soe-sixnet-tip" type="button" aria-label="什么是十五五六张网" aria-expanded="${uiState.sixNetTipOpen ? 'true' : 'false'}">?</button>
            </div>
            <button class="sixnet-multi-pill" id="btn-soe-net-multi" type="button" aria-pressed="${uiState.netFilter === 'multi' ? 'true' : 'false'}"></button>
          </div>

          <div class="collapsible-tray ${uiState.sixNetTipOpen ? 'open' : ''}" id="soe-sixnet-tip-tray">
            <div class="collapsible-inner">
              <div class="info-tip-box anom-rules-box" style="margin-bottom:8px">
                <div style="font-weight:700;color:var(--ink-primary);margin-bottom:3px">什么是国家「六张网」？（发改委 2026 两会 / 十五五核心主线）</div>
                <div>即 <strong>水网、新型电网、算力网、新一代通信网、城市地下管网、物流网</strong> 六大国家基础设施底座（2026 年投资超 7 万亿）。</div>
                <div><strong>严口径打标原则</strong>：仅给直接掌控、运营或核心承建六张网实体资产/装备的国央企打标（银行、白酒、纯煤纯油气等不强行贴标）；单股可命中多张网（如三大运营商同属「通信+算力」），点任意格即原地重算该网专属温度并筛出对应个股。</div>
              </div>
            </div>
          </div>

          <div class="sixnet-grid" id="soe-sixnet-grid" role="group" aria-label="六张网温度联动筛选"></div>
        </div>

        <!-- 4 项实时中位核心指标 -->
        <div class="soe-kpi-strip">
          <div class="soe-kpi-cell">
            <span class="soe-kpi-lbl">中位实得股息</span>
            <strong class="soe-kpi-val num" id="soe-kpi-dy">${initTemp.med_dy.toFixed(2)}%</strong>
            <span class="soe-kpi-sub">已扣港股红利税</span>
          </div>
          <div class="soe-kpi-cell">
            <span class="soe-kpi-lbl">30Y 超长债利差</span>
            <strong class="soe-kpi-val num" id="soe-kpi-s30" style="color:${initTemp.med_spread_30y >= 1.8 ? '#0D9488' : 'var(--ink-primary)'}">${initTemp.med_spread_30y >= 0 ? '+' : ''}${initTemp.med_spread_30y.toFixed(2)}%</strong>
            <span class="soe-kpi-sub num" id="soe-kpi-s10-sub">10Y ${initTemp.med_spread_10y >= 0 ? '+' : ''}${initTemp.med_spread_10y.toFixed(2)}%</span>
          </div>
          <div class="soe-kpi-cell">
            <span class="soe-kpi-lbl">中位市净率 PB</span>
            <strong class="soe-kpi-val num" id="soe-kpi-pb">${initTemp.med_pb.toFixed(2)}x</strong>
            <span class="soe-kpi-sub num" id="soe-kpi-pb-sub">破净占比 ${initTemp.broken_pb_pct}%</span>
          </div>
          <div class="soe-kpi-cell">
            <span class="soe-kpi-lbl">排雷安全过关</span>
            <strong class="soe-kpi-val num" id="soe-kpi-safe">${initTemp.safe_pct}%</strong>
            <span class="soe-kpi-sub num" id="soe-kpi-pos-sub">52周位阶 ${initTemp.med_pos_52w}%</span>
          </div>
        </div>

        <!-- 四维温度拆解进度条 -->
        <div class="soe-dims-grid">
          <div class="soe-dim-item">
            <div class="soe-dim-head"><span>10Y/30Y利差锚 (35%)</span><strong class="num" id="soe-dim-val-spread"></strong></div>
            <div class="progress-track"><div class="progress-fill" id="soe-dim-bar-spread"></div></div>
          </div>
          <div class="soe-dim-item">
            <div class="soe-dim-head"><span>破净与52周位阶 (25%)</span><strong class="num" id="soe-dim-val-valpos"></strong></div>
            <div class="progress-track"><div class="progress-fill" id="soe-dim-bar-valpos"></div></div>
          </div>
          <div class="soe-dim-item">
            <div class="soe-dim-head"><span>拥挤与AH折价 (20%)</span><strong class="num" id="soe-dim-val-crowd"></strong></div>
            <div class="progress-track"><div class="progress-fill" id="soe-dim-bar-crowd"></div></div>
          </div>
          <div class="soe-dim-item">
            <div class="soe-dim-head"><span>排雷安全质地 (20%)</span><strong class="num" id="soe-dim-val-quality"></strong></div>
            <div class="progress-track"><div class="progress-fill" id="soe-dim-bar-quality"></div></div>
          </div>
        </div>

        <!-- 一句话小白操作指令 -->
        <div class="soe-directive-box" id="soe-directive-box" style="border-left-color:${initTemp.band.color}">
          <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;margin-bottom:4px">
            <span class="soe-regime-tag" id="soe-regime-tag" style="color:${initTemp.band.color};background:${initTemp.band.bg}">${esc(initTemp.regime)}</span>
            <span class="soe-directive-headline" id="soe-directive-headline">${esc(initTemp.headline)}</span>
          </div>
          <p class="soe-directive-advice" id="soe-directive-advice">${esc(initTemp.advice)}</p>
        </div>
      </div>

      <!-- 2. 国央企内部「高切低」拥挤排行 -->
      <div class="card">
        <div class="card-header">
          <div>
            <h3 class="card-title">国央企内部「高切低」拥挤排行</h3>
            <p class="card-subtitle">当前 ${esc(hottest.name)} 最拥挤 (${Math.round(hottest.crowding)}%)，${esc(coldest.name)} 处左侧低位 (${Math.round(coldest.crowding)}%) · 点板块联动温度与成分股</p>
          </div>
        </div>
        <div class="sector-list" id="soe-sector-list">${sectorRowsHtml}</div>
        <div class="collapsible-tray ${uiState.selectedSectorId ? 'open' : ''}" id="soe-sector-insight-tray">
          <div class="collapsible-inner" id="soe-sector-insight-inner">${renderSectorInsightHtml()}</div>
        </div>
      </div>

      <!-- 3. A+H 国央企成分股排雷与精选（6 字段全覆盖） -->
      <div class="card" id="soe-stocks-card">
        <div class="card-header" style="margin-bottom:10px">
          <div>
            <h3 class="card-title">国央企成分股排雷与精选</h3>
            <p class="card-subtitle" id="soe-count-label"></p>
          </div>
          <span class="fib-auto-pill num">${ov.safe}过关${ov.danger > 0 ? ` · ${ov.danger}红灯` : ''}</span>
        </div>

        <div class="soe-active-net-banner hidden" id="soe-active-net-banner"></div>

        <div class="const-toolbar">
          <div class="search-wrap">
            <span class="search-icon" aria-hidden="true">
              <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round">
                <circle cx="11" cy="11" r="8"/><path d="m21 21-4.3-4.3"/>
              </svg>
            </span>
            <input
              class="search-input"
              id="soe-search-input"
              type="search"
              inputmode="search"
              autocomplete="off"
              placeholder="搜国央企名称、代码、六张网或破净（如：算力、管网、神华、00941）"
              value="${esc(uiState.searchQuery)}"
            >
            <button class="search-clear-btn ${uiState.searchQuery ? 'is-visible' : ''}" id="soe-search-clear" type="button" aria-label="清除搜索">✕</button>
          </div>

          <div class="chip-scroll" id="soe-filter-chips" role="group" aria-label="国央企快捷筛选"></div>

          <!-- 手机端专用 1 键排序条（宽屏直接用表头排序，自动隐藏） -->
          <div class="soe-sort-bar" role="group" aria-label="排序方式">
            <span class="soe-sort-lbl">排序</span>
            <button class="soe-sort-pill" type="button" data-soe-sort="safety_score">体检分 <span class="sort-arrow">▼</span></button>
            <button class="soe-sort-pill" type="button" data-soe-sort="dividend_yield">实得股息 <span class="sort-arrow">▼</span></button>
            <button class="soe-sort-pill" type="button" data-soe-sort="spread_30y">30Y利差 <span class="sort-arrow">▼</span></button>
            <button class="soe-sort-pill" type="button" data-soe-sort="payout_ratio">分红率 <span class="sort-arrow">▼</span></button>
            <button class="soe-sort-pill" type="button" data-soe-sort="change_pct">涨跌 <span class="sort-arrow">▼</span></button>
          </div>
        </div>

        <div id="soe-stock-list-host"></div>

        <div class="const-expand-row" id="soe-expand-wrap"></div>

        <div class="const-meta-foot">
          <span>池源：000824国企 + 000825央企 + 931233港股央企（0 非国央企）</span>
          <span>10Y ${r10.toFixed(2)}% / 30Y ${r30.toFixed(2)}% · 港股已扣税 · 汇率 ${Number(data.meta.hkdcny || 0.85).toFixed(4)}</span>
        </div>
      </div>`;

    // 绑定温度规则 (?) 折叠卡
    const rulesBtn = hostEl.querySelector('#btn-soe-rules');
    const rulesTray = hostEl.querySelector('#soe-rules-tray');
    if (rulesBtn && rulesTray) {
      rulesBtn.addEventListener('click', () => {
        haptic();
        uiState.rulesOpen = !uiState.rulesOpen;
        rulesBtn.setAttribute('aria-expanded', uiState.rulesOpen ? 'true' : 'false');
        rulesBtn.classList.toggle('active', uiState.rulesOpen);
        rulesTray.classList.toggle('open', uiState.rulesOpen);
      });
    }

    // 绑定六张网口径 (?) 折叠说明与「多网共振」快捷胶囊
    const sixTipBtn = hostEl.querySelector('#btn-soe-sixnet-tip');
    const sixTipTray = hostEl.querySelector('#soe-sixnet-tip-tray');
    if (sixTipBtn && sixTipTray) {
      sixTipBtn.addEventListener('click', () => {
        haptic();
        uiState.sixNetTipOpen = !uiState.sixNetTipOpen;
        sixTipBtn.setAttribute('aria-expanded', uiState.sixNetTipOpen ? 'true' : 'false');
        sixTipBtn.classList.toggle('active', uiState.sixNetTipOpen);
        sixTipTray.classList.toggle('open', uiState.sixNetTipOpen);
      });
    }
    const multiBtn = hostEl.querySelector('#btn-soe-net-multi');
    if (multiBtn) {
      multiBtn.addEventListener('click', () => {
        if (multiBtn.disabled) return;
        haptic();
        uiState.netFilter = uiState.netFilter === 'multi' ? null : 'multi';
        uiState.expanded = false;
        updateAllInPlace(hostEl, true);
      });
    }

    // 绑定分段控件（A+H / A股 / 港股通 & 全部 / 央企 / 地方国企）
    const initSegs = () => {
      if (global.DividendMotion) {
        global.DividendMotion.syncSegmentedThumb(hostEl.querySelector('#seg-soe-mkt'), true);
        global.DividendMotion.syncSegmentedThumb(hostEl.querySelector('#seg-soe-own'), true);
      }
    };
    requestAnimationFrame(initSegs);

    hostEl.querySelectorAll('[data-soe-mkt]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const next = btn.getAttribute('data-soe-mkt');
        if (next === uiState.marketFilter) return;
        haptic();
        uiState.marketFilter = next;
        uiState.expanded = false;
        updateAllInPlace(hostEl, true);
      });
    });

    hostEl.querySelectorAll('[data-soe-own]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const next = btn.getAttribute('data-soe-own');
        if (next === uiState.ownFilter) return;
        haptic();
        uiState.ownFilter = next;
        uiState.expanded = false;
        updateAllInPlace(hostEl, true);
      });
    });

    // 绑定 A股 vs 港股通 快速对比胶囊（再按收回 A+H）
    hostEl.querySelectorAll('[data-soe-quick-mkt]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const m = btn.getAttribute('data-soe-quick-mkt');
        haptic();
        uiState.marketFilter = uiState.marketFilter === m ? 'all' : m;
        uiState.expanded = false;
        updateAllInPlace(hostEl, true);
      });
    });

    // 绑定子板块点击联动（同时驱动温度表盘 + 列表，再点收回）
    hostEl.querySelectorAll('[data-soe-sector]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const sid = btn.getAttribute('data-soe-sector');
        haptic();
        uiState.selectedSectorId = uiState.selectedSectorId === sid ? null : sid;
        uiState.expanded = false;
        updateAllInPlace(hostEl, true);
      });
    });

    // 绑定手机排序条
    hostEl.querySelectorAll('.soe-sort-bar [data-soe-sort]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const k = btn.getAttribute('data-soe-sort');
        haptic();
        if (uiState.sortKey === k) {
          uiState.sortDir = uiState.sortDir === 'desc' ? 'asc' : 'desc';
        } else {
          uiState.sortKey = k;
          uiState.sortDir = 'desc';
        }
        updateAllInPlace(hostEl, false);
      });
    });

    // 绑定实时搜索（原地过滤，绝不丢失输入框焦点）
    const searchInput = hostEl.querySelector('#soe-search-input');
    const clearBtn = hostEl.querySelector('#soe-search-clear');
    if (searchInput) {
      searchInput.addEventListener('input', (e) => {
        uiState.searchQuery = e.target.value || '';
        uiState.expanded = false;
        updateAllInPlace(hostEl, false);
      });
    }
    if (clearBtn) {
      clearBtn.addEventListener('click', () => {
        haptic();
        uiState.searchQuery = '';
        uiState.expanded = false;
        if (searchInput) {
          searchInput.value = '';
          searchInput.focus();
        }
        updateAllInPlace(hostEl, false);
      });
    }

    updateAllInPlace(hostEl, false);
  }

  function mount(hostEl, cn10yOverride, cn30yOverride, forceReload = false) {
    if (!hostEl) return;
    if (typeof cn10yOverride === 'number' && Number.isFinite(cn10yOverride)) {
      uiState.cn10y = cn10yOverride;
    }
    if (typeof cn30yOverride === 'number' && Number.isFinite(cn30yOverride)) {
      uiState.cn30y = cn30yOverride;
    }
    if (global.DividendConstituents && global.DividendConstituents.setRates) {
      global.DividendConstituents.setRates(effectiveCn10y(), effectiveCn30y());
    }

    if (uiState.data && !forceReload) {
      renderMountedView(hostEl);
      return;
    }

    renderLoadingSkeleton(hostEl);
    load(forceReload)
      .then(() => {
        if (document.body.contains(hostEl)) {
          renderMountedView(hostEl);
        }
      })
      .catch(() => {
        if (document.body.contains(hostEl)) {
          renderErrorState(hostEl);
        }
      });
  }

  function syncTheme(hostEl) {
    if (!hostEl || !uiState.data) return;
    const temp = global.DividendEngine.computeSoeTemperature(getGaugeScopeItems(), effectiveCn10y(), effectiveCn30y());
    const wrap = hostEl.querySelector('#soe-gauge-svg-wrap');
    if (wrap && global.DividendCharts) {
      wrap.innerHTML = global.DividendCharts.renderGaugeSVG(temp, 'soe');
    }
  }

  global.DividendSoe = {
    load,
    mount,
    syncTheme,
  };
})(window);
