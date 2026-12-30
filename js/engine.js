/**
 * 中国红利指数温度仪表盘 - 统一算法与温带语义引擎
 * 单一事实来源：所有温带色值、名称、双轴计算、风控判定与坐标自动选择均在此统一定义。
 */
(function (global) {
  'use strict';

  // 唯一权威温带定义（CSS、表盘、进度条、历史图、徽章处处一致）
  const BANDS = [
    { id: 'freezing', min: 0,  max: 20,  shortLabel: '极寒', label: '极寒击球区', range: '0°–20°',  color: '#0284C7', bg: 'rgba(2, 132, 199, 0.12)' },
    { id: 'cool',     min: 20, max: 35,  shortLabel: '偏冷', label: '偏冷布局区', range: '20°–35°', color: '#0D9488', bg: 'rgba(13, 148, 136, 0.12)' },
    { id: 'neutral',  min: 35, max: 65,  shortLabel: '中性', label: '中性收息区', range: '35°–65°', color: '#B45309', bg: 'rgba(180, 83, 9, 0.12)' },
    { id: 'warm',     min: 65, max: 80,  shortLabel: '偏热', label: '偏热警戒区', range: '65°–80°', color: '#EA580C', bg: 'rgba(234, 88, 12, 0.12)' },
    { id: 'bubble',   min: 80, max: 100, shortLabel: '过热', label: '过热泡沫区', range: '80°–100°',color: '#DC2626', bg: 'rgba(220, 38, 38, 0.12)' },
  ];

  function clamp(val, lo = 0, hi = 100) {
    return Math.max(lo, Math.min(hi, val));
  }

  function getTempBand(t) {
    const v = clamp(Number(t) || 0);
    for (let i = 0; i < BANDS.length - 1; i++) {
      if (v < BANDS[i].max) return BANDS[i];
    }
    return BANDS[BANDS.length - 1];
  }

  function getTempColor(t) {
    return getTempBand(t).color;
  }

  function percentileRank(sortedVals, current) {
    if (!sortedVals || !sortedVals.length) return 50;
    let count = 0;
    for (let i = 0; i < sortedVals.length; i++) {
      if (sortedVals[i] <= current) count++;
    }
    return clamp((count / sortedVals.length) * 100);
  }

  function winsorizedSpacePct(ref, current) {
    if (!ref) return 50;
    const lo = ref.q01;
    const hi = ref.q99;
    if (hi <= lo) return 50;
    return clamp(((current - lo) / (hi - lo)) * 100);
  }

  function hybridTemp(ref, current, invert = false) {
    const tTime = percentileRank(ref.sorted, current);
    const tSpace = winsorizedSpacePct(ref, current);
    const t = 0.5 * tTime + 0.5 * tSpace;
    return Math.round((invert ? 100 - t : t) * 10) / 10;
  }

  function ratioAnchorTemp(ratio) {
    if (ratio <= 1.0) return 100;
    if (ratio >= 3.0) return 0;
    return Math.round(clamp(((3.0 - ratio) / 2.0) * 100) * 10) / 10;
  }

  function computeDualAxis(inputs, calRef, weightMode = '50_50') {
    const wStrat = weightMode === '60_40' ? 0.6 : 0.5;
    const wTact = weightMode === '60_40' ? 0.4 : 0.5;

    const dy2 = Number(inputs.dy2);
    const cn10y = Math.max(Number(inputs.cn10y), 0.05);
    const pe = Number(inputs.pe_ttm);
    const pb = Number(inputs.pb);
    const spread = Math.round((dy2 - cn10y) * 100) / 100;
    const ratio = Math.round((dy2 / cn10y) * 100) / 100;

    const tSpreadInv = hybridTemp(calRef.spread_10y, spread, true);
    const tRatio = ratioAnchorTemp(ratio);
    const tBondEquity = Math.round((0.5 * tSpreadInv + 0.5 * tRatio) * 10) / 10;

    const tDy = hybridTemp(calRef.dy2_10y, dy2, true);
    const tPb = hybridTemp(calRef.pb_10y, pb, false);
    const tPe = hybridTemp(calRef.pe_10y, pe, false);
    const tAbsVal = Math.round((0.4 * tDy + 0.35 * tPb + 0.25 * tPe) * 10) / 10;

    const tStrategic = Math.round((0.6 * tBondEquity + 0.4 * tAbsVal) * 10) / 10;

    const turnPct = clamp(Number(inputs.turnover_pct_3y));
    const compCrowd = clamp(Number(inputs.composite_crowding));
    const tCrowding = Math.round((0.5 * turnPct + 0.5 * compCrowd) * 10) / 10;

    let exTemp = Number(inputs.excess_40d_temp);
    if (inputs._manual_excess_recalc) {
      const ex = Number(inputs.excess_40d);
      const z = (ex - 1.5) / 9.5;
      exTemp = clamp((1 / (1 + Math.exp(-1.702 * z))) * 100);
    }
    const biasTemp = clamp(Number(inputs.seesaw_bias_temp));
    const tSeesaw = Math.round((0.6 * exTemp + 0.4 * biasTemp) * 10) / 10;

    const tTactical = Math.round((0.6 * tCrowding + 0.4 * tSeesaw) * 10) / 10;
    const tTotal = Math.round((wStrat * tStrategic + wTact * tTactical) * 10) / 10;

    return {
      total: tTotal,
      strategic: tStrategic,
      tactical: tTactical,
      bond_equity: tBondEquity,
      spread_inv: tSpreadInv,
      ratio_anchor: tRatio,
      abs_valuation: tAbsVal,
      t_dy: tDy,
      t_pb: tPb,
      t_pe: tPe,
      crowding: tCrowding,
      seesaw: tSeesaw,
      spread,
      ratio,
      weights: { strat: Math.round(wStrat * 100), tact: Math.round(wTact * 100) },
      percentiles: {
        pe_10y: Math.round(percentileRank(calRef.pe_10y.sorted, pe) * 10) / 10,
        pb_10y: Math.round(percentileRank(calRef.pb_10y.sorted, pb) * 10) / 10,
        dy_10y: Math.round(percentileRank(calRef.dy2_10y.sorted, dy2) * 10) / 10,
        spread_10y: Math.round(percentileRank(calRef.spread_10y.sorted, spread) * 10) / 10,
      },
    };
  }

  function generateDirective(temp, inputs) {
    const tTot = temp.total;
    const tStr = temp.strategic;
    const tTac = temp.tactical;
    const ratio = temp.ratio;
    const pePct = temp.percentiles.pe_10y;
    const ex40 = Number(inputs.excess_40d);
    const macro = inputs.macro || { status_label: '顺风绿灯', bear_market_warning: false };
    const bearWarn = Boolean(macro.bear_market_warning);
    const band = getTempBand(tTot);

    let regime, headline, action_detail, coreRec, satRec;

    if (ratio < 1.0) {
      regime = '清仓红线触发';
      headline = '股债比值跌破 1.0x，无条件清仓离场';
      action_detail = '红利资产相对无风险 10Y国债已无票息安全垫，请清仓全部卫星仓并大幅退出核心底仓。';
      coreRec = 0; satRec = 0;
    } else if (tStr < 55 && tTac < 25) {
      regime = '黄金击球共振';
      headline = '估值便宜 + 筹码错杀，果断分批重仓';
      action_detail = '战略安全边际厚且短期情绪出清。建议核心底仓打满 12 份，卫星仓结合全收益斐波那契 50%–61.8% 支撑金字塔建仓。';
      coreRec = 12; satRec = 6;
    } else if (tStr < 55 && tTac > 80) {
      regime = '双轴背离 · 底仓稳、短期挤';
      headline = '底仓继续收息，卫星逢高止盈，严禁追涨';
      action_detail = '长期看利率极低、股息优势明显，切忌清仓下车；但短期资金过于拥挤，建议将卫星仓分 2–3 笔落袋，可切向食品饮料、火电、港口等低拥挤红利子类。';
      coreRec = 11; satRec = 0;
    } else if (tStr > 65 && tTac < 25) {
      regime = '价值陷阱预警';
      headline = '高估值急杀，拒绝重仓接飞刀';
      action_detail = '警惕戴维斯双杀或熊市初期，仅允许 ≤2 份卫星仓轻仓试探并严格止损。';
      coreRec = 6; satRec = 2;
    } else if (tStr > 65 && tTac > 80) {
      regime = '全面泡沫共振';
      headline = '估值与情绪双热，大幅止盈撤退';
      action_detail = '清仓全部卫星仓，并阶梯式大幅削减核心底仓至 0–4 份，锁定长期复利。';
      coreRec = 4; satRec = 0;
    } else if (tTot >= 65) {
      regime = '偏热警戒 · 暂停买入';
      headline = '停止定投买入，逢反弹兑现卫星仓';
      action_detail = '核心底仓持有收息观察，卫星仓位按全收益阻力位分批减仓。';
      coreRec = 10; satRec = 0;
    } else if (tTot < 35) {
      regime = '偏冷左侧布局';
      headline = '安全边际充足，可分批建仓与逢跌加仓';
      action_detail = '空仓者可首批建立 8–10 份底仓，预留 4–6 份待回撤 ≥8% 或触及全收益 38.2%/50% 支撑位阶梯加仓。';
      coreRec = 11; satRec = 4;
    } else {
      regime = '中性收息震荡';
      headline = '核心底仓安稳吃息，不追高不折腾';
      action_detail = '已持仓者继续持有复投；空仓者仅轻仓试探（≤8 份），重点关注内部高切低机会。';
      coreRec = 11; satRec = 1;
    }

    const peCapTriggered = pePct >= 50.0;
    const maxUnits = peCapTriggered ? 16 : 20;
    if (coreRec + satRec > maxUnits) {
      satRec = Math.max(0, maxUnits - coreRec);
    }

    const ratioRedline = ratio < 1.0;
    const bearFilterTriggered = ex40 < -10.0 && bearWarn;

    const guardrails = [
      {
        id: 'pe_cap',
        title: 'PE 偏高 · 仓位自动封顶 16/20 份',
        shortAlert: `PE 近10年分位 ${pePct.toFixed(0)}%（≥50%），仓位上限自动压至 16/20 份以预留 4 份缓冲`,
        triggered: peCapTriggered,
        severity: peCapTriggered ? 'warn' : 'ok',
        detail: `当前 PE 近10年分位 ${pePct.toFixed(1)}%（${peCapTriggered ? '已触发：上限压至 16/20 份，始终预留 4 份子弹防范常规回撤' : '未触发：允许最高 20/20 份配置'}）`,
      },
      {
        id: 'ratio_redline',
        title: '股债比值 1.0x 清仓红线',
        shortAlert: `股债比值已跌破 1.0x（当前 ${ratio.toFixed(2)}x），触发无条件清仓开关`,
        triggered: ratioRedline,
        severity: ratioRedline ? 'danger' : 'ok',
        detail: `当前股息率2 ÷ 10Y国债 = ${ratio.toFixed(2)}x（${ratioRedline ? '危险：已跌破 1.0x 红线，请无条件离场' : '安全：远高于 1.5x 机会线，类债安全垫厚'}）`,
      },
      {
        id: 'bear_filter',
        title: '熊市初期假信号过滤',
        shortAlert: '40日超额<-10% 且宏观转红，系统已将单次加仓步伐减半（3份→1.5份）',
        triggered: bearFilterTriggered,
        severity: bearFilterTriggered ? 'danger' : 'ok',
        detail: bearFilterTriggered
          ? '已触发：40日超额收益差<-10% 且宏观紧缩，单次加仓步伐减半，等待右侧止跌确认'
          : `安全：40日超额收益差 ${ex40 >= 0 ? '+' : ''}${ex40.toFixed(2)}%，宏观滤网为${macro.status_label}`,
      },
    ];

    return {
      band,
      regime,
      headline,
      action_detail,
      recommended_core_units: coreRec,
      recommended_sat_units: satRec,
      recommended_total_units: coreRec + satRec,
      max_allowed_units: maxUnits,
      guardrails,
      triggeredGuardrails: guardrails.filter((g) => g.triggered),
    };
  }

  /**
   * 系统自动判断坐标尺度（报告 6.2 节准则）：
   * 中期波段涨幅 <= 50% 自动用算术坐标；跨年大波段涨幅 > 50% 自动切换对数坐标。
   */
  function recommendFibScale(lowPrice, highPrice) {
    const lo = Math.min(lowPrice, highPrice);
    const hi = Math.max(lowPrice, highPrice);
    const gainPct = lo > 0 ? ((hi / lo - 1) * 100) : 0;
    return gainPct > 50 ? 'log' : 'arith';
  }

  function computeFibonacciLevels(lowPrice, highPrice, currentPrice, scaleMode = 'auto') {
    const lo = Math.min(lowPrice, highPrice);
    const hi = Math.max(lowPrice, highPrice);
    const swingGainPct = lo > 0 ? ((hi / lo - 1) * 100) : 0;
    const effectiveScale = scaleMode === 'auto' ? (swingGainPct > 50 ? 'log' : 'arith') : scaleMode;

    const retrRatios = [
      { r: 0.0,   tag: '0%',     label: '前高阻力',     kind: 'high', role: '波段前高' },
      { r: 0.236, tag: '23.6%',  label: '23.6% 浅度停顿', kind: 'retr', role: '强势中继' },
      { r: 0.382, tag: '38.2%',  label: '38.2% 首批建仓', kind: 'retr', role: '核心中继支撑' },
      { r: 0.5,   tag: '50.0%',  label: '50.0% 中轴加仓', kind: 'retr', role: '加仓 3 份参考' },
      { r: 0.618, tag: '61.8%',  label: '61.8% 黄金买点', kind: 'retr', role: '金字塔重仓位' },
      { r: 0.786, tag: '78.6%',  label: '78.6% 极端洗盘', kind: 'retr', role: '尾部接筹防线' },
      { r: 1.0,   tag: '100%',   label: '波段起点',     kind: 'low',  role: '结构性底线' },
    ];
    const extRatios = [
      { r: 1.272, tag: '1.272',  label: '1.272 延伸阻力', kind: 'ext',  role: '卫星第一批止盈' },
      { r: 1.618, tag: '1.618',  label: '1.618 延伸目标', kind: 'ext',  role: '卫星第二批止盈' },
    ];

    const calcPrice = (r, isExt) => {
      if (effectiveScale === 'log' && lo > 0 && hi > 0) {
        const lnHi = Math.log(hi);
        const lnLo = Math.log(lo);
        const diff = lnHi - lnLo;
        return isExt ? Math.exp(lnLo + diff * r) : Math.exp(lnHi - diff * r);
      }
      const diff = hi - lo;
      return isExt ? lo + diff * r : hi - diff * r;
    };

    const levels = [
      ...extRatios.slice().reverse().map((x) => {
        const p = calcPrice(x.r, true);
        return { ...x, price: Math.round(p * 10000) / 10000, distPct: ((p / currentPrice - 1) * 100) };
      }),
      ...retrRatios.map((x) => {
        const p = calcPrice(x.r, false);
        return { ...x, price: Math.round(p * 10000) / 10000, distPct: ((p / currentPrice - 1) * 100) };
      }),
    ];

    // 自动找出当前价格上方最近阻力与下方最近买点
    const above = levels.filter((l) => l.price > currentPrice * 1.001).sort((a, b) => a.price - b.price);
    const below = levels.filter((l) => l.price <= currentPrice * 1.001).sort((a, b) => b.price - a.price);
    const retrDepthPct = hi > lo ? ((hi - currentPrice) / (hi - lo)) * 100 : 0;

    return {
      low: lo,
      high: hi,
      swingGainPct,
      retrDepthPct,
      effectiveScale,
      levels,
      nearestResistance: above[0] || levels[0],
      nearestSupport: below[0] || levels[levels.length - 1],
    };
  }

  function medianVal(arr, fallback = 0) {
    if (!arr || !arr.length) return fallback;
    const s = arr.slice().sort((a, b) => a - b);
    const mid = Math.floor(s.length / 2);
    return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
  }

  /**
   * 国央企红利专属四维温度模型（0°–100° · 险资 FVOCI 类债配置视角）
   * - 35% 10Y/30Y 超长国债利差锚（70% 30Y + 30% 10Y）
   * - 25% 破净估值与 52 周位阶（55% PB 估值 + 45% 近一年股价位阶）
   * - 20% 板块拥挤与 AH 折溢价修正
   * - 20% 分红排雷质地过滤（防止伪高息错误拉低温度诱多）
   */
  function computeSoeTemperature(items, cn10y = 1.56, cn30y = 1.92) {
    const list = Array.isArray(items) ? items : [];
    const n = list.length;
    const r10 = Math.max(0.2, Number(cn10y) || 1.56);
    const r30 = Math.max(r10 + 0.05, Number(cn30y) || (r10 + 0.36));

    if (!n) {
      const band = getTempBand(50);
      return {
        total: 50,
        strategic: 50,
        tactical: 50,
        t_spread: 50,
        t_valpos: 50,
        t_crowd: 50,
        t_quality: 50,
        count: 0,
        med_dy: 0,
        med_spread_10y: 0,
        med_spread_30y: 0,
        med_pb: 1,
        broken_pb_pct: 0,
        med_pos_52w: 50,
        safe_pct: 0,
        avg_crowding: 50,
        band,
        regime: '暂无匹配标的',
        headline: '当前筛选条件下暂无国央企标的',
        advice: '可切换「全部国央企」或清空板块筛选以恢复实时温度监测。',
      };
    }

    const payingDy = list.map((x) => Number(x.dividend_yield)).filter((v) => Number.isFinite(v) && v > 0.2);
    const allDy = list.map((x) => Number(x.dividend_yield)).filter((v) => Number.isFinite(v));
    const medDy = medianVal(payingDy.length >= Math.max(3, Math.floor(n * 0.5)) ? payingDy : allDy, 4.0);
    const medSpread10 = Math.round((medDy - r10) * 100) / 100;
    const medSpread30 = Math.round((medDy - r30) * 100) / 100;

    // 1. 10Y / 30Y 超长国债利差锚 (35%)
    const t30 = clamp(100 - ((medSpread30 - 0.1) / 4.0) * 95, 4, 98);
    const t10 = clamp(100 - ((medSpread10 - 0.4) / 4.2) * 95, 4, 98);
    const tSpread = Math.round((0.7 * t30 + 0.3 * t10) * 10) / 10;

    // 2. 破净估值与 52 周位阶 (25%)
    const pbs = list.map((x) => Number(x.pb)).filter((v) => Number.isFinite(v) && v > 0.05 && v < 15);
    const medPb = medianVal(pbs, 0.9);
    const brokenCnt = pbs.filter((v) => v < 1.0).length;
    const brokenPct = pbs.length ? Math.round((brokenCnt / pbs.length) * 100) : 0;
    const pbTemp = clamp(((medPb - 0.42) / 1.18) * 100, 5, 98);

    const posArr = list.map((x) => Number(x.pos_52w)).filter((v) => Number.isFinite(v));
    const medPos52 = medianVal(posArr, 55);
    const tValPos = Math.round((0.55 * pbTemp + 0.45 * medPos52) * 10) / 10;

    // 3. 板块拥挤度与港股折价修正 (20%)
    const avgCrowd = list.reduce((acc, x) => acc + (Number(x.crowding) || 55), 0) / n;
    const hkRatio = list.filter((x) => x.market === 'HK').length / n;
    const ahPrems = list
      .map((x) => (x.ah_pair && Number.isFinite(Number(x.ah_pair.ah_premium_pct)) ? Number(x.ah_pair.ah_premium_pct) : null))
      .filter((v) => v !== null);
    const medAhPrem = ahPrems.length ? medianVal(ahPrems, 20) : 20;
    const hkDiscountCredit = hkRatio > 0 && medAhPrem > 15 ? Math.min(14, hkRatio * (medAhPrem - 12) * 0.45) : 0;
    const tCrowd = Math.round(clamp(avgCrowd - hkDiscountCredit, 8, 96) * 10) / 10;

    // 4. 分红安全质地过滤 (20%)
    const safeCnt = list.filter((x) => x.safety_level === 'safe').length;
    const dangerCnt = list.filter((x) => x.safety_level === 'danger' || (x.anomaly_critical_count || 0) > 0).length;
    const safeRate = safeCnt / n;
    const riskRate = dangerCnt / n;
    const tQuality = Math.round(clamp(72 - safeRate * 50 + riskRate * 62, 12, 92) * 10) / 10;

    const strategic = Math.round((0.58 * tSpread + 0.42 * tValPos) * 10) / 10;
    const tactical = Math.round((0.55 * tCrowd + 0.45 * tQuality) * 10) / 10;
    const total = Math.round((0.35 * tSpread + 0.25 * tValPos + 0.20 * tCrowd + 0.20 * tQuality) * 10) / 10;
    const band = getTempBand(total);

    let regime, headline, advice;
    if (total < 20) {
      regime = '极寒黄金击球区';
      headline = '超长债利差极厚 + 深度破净折价，罕见左侧重仓窗口';
      advice = `篮子中位实得股息 ${medDy.toFixed(2)}%（跑赢 30Y 国债 ${medSpread30 >= 0 ? '+' : ''}${medSpread30.toFixed(2)}%），破净占比 ${brokenPct}%，优先挑选体检 ≥80 分的央国企龙头分批重仓。`;
    } else if (total < 35) {
      regime = '偏冷左侧布局区';
      headline = '类债安全垫扎实，适合分批建仓与收息配置';
      advice = `中位实得股息 ${medDy.toFixed(2)}%（相对 30Y 国债 ${medSpread30 >= 0 ? '+' : ''}${medSpread30.toFixed(2)}%），整体估值具吸引力；优先从下方低拥挤安全过关标的中分批吸纳。`;
    } else if (strategic < 48 && tactical >= 65) {
      regime = '价值稳 · 短期偏挤';
      headline = '长期利差仍具吸引力，但局部板块偏挤忌追高';
      advice = `中位股息 ${medDy.toFixed(2)}% 对 30Y 国债仍保有 ${medSpread30 >= 0 ? '+' : ''}${medSpread30.toFixed(2)}% 息差，已持仓者安心收息；新资金建议切向低拥挤子板块或看 AH 折价更深的港股通央企。`;
    } else if (total < 65) {
      regime = '中性稳健收息区';
      headline = '底仓安心吃息，优选低拥挤与破净修复标的';
      advice = `当前中位实得股息 ${medDy.toFixed(2)}%（10Y利差 ${medSpread10 >= 0 ? '+' : ''}${medSpread10.toFixed(2)}% / 30Y利差 ${medSpread30 >= 0 ? '+' : ''}${medSpread30.toFixed(2)}%），适合持有复投并结合内部高切低轮动。`;
    } else if (total < 80) {
      regime = '偏热警戒 · 暂停追买';
      headline = '股价位阶与拥挤度偏高，停止追涨、逢高优化持仓';
      advice = `近一年中位股价位阶已至 ${Math.round(medPos52)}%，相对 30Y 国债利差收窄至 ${medSpread30 >= 0 ? '+' : ''}${medSpread30.toFixed(2)}%；底仓拿息不动，新增资金耐心等回撤或转向更冷的港股通央企。`;
    } else {
      regime = '过热泡沫警戒';
      headline = '安全垫明显变薄，果断锁定盈利、严防贴权回撤';
      advice = `当前估值与交易热度双高，建议阶梯兑现涨幅过大标的，严防业绩不及预期或利率反弹带来的估值回吐。`;
    }

    return {
      total,
      strategic,
      tactical,
      t_spread: tSpread,
      t_valpos: tValPos,
      t_crowd: tCrowd,
      t_quality: tQuality,
      count: n,
      med_dy: Math.round(medDy * 100) / 100,
      med_spread_10y: medSpread10,
      med_spread_30y: medSpread30,
      med_pb: Math.round(medPb * 100) / 100,
      broken_pb_pct: brokenPct,
      med_pos_52w: Math.round(medPos52),
      safe_pct: Math.round(safeRate * 100),
      avg_crowding: Math.round(avgCrowd),
      band,
      regime,
      headline,
      advice,
    };
  }

  global.DividendEngine = {
    BANDS,
    clamp,
    getTempColor,
    getTempBand,
    computeDualAxis,
    computeSoeTemperature,
    generateDirective,
    recommendFibScale,
    computeFibonacciLevels,
  };
})(window);
