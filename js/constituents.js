/**
 * 中证红利 (000922) 100 只成分股高切低联动面板与个股分红排雷体检抽屉
 * =====================================================================
 * 设计原则：
 * 1. 复杂留给系统：100 只成分股由后端完成银行/非金融差异化排雷打分，首屏一秒见结论；
 * 2. 此刻没用的不出现：无红灯时不展示红灯筛选胶囊，未选板块时不展开板块解读，通过项默认折叠、未通过项自动展开；
 * 3. 原地更新零闪烁：搜索、筛选、排序、点选板块、模拟纠偏均只局部更新受影响 DOM，绝不重建搜索框或上方图表；
 * 4. 统一苹果动效语言：复用 DividendMotion（1:1 跟手下拉抽屉、数值补间、composite-only 过渡、尊重减少动态效果）。
 */
(function (global) {
  'use strict';

  const DEFAULT_VISIBLE_LIMIT = 15;

  const uiState = {
    data: null,
    loadingPromise: null,
    cn10y: null,
    cn30y: null,
    selectedSectorId: null,
    marketFilter: 'all', // 'all' | 'A' | 'HK'
    ownershipFilter: 'all', // 'all' | 'central_soe' | 'local_soe' | 'private' | 'other'
    safetyFilter: 'all', // 'all' | 'low_crowd_safe' | 'safe' | 'warning' | 'danger' | 'anomalous' | 'ex_soon'
    searchQuery: '',
    sortKey: 'safety_score', // 'safety_score' | 'dividend_yield' | 'change_pct' | 'weight'
    sortDir: 'desc',
    expanded: false,
    // Audit drawer state
    auditOpen: false,
    auditCode: null,
    auditItemPool: null,
    auditSimMode: false,
    auditFraudState: {},
    auditFactorState: {},
    auditLastScore: 0,
    auditBound: false,
  };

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
    if (typeof uiState.cn10y === 'number' && Number.isFinite(uiState.cn10y)) {
      return uiState.cn10y;
    }
    return uiState.data && uiState.data.meta && typeof uiState.data.meta.cn10y === 'number'
      ? uiState.data.meta.cn10y
      : 1.56;
  }

  function effectiveCn30y() {
    if (typeof uiState.cn30y === 'number' && Number.isFinite(uiState.cn30y)) {
      return uiState.cn30y;
    }
    if (uiState.data && uiState.data.meta && typeof uiState.data.meta.cn30y === 'number') {
      return uiState.data.meta.cn30y;
    }
    return Math.round((effectiveCn10y() + 0.36) * 100) / 100;
  }

  function setRates(cn10yOverride, cn30yOverride) {
    if (typeof cn10yOverride === 'number' && Number.isFinite(cn10yOverride)) {
      uiState.cn10y = cn10yOverride;
    }
    if (typeof cn30yOverride === 'number' && Number.isFinite(cn30yOverride)) {
      uiState.cn30y = cn30yOverride;
    }
  }

  function getStockSpread(item) {
    return Number(item.dividend_yield) - effectiveCn10y();
  }

  function getStockSpread30y(item) {
    return Number(item.dividend_yield) - effectiveCn30y();
  }

  function isLowCrowdingSafe(item) {
    return item.safety_level === 'safe' && Number(item.crowding) <= 40;
  }

  async function load(bypassCache = false) {
    if (uiState.data && !bypassCache) return uiState.data;
    if (uiState.loadingPromise && !bypassCache) return uiState.loadingPromise;

    const url = bypassCache ? `./data/constituents.json?t=${Date.now()}` : './data/constituents.json';
    const promise = fetch(url, { cache: bypassCache ? 'no-store' : 'default' })
      .then((resp) => {
        if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
        return resp.json();
      })
      .then((json) => {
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

  function renderLoadingSkeleton(hostEl) {
    hostEl.innerHTML = `
      <div class="card skeleton-card" aria-busy="true">
        <div class="skeleton-bar" style="width:52%;height:18px"></div>
        <div class="skeleton-bar" style="width:82%;height:13px;margin-top:8px"></div>
        <div class="skeleton-bar" style="width:100%;height:42px;margin-top:12px"></div>
        <div class="skeleton-bar" style="width:100%;height:42px;margin-top:8px"></div>
        <div class="skeleton-bar" style="width:100%;height:42px;margin-top:8px"></div>
      </div>
      <div class="card skeleton-card" aria-busy="true">
        <div class="skeleton-bar" style="width:48%;height:18px"></div>
        <div class="skeleton-bar" style="width:100%;height:38px;margin-top:12px"></div>
        <div class="skeleton-bar" style="width:100%;height:140px;margin-top:10px"></div>
      </div>`;
  }

  function renderErrorState(hostEl) {
    hostEl.innerHTML = `
      <div class="card" style="text-align:center;padding:24px 16px">
        <div style="font-weight:700;margin-bottom:6px">暂未加载中证红利 100 成分股数据</div>
        <div class="card-subtitle" style="margin-bottom:12px">请检查网络连接后重试</div>
        <button class="btn btn-primary btn-sm" id="btn-retry-const" type="button">重新加载成分股</button>
      </div>`;
    const btn = hostEl.querySelector('#btn-retry-const');
    if (btn) {
      btn.addEventListener('click', () => {
        haptic();
        mount(hostEl, uiState.cn10y, true);
      });
    }
  }

  function hasRealAnomaly(item) {
    return item.anomaly_max_level === 'critical' || item.anomaly_max_level === 'warn';
  }

  function getBeijingTodayIso() {
    return new Date(Date.now() + 8 * 3600 * 1000).toISOString().slice(0, 10);
  }

  function diffCalendarDays(targetIso, baseIso) {
    if (!targetIso || !baseIso) return null;
    const t = Date.parse(`${targetIso}T00:00:00Z`);
    const b = Date.parse(`${baseIso}T00:00:00Z`);
    if (!Number.isFinite(t) || !Number.isFinite(b)) return null;
    return Math.round((t - b) / 86400000);
  }

  function shortMd(iso) {
    if (!iso || iso.length < 10) return '待定';
    return `${Number(iso.slice(5, 7))}月${Number(iso.slice(8, 10))}日`;
  }

  /**
   * 除息短期交易节奏引擎（跨领域借鉴航班登机时间轴 + 潮汐势能二维研判）
   * 严格遵守「切勿随意提醒」：仅在真正临近除息（0–15天）、刚除息消化期（1–10天）或近60天内有待落地预案时才触发，其余时间 100% 静默。
   */
  function evaluateDividendRhythm(item) {
    const ev = item && item.div_event;
    if (!ev || typeof ev !== 'object') return null;

    const today = getBeijingTodayIso();
    const isHK = item.market === 'HK';
    const exDate = ev.ex_date || null;
    const recDate = ev.record_date || null;
    const payDate = ev.pay_date || null;
    const noticeDate = ev.notice_date || null;
    const period = ev.period || '最新一期';
    const plan = ev.plan || '';
    const progress = ev.progress || '';
    const singleDy =
      typeof ev.single_dy === 'number' && Number.isFinite(ev.single_dy) && ev.single_dy > 0
        ? ev.single_dy
        : ev.per_share && item.price > 0
          ? Math.round((Number(ev.per_share) / Number(item.price)) * 10000) / 100
          : null;

    const pos52w = typeof item.pos_52w === 'number' && Number.isFinite(item.pos_52w) ? item.pos_52w : null;
    const gain52w = typeof item.gain_from_52w_low === 'number' && Number.isFinite(item.gain_from_52w_low) ? item.gain_from_52w_low : null;
    const isHighPos = (pos52w !== null && pos52w >= 70) || (gain52w !== null && gain52w >= 20);
    const dyPart = singleDy ? `，单次除息约 ${singleDy.toFixed(2)}%` : '';
    const posText =
      pos52w !== null
        ? `当前股价位于近一年 ${Math.round(pos52w)}% ${pos52w >= 70 ? '偏高' : pos52w <= 35 ? '偏低' : '中位'}区间${gain52w !== null && gain52w >= 12 ? `（距 52 周低点 +${gain52w.toFixed(1)}%）` : ''}`
        : '';

    // 情况 1：已公告确切除权除息日
    if (exDate) {
      const d = diffCalendarDays(exDate, today);
      if (d === null) return null;

      // 超过 15 天未到，或已除息超过 10 天 -> 严格静默，绝不随意打扰！
      if (d > 15 || d < -10) return null;

      const steps = isHK
        ? [
            { label: '当前', val: d > 0 ? `距除净 ${d}天` : d === 0 ? '今日除净' : `已除净 ${Math.abs(d)}天`, state: d > 0 ? 'active' : 'done' },
            { label: '除净日', val: shortMd(exDate), state: d === 0 ? 'active' : d < 0 ? 'done' : 'pending' },
            { label: payDate ? '派息日' : '登记日', val: shortMd(payDate || recDate), state: d < 0 ? 'active' : 'pending' },
          ]
        : [
            { label: '当前', val: d > 1 ? `距除息 ${d}天` : d === 1 ? '登记截止日' : d === 0 ? '今日除息' : `刚除息 ${Math.abs(d)}天`, state: d > 1 ? 'active' : 'done' },
            { label: '股权登记', val: shortMd(recDate), state: d === 1 ? 'active' : d <= 0 ? 'done' : 'pending' },
            { label: '除权除息', val: shortMd(exDate), state: d === 0 ? 'active' : d < 0 ? 'done' : 'pending' },
          ];

      // 1a. 临近除息（1–15 天内）
      if (d >= 1) {
        const exWord = isHK ? '除净' : '除息';
        const listTag = d === 1 ? `明日${exWord}` : `${d}日${exWord}`;
        const dateLine = isHK
          ? `${period}分红（${plan}${dyPart}）将于 ${exDate} 除净${recDate ? `、${recDate} 登记` : ''}。`
          : `${period}分红（${plan}${dyPart}）将于 ${recDate || '除息前一日'} 股权登记、${exDate} 除权除息。`;

        if (d === 1) {
          return {
            stage: 'record_day',
            tone: 'warn',
            badge: isHK ? '明日除净 · 今日含权最后机会' : '明日除息 · 今日股权登记',
            headline: isHK ? '明日开盘除净 · 留意短线波动' : '今日收盘持仓即享本次分红，明日除息',
            detail: `${dateLine}${posText ? `${posText}。` : ''}${isHighPos ? '前期已有可观涨幅，谨防尾盘抢权透支及明日除息后短期贴权回落。' : '明日开盘参考价将按每股分红自然下调，切勿误判为大跌。'}`,
            action: isHK
              ? '港股通需在今日收盘前持有方可享本次派息（自动扣 20%–28% 红利税）；不建议仅为拿息在尾盘追高。'
              : '新买入切勿为“白拿分红”短线追高（A股个人持股不足 1 个月卖出需补缴 20% 红利税，反而倒亏税费）；长线底仓安心持有即可。',
            listTag,
            showInList: true,
            daysToEx: d,
            steps,
          };
        }

        if (isHighPos) {
          return {
            stage: 'pre_ex_high',
            tone: 'warn',
            badge: `距${exWord} ${d} 天 · 防抢权贴权`,
            headline: `临近${exWord}且股价处近一年高位，防范抢权透支或短期贴权`,
            detail: `${dateLine}${posText}，临近${exWord}前易出现短线抢权透支、${exWord}后获利盘兑现引发短期贴权波动。`,
            action: isHK
              ? '已持仓者安心收息；新增资金不必急于除净前追高，可观察除净后是否自然回踩再分批介入。'
              : '已持仓者忽略短线波动安心吃息；新资金严禁为拿息追高抢权（短线卖出反被扣 20% 红利税），可等除息后回踩再择机低吸。',
            listTag,
            showInList: true,
            daysToEx: d,
            steps,
          };
        }

        return {
          stage: 'pre_ex_calm',
          tone: 'info',
          badge: `距${exWord} ${d} 天 · 理性看除权`,
          headline: isHK ? `将于 ${shortMd(exDate)} 除净，留意参考价自然下调` : `将于 ${shortMd(exDate)} 除权除息，抢权透支压力可控`,
          detail: `${dateLine}${posText ? `${posText}，前期并未过度透支。` : ''}${exWord}日开盘参考价将自然扣除每股派息额，总资产权益不变。`,
          action: isHK
            ? '港股通须在除净日前买入方享本次派息；结合自身仓位按计划分批配置，无需刻意博弈除净日涨跌。'
            : '长线收息可按节奏配置；若仅打算短线持有（<1个月），建议避开除息前抢权以免卖出时补缴 20% 红利税。',
          listTag,
          showInList: true,
          daysToEx: d,
          steps,
        };
      }

      // 1b. 今日除权除息
      if (d === 0) {
        return {
          stage: 'ex_day',
          tone: 'warn',
          badge: isHK ? '今日除净' : '今日除权除息',
          headline: `今日完成除息，开盘参考价已自然下调${singleDy ? `约 ${singleDy.toFixed(2)}%` : ''}`,
          detail: `${period}分红（${plan}）今日正式${isHK ? '除净' : '除权除息'}。软件显示的开盘跳空属分红除权正常调整，并非基本面利空。${isHighPos ? '因前期涨幅可观，盘中需防范短线获利资金借除息兑现带来短期贴权。' : ''}`,
          action: isHK
            ? '今日新买入不再享有本次分红，但价格已同步除净；若因短期贴权回踩且质地过关，可纳入观察买点。'
            : '今日买入不享本次分红但已按除息后折价成交（无需承担短期分红税），适合结合支撑位冷静观察。',
          listTag: isHK ? '今日除净' : '今日除息',
          showInList: true,
          daysToEx: 0,
          steps,
        };
      }

      // 1c. 刚刚除息（1–10 天消化期）
      const daysAgo = Math.abs(d);
      return {
        stage: 'post_ex',
        tone: 'info',
        badge: `刚除息 ${daysAgo} 天 · 消化观察期`,
        headline: `已于 ${shortMd(exDate)} 完成除息，观察短期贴权/填权节奏`,
        detail: `${period}分红（${plan}${dyPart}）已于 ${daysAgo} 天前完成${isHK ? '除净' : '除息'}，当前处于除息后的短期兑现消化窗口。`,
        action: '若短期因贴权抛压回踩且公司基本面无财报异常，反而往往比除息前抢权给出更舒服的分批买点。',
        listTag: null,
        showInList: false,
        daysToEx: d,
        steps,
      };
    }

    // 情况 2：无确切除息日，但近 60 天内已公告明确分红预案/过会方案（如招商银行董事会决议通过）
    if (noticeDate && /预案|通过|决定|提议/.test(progress)) {
      const age = diffCalendarDays(today, noticeDate);
      if (age !== null && age >= -2 && age <= 60) {
        return {
          stage: 'pending',
          tone: 'info',
          badge: '分红方案待落地',
          headline: `${period}分红方案已公告（${progress}），除息日待定`,
          detail: `已于 ${noticeDate} 披露 ${period}分红方案（${plan}${dyPart}），目前处于「${progress}」阶段，尚未公布具体股权登记日与除息日。`,
          action: '无需提前抢跑；系统每日自动追踪实施公告，除息日一旦公布将自动为您点亮倒计时提醒。',
          listTag: null,
          showInList: false,
          daysToEx: null,
          steps: [
            { label: '方案公告', val: shortMd(noticeDate), state: 'done' },
            { label: '当前进展', val: progress.slice(0, 6), state: 'active' },
            { label: '除权除息', val: '待公告', state: 'pending' },
          ],
        };
      }
    }

    return null;
  }

  function hasImminentExDiv(item) {
    const r = evaluateDividendRhythm(item);
    return Boolean(r && r.showInList);
  }

  function getOwnershipMeta(item) {
    if (!item || !item.ownership_type) return null;
    const type = item.ownership_type;
    const label =
      item.ownership_label ||
      (type === 'central_soe' ? '央企' : type === 'local_soe' ? '国企' : type === 'private' ? '民企' : '公众');
    const cls =
      type === 'central_soe'
        ? 'own-central'
        : type === 'local_soe'
          ? 'own-local'
          : type === 'private'
            ? 'own-private'
            : 'own-other';
    const fullGroup =
      type === 'central_soe'
        ? '央企'
        : type === 'local_soe'
          ? '地方国企'
          : type === 'private'
            ? '民营企业'
            : label === '外资'
              ? '外资控股'
              : label === '港资'
                ? '港资蓝筹'
                : '公众/混改企业';
    return {
      type,
      label,
      cls,
      fullGroup,
      controller: item.controller_name || '',
      note: item.controller_note || '',
    };
  }

  function isBrokenPb(item) {
    const pb = Number(item.pb);
    return Number.isFinite(pb) && pb > 0 && pb < 1;
  }

  function getFilteredItems() {
    if (!uiState.data || !Array.isArray(uiState.data.items)) return [];
    const q = uiState.searchQuery.trim().toLowerCase();

    const list = uiState.data.items.filter((item) => {
      const mkt = item.market || 'A';
      if (uiState.marketFilter !== 'all' && mkt !== uiState.marketFilter) return false;
      if (uiState.selectedSectorId && item.sector_id !== uiState.selectedSectorId) return false;
      if (uiState.ownershipFilter !== 'all' && item.ownership_type !== uiState.ownershipFilter) return false;
      if (uiState.safetyFilter === 'low_crowd_safe' && !isLowCrowdingSafe(item)) return false;
      if (uiState.safetyFilter === 'safe' && item.safety_level !== 'safe') return false;
      if (uiState.safetyFilter === 'broken_pb' && !isBrokenPb(item)) return false;
      if (uiState.safetyFilter === 'warning' && item.safety_level !== 'warning') return false;
      if (uiState.safetyFilter === 'danger' && item.safety_level !== 'danger') return false;
      if (uiState.safetyFilter === 'anomalous' && !hasRealAnomaly(item)) return false;
      if (uiState.safetyFilter === 'ex_soon' && !hasImminentExDiv(item)) return false;
      if (q) {
        const own = getOwnershipMeta(item);
        const ownSearch = own
          ? `${own.label} ${own.fullGroup} ${own.type === 'central_soe' ? '央企 中央国企' : own.type === 'local_soe' ? '国企 地方国企' : own.type === 'private' ? '民企 民营' : '公众 混改 外资 港资'} ${own.controller}`
          : '';
        const pbSearch = isBrokenPb(item) ? '破净 pb<1' : '';
        const hay = `${item.name} ${item.code} ${item.sector} ${item.sub_segment || ''} ${item.anomaly_top_tag || ''} ${ownSearch} ${pbSearch} ${mkt === 'HK' ? '港股 港股通 hk' : 'a股'}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });

    const dir = uiState.sortDir === 'asc' ? 1 : -1;
    const key = uiState.sortKey;
    list.sort((a, b) => {
      let va = Number(a[key]);
      let vb = Number(b[key]);
      if (!Number.isFinite(va)) va = -9999;
      if (!Number.isFinite(vb)) vb = -9999;
      if (va !== vb) return (va - vb) * dir;
      // Tie-breaker: higher safety score, then higher dividend yield
      if (b.safety_score !== a.safety_score) return b.safety_score - a.safety_score;
      return b.dividend_yield - a.dividend_yield;
    });

    return list;
  }

  function getSectorScopedCounts() {
    const items = (uiState.data && uiState.data.items) || [];
    const baseScoped = items.filter((x) => {
      const mkt = x.market || 'A';
      if (uiState.marketFilter !== 'all' && mkt !== uiState.marketFilter) return false;
      if (uiState.selectedSectorId && x.sector_id !== uiState.selectedSectorId) return false;
      return true;
    });

    const ownCounts = { central_soe: 0, local_soe: 0, private: 0, other: 0 };
    for (const x of baseScoped) {
      if (x.ownership_type && Object.prototype.hasOwnProperty.call(ownCounts, x.ownership_type)) {
        ownCounts[x.ownership_type] += 1;
      }
    }

    const scoped =
      uiState.ownershipFilter === 'all'
        ? baseScoped
        : baseScoped.filter((x) => x.ownership_type === uiState.ownershipFilter);

    let safe = 0;
    let warning = 0;
    let danger = 0;
    let lowCrowdSafe = 0;
    let brokenPb = 0;
    let anomalous = 0;
    let exSoon = 0;
    for (const x of scoped) {
      if (x.safety_level === 'safe') safe += 1;
      else if (x.safety_level === 'warning') warning += 1;
      else if (x.safety_level === 'danger') danger += 1;
      if (isLowCrowdingSafe(x)) lowCrowdSafe += 1;
      if (isBrokenPb(x)) brokenPb += 1;
      if (hasRealAnomaly(x)) anomalous += 1;
      if (hasImminentExDiv(x)) exSoon += 1;
    }
    return {
      baseTotal: baseScoped.length,
      ownCounts,
      total: scoped.length,
      safe,
      warning,
      danger,
      lowCrowdSafe,
      brokenPb,
      anomalous,
      exSoon,
    };
  }

  function renderOwnershipChipsHtml(counts) {
    const oc = counts.ownCounts || {};
    const totalTagged = (oc.central_soe || 0) + (oc.local_soe || 0) + (oc.private || 0) + (oc.other || 0);
    if (totalTagged === 0) return '';

    const pills = [
      { id: 'all', label: '全部属性', activeCls: 'active', show: true },
      { id: 'central_soe', label: `央企 ${oc.central_soe}`, activeCls: 'active-central', show: oc.central_soe > 0 },
      { id: 'local_soe', label: `国企 ${oc.local_soe}`, activeCls: 'active-local', show: oc.local_soe > 0 },
      { id: 'private', label: `民企 ${oc.private}`, activeCls: 'active-private', show: oc.private > 0 },
      { id: 'other', label: `公众/外资 ${oc.other}`, activeCls: 'active-other', show: oc.other > 0 },
    ];

    return pills
      .filter((p) => p.show)
      .map((p) => {
        const isAct = uiState.ownershipFilter === p.id;
        return `<button class="filter-pill ${isAct ? p.activeCls : ''}" type="button" data-const-own="${p.id}" aria-pressed="${isAct ? 'true' : 'false'}">${p.label}</button>`;
      })
      .join('');
  }

  function renderSectorInsightHtml() {
    if (!uiState.selectedSectorId || !uiState.data) return '';
    const sec = uiState.data.sectors.find((s) => s.id === uiState.selectedSectorId);
    if (!sec) return '';
    const passReq = sec.dy >= sec.required_dy;
    const totalN = uiState.data.meta ? uiState.data.meta.total : uiState.data.items.length;
    const wtPart = sec.weight_sum > 0 ? `（000922 权重 ${sec.weight_sum.toFixed(1)}%）` : '（红利低波/质量核心池）';
    return `
      <div class="sector-insight-card" style="border-left-color:${esc(sec.color)}">
        <div class="sector-insight-head">
          <span class="sector-insight-title">${esc(sec.name)} · ${sec.count} 只${wtPart}</span>
          <button class="sector-clear-link" id="btn-clear-sector" type="button">查看全部 ${totalN} 只</button>
        </div>
        <div>${esc(sec.note)}</div>
        <div style="margin-top:4px;font-size:11px;color:var(--ink-tertiary)">
          板块均息 <strong class="num" style="color:var(--ink-primary)">${sec.dy.toFixed(2)}%</strong>
          （广发波动补偿需 ≥${sec.required_dy.toFixed(1)}%，${passReq ? '已达标' : '偏紧'}）·
          安全过关 <strong class="num" style="color:var(--status-ok)">${sec.safe_count}/${sec.count}</strong>
          ${sec.red_count > 0 ? ` · 红灯 <strong class="num" style="color:var(--status-danger)">${sec.red_count}</strong>` : ''}
        </div>
      </div>`;
  }

  function renderFilterChipsHtml(countsOverride) {
    const c = countsOverride || getSectorScopedCounts();
    const pills = [
      {
        id: 'all',
        label: `全部 ${c.total}`,
        activeCls: 'active',
        show: true,
      },
      {
        id: 'low_crowd_safe',
        label: `低拥挤高切低 ${c.lowCrowdSafe}`,
        activeCls: 'active-cool',
        show: c.lowCrowdSafe > 0 && !uiState.selectedSectorId,
      },
      {
        id: 'safe',
        label: `安全过关 ${c.safe}`,
        activeCls: 'active-ok',
        show: c.safe > 0,
      },
      {
        id: 'broken_pb',
        label: `破净 ${c.brokenPb}`,
        activeCls: 'active-cool',
        show: c.brokenPb > 0,
      },
      {
        id: 'warning',
        label: `需留意 ${c.warning}`,
        activeCls: 'active-warn',
        show: c.warning > 0,
      },
      {
        id: 'danger',
        label: `伪高息红灯 ${c.danger}`,
        activeCls: 'active-danger',
        show: c.danger > 0,
      },
      {
        id: 'anomalous',
        label: `财报异常 ${c.anomalous}`,
        activeCls: 'active-warn',
        show: c.anomalous > 0,
      },
      {
        id: 'ex_soon',
        label: `近期除息 ${c.exSoon}`,
        activeCls: 'active-cool',
        show: c.exSoon > 0,
      },
    ];

    return pills
      .filter((p) => p.show)
      .map((p) => {
        const isAct = uiState.safetyFilter === p.id;
        return `<button class="filter-pill ${isAct ? p.activeCls : ''}" type="button" data-const-filter="${p.id}" aria-pressed="${isAct ? 'true' : 'false'}">${p.label}</button>`;
      })
      .join('');
  }

  function renderSortHeaders(hostEl) {
    hostEl.querySelectorAll('[data-const-sort]').forEach((btn) => {
      const k = btn.getAttribute('data-const-sort');
      const isAct = uiState.sortKey === k;
      btn.classList.toggle('is-active', isAct);
      const arrow = btn.querySelector('.sort-arrow');
      if (arrow) {
        arrow.style.opacity = isAct ? '1' : '0.32';
        arrow.classList.toggle('is-asc', isAct && uiState.sortDir === 'asc');
      }
    });
  }

  function renderStockRowsHtml(items) {
    if (!items.length) {
      return `
        <tr>
          <td colspan="6">
            <div class="const-empty-box">
              <div style="font-weight:700;color:var(--ink-primary);margin-bottom:4px">没有符合当前条件的成分股</div>
              <div>可尝试清除搜索关键词或切换筛选标签</div>
              <button class="btn btn-sm" id="btn-reset-const-filters" type="button" style="margin-top:10px">重置全部筛选</button>
            </div>
          </td>
        </tr>`;
    }

    const limit = uiState.expanded ? items.length : DEFAULT_VISIBLE_LIMIT;
    const slice = items.slice(0, limit);

    return slice
      .map((item) => {
        const sp = getStockSpread(item);
        const chg = Number(item.change_pct) || 0;
        const chgCls = chg > 0 ? 'up-text' : chg < 0 ? 'down-text' : '';
        const chgStr = `${chg > 0 ? '+' : ''}${chg.toFixed(2)}%`;

        let badgeText = `${item.safety_score}分`;
        let badgeCls = 'safe';
        if (item.safety_level === 'danger') {
          badgeText = `红灯 ${item.safety_red}`;
          badgeCls = 'danger';
        } else if (item.safety_level === 'warning') {
          badgeText = `留意 ${item.safety_score}`;
          badgeCls = 'warning';
        } else {
          badgeText = `过关 ${item.safety_score}`;
          badgeCls = 'safe';
        }

        const isHK = item.market === 'HK';
        const isExt = item.pool === 'core_leader';
        const own = getOwnershipMeta(item);
        const ownTag = own ? `<span class="stock-own-tag ${own.cls}">${esc(own.label)}</span>` : '';
        const hkTag = isHK ? '<span class="stock-hk-tag">港股通</span>' : '';
        const pbTag = isBrokenPb(item) ? '<span class="stock-pb-tag">破净</span>' : '';
        const lowTag = isLowCrowdingSafe(item) ? '<span class="stock-low-tag">低拥挤</span>' : '';
        const anomLvl = item.anomaly_max_level || 'none';
        const anomTag =
          anomLvl === 'critical'
            ? `<span class="stock-anom-tag is-critical">! ${esc(item.anomaly_top_tag || '财报异常')}</span>`
            : anomLvl === 'warn'
              ? `<span class="stock-anom-tag is-warn">▲ ${esc(item.anomaly_top_tag || '需核实')}</span>`
              : anomLvl === 'info'
                ? `<span class="stock-anom-tag is-info">${esc(item.anomaly_top_tag || '周期提示')}</span>`
                : '';

        const rhythm = evaluateDividendRhythm(item);
        const exTag =
          rhythm && rhythm.showInList && rhythm.listTag
            ? `<span class="stock-ex-tag ${rhythm.tone === 'warn' ? 'is-warn' : 'is-info'}">${esc(rhythm.listTag)}</span>`
            : '';

        const weightDisplay = isHK ? '港股通' : isExt ? '质量/低波' : `${Number(item.weight).toFixed(2)}%`;
        const priceDisplay = isHK ? `HK$${Number(item.price).toFixed(2)}` : Number(item.price).toFixed(2);
        const codeDisplay = isHK ? `${item.code}.HK` : item.code;

        return `
          <tr class="clickable-row" data-stock-code="${esc(item.code)}" tabindex="0" role="button" aria-label="查看 ${esc(item.name)} 分红排雷体检">
            <td>
              <div class="stock-name-main">
                <span>${esc(item.name)}</span>
                ${ownTag}${hkTag}${pbTag}${lowTag}${exTag}${anomTag}
              </div>
              <div class="stock-sub-line">
                <span class="num">${esc(codeDisplay)}</span>
                <span>·</span>
                <span>${esc(item.sector)}</span>
                ${!isHK && isExt ? '<span>· 核心龙头</span>' : ''}
              </div>
            </td>
            <td class="num-col col-wide">
              <div style="font-weight:600">${weightDisplay}</div>
              <div class="stock-sub-line" style="justify-content:flex-end">拥挤 ${Math.round(item.crowding)}%</div>
            </td>
            <td class="num-col">
              <div style="font-weight:800;color:var(--ink-primary)">${Number(item.dividend_yield).toFixed(2)}%</div>
              <div class="stock-sub-line" style="justify-content:flex-end;color:${sp >= 2.2 ? '#0D9488' : 'var(--ink-tertiary)'}">${isHK ? '税后·' : '息差 '}${sp >= 0 ? '+' : ''}${sp.toFixed(2)}%</div>
            </td>
            <td class="num-col col-wide">
              <div>ROE ${Number(item.roe).toFixed(1)}%</div>
              <div class="stock-sub-line" style="justify-content:flex-end">分红率 ${Math.round(item.payout_ratio)}%</div>
            </td>
            <td class="num-col">
              <div style="font-weight:600">${priceDisplay}</div>
              <div class="stock-sub-line ${chgCls}" style="justify-content:flex-end;font-weight:600">${chgStr}</div>
            </td>
            <td class="num-col">
              <span class="safety-badge ${badgeCls}">${badgeText}</span>
            </td>
          </tr>`;
      })
      .join('');
  }

  function updateTableAndPillsInPlace(hostEl) {
    if (!hostEl || !uiState.data) return;

    // 1. Update sector row selection & smooth insight tray
    hostEl.querySelectorAll('[data-sector-id]').forEach((btn) => {
      const sid = btn.getAttribute('data-sector-id');
      const active = sid === uiState.selectedSectorId;
      btn.classList.toggle('is-selected', active);
      btn.setAttribute('aria-pressed', active ? 'true' : 'false');
    });

    const insightTray = hostEl.querySelector('#sector-insight-tray');
    const insightInner = hostEl.querySelector('#sector-insight-inner');
    if (insightTray && insightInner) {
      if (uiState.selectedSectorId) {
        insightInner.innerHTML = renderSectorInsightHtml();
        insightTray.classList.add('open');
        const clr = insightInner.querySelector('#btn-clear-sector');
        if (clr) {
          clr.addEventListener('click', () => {
            haptic();
            uiState.selectedSectorId = null;
            uiState.expanded = false;
            updateTableAndPillsInPlace(hostEl);
          });
        }
      } else {
        insightTray.classList.remove('open');
      }
    }

    // 2. If current ownershipFilter or safetyFilter became invalid under selected sector/market, fall back gracefully
    let counts = getSectorScopedCounts();
    if (uiState.ownershipFilter !== 'all' && !(counts.ownCounts && counts.ownCounts[uiState.ownershipFilter] > 0)) {
      uiState.ownershipFilter = 'all';
      counts = getSectorScopedCounts();
    }
    if (
      (uiState.safetyFilter === 'low_crowd_safe' && (counts.lowCrowdSafe === 0 || uiState.selectedSectorId)) ||
      (uiState.safetyFilter === 'broken_pb' && counts.brokenPb === 0) ||
      (uiState.safetyFilter === 'danger' && counts.danger === 0) ||
      (uiState.safetyFilter === 'warning' && counts.warning === 0) ||
      (uiState.safetyFilter === 'anomalous' && counts.anomalous === 0) ||
      (uiState.safetyFilter === 'ex_soon' && counts.exSoon === 0)
    ) {
      uiState.safetyFilter = 'all';
    }

    // 3a. Update enterprise ownership filter chips (hidden automatically if data has no ownership tags)
    const ownWrap = hostEl.querySelector('#const-own-chips');
    if (ownWrap) {
      const ownHtml = renderOwnershipChipsHtml(counts);
      ownWrap.innerHTML = ownHtml;
      ownWrap.classList.toggle('hidden', !ownHtml);
      ownWrap.querySelectorAll('[data-const-own]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const next = btn.getAttribute('data-const-own');
          haptic();
          uiState.ownershipFilter = uiState.ownershipFilter === next && next !== 'all' ? 'all' : next;
          uiState.expanded = false;
          updateTableAndPillsInPlace(hostEl);
        });
      });
    }

    // 3b. Update safety / signal filter chips
    const chipWrap = hostEl.querySelector('#const-filter-chips');
    if (chipWrap) {
      chipWrap.innerHTML = renderFilterChipsHtml(counts);
      chipWrap.querySelectorAll('[data-const-filter]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const next = btn.getAttribute('data-const-filter');
          haptic();
          uiState.safetyFilter = uiState.safetyFilter === next && next !== 'all' ? 'all' : next;
          uiState.expanded = false;
          updateTableAndPillsInPlace(hostEl);
        });
      });
    }

    // 4. Update sort header arrows
    renderSortHeaders(hostEl);

    // 5. Update search clear button visibility
    const clearBtn = hostEl.querySelector('#const-search-clear');
    if (clearBtn) {
      clearBtn.classList.toggle('is-visible', uiState.searchQuery.length > 0);
    }

    // 6. Compute filtered rows and update tbody + count + expand button
    const filtered = getFilteredItems();
    const tbody = hostEl.querySelector('#const-table-body');
    if (tbody) {
      tbody.innerHTML = renderStockRowsHtml(filtered);
      tbody.querySelectorAll('[data-stock-code]').forEach((tr) => {
        const code = tr.getAttribute('data-stock-code');
        tr.addEventListener('click', () => openAudit(code));
        tr.addEventListener('keydown', (e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            openAudit(code);
          }
        });
      });
      const resetBtn = tbody.querySelector('#btn-reset-const-filters');
      if (resetBtn) {
        resetBtn.addEventListener('click', () => {
          haptic();
          uiState.selectedSectorId = null;
          uiState.marketFilter = 'all';
          uiState.ownershipFilter = 'all';
          uiState.safetyFilter = 'all';
          uiState.searchQuery = '';
          uiState.expanded = false;
          const inp = hostEl.querySelector('#const-search-input');
          if (inp) inp.value = '';
          hostEl.querySelectorAll('[data-const-mkt]').forEach((b) => {
            b.classList.toggle('active', b.getAttribute('data-const-mkt') === 'all');
          });
          const segMkt = hostEl.querySelector('#seg-const-mkt');
          if (segMkt && window.DividendMotion) window.DividendMotion.syncSegmentedThumb(segMkt, false);
          updateTableAndPillsInPlace(hostEl);
        });
      }
    }

    const countEl = hostEl.querySelector('#const-count-label');
    if (countEl) {
      const secObj = uiState.selectedSectorId
        ? uiState.data.sectors.find((s) => s.id === uiState.selectedSectorId)
        : null;
      const mktPrefix = uiState.marketFilter === 'HK' ? '港股通' : uiState.marketFilter === 'A' ? 'A股' : 'A+H全景';
      const ownNameMap = { central_soe: '央企', local_soe: '地方国企', private: '民企', other: '公众/外资' };
      const ownPart = uiState.ownershipFilter !== 'all' ? ` · ${ownNameMap[uiState.ownershipFilter] || ''}` : '';
      const scopeName = secObj ? `${secObj.name}(${mktPrefix})` : `${mktPrefix}红利样本`;
      countEl.textContent = `${scopeName}${ownPart} · 共 ${filtered.length} 只 · 点个股看分红排雷体检`;
    }

    const expandWrap = hostEl.querySelector('#const-expand-wrap');
    if (expandWrap) {
      if (filtered.length > DEFAULT_VISIBLE_LIMIT) {
        const remain = filtered.length - DEFAULT_VISIBLE_LIMIT;
        expandWrap.innerHTML = `
          <button class="btn btn-sm" id="btn-toggle-const-expand" type="button">
            ${uiState.expanded ? `收起列表（仅看前 ${DEFAULT_VISIBLE_LIMIT} 只）` : `展开剩余 ${remain} 只成分股（共 ${filtered.length} 只）`}
          </button>`;
        const expBtn = expandWrap.querySelector('#btn-toggle-const-expand');
        if (expBtn) {
          expBtn.addEventListener('click', () => {
            haptic();
            uiState.expanded = !uiState.expanded;
            updateTableAndPillsInPlace(hostEl);
          });
        }
      } else {
        expandWrap.innerHTML = '';
      }
    }
  }

  function renderMountedCards(hostEl) {
    const data = uiState.data;
    if (!data || !Array.isArray(data.sectors)) return;

    const sectors = data.sectors.slice().sort((a, b) => b.crowding - a.crowding);
    const hottest = sectors[0];
    const coldest = sectors[sectors.length - 1];
    const ov = data.safety_overview || { safe: 0, warning: 0, danger: 0, low_crowding_safe: 0 };
    const aCnt = data.meta.a_count || data.items.filter((x) => (x.market || 'A') === 'A').length;
    const hkCnt = data.meta.hk_count || data.items.filter((x) => x.market === 'HK').length;

    const sectorRowsHtml = sectors
      .map((s) => {
        const band = window.DividendEngine.getTempBand(s.crowding);
        const passReq = s.dy >= s.required_dy;
        const chg = Number(s.avg_chg) || 0;
        const chgCls = chg > 0 ? 'up-text' : chg < 0 ? 'down-text' : '';
        const selected = uiState.selectedSectorId === s.id;
        const hkHint = s.hk_count > 0 ? `含${s.hk_count}港` : '';
        const wtBadge = s.weight_sum > 0 ? `${s.count}只${hkHint ? '·' + hkHint : '·' + s.weight_sum.toFixed(0) + '%'}` : `${s.count}只 · 核心龙头`;
        return `
          <button class="sector-row-btn ${selected ? 'is-selected' : ''}" type="button" data-sector-id="${esc(s.id)}" aria-pressed="${selected ? 'true' : 'false'}">
            <div style="min-width:0">
              <div class="sector-title-line">
                <span class="sector-dot" style="background:${esc(s.color)}"></span>
                <span class="sector-name-text">${esc(s.name)}</span>
              </div>
              <div class="sector-meta-line">
                <span>${wtBadge}</span>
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
      <div class="card">
        <div class="card-header">
          <div>
            <h3 class="card-title">红利内部「高切低」拥挤排行</h3>
            <p class="card-subtitle">当前 ${esc(hottest.name)} 最拥挤 (${Math.round(hottest.crowding)}%)，${esc(coldest.name)} 处左侧低位 (${Math.round(coldest.crowding)}%) · 点板块联动 A+H 成分股</p>
          </div>
        </div>
        <div class="sector-list" id="const-sector-list">${sectorRowsHtml}</div>
        <div class="collapsible-tray ${uiState.selectedSectorId ? 'open' : ''}" id="sector-insight-tray">
          <div class="collapsible-inner" id="sector-insight-inner">${renderSectorInsightHtml()}</div>
        </div>
      </div>

      <div class="card" id="const-stocks-card">
        <div class="card-header" style="margin-bottom:10px">
          <div>
            <h3 class="card-title">A+H 红利核心成分股排雷与精选</h3>
            <p class="card-subtitle" id="const-count-label">A+H全景红利样本 · 共 ${data.meta.total} 只 · 点个股看分红排雷体检</p>
          </div>
          <span class="fib-auto-pill num">${ov.safe}过关${ov.danger > 0 ? ` · ${ov.danger}红灯` : ''}</span>
        </div>

        <div class="const-toolbar">
          ${hkCnt > 0 ? `
          <div class="segmented" id="seg-const-mkt" style="width:100%;display:grid;grid-template-columns:1fr 1fr 1fr">
            <button class="seg-btn ${uiState.marketFilter === 'all' ? 'active' : ''}" type="button" data-const-mkt="all">全部 (${data.meta.total})</button>
            <button class="seg-btn ${uiState.marketFilter === 'A' ? 'active' : ''}" type="button" data-const-mkt="A">A股 (${aCnt})</button>
            <button class="seg-btn ${uiState.marketFilter === 'HK' ? 'active' : ''}" type="button" data-const-mkt="HK">港股通 (${hkCnt})</button>
          </div>` : ''}

          <div class="search-wrap">
            <span class="search-icon" aria-hidden="true">
              <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round">
                <circle cx="11" cy="11" r="8"/><path d="m21 21-4.3-4.3"/>
              </svg>
            </span>
            <input
              class="search-input"
              id="const-search-input"
              type="search"
              inputmode="search"
              autocomplete="off"
              placeholder="搜名称、代码、行业或属性（如：央企、民企、美的、00941）"
              value="${esc(uiState.searchQuery)}"
            >
            <button class="search-clear-btn ${uiState.searchQuery ? 'is-visible' : ''}" id="const-search-clear" type="button" aria-label="清除搜索">✕</button>
          </div>

          <div class="chip-scroll own-chip-row" id="const-own-chips" role="group" aria-label="企业属性筛选"></div>
          <div class="chip-scroll" id="const-filter-chips" role="group" aria-label="快捷筛选"></div>
        </div>

        <div class="stock-table-wrap">
          <table class="stock-table">
            <thead>
              <tr>
                <th>名称 / 板块</th>
                <th class="num-col col-wide">
                  <button class="th-sort" type="button" data-const-sort="weight">归属 / 权重 <span class="sort-arrow">▼</span></button>
                </th>
                <th class="num-col">
                  <button class="th-sort" type="button" data-const-sort="dividend_yield">实得股息 <span class="sort-arrow">▼</span></button>
                </th>
                <th class="num-col col-wide">盈利 / 分红</th>
                <th class="num-col">
                  <button class="th-sort" type="button" data-const-sort="change_pct">最新 / 涨跌 <span class="sort-arrow">▼</span></button>
                </th>
                <th class="num-col">
                  <button class="th-sort" type="button" data-const-sort="safety_score">体检 <span class="sort-arrow">▼</span></button>
                </th>
              </tr>
            </thead>
            <tbody id="const-table-body"></tbody>
          </table>
        </div>

        <div class="const-expand-row" id="const-expand-wrap"></div>

        <div class="const-meta-foot">
          <span>样本：${esc(data.meta.official_source || '000922 + 港股通高息')}</span>
          <span>行情日 ${esc(data.meta.trade_date)} · 港股股息已自动扣20%/28%税</span>
        </div>
      </div>`;

    // Bind A/HK market segmented toggle
    const segMkt = hostEl.querySelector('#seg-const-mkt');
    if (segMkt) {
      if (window.DividendMotion) {
        requestAnimationFrame(() => window.DividendMotion.syncSegmentedThumb(segMkt, true));
      }
      segMkt.querySelectorAll('[data-const-mkt]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const next = btn.getAttribute('data-const-mkt');
          if (next === uiState.marketFilter) return;
          haptic();
          uiState.marketFilter = next;
          uiState.expanded = false;
          segMkt.querySelectorAll('[data-const-mkt]').forEach((b) => {
            b.classList.toggle('active', b.getAttribute('data-const-mkt') === next);
          });
          if (window.DividendMotion) window.DividendMotion.syncSegmentedThumb(segMkt, false);
          updateTableAndPillsInPlace(hostEl);
        });
      });
    }

    // Bind sector row clicks (toggle selection in-place, never re-render outer card!)
    hostEl.querySelectorAll('[data-sector-id]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const sid = btn.getAttribute('data-sector-id');
        haptic();
        uiState.selectedSectorId = uiState.selectedSectorId === sid ? null : sid;
        uiState.expanded = false;
        updateTableAndPillsInPlace(hostEl);
      });
    });

    // Bind search input (live in-place filtering, preserves focus)
    const searchInput = hostEl.querySelector('#const-search-input');
    const clearBtn = hostEl.querySelector('#const-search-clear');
    if (searchInput) {
      searchInput.addEventListener('input', (e) => {
        uiState.searchQuery = e.target.value || '';
        uiState.expanded = false;
        updateTableAndPillsInPlace(hostEl);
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
        updateTableAndPillsInPlace(hostEl);
      });
    }

    // Bind column sorting
    hostEl.querySelectorAll('[data-const-sort]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const k = btn.getAttribute('data-const-sort');
        haptic();
        if (uiState.sortKey === k) {
          uiState.sortDir = uiState.sortDir === 'desc' ? 'asc' : 'desc';
        } else {
          uiState.sortKey = k;
          uiState.sortDir = 'desc';
        }
        updateTableAndPillsInPlace(hostEl);
      });
    });

    // Initial table + chips paint
    updateTableAndPillsInPlace(hostEl);
  }

  function mount(hostEl, cn10yOverride, forceReload = false) {
    if (!hostEl) return;
    if (typeof cn10yOverride === 'number' && Number.isFinite(cn10yOverride)) {
      uiState.cn10y = cn10yOverride;
    }

    if (uiState.data && !forceReload) {
      renderMountedCards(hostEl);
      return;
    }

    renderLoadingSkeleton(hostEl);
    load(forceReload)
      .then(() => {
        // Ensure host is still attached to DOM
        if (document.body.contains(hostEl)) {
          renderMountedCards(hostEl);
        }
      })
      .catch(() => {
        if (document.body.contains(hostEl)) {
          renderErrorState(hostEl);
        }
      });
  }

  // ---------------- Interactive Stock Dividend Safety Audit Drawer ----------------
  function ensureAuditBindings() {
    if (uiState.auditBound) return;
    const backdrop = document.getElementById('stock-audit-backdrop');
    const sheet = document.getElementById('stock-audit-sheet');
    const closeBtn = document.getElementById('btn-close-audit');
    if (!backdrop || !sheet) return;
    uiState.auditBound = true;

    if (closeBtn) closeBtn.addEventListener('click', closeAudit);
    backdrop.addEventListener('click', (e) => {
      if (e.target === backdrop) closeAudit();
    });
    if (window.DividendMotion) {
      window.DividendMotion.bindSheetSwipe(backdrop, sheet, closeAudit);
    }
  }

  function computeEffectiveAudit(item) {
    const base = item.audit;
    const frauds = base.frauds.map((f) => ({
      ...f,
      effTriggered:
        uiState.auditFraudState[f.id] !== undefined ? uiState.auditFraudState[f.id] : Boolean(f.triggered),
    }));
    const factors = base.factors.map((f) => ({
      ...f,
      effPassed:
        uiState.auditFactorState[f.id] !== undefined ? uiState.auditFactorState[f.id] : Boolean(f.passed),
    }));

    const redCount = frauds.filter((f) => f.effTriggered).length;
    const passCount = factors.filter((f) => f.effPassed).length;
    const rawScore = factors.reduce((acc, f) => acc + (f.effPassed ? Number(f.weight) : 0), 0);
    const anomalies = Array.isArray(base.anomalies) ? base.anomalies : [];
    const critAnoms = anomalies.filter((a) => a.severity === 'critical');

    const isModified =
      frauds.some((f) => f.effTriggered !== Boolean(f.triggered)) ||
      factors.some((f) => f.effPassed !== Boolean(f.passed));

    let score = rawScore;
    let level = 'safe';
    if (redCount > 0) {
      score = 0;
      level = 'danger';
    } else if (!isModified && critAnoms.length > 0) {
      score = Math.min(rawScore, 58);
      level = 'warning';
    } else if (rawScore < 70) {
      level = 'warning';
    }

    const spread = getStockSpread(item);
    let verdictTitle = '';
    let verdictAdvice = '';
    if (level === 'danger') {
      verdictTitle = base.verdict_title && !isModified ? base.verdict_title : `触发 ${redCount} 项伪高息红灯 · 一票否决`;
      verdictAdvice =
        base.verdict_advice && !isModified
          ? base.verdict_advice
          : '高息表象下存在分红中断、盈利断崖、透支派息或高杠杆偿债隐患，建议回避，切勿仅因静态股息率高而接飞刀。';
    } else if (!isModified && critAnoms.length > 0) {
      verdictTitle = `检出 ${critAnoms.length} 项高危财报异常 · 已自动降级拦截`;
      verdictAdvice = `核心异常：${critAnoms.slice(0, 2).map((a) => a.title).join('、')}。系统已自动拦截高分评价，请务必先查看下方「财报异常提醒」拆解内情。`;
    } else if (level === 'warning') {
      verdictTitle = `质地得分 ${score} 分 · 存在短板需留意`;
      verdictAdvice = '未触发一票否决红灯，但股债息差、现金流覆盖或风险补偿尚有缺口，建议等待回调或对比同板块高分标的。';
    } else if (Number(item.crowding) <= 40) {
      verdictTitle = `质地过关（${score}分）且处低拥挤左侧区`;
      verdictAdvice = `无排雷红灯、股债利差 ${spread >= 0 ? '+' : ''}${spread.toFixed(2)}%，且所属${item.sector}拥挤度仅 ${Math.round(item.crowding)}%，是承接银行/水电止盈资金做内部高切低的优选。`;
    } else if (Number(item.crowding) >= 75) {
      verdictTitle = `质地过关（${score}分）但板块短期偏拥挤`;
      verdictAdvice = `分红底座扎实，但所属${item.sector}拥挤度已达 ${Math.round(item.crowding)}%，已持仓者安心收息，新增资金建议逢回撤低吸或切向低拥挤板块。`;
    } else {
      verdictTitle = `质地过关（${score}分）· 稳健红利底仓`;
      verdictAdvice = `无排雷红灯，6 项硬指标通过 ${passCount}/6 项，股债利差 ${spread >= 0 ? '+' : ''}${spread.toFixed(2)}%，可作为中证红利稳健配置观察。`;
    }

    return { frauds, factors, redCount, passCount, score, level, verdictTitle, verdictAdvice, isModified };
  }

  function updateAuditVerdictInPlace(item, animateScore = false) {
    const res = computeEffectiveAudit(item);
    const card = document.getElementById('audit-verdict-card');
    const titleEl = document.getElementById('audit-verdict-title');
    const adviceEl = document.getElementById('audit-verdict-advice');
    const scoreEl = document.getElementById('audit-score-num');
    const subEl = document.getElementById('audit-score-sub');
    const simBanner = document.getElementById('audit-sim-banner');

    if (card) {
      card.classList.remove('is-safe', 'is-warning', 'is-danger');
      card.classList.add(res.level === 'danger' ? 'is-danger' : res.level === 'warning' ? 'is-warning' : 'is-safe');
    }
    if (titleEl) titleEl.textContent = res.verdictTitle;
    if (adviceEl) adviceEl.textContent = res.verdictAdvice;

    const scoreColor =
      res.level === 'danger' ? 'var(--status-danger)' : res.level === 'warning' ? 'var(--status-warn)' : 'var(--status-ok)';

    if (scoreEl) {
      scoreEl.style.color = scoreColor;
      if (animateScore && window.DividendMotion) {
        window.DividendMotion.tween('audit-score', uiState.auditLastScore, res.score, 260, (v) => {
          scoreEl.textContent = Math.round(v);
        });
      } else {
        scoreEl.textContent = String(res.score);
      }
    }
    uiState.auditLastScore = res.score;

    if (subEl) {
      subEl.textContent = res.redCount > 0 ? `${res.redCount} 项红灯 · ${res.passCount}/6 通过` : `${res.passCount}/6 项硬指标通过`;
    }

    if (simBanner) {
      simBanner.classList.toggle('hidden', !res.isModified);
    }

    // Update check rows visual status in-place (preserves open/closed state smoothly)
    res.frauds.forEach((f) => {
      const row = document.querySelector(`[data-check-fraud="${f.id}"]`);
      if (!row) return;
      row.classList.toggle('is-fail', f.effTriggered);
      const dot = row.querySelector('.check-status-dot');
      if (dot) {
        dot.className = `check-status-dot ${f.effTriggered ? 'danger' : 'ok'}`;
        dot.textContent = f.effTriggered ? '!' : '✓';
      }
      const badge = row.querySelector('.check-badge');
      if (badge) {
        badge.textContent = f.effTriggered ? '触发红灯' : '安全';
        badge.style.color = f.effTriggered ? 'var(--status-danger)' : 'var(--status-ok)';
      }
      const cb = row.querySelector('.sim-toggle-box');
      if (cb) cb.checked = f.effTriggered;
    });

    res.factors.forEach((f) => {
      const row = document.querySelector(`[data-check-factor="${f.id}"]`);
      if (!row) return;
      row.classList.toggle('is-warn', !f.effPassed);
      const dot = row.querySelector('.check-status-dot');
      if (dot) {
        dot.className = `check-status-dot ${f.effPassed ? 'ok' : 'warn'}`;
        dot.textContent = f.effPassed ? '✓' : '!';
      }
      const cb = row.querySelector('.sim-toggle-box');
      if (cb) cb.checked = f.effPassed;
    });
  }

  function renderAuditBody(item) {
    const body = document.getElementById('audit-sheet-body');
    if (!body) return;

    const eff = computeEffectiveAudit(item);
    const spread = getStockSpread(item);
    const isBank = item.sector_id === 'bank';
    const chg = Number(item.change_pct) || 0;
    const chgCls = chg > 0 ? 'up-text' : chg < 0 ? 'down-text' : '';

    const CF_COV_TIP =
      '「经营现金流对现金分红覆盖倍数」（简称现金流覆盖）= 公司主业实际赚进兜里的经营现金流 ÷ 当年现金分红总额，用来判断分红是不是「真金白银赚出来的」：≥1.5x 最安全（赚回的现金是分红的 1.5 倍以上，发完息还有富余）；1.0x–1.5x 偏紧（刚好够发，抗波动余量小）；<1.0x 须警惕（主业回款不够发股息，可能动用账面老本、卖资产或借债硬撑）。';

    const fraudsHtml = eff.frauds
      .map((f) => {
        const open = f.effTriggered; // Auto-open triggered red flags so user sees risk immediately
        const showCfTip = !isBank && f.id === 'overpay';
        return `
          <div class="check-item ${f.effTriggered ? 'is-fail' : ''} ${open ? 'is-open' : ''}" data-check-fraud="${esc(f.id)}">
            <div class="check-item-head">
              <div class="sim-check-slot">
                <input class="sim-toggle-box" type="checkbox" ${f.effTriggered ? 'checked' : ''} data-sim-fraud="${esc(f.id)}" aria-label="模拟切换 ${esc(f.label)}">
              </div>
              <button class="check-item-btn" type="button" data-toggle-check="fraud-${esc(f.id)}" aria-expanded="${open ? 'true' : 'false'}">
                <div class="check-item-left">
                  <span class="check-status-dot ${f.effTriggered ? 'danger' : 'ok'}">${f.effTriggered ? '!' : '✓'}</span>
                  <div style="min-width:0">
                    <div class="check-title">${esc(f.label)}</div>
                    <div class="check-rule">${esc(f.title)}</div>
                  </div>
                </div>
                <div class="check-item-right">
                  <span class="check-badge" style="color:${f.effTriggered ? 'var(--status-danger)' : 'var(--status-ok)'}">${f.effTriggered ? '触发红灯' : '安全'}</span>
                  <svg class="check-chevron" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="m6 9 6 6 6-6"/></svg>
                </div>
              </button>
              ${showCfTip ? `<button class="info-btn check-info-btn" type="button" data-audit-tip="fraud-overpay-cf" aria-label="什么是现金流覆盖" aria-expanded="false">?</button>` : ''}
            </div>
            ${showCfTip ? `<div class="collapsible-tray" data-audit-tip-tray="fraud-overpay-cf"><div class="collapsible-inner"><div class="info-tip-box audit-inline-tip">${esc(CF_COV_TIP)}</div></div></div>` : ''}
            <div class="collapsible-tray ${open ? 'open' : ''}" data-check-tray="fraud-${esc(f.id)}">
              <div class="collapsible-inner">
                <div class="check-reason-body">${esc(f.reason)}</div>
              </div>
            </div>
          </div>`;
      })
      .join('');

    const factorsHtml = eff.factors
      .map((f) => {
        const open = !f.effPassed; // Auto-open failed factors so user doesn't have to hunt for weaknesses
        const showCfTip = !isBank && f.id === 'cash_quality';
        return `
          <div class="check-item ${!f.effPassed ? 'is-warn' : ''} ${open ? 'is-open' : ''}" data-check-factor="${esc(f.id)}">
            <div class="check-item-head">
              <div class="sim-check-slot">
                <input class="sim-toggle-box" type="checkbox" ${f.effPassed ? 'checked' : ''} data-sim-factor="${esc(f.id)}" aria-label="模拟切换 ${esc(f.title)}">
              </div>
              <button class="check-item-btn" type="button" data-toggle-check="factor-${esc(f.id)}" aria-expanded="${open ? 'true' : 'false'}">
                <div class="check-item-left">
                  <span class="check-status-dot ${f.effPassed ? 'ok' : 'warn'}">${f.effPassed ? '✓' : '!'}</span>
                  <div style="min-width:0">
                    <div class="check-title">${esc(f.title)} <span style="font-weight:500;color:var(--ink-tertiary)">(${f.weight}分)</span></div>
                    <div class="check-rule">${esc(f.short_rule)}</div>
                  </div>
                </div>
                <div class="check-item-right">
                  <span class="check-badge">${esc(f.badge)}</span>
                  <svg class="check-chevron" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="m6 9 6 6 6-6"/></svg>
                </div>
              </button>
              ${showCfTip ? `<button class="info-btn check-info-btn" type="button" data-audit-tip="factor-cf" aria-label="什么是经营现金流对现金分红覆盖倍数" aria-expanded="false">?</button>` : ''}
            </div>
            ${showCfTip ? `<div class="collapsible-tray" data-audit-tip-tray="factor-cf"><div class="collapsible-inner"><div class="info-tip-box audit-inline-tip">${esc(CF_COV_TIP)}</div></div></div>` : ''}
            <div class="collapsible-tray ${open ? 'open' : ''}" data-check-tray="factor-${esc(f.id)}">
              <div class="collapsible-inner">
                <div class="check-reason-body">${esc(f.reason)}</div>
              </div>
            </div>
          </div>`;
      })
      .join('');

    const logic = item.audit.logic || {};
    const anomalies = Array.isArray(item.audit.anomalies) ? item.audit.anomalies : [];
    const critCount = anomalies.filter((a) => a.severity === 'critical').length;
    const warnCount = anomalies.filter((a) => a.severity === 'warn').length;
    const hasProfitDistortion = anomalies.some((a) =>
      ['low_base_surge', 'non_recurring_boost', 'rev_profit_diverge'].includes(a.id)
    );

    const ANOM_RULES_HTML = `
      <div class="info-tip-box anom-rules-box">
        <div style="font-weight:700;color:var(--ink-primary);margin-bottom:4px">系统自动为您交叉排查的 10 类财报异常（财务小白避坑清单）</div>
        <div><strong>1. 分红断供 / 缩水</strong>：近 18 个月停发分红，或年度每股分红较上年锐减 ≥40%。</div>
        <div><strong>2. 上年 / 本期亏损</strong>：上一完整财年或本期出现亏损，盈利底座脆弱。</div>
        <div><strong>3. 非经常损益注水</strong>：扣非主业亏损、暴跌或非经常收益占净利 ≥45%（卖资产/炒股假暴增）。</div>
        <div><strong>4. 低基数暴增幻觉</strong>：去年亏损或微利基数极低，算出三四位数增速但年化 ROE 仍很低。</div>
        <div><strong>5. 营收与利润背离</strong>：营业收入在下滑（≤-5%），净利润却反向暴涨（≥+40%）。</div>
        <div><strong>6. 纸面富贵（现金流偏弱）</strong>：经营现金流不到账面利润的一半，或不足以覆盖现金分红。</div>
        <div><strong>7. 盈利孱弱</strong>：年化 ROE 过低（非银行 &lt;5%、银行 &lt;6%），赚钱效率不如稳健理财。</div>
        <div><strong>8. 超额透支派息</strong>：非金融分红率 &gt;95%，属于分光甚至吃老本式分红。</div>
        <div><strong>9. 股息率畸高（≥8%）</strong>：市场往往在用下跌提前定价来年业绩或分红下调。</div>
        <div><strong>10. 业绩骤降 / 周期高景气</strong>：区分主业真暴增的周期高点（勿线性外推）与业绩滑坡（≤-25%）。</div>
      </div>`;

    let anomalySectionHtml = '';
    if (!anomalies.length) {
      anomalySectionHtml = `
        <div class="anom-section-wrap">
          <div class="anom-clear-strip">
            <div class="anom-clear-left">
              <span class="check-status-dot ok" aria-hidden="true">✓</span>
              <span><strong>财报异常排查通过</strong> · 无上年亏损、低基数暴增或非经常注水</span>
            </div>
            <button class="info-btn" type="button" data-audit-tip="anom-rules" aria-label="查看十维异常排查标准" aria-expanded="false">?</button>
          </div>
          <div class="collapsible-tray" data-audit-tip-tray="anom-rules">
            <div class="collapsible-inner">${ANOM_RULES_HTML}</div>
          </div>
        </div>`;
    } else {
      const countSummary = [
        critCount > 0 ? `${critCount} 项高危` : '',
        warnCount > 0 ? `${warnCount} 项核实` : '',
        critCount === 0 && warnCount === 0 ? `${anomalies.length} 项提示` : '',
      ]
        .filter(Boolean)
        .join(' · ');

      const anomCardsHtml = anomalies
        .map((a) => {
          const icon = a.severity === 'critical' ? '!' : a.severity === 'warn' ? '▲' : 'i';
          const sevCls = a.severity === 'critical' ? 'sev-critical' : a.severity === 'warn' ? 'sev-warn' : 'sev-info';
          return `
            <div class="anom-card ${sevCls}">
              <div class="anom-card-head">
                <span class="anom-sev-dot ${sevCls}" aria-hidden="true">${icon}</span>
                <span class="anom-card-title">${esc(a.title)}</span>
                <span class="anom-card-tag ${sevCls}">${esc(a.tag)}</span>
              </div>
              <div class="anom-card-detail">${esc(a.detail)}</div>
              <div class="anom-card-action"><strong>避坑建议：</strong>${esc(a.action)}</div>
            </div>`;
        })
        .join('');

      anomalySectionHtml = `
        <div class="anom-section-wrap">
          <div class="audit-section-head">
            <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap">
              <span class="audit-section-title">财报异常提醒</span>
              <span class="anom-summary-pill ${critCount > 0 ? 'is-critical' : warnCount > 0 ? 'is-warn' : 'is-info'}">${countSummary}</span>
            </div>
            <button class="idx-help-trigger" type="button" data-audit-tip="anom-rules" aria-label="查看十维异常排查标准" aria-expanded="false" style="padding:2px 5px 2px 8px;font-size:11px">
              <span>排查标准</span>
              <span class="info-btn" aria-hidden="true">?</span>
            </button>
          </div>
          <div class="collapsible-tray" data-audit-tip-tray="anom-rules">
            <div class="collapsible-inner">${ANOM_RULES_HTML}</div>
          </div>
          <div class="anom-card-list">${anomCardsHtml}</div>
        </div>`;
    }

    const rhythm = evaluateDividendRhythm(item);
    const RHYTHM_TIP_HTML = `
      <div class="info-tip-box anom-rules-box">
        <div style="font-weight:700;color:var(--ink-primary);margin-bottom:4px">除权除息短期交易节奏常识（为何多数个股不显示）</div>
        <div><strong>1. 抢权透支与短期贴权</strong>：临近除息前若股价已处近一年高位，短线资金常提前“抢权”拉高；除息日开盘参考价自然减去每股派息额，获利盘兑现易引发短期下跌（贴权）。</div>
        <div><strong>2. A 股差异化红利税</strong>：个人持股 <strong>≤1 个月</strong>卖出需补缴 <strong>20%</strong> 红利税，1 个月–1 年补缴 <strong>10%</strong>，持股 <strong>&gt;1 年免税</strong>——因此切忌为“白拿分红”在除息前短线追高。</div>
        <div><strong>3. 港股通除净日规则</strong>：须在<strong>除净日之前</strong>买入并收盘持有才享本次分红；除净日当天买入不享分红但价格已同步折让（港股通红利税 H 股扣 20% / 红筹扣 28%）。</div>
        <div><strong>4. 严格静默防打扰</strong>：本模块遵循「切勿随意提醒」原则，仅在除息前 15 天、刚除息 10 天消化期或近 60 天内有待落地分红预案时才点亮，其余时间自动隐藏。</div>
      </div>`;

    let rhythmSectionHtml = '';
    if (rhythm) {
      const toneCls = rhythm.tone === 'warn' ? 'tone-warn' : 'tone-info';
      const stepsHtml = (rhythm.steps || [])
        .map((st) => {
          const stCls = st.state === 'done' ? 'is-done' : st.state === 'active' ? 'is-active' : 'is-pending';
          return `
            <div class="rhythm-step ${stCls}">
              <div class="rhythm-step-node" aria-hidden="true">${st.state === 'done' ? '✓' : ''}</div>
              <div class="rhythm-step-label">${esc(st.label)}</div>
              <div class="rhythm-step-val num">${esc(st.val)}</div>
            </div>`;
        })
        .join('');

      rhythmSectionHtml = `
        <div class="rhythm-section-wrap">
          <div class="rhythm-card ${toneCls}" id="audit-rhythm-card">
            <div class="rhythm-head">
              <div class="rhythm-head-left">
                <span class="rhythm-title">除息交易节奏提醒</span>
                <span class="rhythm-badge ${toneCls}">${esc(rhythm.badge)}</span>
              </div>
              <button class="idx-help-trigger" type="button" data-audit-tip="div-rhythm-tip" aria-label="查看除息交易常识" aria-expanded="false" style="padding:2px 5px 2px 8px;font-size:11px">
                <span>除息常识</span>
                <span class="info-btn" aria-hidden="true">?</span>
              </button>
            </div>
            <div class="collapsible-tray" data-audit-tip-tray="div-rhythm-tip">
              <div class="collapsible-inner">${RHYTHM_TIP_HTML}</div>
            </div>
            <div class="rhythm-timeline" role="list" aria-label="除息关键时间节点">${stepsHtml}</div>
            <div class="rhythm-headline">${esc(rhythm.headline)}</div>
            <div class="rhythm-detail">${esc(rhythm.detail)}</div>
            <div class="rhythm-action"><strong>节奏提示：</strong>${esc(rhythm.action)}</div>
          </div>
        </div>`;
    }

    const quietLastEx =
      !rhythm && item.div_event && (item.div_event.last_ex_date || item.div_event.ex_date)
        ? ` · 上次${item.market === 'HK' ? '除净' : '除息'} ${esc(item.div_event.last_ex_date || item.div_event.ex_date)}`
        : '';

    const spread30 = getStockSpread30y(item);
    const cn30Val = effectiveCn30y();

    // 国央企专属模块 1：AH 同股实时比价雷达（仅两地上市标的自动点亮，支持抽屉内原地一键互跳！）
    let ahRadarHtml = '';
    if (item.ah_pair && typeof item.ah_pair === 'object') {
      const ap = item.ah_pair;
      const isCurHK = item.market === 'HK';
      const betterBadge =
        ap.better_market === 'HK'
          ? '港股通税后更优'
          : ap.better_market === 'A'
            ? 'A 股实得更优'
            : '两地收益基本拉平';
      const betterCls =
        (isCurHK && ap.better_market === 'HK') || (!isCurHK && ap.better_market === 'A')
          ? 'is-good'
          : ap.better_market === 'EVEN'
            ? 'is-neutral'
            : 'is-alt';
      const peerLabel = ap.peer_market === 'HK' ? `看同公司 H 股 (${ap.peer_code}.HK)` : `看同公司 A 股 (${ap.peer_code})`;
      ahRadarHtml = `
        <div class="soe-radar-card ah-radar-card" id="audit-ah-card">
          <div class="soe-radar-head">
            <div class="soe-radar-head-left">
              <span class="soe-radar-title">AH 同股实时比价</span>
              <span class="soe-radar-pill ${betterCls}">${betterBadge}</span>
            </div>
            <button class="idx-help-trigger" type="button" data-audit-tip="ah-radar-tip" aria-label="什么是 AH 溢价与税后比价" aria-expanded="false" style="padding:2px 5px 2px 8px;font-size:11px">
              <span>比价规则</span>
              <span class="info-btn" aria-hidden="true">?</span>
            </button>
          </div>
          <div class="collapsible-tray" data-audit-tip-tray="ah-radar-tip">
            <div class="collapsible-inner">
              <div class="info-tip-box anom-rules-box" style="margin-bottom:2px">
                <div><strong>AH 溢价率</strong> = A 股价 ÷ (H 股价 × 实时港元汇率 ${Number(ap.hkdcny || 0.85).toFixed(4)}) − 1。溢价越高，说明同一家公司在港股折价越深。</div>
                <div><strong>为何要按税后比息？</strong>港股通个人收息自动扣 20%–28% 红利税，A 股持股满 1 年免税；只有当港股折价幅度超过税负损耗、<strong>税后实得股息</strong>仍明显更高时，买 H 股才真正更划算。</div>
              </div>
            </div>
          </div>
          <div class="ah-metrics-row">
            <div class="ah-metric-cell">
              <span class="ah-metric-lbl">AH 实时溢价</span>
              <strong class="num" style="color:${ap.ah_premium_pct >= 30 ? '#0D9488' : ap.ah_premium_pct <= 5 ? 'var(--status-warn)' : 'var(--ink-primary)'}">${ap.ah_premium_pct >= 0 ? '+' : ''}${Number(ap.ah_premium_pct).toFixed(1)}%</strong>
            </div>
            <div class="ah-metric-cell">
              <span class="ah-metric-lbl">A 股实得息</span>
              <strong class="num">${Number(ap.a_dy).toFixed(2)}%</strong>
            </div>
            <div class="ah-metric-cell">
              <span class="ah-metric-lbl">港股通税后息</span>
              <strong class="num" style="color:${ap.dy_diff_pp >= 0.4 ? '#0D9488' : 'var(--ink-primary)'}">${Number(ap.hk_dy_net).toFixed(2)}%</strong>
            </div>
          </div>
          <div class="soe-radar-detail">${esc(ap.summary)}</div>
          <button class="ah-jump-btn" type="button" data-ah-jump="${esc(ap.peer_code)}">
            <span>${esc(peerLabel)} · 最新 ${ap.peer_market === 'HK' ? 'HK$' : ''}${Number(ap.peer_price).toFixed(2)}</span>
            <span aria-hidden="true">→</span>
          </button>
        </div>`;
    }

    // 国央企专属模块 2：破净修复与市值管理雷达（暗黑驾驶舱：仅 PB < 1 的国央企点亮，未破净自动隐藏）
    let pbRepairHtml = '';
    if (item.pb_repair && item.pb_repair.is_broken) {
      const pr = item.pb_repair;
      const prCls = pr.grade === 'quality_repair' ? 'pb-good' : pr.grade === 'value_trap' ? 'pb-trap' : 'pb-watch';
      pbRepairHtml = `
        <div class="soe-radar-card pb-radar-card ${prCls}" id="audit-pb-card">
          <div class="soe-radar-head">
            <div class="soe-radar-head-left">
              <span class="soe-radar-title">破净修复与市值管理</span>
              <span class="soe-radar-pill ${prCls === 'pb-good' ? 'is-good' : prCls === 'pb-trap' ? 'is-trap' : 'is-neutral'}">${esc(pr.badge)}</span>
            </div>
            <button class="idx-help-trigger" type="button" data-audit-tip="pb-repair-tip" aria-label="破净与市值管理指引说明" aria-expanded="false" style="padding:2px 5px 2px 8px;font-size:11px">
              <span>政策口径</span>
              <span class="info-btn" aria-hidden="true">?</span>
            </button>
          </div>
          <div class="collapsible-tray" data-audit-tip-tray="pb-repair-tip">
            <div class="collapsible-inner">
              <div class="info-tip-box anom-rules-box" style="margin-bottom:2px">
                <div><strong>什么是破净（PB &lt; 1）？</strong>股价低于每股净资产，相当于“打折买公司净资产”。</div>
                <div><strong>政策催化 vs 价值陷阱：</strong>证监会《市值管理指引》要求长期破净央国企制定估值提升计划（提高分红、回购注销、增持）；但只有 <strong>ROE 扎实 + 无伪高息红灯</strong> 的破净股才具修复价值，盈利下滑型破净须警惕陷阱。</div>
              </div>
            </div>
          </div>
          <div class="soe-radar-headline">${esc(pr.title)}</div>
          <div class="soe-radar-detail">${esc(pr.detail)}</div>
        </div>`;
    }

    // 国央企专属模块 3：国家「十五五」六张网战略定位卡片（暗黑驾驶舱：仅命中六张网的纯国央企点亮，其余自动隐藏）
    let sixNetRadarHtml = '';
    const itemNets = Array.isArray(item.six_networks) ? item.six_networks : [];
    if (itemNets.length > 0) {
      const NET_LABELS = {
        water: { full: '国家水网', color: '#0284C7' },
        grid: { full: '新型电网', color: '#D97706' },
        compute: { full: '全国一体化算力网', color: '#7C3AED' },
        telecom: { full: '新一代通信网', color: '#2563EB' },
        pipe: { full: '城市地下管网', color: '#0D9488' },
        logistics: { full: '现代物流网', color: '#4F46E5' },
      };
      const isResonance = itemNets.length >= 2;
      const pillsHtml = itemNets
        .map((nid) => {
          const m = NET_LABELS[nid] || { full: nid, color: '#0F4C5C' };
          return `<span class="sixnet-detail-pill net-${esc(nid)}"><span class="sixnet-dot" style="background:${m.color}"></span>${esc(m.full)}</span>`;
        })
        .join('');
      sixNetRadarHtml = `
        <div class="soe-radar-card sixnet-radar-card ${isResonance ? 'is-resonance' : ''}" id="audit-sixnet-card">
          <div class="soe-radar-head">
            <div class="soe-radar-head-left">
              <span class="soe-radar-title">国家「六张网」定位</span>
              <span class="soe-radar-pill ${isResonance ? 'is-alt' : 'is-good'}">${isResonance ? `多网共振 · ${itemNets.length}张网` : '实体核心底座'}</span>
            </div>
            <button class="idx-help-trigger" type="button" data-audit-tip="sixnet-drawer-tip" aria-label="什么是十五五六张网" aria-expanded="false" style="padding:2px 5px 2px 8px;font-size:11px">
              <span>政策口径</span>
              <span class="info-btn" aria-hidden="true">?</span>
            </button>
          </div>
          <div class="collapsible-tray" data-audit-tip-tray="sixnet-drawer-tip">
            <div class="collapsible-inner">
              <div class="info-tip-box anom-rules-box" style="margin-bottom:2px">
                <div><strong>国家「六张网」（2026 两会 / 十五五核心主线）</strong>：涵盖水网、新型电网、算力网、新一代通信网、城市地下管网、物流网，2026 年投资超 7 万亿元，是国资央企稳投资核心抓手。</div>
                <div><strong>严口径判定</strong>：仅给主营业务直接掌控、运营或核心承建上述六张网实体资产/装备的纯国央企打标，剔除银行、白酒与纯资源开采，确保标签高含金量。</div>
              </div>
            </div>
          </div>
          <div class="sixnet-detail-pills">${pillsHtml}</div>
          ${item.six_net_note ? `<div class="soe-radar-detail">${esc(item.six_net_note)}</div>` : ''}
        </div>`;
    }

    const profitSubText = hasProfitDistortion
      ? item.ded_profit_yoy != null && Number(item.ded_profit_yoy) < 0
        ? `归母 ${Number(item.profit_yoy) >= 0 ? '+' : ''}${Number(item.profit_yoy).toFixed(1)}% · 扣非 ${Number(item.ded_profit_yoy).toFixed(1)}%`
        : `净利 ${Number(item.profit_yoy) >= 0 ? '+' : ''}${Number(item.profit_yoy).toFixed(1)}%（异常失真）`
      : `净利同比 ${Number(item.profit_yoy) >= 0 ? '+' : ''}${Number(item.profit_yoy).toFixed(1)}%`;

    body.classList.toggle('sim-active', uiState.auditSimMode);
    body.innerHTML = `
      <div class="audit-verdict-card ${eff.level === 'danger' ? 'is-danger' : eff.level === 'warning' ? 'is-warning' : 'is-safe'}" id="audit-verdict-card">
        <div class="audit-verdict-top">
          <div style="min-width:0;flex:1">
            <span class="audit-rotation-pill">${esc(item.audit.rotation_tag)}</span>
            <div class="audit-verdict-title" id="audit-verdict-title">${esc(eff.verdictTitle)}</div>
          </div>
          <div class="audit-score-box">
            <div class="audit-score-num" id="audit-score-num">${eff.score}</div>
            <div class="audit-score-sub" id="audit-score-sub">${eff.passCount}/6 项通过</div>
          </div>
        </div>
        <p class="audit-verdict-advice" id="audit-verdict-advice">${esc(eff.verdictAdvice)}</p>
        <div class="audit-sim-banner ${eff.isModified ? '' : 'hidden'}" id="audit-sim-banner">
          <span>正在模拟推演（已偏离系统自动判断）</span>
          <button class="sector-clear-link" id="btn-reset-audit-sim" type="button">恢复系统判断</button>
        </div>
      </div>

      ${rhythmSectionHtml}

      ${anomalySectionHtml}

      ${ahRadarHtml}

      ${pbRepairHtml}

      ${sixNetRadarHtml}

      <div>
        <div class="audit-kpi-grid">
          <div class="audit-kpi-tile">
            <div class="audit-kpi-head">
              <div class="audit-kpi-label">${item.market === 'HK' ? '实得股息(税后)' : '股息率 (TTM)'}</div>
              ${item.market === 'HK' ? '<button class="info-btn" type="button" data-audit-tip="kpi-hktax" aria-label="港股通红利税说明" aria-expanded="false">?</button>' : ''}
            </div>
            <div class="audit-kpi-val">${Number(item.dividend_yield).toFixed(2)}%</div>
            <div class="audit-kpi-sub">${item.market === 'HK' ? `税前 ${Number(item.dy_pre_tax || item.dividend_yield).toFixed(2)}% · 扣${Math.round((Number(item.tax_rate) || 0.2) * 100)}%税` : `板块应有 ≥${Number(item.audit.required_dy).toFixed(1)}%`}</div>
          </div>
          <div class="audit-kpi-tile">
            <div class="audit-kpi-head">
              <div class="audit-kpi-label">10Y / 30Y 利差</div>
              <button class="info-btn" type="button" data-audit-tip="kpi-bond30" aria-label="什么是 10Y 和 30Y 国债利差" aria-expanded="false">?</button>
            </div>
            <div class="audit-kpi-val" style="color:${spread30 >= 1.8 ? '#0D9488' : spread >= 2.2 ? 'var(--ink-primary)' : 'var(--status-warn)'}">${spread >= 0 ? '+' : ''}${spread.toFixed(2)}%</div>
            <div class="audit-kpi-sub">30Y <strong class="num" style="color:${spread30 >= 1.8 ? '#0D9488' : 'var(--ink-secondary)'}">${spread30 >= 0 ? '+' : ''}${spread30.toFixed(2)}%</strong> · 债 ${cn30Val.toFixed(2)}%</div>
          </div>
          <div class="audit-kpi-tile ${hasProfitDistortion ? 'is-anom-kpi' : ''}">
            <div class="audit-kpi-label">盈利与增速</div>
            <div class="audit-kpi-val">ROE ${Number(item.roe).toFixed(1)}%</div>
            <div class="audit-kpi-sub" ${hasProfitDistortion ? 'style="color:var(--status-danger);font-weight:700"' : ''}>${profitSubText}</div>
          </div>
          <div class="audit-kpi-tile">
            <div class="audit-kpi-head">
              <div class="audit-kpi-label">${isBank ? '估值与派息' : '现金流与分红'}</div>
              ${isBank ? '' : '<button class="info-btn" type="button" data-audit-tip="kpi-cf" aria-label="什么是现金流覆盖" aria-expanded="false">?</button>'}
            </div>
            <div class="audit-kpi-val">${isBank ? `PB ${Number(item.pb).toFixed(2)}x` : `覆盖 ${Number(item.cf_coverage).toFixed(2)}x`}</div>
            <div class="audit-kpi-sub">${isBank ? `分红率 ${Math.round(item.payout_ratio)}% · PE ${Number(item.pe_ttm).toFixed(1)}` : `分红率 ${Math.round(item.payout_ratio)}% · 负债 ${Math.round(item.debt_ratio)}%`}</div>
          </div>
        </div>
        ${item.market === 'HK' ? `<div class="collapsible-tray" data-audit-tip-tray="kpi-hktax"><div class="collapsible-inner"><div class="info-tip-box" style="margin:8px 0 0">内地个人投资者通过港股通买入港股分红需缴纳红利税：H 股与香港本地股综合扣 20%，境内认定红筹股（如中国移动、中海油、华润电力）扣 28%。系统已自动按实得税后股息率参与息差与体检打分，便于与 A 股直接拉齐比较。</div></div></div>` : ''}
        <div class="collapsible-tray" data-audit-tip-tray="kpi-bond30"><div class="collapsible-inner"><div class="info-tip-box" style="margin:8px 0 0"><strong>10Y / 30Y 国债利差（险资 FVOCI 类债安全垫）：</strong>分别用个股实得股息率减去中国 10 年期国债（当前 ${effectiveCn10y().toFixed(2)}%）与 30 年期超长国债（当前 ${cn30Val.toFixed(2)}%）。险资买高息国央企的核心替代标的是 30Y 超长债——相对 30Y 利差 <strong>≥+1.8%</strong> 具备厚实险资托底安全垫，<strong>≥+2.8%</strong> 极具左侧配置吸引力。</div></div></div>
        ${isBank ? '' : `<div class="collapsible-tray" data-audit-tip-tray="kpi-cf"><div class="collapsible-inner"><div class="info-tip-box" style="margin:8px 0 0">${esc(CF_COV_TIP)}</div></div></div>`}
      </div>

      <div class="audit-logic-box">
        ${(() => {
          const own = getOwnershipMeta(item);
          if (!own) return '';
          const tierPill = item.soe_tier ? `<span class="soe-meta-tag">${esc(item.soe_tier)}</span>` : '';
          const freqPill = item.div_freq ? `<span class="soe-meta-tag is-freq">${esc(item.div_freq)}</span>` : '';
          const noteIsRedundant = !own.note || own.note.startsWith('东财 F10 披露');
          const noteHtml = noteIsRedundant ? '' : ` <span style="color:var(--ink-tertiary)">（${esc(own.note)}）</span>`;
          return `<div class="audit-logic-row audit-controller-row"><div style="display:flex;align-items:center;gap:5px;flex-wrap:wrap;margin-bottom:3px"><strong>企业属性：</strong><span class="stock-own-tag ${own.cls}">${esc(own.label)}</span>${tierPill}${freqPill}</div><div><strong>实控人：</strong>${esc(own.controller || own.fullGroup)}${noteHtml}</div></div>`;
        })()}
        <div class="audit-logic-row"><strong>现金引擎：</strong>${esc(logic.cash_engine || '')}</div>
        <div class="audit-logic-row"><strong>分红护城河：</strong>${esc(logic.dividend_moat || '')}</div>
        <div class="audit-logic-row"><strong>核心风险：</strong>${esc(logic.key_risk || '')}</div>
      </div>

      <div>
        <div class="audit-section-head">
          <span class="audit-section-title">伪高息一票否决（排雷红灯）</span>
          <span class="audit-section-sub">触发任一项即建议回避</span>
        </div>
        <div class="check-list">${fraudsHtml}</div>
      </div>

      <div>
        <div class="audit-section-head">
          <span class="audit-section-title">红利质地六维硬指标</span>
          <span class="audit-section-sub">满分 100 · ≥70 分过关</span>
        </div>
        <div class="check-list">${factorsHtml}</div>
      </div>

      <div class="audit-footer">
        <span>最新价 <strong class="num">${item.market === 'HK' ? 'HK$' : ''}${Number(item.price).toFixed(2)}</strong> (<span class="num ${chgCls}">${chg > 0 ? '+' : ''}${chg.toFixed(2)}%</span>) · 财报 ${esc(item.report_date)}${quietLastEx}</span>
        <button class="audit-sim-link ${uiState.auditSimMode ? 'is-on' : ''}" id="btn-toggle-sim" type="button">
          ${uiState.auditSimMode ? '收起模拟' : '手动模拟纠正'}
        </button>
      </div>`;

    uiState.auditLastScore = eff.score;
    updateAuditVerdictInPlace(item, false);

    // Bind AH cross-market smooth in-drawer jump (no close/reopen flicker!)
    body.querySelectorAll('[data-ah-jump]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const peerCode = btn.getAttribute('data-ah-jump');
        const pools = [uiState.auditItemPool, uiState.data && uiState.data.items].filter(Array.isArray);
        let peerItem = null;
        for (const pool of pools) {
          peerItem = pool.find((x) => x.code === peerCode);
          if (peerItem) break;
        }
        if (peerItem) {
          openAuditItem(peerItem, uiState.auditItemPool, { inPlaceSwap: true });
        }
      });
    });

    // Bind inline (?) glossary tips (tap to reveal, tap again to retract, zero interruption)
    body.querySelectorAll('[data-audit-tip]').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        haptic();
        const key = btn.getAttribute('data-audit-tip');
        const tray = body.querySelector(`[data-audit-tip-tray="${key}"]`);
        const isOpen = btn.classList.toggle('active');
        btn.setAttribute('aria-expanded', isOpen ? 'true' : 'false');
        if (tray) tray.classList.toggle('open', isOpen);
      });
    });

    // Bind expandable reason trays (in-place smooth grid-row collapse)
    body.querySelectorAll('[data-toggle-check]').forEach((btn) => {
      btn.addEventListener('click', () => {
        haptic();
        const key = btn.getAttribute('data-toggle-check');
        const row = btn.closest('.check-item');
        const tray = body.querySelector(`[data-check-tray="${key}"]`);
        const isOpen = row.classList.toggle('is-open');
        btn.setAttribute('aria-expanded', isOpen ? 'true' : 'false');
        if (tray) tray.classList.toggle('open', isOpen);
      });
    });

    // Bind simulation checkboxes (live score tween!)
    body.querySelectorAll('[data-sim-fraud]').forEach((cb) => {
      cb.addEventListener('change', (e) => {
        haptic();
        const id = cb.getAttribute('data-sim-fraud');
        uiState.auditFraudState[id] = Boolean(e.target.checked);
        updateAuditVerdictInPlace(item, true);
      });
    });

    body.querySelectorAll('[data-sim-factor]').forEach((cb) => {
      cb.addEventListener('change', (e) => {
        haptic();
        const id = cb.getAttribute('data-sim-factor');
        uiState.auditFactorState[id] = Boolean(e.target.checked);
        updateAuditVerdictInPlace(item, true);
      });
    });

    // Toggle simulation mode
    const simBtn = body.querySelector('#btn-toggle-sim');
    if (simBtn) {
      simBtn.addEventListener('click', () => {
        haptic();
        uiState.auditSimMode = !uiState.auditSimMode;
        body.classList.toggle('sim-active', uiState.auditSimMode);
        simBtn.classList.toggle('is-on', uiState.auditSimMode);
        simBtn.textContent = uiState.auditSimMode ? '收起模拟' : '手动模拟纠正';
      });
    }

    // Reset simulation back to system verdict
    const resetSimBtn = body.querySelector('#btn-reset-audit-sim');
    if (resetSimBtn) {
      resetSimBtn.addEventListener('click', () => {
        haptic();
        uiState.auditFraudState = {};
        uiState.auditFactorState = {};
        updateAuditVerdictInPlace(item, true);
      });
    }
  }

  function openAuditItem(item, itemPool = null, opts = {}) {
    if (!item) return;
    ensureAuditBindings();
    haptic();

    const wasOpen = uiState.auditOpen && opts.inPlaceSwap;
    uiState.auditOpen = true;
    uiState.auditCode = item.code;
    uiState.auditItemPool = Array.isArray(itemPool) ? itemPool : uiState.data && uiState.data.items;
    uiState.auditSimMode = false;
    uiState.auditFraudState = {};
    uiState.auditFactorState = {};

    const titleEl = document.getElementById('audit-stock-title');
    const codeEl = document.getElementById('audit-stock-code');
    const ownEl = document.getElementById('audit-stock-own');
    const pbEl = document.getElementById('audit-stock-pb');
    const subEl = document.getElementById('audit-stock-sub');
    const f10El = document.getElementById('audit-f10-link');
    const backdrop = document.getElementById('stock-audit-backdrop');
    const body = document.getElementById('audit-sheet-body');

    if (titleEl) titleEl.textContent = item.name;
    if (codeEl) codeEl.textContent = item.market === 'HK' ? `${item.code}.HK` : item.code;
    if (ownEl) {
      const own = getOwnershipMeta(item);
      if (own) {
        ownEl.textContent = own.label;
        ownEl.className = `stock-own-tag audit-header-own ${own.cls}`;
      } else {
        ownEl.textContent = '';
        ownEl.className = 'stock-own-tag audit-header-own hidden';
      }
    }
    if (pbEl) {
      if (isBrokenPb(item)) {
        pbEl.textContent = `破净 ${Number(item.pb).toFixed(2)}x`;
        pbEl.className = 'stock-pb-tag audit-header-pb num';
      } else {
        pbEl.textContent = '';
        pbEl.className = 'stock-pb-tag audit-header-pb hidden';
      }
    }
    if (subEl) {
      const poolInfo =
        item.market === 'HK' || item.pool !== '000922'
          ? (item.pool_label || '核心红利龙头')
          : `000922 权重 ${Number(item.weight).toFixed(2)}%`;
      const freqPart = item.div_freq && item.div_freq !== '年度分红' ? ` · ${item.div_freq}` : '';
      subEl.textContent = `${item.sector} · ${item.sub_segment || ''} · ${poolInfo}${freqPart}`;
    }
    if (f10El) {
      f10El.href = item.audit && item.audit.f10_url ? item.audit.f10_url : '#';
    }

    renderAuditBody(item);
    if (body) {
      body.scrollTop = 0;
      if (wasOpen) {
        body.classList.remove('sheet-body-swap');
        void body.offsetWidth;
        body.classList.add('sheet-body-swap');
      }
    }

    if (backdrop && !wasOpen) {
      backdrop.setAttribute('aria-hidden', 'false');
      requestAnimationFrame(() => backdrop.classList.add('is-open'));
      document.body.style.overflow = 'hidden';
    }
  }

  function openAudit(code) {
    if (!uiState.data || !Array.isArray(uiState.data.items)) return;
    const item = uiState.data.items.find((x) => x.code === code);
    if (!item) return;
    openAuditItem(item, uiState.data.items);
  }

  function closeAudit() {
    if (!uiState.auditOpen) return;
    uiState.auditOpen = false;
    const backdrop = document.getElementById('stock-audit-backdrop');
    if (backdrop) {
      backdrop.classList.remove('is-open');
      backdrop.setAttribute('aria-hidden', 'true');
    }
    document.body.style.overflow = '';
  }

  function isAuditOpen() {
    return uiState.auditOpen;
  }

  global.DividendConstituents = {
    load,
    mount,
    setRates,
    openAudit,
    openAuditItem,
    closeAudit,
    isAuditOpen,
    evaluateDividendRhythm,
    getOwnershipMeta,
    hasRealAnomaly,
    isLowCrowdingSafe,
    isBrokenPb,
  };
})(window);
