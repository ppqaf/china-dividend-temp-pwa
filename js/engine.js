/**
 * 中国红利指数温度仪表盘 - 前端数学算法引擎
 * 与 scripts/update_data.py 100% 同源，支持手机端手动校准即时重算、
 * 算术/对数斐波那契回撤与延伸、三步共振信号判断及 20 份/哑铃仓位演算。
 */
(function (global) {
  'use strict';

  function clamp(val, lo = 0, hi = 100) {
    return Math.max(lo, Math.min(hi, val));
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

  function getTempColor(t) {
    if (t < 20) return '#0284C7';
    if (t < 35) return '#0D9488';
    if (t < 65) return '#B45309';
    if (t < 80) return '#EA580C';
    return '#DC2626';
  }

  function getTempBand(t) {
    if (t < 20) return { id: 'freezing', label: '极寒击球区', range: '0°–20°', color: '#0284C7', bg: 'rgba(2, 132, 199, 0.12)' };
    if (t < 35) return { id: 'cool', label: '偏冷布局区', range: '20°–35°', color: '#0D9488', bg: 'rgba(13, 148, 136, 0.12)' };
    if (t < 65) return { id: 'neutral', label: '中性收息区', range: '35°–65°', color: '#B45309', bg: 'rgba(180, 83, 9, 0.12)' };
    if (t < 80) return { id: 'warm', label: '偏热警戒区', range: '65°–80°', color: '#EA580C', bg: 'rgba(234, 88, 12, 0.12)' };
    return { id: 'bubble', label: '过热泡沫区', range: '80°–100°', color: '#DC2626', bg: 'rgba(220, 38, 38, 0.12)' };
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

    // If user manually edits excess_40d, map linearly/smoothly around [-17%, +15%] into Z-CDF approx if excess_40d_temp not manually pinned
    let exTemp = Number(inputs.excess_40d_temp);
    if (inputs._manual_excess_recalc) {
      const ex = Number(inputs.excess_40d);
      // Empirical 5Y distribution mean ~ +1.5%, std ~ 9.5% -> standard normal CDF approximation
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
      headline = '股息率 ÷ 10Y国债 < 1.0x，丧失类债安全垫，无条件清仓离场';
      action_detail = '触发刚性清仓铁律：红利资产相对无风险国债已无票息补偿，请清仓全部卫星仓并大幅退出核心底仓。';
      coreRec = 0; satRec = 0;
    } else if (tStr < 55 && tTac < 25) {
      regime = '黄金击球共振';
      headline = '低估值 + 资金错杀双冷共振，最高级别买点';
      action_detail = '战略安全边际厚且筹码极度出清。建议核心底仓打满 12 份，卫星仓结合全收益斐波那契 50%/61.8% 支撑金字塔式建仓。';
      coreRec = 12; satRec = 6;
    } else if (tStr < 55 && tTac > 80) {
      regime = '双轴背离 · 低利率重估 + 筹码拥挤';
      headline = '核心底仓 10–12 份继续持有收息，卫星仓逢高分批止盈防拥挤，严禁高位追涨';
      action_detail = '战略估值轴仍处中性偏冷（息差优势显著），切忌清仓下车；但战术交易轴飙升至拥挤极值，建议将 8 份卫星仓分 2–3 笔落袋为安，严禁追高银行/水电，止盈资金可暂泊短债或切向食品饮料、火电、港口等低拥挤红利子类。';
      coreRec = 11; satRec = 0;
    } else if (tStr > 65 && tTac < 25) {
      regime = '价值陷阱预警 · 高估急杀';
      headline = '高估值后的急速杀跌，拒绝重仓接飞刀';
      action_detail = '可能处于戴维斯双杀中继或熊市初期，仅允许使用 ≤2 份卫星仓博取超跌反弹，严格止损。';
      coreRec = 6; satRec = 2;
    } else if (tStr > 65 && tTac > 80) {
      regime = '全面泡沫共振';
      headline = '估值与情绪双热共振，最高级别卖点';
      action_detail = '清仓全部卫星仓并阶梯式大幅削减核心底仓至 0–6 份，锁定复利收益。';
      coreRec = 4; satRec = 0;
    } else if (tTot >= 65) {
      regime = '偏热警戒 · 暂停买入';
      headline = '停止定投买入，逢反弹逐步兑现卫星仓位';
      action_detail = '核心底仓持有收息观察，卫星仓位按全收益阻力位分批减仓。';
      coreRec = 10; satRec = 0;
    } else if (tTot < 35) {
      regime = '偏冷左侧布局';
      headline = '具备高安全边际，可分批建立底仓与逢跌加仓';
      action_detail = '空仓者首批建立 8–10 份底仓，预留 4–6 份子弹待回撤 ≥8% 或触及全收益斐波那契 38.2%/50% 位阶梯加仓。';
      coreRec = 11; satRec = 4;
    } else {
      regime = '中性收息震荡';
      headline = '核心底仓安稳吃息复投，严禁重仓追高';
      action_detail = '已持仓者继续持有收息不折腾；空仓者仅轻仓试探（≤8 份），重点关注内部高切低与跷跷板机会。';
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
        title: 'PE ≥ 50% 分位仓位封顶律',
        triggered: peCapTriggered,
        severity: peCapTriggered ? 'warn' : 'ok',
        detail: `当前 PE 近10年分位 ${pePct.toFixed(1)}%（${peCapTriggered ? '已触发：单指数上限强制压至 16/20 份，始终预留 4 份子弹' : '未触发：允许最高 20/20 份配置'}）`,
      },
      {
        id: 'ratio_redline',
        title: '股债比值 1.0x 清仓红线',
        triggered: ratioRedline,
        severity: ratioRedline ? 'danger' : 'ok',
        detail: `当前股息率÷10Y国债 = ${ratio.toFixed(2)}x（${ratioRedline ? '危险：已跌破 1.0x 红线，触发无条件清仓开关' : '安全：显著高于 1.5x 机会区阈值，类债安全垫厚'}）`,
      },
      {
        id: 'bear_filter',
        title: '熊市初期假信号过滤',
        triggered: bearFilterTriggered,
        severity: bearFilterTriggered ? 'danger' : 'ok',
        detail: bearFilterTriggered
          ? '触发过滤：40日超额收益差<-10% 且宏观处于收缩/信用紧缩期，单次加仓步伐减半（3份→1.5份）'
          : `正常：40日超额收益差 ${ex40 >= 0 ? '+' : ''}${ex40.toFixed(2)}%，宏观滤网为${macro.status_label}`,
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
    };
  }

  /**
   * 计算全收益斐波那契回撤位（23.6%-78.6%）与延伸阻力位（1.272/1.618）
   * 支持算术坐标（中期 3-9 个月）与对数坐标（跨年涨幅 > 50%）
   */
  function computeFibonacciLevels(lowPrice, highPrice, currentPrice, scaleMode = 'arith') {
    const lo = Math.min(lowPrice, highPrice);
    const hi = Math.max(lowPrice, highPrice);
    const retrRatios = [
      { r: 0.0, label: '0.0% 波段前高', kind: 'high', role: '前高阻力' },
      { r: 0.236, label: '23.6% 浅度停顿', kind: 'retr', role: '强势中继' },
      { r: 0.382, label: '38.2% 首批建仓位', kind: 'retr', role: '核心中继支撑' },
      { r: 0.5, label: '50.0% 中轴加仓位', kind: 'retr', role: '加仓 3 份参考' },
      { r: 0.618, label: '61.8% 黄金分割位', kind: 'retr', role: '金字塔重仓位' },
      { r: 0.786, label: '78.6% 极端洗盘位', kind: 'retr', role: '尾部接筹防线' },
      { r: 1.0, label: '100% 波段起点', kind: 'low', role: '结构性底线' },
    ];
    const extRatios = [
      { r: 1.272, label: '1.272 延伸阻力', kind: 'ext', role: '卫星第一批止盈' },
      { r: 1.618, label: '1.618 延伸目标', kind: 'ext', role: '卫星第二批止盈' },
    ];

    const calcPrice = (r, isExt) => {
      if (scaleMode === 'log' && lo > 0 && hi > 0) {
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

    // Current retracement depth from high
    const retrDepthPct = hi > lo ? ((hi - currentPrice) / (hi - lo)) * 100 : 0;

    return {
      low: lo,
      high: hi,
      swingGainPct: lo > 0 ? ((hi / lo - 1) * 100) : 0,
      retrDepthPct,
      levels,
    };
  }

  global.DividendEngine = {
    clamp,
    getTempColor,
    getTempBand,
    computeDualAxis,
    generateDirective,
    computeFibonacciLevels,
  };
})(window);
