/**
 * 中国红利指数温度仪表盘 - 丝滑自解释交互图表 (SVG + Canvas)
 * 特性：可打断 SVG 指针与双轴圆点补间、rAF 合并 60fps 触摸十字星、
 * 股债比值/利差曲线原地过渡、严格复用 DividendEngine.BANDS 唯一色标。
 */
(function (global) {
  'use strict';

  function getPalette() {
    const dark = document.documentElement.getAttribute('data-theme') === 'dark';
    return {
      dark,
      bg: dark ? '#151C26' : '#FFFFFF',
      grid: dark ? 'rgba(255,255,255,0.08)' : 'rgba(15,23,42,0.07)',
      gridStrong: dark ? 'rgba(255,255,255,0.16)' : 'rgba(15,23,42,0.14)',
      text: dark ? '#9BA7B8' : '#64748B',
      ink: dark ? '#F1F5F9' : '#141B24',
      up: dark ? '#F87171' : '#D93829',
      down: dark ? '#34D399' : '#168A5C',
      total: dark ? '#F8FAFC' : '#141B24',
      strat: '#0D9488',
      tact: '#EA580C',
      accent: dark ? '#38BDF8' : '#0F4C5C',
      ma50: '#D97706',
      ma120: '#0284C7',
      ma250: '#7C3AED',
    };
  }

  function setupCanvas(canvas, cssHeight) {
    const dpr = Math.min(window.devicePixelRatio || 1, 3);
    const width = Math.max(canvas.parentElement ? canvas.parentElement.clientWidth : 340, 280);
    canvas.style.width = width + 'px';
    canvas.style.height = cssHeight + 'px';
    canvas.width = Math.round(width * dpr);
    canvas.height = Math.round(cssHeight * dpr);
    const ctx = canvas.getContext('2d');
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    return { ctx, width, height: cssHeight };
  }

  function polarToCartesian(cx, cy, r, deg) {
    const rad = (deg * Math.PI) / 180;
    return { x: cx + r * Math.cos(rad), y: cy + r * Math.sin(rad) };
  }

  function describeArc(cx, cy, r, startDeg, endDeg) {
    const start = polarToCartesian(cx, cy, r, startDeg);
    const end = polarToCartesian(cx, cy, r, endDeg);
    const largeArc = Math.abs(endDeg - startDeg) > 180 ? 1 : 0;
    return `M ${start.x.toFixed(2)} ${start.y.toFixed(2)} A ${r} ${r} 0 ${largeArc} 1 ${end.x.toFixed(2)} ${end.y.toFixed(2)}`;
  }

  const GAUGE_CX = 170;
  const GAUGE_CY = 136;
  const GAUGE_R = 106;

  function tempToNeedleAngle(t) {
    // 0° -> -90deg (pointing left), 50° -> 0deg (pointing up), 100° -> +90deg (pointing right)
    return -90 + (global.DividendEngine.clamp(t) / 100) * 180;
  }

  function tempToOuterXY(t) {
    const deg = 180 + (global.DividendEngine.clamp(t) / 100) * 180;
    return polarToCartesian(GAUGE_CX, GAUGE_CY, GAUGE_R + 14, deg);
  }

  /**
   * 1. 中央半圆双轴温度表盘 SVG（结构常驻，支持原地丝滑补间旋转指针与数字；idPrefix 支持首页与国央企双表盘复用）
   */
  function renderGaugeSVG(temp, idPrefix = 'main') {
    const eng = global.DividendEngine;
    const band = eng.getTempBand(temp.total);
    const pal = getPalette();
    const cx = GAUGE_CX, cy = GAUGE_CY, r = GAUGE_R;
    const toDeg = (t) => 180 + (eng.clamp(t) / 100) * 180;
    const pfx = idPrefix === 'main' ? '' : `${idPrefix}-`;

    const arcsHtml = eng.BANDS
      .map((b, i) => {
        const a = i === 0 ? 0 : b.min + 0.7;
        const end = i === eng.BANDS.length - 1 ? 100 : b.max - 0.7;
        return `<path d="${describeArc(cx, cy, r, toDeg(a), toDeg(end))}" fill="none" stroke="${b.color}" stroke-width="17" stroke-linecap="butt" opacity="0.92"/>`;
      })
      .join('');

    const ticksHtml = [0, 20, 35, 65, 80, 100]
      .map((val) => {
        const deg = toDeg(val);
        const pIn = polarToCartesian(cx, cy, r - 13, deg);
        const pTxt = polarToCartesian(cx, cy, r - 25, deg);
        return `
          <circle cx="${pIn.x.toFixed(1)}" cy="${pIn.y.toFixed(1)}" r="1.4" fill="${pal.text}" opacity="0.55"/>
          <text x="${pTxt.x.toFixed(1)}" y="${(pTxt.y + 3.5).toFixed(1)}" text-anchor="middle" font-size="10" font-weight="600" fill="${pal.text}">${val}°</text>
        `;
      })
      .join('');

    const pStrat = tempToOuterXY(temp.strategic);
    const pTact = tempToOuterXY(temp.tactical);
    const rot = tempToNeedleAngle(temp.total);

    return `
      <svg class="gauge-svg" id="${idPrefix}-gauge-svg" viewBox="0 0 340 176" role="img" aria-label="综合温度 ${temp.total.toFixed(1)}度，${band.label}">
        <path d="${describeArc(cx, cy, r + 14, 180, 360)}" fill="none" stroke="${pal.gridStrong}" stroke-width="1.5" stroke-dasharray="3 4"/>
        ${arcsHtml}
        ${ticksHtml}

        <!-- 自解释左右语义标签 -->
        <text x="${cx - r}" y="${cy + 18}" text-anchor="middle" font-size="10.5" font-weight="700" fill="#0284C7">冷 · 买</text>
        <text x="${cx + r}" y="${cy + 18}" text-anchor="middle" font-size="10.5" font-weight="700" fill="#DC2626">热 · 卖</text>

        <!-- 外圈双轴实时落点（支持弧线滑行） -->
        <circle id="${pfx}gauge-strat-dot" cx="${pStrat.x.toFixed(1)}" cy="${pStrat.y.toFixed(1)}" r="5.5" fill="#0D9488" stroke="${pal.bg}" stroke-width="2"/>
        <circle id="${pfx}gauge-tact-dot" cx="${pTact.x.toFixed(1)}" cy="${pTact.y.toFixed(1)}" r="5.5" fill="#EA580C" stroke="${pal.bg}" stroke-width="2"/>

        <!-- 中央温带徽章 -->
        <rect id="${pfx}gauge-band-rect" x="${cx - 52}" y="${cy - 52}" width="104" height="21" rx="10.5" fill="${band.bg}"/>
        <text id="${pfx}gauge-band-text" x="${cx}" y="${cy - 38}" text-anchor="middle" font-size="11" font-weight="700" fill="${band.color}">${band.label}</text>

        <!-- 旋转指针组（绕轴心旋转，支持可打断平滑补间） -->
        <g id="${pfx}gauge-needle-group" transform="rotate(${rot.toFixed(2)} ${cx} ${cy})">
          <polygon points="${cx - 5.8},${cy} ${cx + 5.8},${cy} ${cx},${cy - (r - 8)}" fill="${pal.ink}" opacity="0.92"/>
        </g>
        <circle cx="${cx}" cy="${cy}" r="8" fill="${pal.ink}"/>
        <circle id="${pfx}gauge-hub-dot" cx="${cx}" cy="${cy}" r="3.6" fill="${band.color}"/>

        <!-- 数字温度读数 -->
        <text id="${pfx}gauge-digital-val" x="${cx}" y="${cy + 33}" text-anchor="middle" font-size="33" font-weight="800" fill="${pal.ink}" style="font-variant-numeric:tabular-nums">${temp.total.toFixed(1)}°</text>
      </svg>
    `;
  }

  /**
   * 原地丝滑驱动表盘指针、双轴外圈圆点与数字读数（可随时打断续接）
   */
  function animateGaugeSVG(fromTemp, toTemp, duration = 460, idPrefix = 'main') {
    const svg = document.getElementById(`${idPrefix}-gauge-svg`);
    if (!svg || !global.DividendMotion) return;
    const eng = global.DividendEngine;
    const M = global.DividendMotion;
    const pfx = idPrefix === 'main' ? '' : `${idPrefix}-`;

    const needle = document.getElementById(`${pfx}gauge-needle-group`);
    const stratDot = document.getElementById(`${pfx}gauge-strat-dot`);
    const tactDot = document.getElementById(`${pfx}gauge-tact-dot`);
    const valText = document.getElementById(`${pfx}gauge-digital-val`);
    const bandRect = document.getElementById(`${pfx}gauge-band-rect`);
    const bandText = document.getElementById(`${pfx}gauge-band-text`);
    const hubDot = document.getElementById(`${pfx}gauge-hub-dot`);

    const applyTotal = (v) => {
      const band = eng.getTempBand(v);
      if (needle) needle.setAttribute('transform', `rotate(${tempToNeedleAngle(v).toFixed(2)} ${GAUGE_CX} ${GAUGE_CY})`);
      if (valText) valText.textContent = v.toFixed(1) + '°';
      if (bandRect) bandRect.setAttribute('fill', band.bg);
      if (bandText) {
        bandText.setAttribute('fill', band.color);
        bandText.textContent = band.label;
      }
      if (hubDot) hubDot.setAttribute('fill', band.color);
      svg.setAttribute('aria-label', `综合温度 ${v.toFixed(1)}度，${band.label}`);
    };

    M.tween(`${pfx}gauge-total`, fromTemp.total, toTemp.total, duration, applyTotal);
    M.tween(`${pfx}gauge-strat`, fromTemp.strategic, toTemp.strategic, duration, (v) => {
      if (!stratDot) return;
      const p = tempToOuterXY(v);
      stratDot.setAttribute('cx', p.x.toFixed(1));
      stratDot.setAttribute('cy', p.y.toFixed(1));
    });
    M.tween(`${pfx}gauge-tact`, fromTemp.tactical, toTemp.tactical, duration, (v) => {
      if (!tactDot) return;
      const p = tempToOuterXY(v);
      tactDot.setAttribute('cx', p.x.toFixed(1));
      tactDot.setAttribute('cy', p.y.toFixed(1));
    });
  }

  /**
   * 60fps rAF 节流触摸与鼠标十字星绑定
   */
  function bindScrub(canvas, count, padLeft, plotW, onHoverIdx) {
    const throttled = global.DividendMotion ? global.DividendMotion.rafThrottle(onHoverIdx) : onHoverIdx;
    if (canvas._scrubBound) {
      canvas._scrubMeta = { count, padLeft, plotW, onHoverIdx: throttled };
      return;
    }
    canvas._scrubBound = true;
    canvas._scrubMeta = { count, padLeft, plotW, onHoverIdx: throttled };

    const pick = (clientX) => {
      const m = canvas._scrubMeta;
      if (!m || m.count < 2) return;
      const rect = canvas.getBoundingClientRect();
      const x = clientX - rect.left - m.padLeft;
      const frac = Math.max(0, Math.min(1, x / Math.max(m.plotW, 1)));
      const idx = Math.round(frac * (m.count - 1));
      m.onHoverIdx(idx);
    };

    canvas.addEventListener('pointerdown', (e) => pick(e.clientX));
    canvas.addEventListener('pointermove', (e) => {
      if (e.pointerType === 'mouse' || e.buttons > 0) pick(e.clientX);
    });
    canvas.addEventListener('touchmove', (e) => {
      if (e.touches && e.touches.length) pick(e.touches[0].clientX);
    }, { passive: true });
    canvas.addEventListener('pointerleave', () => {
      const m = canvas._scrubMeta;
      if (m) m.onHoverIdx(null);
    });
  }

  /**
   * 2. 双轴历史走势图 (2015–2026)
   */
  function renderHistoryTempChart(canvas, readoutEl, monthly) {
    if (!canvas || !monthly || !monthly.length) return;
    const pal = getPalette();
    const pad = { top: 14, right: 12, bottom: 26, left: 34 };

    function draw(activeIdx) {
      const { ctx, width, height } = setupCanvas(canvas, 224);
      const plotW = width - pad.left - pad.right;
      const plotH = height - pad.top - pad.bottom;
      const n = monthly.length;
      const xOf = (i) => pad.left + (i / Math.max(n - 1, 1)) * plotW;
      const yOf = (v) => pad.top + (1 - v / 100) * plotH;

      ctx.clearRect(0, 0, width, height);

      ctx.fillStyle = pal.dark ? 'rgba(2,132,199,0.11)' : 'rgba(2,132,199,0.065)';
      ctx.fillRect(pad.left, yOf(20), plotW, yOf(0) - yOf(20));
      ctx.fillStyle = pal.dark ? 'rgba(220,38,38,0.11)' : 'rgba(220,38,38,0.06)';
      ctx.fillRect(pad.left, yOf(100), plotW, yOf(80) - yOf(100));

      ctx.font = '600 9.5px -apple-system, sans-serif';
      ctx.textAlign = 'right';
      ctx.fillStyle = 'rgba(220,38,38,0.7)';
      ctx.fillText('过热撤退区', pad.left + plotW - 4, yOf(90) + 3);
      ctx.fillStyle = 'rgba(2,132,199,0.75)';
      ctx.fillText('极寒击球区', pad.left + plotW - 4, yOf(10) + 3);

      [0, 20, 35, 65, 80, 100].forEach((lv) => {
        const y = yOf(lv);
        ctx.beginPath();
        ctx.strokeStyle = lv === 35 || lv === 65 ? pal.gridStrong : pal.grid;
        ctx.setLineDash(lv === 20 || lv === 80 ? [3, 3] : []);
        ctx.lineWidth = 1;
        ctx.moveTo(pad.left, y);
        ctx.lineTo(pad.left + plotW, y);
        ctx.stroke();
        ctx.setLineDash([]);

        ctx.fillStyle = pal.text;
        ctx.font = '10px -apple-system, sans-serif';
        ctx.textAlign = 'right';
        ctx.fillText(lv + '°', pad.left - 5, y + 3.5);
      });

      ctx.fillStyle = pal.text;
      ctx.font = '10px -apple-system, sans-serif';
      ctx.textAlign = 'center';
      let lastYr = '';
      let lastLabelX = -999;
      monthly.forEach((m, i) => {
        const yr = m.date.slice(0, 4);
        const cx = xOf(i);
        if (m.date.endsWith('-12')) {
          ctx.fillStyle = pal.dark ? 'rgba(56,189,248,0.35)' : 'rgba(15,76,92,0.22)';
          ctx.fillRect(cx - 0.5, pad.top + plotH - 5, 1.5, 5);
        }
        if (yr !== lastYr && (Number(yr) % 2 === 0 || i === n - 1) && cx - lastLabelX >= 34) {
          lastYr = yr;
          lastLabelX = cx;
          ctx.fillStyle = pal.text;
          ctx.fillText(yr, Math.min(cx, width - 16), height - 8);
        }
      });

      const drawLine = (key, color, lw, dash = []) => {
        ctx.beginPath();
        ctx.strokeStyle = color;
        ctx.lineWidth = lw;
        ctx.setLineDash(dash);
        monthly.forEach((m, i) => {
          const x = xOf(i), y = yOf(m[key]);
          if (i === 0) ctx.moveTo(x, y);
          else ctx.lineTo(x, y);
        });
        ctx.stroke();
        ctx.setLineDash([]);
      };

      drawLine('t_strat', pal.strat, 1.6, [4, 3]);
      drawLine('t_tact', pal.tact, 1.5, [2, 2]);
      drawLine('t_total', pal.total, 2.3);

      const idx = activeIdx === null ? n - 1 : activeIdx;
      const pt = monthly[idx];
      if (pt) {
        const cx = xOf(idx);
        if (activeIdx !== null) {
          ctx.beginPath();
          ctx.strokeStyle = pal.gridStrong;
          ctx.lineWidth = 1;
          ctx.moveTo(cx, pad.top);
          ctx.lineTo(cx, pad.top + plotH);
          ctx.stroke();
        }
        [
          { k: 't_total', c: pal.total, r: 4 },
          { k: 't_strat', c: pal.strat, r: 3.2 },
          { k: 't_tact', c: pal.tact, r: 3.2 },
        ].forEach((dot) => {
          ctx.beginPath();
          ctx.fillStyle = dot.c;
          ctx.arc(cx, yOf(pt[dot.k]), dot.r, 0, Math.PI * 2);
          ctx.fill();
        });

        if (readoutEl) {
          const hint = activeIdx === null ? '<span class="chart-hint-pill">左右滑动看历史</span>' : '';
          readoutEl.innerHTML = `
            <span><strong>${pt.date}</strong></span>
            <span>综合 <strong class="num">${pt.t_total.toFixed(1)}°</strong></span>
            <span style="color:${pal.strat}">战略 <strong class="num">${pt.t_strat.toFixed(1)}°</strong></span>
            <span style="color:${pal.tact}">战术 <strong class="num">${pt.t_tact.toFixed(1)}°</strong></span>
            ${hint}
          `;
        }
      }
      bindScrub(canvas, n, pad.left, plotW, draw);
    }

    draw(null);
  }

  /**
   * 3. 股债比值 (x) / 股债利差 (%) 历史锚图（切换模式时平滑过渡曲线，绝不闪屏）
   */
  function renderBondAnchorChart(canvas, readoutEl, monthly, mode = 'ratio', animateFromPrev = false) {
    if (!canvas || !monthly || !monthly.length) return;
    const pal = getPalette();
    const pad = { top: 14, right: 12, bottom: 26, left: 38 };
    const isRatio = mode === 'ratio';
    const key = isRatio ? 'ratio' : 'spread';
    const vals = monthly.map((m) => m[key]);
    const minV = isRatio ? 0.4 : Math.min(-1.5, Math.min(...vals) - 0.4);
    const maxV = isRatio ? Math.max(3.4, Math.max(...vals) + 0.3) : Math.max(4.6, Math.max(...vals) + 0.4);
    const targetNorm = vals.map((v) => (v - minV) / (maxV - minV));
    const prevNorm = canvas._bondLastNorm && canvas._bondLastNorm.length === targetNorm.length ? canvas._bondLastNorm : null;

    function drawFrame(normVals, activeIdx) {
      const { ctx, width, height } = setupCanvas(canvas, 188);
      const plotW = width - pad.left - pad.right;
      const plotH = height - pad.top - pad.bottom;
      const n = monthly.length;
      const xOf = (i) => pad.left + (i / Math.max(n - 1, 1)) * plotW;
      const yFromNorm = (nv) => pad.top + (1 - nv) * plotH;
      const yOf = (v) => pad.top + (1 - (v - minV) / (maxV - minV)) * plotH;

      ctx.clearRect(0, 0, width, height);

      const ticks = isRatio ? [1.0, 1.5, 2.0, 3.0] : [-1, 0, 1.5, 3.0, 4.0];
      ticks.forEach((lv) => {
        if (lv < minV || lv > maxV) return;
        const y = yOf(lv);
        ctx.beginPath();
        const isDanger = (isRatio && lv === 1.0) || (!isRatio && lv === 0);
        ctx.strokeStyle = isDanger ? 'rgba(220,38,38,0.68)' : pal.grid;
        ctx.setLineDash(isDanger ? [4, 3] : []);
        ctx.lineWidth = isDanger ? 1.3 : 1;
        ctx.moveTo(pad.left, y);
        ctx.lineTo(pad.left + plotW, y);
        ctx.stroke();
        ctx.setLineDash([]);

        ctx.fillStyle = isDanger ? '#DC2626' : pal.text;
        ctx.font = '10px -apple-system, sans-serif';
        ctx.textAlign = 'right';
        ctx.fillText(isRatio ? lv.toFixed(1) + 'x' : lv.toFixed(1) + '%', pad.left - 5, y + 3.5);

        if (isDanger) {
          ctx.textAlign = 'right';
          ctx.font = '600 9.5px -apple-system, sans-serif';
          ctx.fillText(isRatio ? '1.0x 清仓红线' : '0% 零息差警戒', pad.left + plotW - 4, y - 4);
        }
      });

      ctx.beginPath();
      normVals.forEach((nv, i) => {
        const x = xOf(i), y = yFromNorm(nv);
        if (i === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      });
      ctx.lineTo(xOf(n - 1), pad.top + plotH);
      ctx.lineTo(xOf(0), pad.top + plotH);
      ctx.closePath();
      const grad = ctx.createLinearGradient(0, pad.top, 0, pad.top + plotH);
      grad.addColorStop(0, pal.dark ? 'rgba(13,148,136,0.30)' : 'rgba(15,76,92,0.18)');
      grad.addColorStop(1, 'rgba(15,76,92,0.01)');
      ctx.fillStyle = grad;
      ctx.fill();

      ctx.beginPath();
      ctx.strokeStyle = pal.accent;
      ctx.lineWidth = 2.2;
      normVals.forEach((nv, i) => {
        const x = xOf(i), y = yFromNorm(nv);
        if (i === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      });
      ctx.stroke();

      ctx.fillStyle = pal.text;
      ctx.font = '10px -apple-system, sans-serif';
      ctx.textAlign = 'center';
      let lastYr = '';
      let lastLabelX = -999;
      monthly.forEach((m, i) => {
        const yr = m.date.slice(0, 4);
        const cx = xOf(i);
        if (yr !== lastYr && (Number(yr) % 2 === 0 || i === n - 1) && cx - lastLabelX >= 34) {
          lastYr = yr;
          lastLabelX = cx;
          ctx.fillText(yr, Math.min(cx, width - 16), height - 8);
        }
      });

      const idx = activeIdx === null ? n - 1 : activeIdx;
      const pt = monthly[idx];
      if (pt) {
        const cx = xOf(idx), cy = yFromNorm(normVals[idx]);
        if (activeIdx !== null) {
          ctx.beginPath();
          ctx.strokeStyle = pal.gridStrong;
          ctx.moveTo(cx, pad.top);
          ctx.lineTo(cx, pad.top + plotH);
          ctx.stroke();
        }
        ctx.beginPath();
        ctx.fillStyle = pal.accent;
        ctx.arc(cx, cy, 4, 0, Math.PI * 2);
        ctx.fill();

        if (readoutEl) {
          readoutEl.innerHTML = `
            <span><strong>${pt.date}</strong></span>
            <span>股息率2 <strong class="num">${pt.dy2.toFixed(2)}%</strong></span>
            <span>10Y国债 <strong class="num">${pt.cn10y.toFixed(2)}%</strong></span>
            <span>比值 <strong class="num" style="color:${isRatio ? pal.accent : pal.ink}">${pt.ratio.toFixed(2)}x</strong></span>
            <span>利差 <strong class="num" style="color:${!isRatio ? pal.accent : pal.ink}">${pt.spread >= 0 ? '+' : ''}${pt.spread.toFixed(2)}%</strong></span>
          `;
        }
      }
      bindScrub(canvas, n, pad.left, plotW, (hoverIdx) => drawFrame(targetNorm, hoverIdx));
    }

    if (animateFromPrev && prevNorm && global.DividendMotion && !global.DividendMotion.prefersReduced()) {
      global.DividendMotion.tween('bond-morph', 0, 1, 260, (p) => {
        const blended = targetNorm.map((tv, i) => prevNorm[i] + (tv - prevNorm[i]) * p);
        canvas._bondLastNorm = blended;
        drawFrame(blended, null);
      }, () => {
        canvas._bondLastNorm = targetNorm;
      });
    } else {
      canvas._bondLastNorm = targetNorm;
      drawFrame(targetNorm, null);
    }
  }

  /**
   * 4. 跷跷板：40 日超额收益差 + 成交占比 3Y 分位
   */
  function renderSeesawChart(canvas, readoutEl, dailySeesaw) {
    if (!canvas || !dailySeesaw || !dailySeesaw.length) return;
    const pal = getPalette();
    const pad = { top: 14, right: 36, bottom: 26, left: 40 };

    const exVals = dailySeesaw.map((d) => d.excess_40d);
    const minEx = Math.min(-20, Math.floor(Math.min(...exVals) - 2));
    const maxEx = Math.max(18, Math.ceil(Math.max(...exVals) + 2));

    function draw(activeIdx) {
      const { ctx, width, height } = setupCanvas(canvas, 210);
      const plotW = width - pad.left - pad.right;
      const plotH = height - pad.top - pad.bottom;
      const n = dailySeesaw.length;
      const xOf = (i) => pad.left + (i / Math.max(n - 1, 1)) * plotW;
      const yEx = (v) => pad.top + (1 - (v - minEx) / (maxEx - minEx)) * plotH;
      const yTurn = (v) => pad.top + (1 - v / 100) * plotH;

      ctx.clearRect(0, 0, width, height);

      ctx.fillStyle = pal.dark ? 'rgba(2,132,199,0.14)' : 'rgba(2,132,199,0.08)';
      ctx.fillRect(pad.left, yEx(-10), plotW, yEx(minEx) - yEx(-10));
      ctx.fillStyle = 'rgba(2,132,199,0.8)';
      ctx.font = '600 9.5px -apple-system, sans-serif';
      ctx.textAlign = 'right';
      ctx.fillText('← 历史高胜率左侧击球区 (-10% 以下)', pad.left + plotW - 4, yEx(-10) + 12);

      [-15, -10, 0, 10].forEach((lv) => {
        if (lv < minEx || lv > maxEx) return;
        const y = yEx(lv);
        ctx.beginPath();
        ctx.strokeStyle = lv === -10 || lv === -15 ? 'rgba(2,132,199,0.65)' : pal.grid;
        ctx.setLineDash(lv === -10 || lv === -15 ? [4, 3] : []);
        ctx.lineWidth = lv === 0 ? 1.2 : 1;
        ctx.moveTo(pad.left, y);
        ctx.lineTo(pad.left + plotW, y);
        ctx.stroke();
        ctx.setLineDash([]);

        ctx.fillStyle = lv <= -10 ? '#0284C7' : pal.text;
        ctx.font = '10px -apple-system, sans-serif';
        ctx.textAlign = 'right';
        ctx.fillText((lv > 0 ? '+' : '') + lv + '%', pad.left - 4, y + 3.5);
      });

      [0, 50, 90].forEach((tv) => {
        ctx.fillStyle = tv === 90 ? '#EA580C' : pal.text;
        ctx.font = '10px -apple-system, sans-serif';
        ctx.textAlign = 'left';
        ctx.fillText(tv + '%', pad.left + plotW + 4, yTurn(tv) + 3.5);
      });

      ctx.beginPath();
      ctx.strokeStyle = pal.accent;
      ctx.lineWidth = 2.1;
      dailySeesaw.forEach((d, i) => {
        const x = xOf(i), y = yEx(d.excess_40d);
        if (i === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      });
      ctx.stroke();

      ctx.beginPath();
      ctx.strokeStyle = pal.tact;
      ctx.lineWidth = 1.6;
      ctx.setLineDash([4, 3]);
      dailySeesaw.forEach((d, i) => {
        const x = xOf(i), y = yTurn(d.turnover_pct_3y);
        if (i === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      });
      ctx.stroke();
      ctx.setLineDash([]);

      ctx.fillStyle = pal.text;
      ctx.font = '10px -apple-system, sans-serif';
      const step = Math.max(1, Math.floor(n / 4));
      for (let i = 0; i < n; i += step) {
        const cx = xOf(i);
        ctx.textAlign = i === 0 ? 'left' : 'center';
        ctx.fillText(dailySeesaw[i].date.slice(2, 7), cx, height - 8);
      }

      const idx = activeIdx === null ? n - 1 : activeIdx;
      const pt = dailySeesaw[idx];
      if (pt) {
        const cx = xOf(idx);
        if (activeIdx !== null) {
          ctx.beginPath();
          ctx.strokeStyle = pal.gridStrong;
          ctx.moveTo(cx, pad.top);
          ctx.lineTo(cx, pad.top + plotH);
          ctx.stroke();
        }
        ctx.beginPath();
        ctx.fillStyle = pal.accent;
        ctx.arc(cx, yEx(pt.excess_40d), 3.8, 0, Math.PI * 2);
        ctx.fill();

        ctx.beginPath();
        ctx.fillStyle = pal.tact;
        ctx.arc(cx, yTurn(pt.turnover_pct_3y), 3.4, 0, Math.PI * 2);
        ctx.fill();

        if (readoutEl) {
          const hint = activeIdx === null ? '<span class="chart-hint-pill">左右滑动看日频</span>' : '';
          readoutEl.innerHTML = `
            <span><strong>${pt.date}</strong></span>
            <span>40日超额 <strong class="num" style="color:${pt.excess_40d <= -10 ? '#0284C7' : pal.ink}">${pt.excess_40d >= 0 ? '+' : ''}${pt.excess_40d.toFixed(2)}%</strong></span>
            <span>拥挤分位 <strong class="num" style="color:${pal.tact}">${pt.turnover_pct_3y.toFixed(1)}%</strong></span>
            ${hint}
          `;
        }
      }
      bindScrub(canvas, n, pad.left, plotW, draw);
    }

    draw(null);
  }

  /**
   * 5. 全收益（515080 后复权）交互式斐波那契 K 线 + RSI(14) 副图
   */
  function renderFibCandlestickChart(canvas, rsiCanvas, readoutEl, ohlc, fibInfo, lowIdx, highIdx, showExt) {
    if (!canvas || !ohlc || !ohlc.length) return;
    const pal = getPalette();
    const pad = { top: 14, right: 74, bottom: 22, left: 8 };
    const scaleMode = fibInfo.effectiveScale || 'arith';

    const visibleLevels = fibInfo.levels.filter((lv) => (showExt ? true : lv.kind !== 'ext'));
    const allPrices = [];
    ohlc.forEach((b) => { allPrices.push(b.high, b.low); });
    visibleLevels.forEach((lv) => { if (lv.kind !== 'ext' || lv.r <= 1.272) allPrices.push(lv.price); });
    const rawMin = Math.min(...allPrices) * 0.992;
    const rawMax = Math.max(...allPrices) * 1.008;

    function draw(activeIdx) {
      const { ctx, width, height } = setupCanvas(canvas, 264);
      const plotW = width - pad.left - pad.right;
      const plotH = height - pad.top - pad.bottom;
      const n = ohlc.length;
      const xOf = (i) => pad.left + ((i + 0.5) / n) * plotW;

      const yOf = (p) => {
        if (scaleMode === 'log' && p > 0 && rawMin > 0) {
          const frac = (Math.log(p) - Math.log(rawMin)) / (Math.log(rawMax) - Math.log(rawMin));
          return pad.top + (1 - frac) * plotH;
        }
        const frac = (p - rawMin) / (rawMax - rawMin);
        return pad.top + (1 - frac) * plotH;
      };

      ctx.clearRect(0, 0, width, height);

      const lv382 = fibInfo.levels.find((l) => l.r === 0.382);
      const lv618 = fibInfo.levels.find((l) => l.r === 0.618);
      if (lv382 && lv618) {
        const yTop = yOf(lv382.price);
        const yBot = yOf(lv618.price);
        ctx.fillStyle = pal.dark ? 'rgba(13,148,136,0.11)' : 'rgba(13,148,136,0.07)';
        ctx.fillRect(pad.left, yTop, plotW, yBot - yTop);
        ctx.fillStyle = 'rgba(13,148,136,0.52)';
        ctx.font = '600 9px -apple-system, sans-serif';
        ctx.textAlign = 'right';
        ctx.fillText('黄金分批买点带 38.2%–61.8%', pad.left + plotW - 4, yBot - 4);
      }

      visibleLevels.forEach((lv) => {
        const y = yOf(lv.price);
        if (y < pad.top - 4 || y > pad.top + plotH + 4) return;
        const isGolden = lv.r === 0.618 || lv.r === 0.382 || lv.r === 0.5;
        const isExt = lv.kind === 'ext';
        ctx.beginPath();
        ctx.strokeStyle = isExt ? 'rgba(234,88,12,0.72)' : isGolden ? 'rgba(13,148,136,0.75)' : pal.gridStrong;
        ctx.setLineDash(isExt ? [5, 3] : isGolden ? [3, 2] : [2, 3]);
        ctx.lineWidth = lv.r === 0.618 ? 1.5 : 1;
        ctx.moveTo(pad.left, y);
        ctx.lineTo(pad.left + plotW, y);
        ctx.stroke();
        ctx.setLineDash([]);

        ctx.fillStyle = isExt ? '#EA580C' : isGolden ? '#0D9488' : pal.text;
        ctx.font = '600 9.5px -apple-system, sans-serif';
        ctx.textAlign = 'left';
        ctx.fillText(`${lv.tag} ${lv.price.toFixed(3)}`, pad.left + plotW + 4, y + 3);
      });

      const candleW = Math.max(1.4, (plotW / n) * 0.66);
      ohlc.forEach((b, i) => {
        const x = xOf(i);
        const isUp = b.close >= b.open;
        const col = isUp ? pal.up : pal.down;
        ctx.strokeStyle = col;
        ctx.fillStyle = col;
        ctx.lineWidth = 1;

        ctx.beginPath();
        ctx.moveTo(x, yOf(b.high));
        ctx.lineTo(x, yOf(b.low));
        ctx.stroke();

        const yO = yOf(b.open);
        const yC = yOf(b.close);
        const top = Math.min(yO, yC);
        const h = Math.max(1, Math.abs(yC - yO));
        ctx.fillRect(x - candleW / 2, top, candleW, h);
      });

      const drawMA = (key, col) => {
        ctx.beginPath();
        ctx.strokeStyle = col;
        ctx.lineWidth = 1.25;
        let started = false;
        ohlc.forEach((b, i) => {
          if (b[key] == null) return;
          const x = xOf(i), y = yOf(b[key]);
          if (!started) { ctx.moveTo(x, y); started = true; }
          else ctx.lineTo(x, y);
        });
        ctx.stroke();
      };
      drawMA('ma50', pal.ma50);
      drawMA('ma120', pal.ma120);
      drawMA('ma250', pal.ma250);

      if (ohlc[lowIdx] && ohlc[highIdx]) {
        const lx = xOf(lowIdx), ly = yOf(ohlc[lowIdx].low);
        const hx = Math.min(xOf(highIdx), pad.left + plotW - 7), hy = yOf(ohlc[highIdx].high);
        ctx.beginPath();
        ctx.strokeStyle = pal.accent;
        ctx.lineWidth = 1.2;
        ctx.setLineDash([4, 4]);
        ctx.moveTo(lx, ly);
        ctx.lineTo(hx, hy);
        ctx.stroke();
        ctx.setLineDash([]);

        [[lx, ly, '#0D9488', '低'], [hx, hy, '#EA580C', '高']].forEach(([px, py, col, txt]) => {
          ctx.beginPath();
          ctx.fillStyle = col;
          ctx.arc(px, py, 6, 0, Math.PI * 2);
          ctx.fill();
          ctx.fillStyle = '#FFFFFF';
          ctx.font = '700 8px -apple-system, sans-serif';
          ctx.textAlign = 'center';
          ctx.fillText(txt, px, py + 2.8);
        });
      }

      ctx.fillStyle = pal.text;
      ctx.font = '10px -apple-system, sans-serif';
      const step = Math.max(1, Math.floor(n / 4));
      for (let i = 0; i < n; i += step) {
        const cx = xOf(i);
        if (i === 0) {
          ctx.textAlign = 'left';
          ctx.fillText(ohlc[i].date.slice(2, 7), pad.left, height - 6);
        } else if (cx <= pad.left + plotW - 14) {
          ctx.textAlign = 'center';
          ctx.fillText(ohlc[i].date.slice(2, 7), cx, height - 6);
        }
      }

      const idx = activeIdx === null ? n - 1 : activeIdx;
      const bar = ohlc[idx];
      if (bar) {
        if (activeIdx !== null) {
          ctx.beginPath();
          ctx.strokeStyle = pal.gridStrong;
          ctx.moveTo(xOf(idx), pad.top);
          ctx.lineTo(xOf(idx), pad.top + plotH);
          ctx.stroke();
        }
        if (readoutEl) {
          const chg = idx > 0 ? ((bar.close / ohlc[idx - 1].close - 1) * 100) : 0;
          const chgCls = chg >= 0 ? 'up-text' : 'down-text';
          readoutEl.innerHTML = `
            <span><strong>${bar.date}</strong></span>
            <span>收 <strong class="num ${chgCls}">${bar.close.toFixed(4)}</strong> (${chg >= 0 ? '+' : ''}${chg.toFixed(2)}%)</span>
            <span>RSI <strong class="num">${bar.rsi14 != null ? bar.rsi14.toFixed(1) : '—'}</strong></span>
          `;
        }
      }

      if (rsiCanvas) {
        const rSetup = setupCanvas(rsiCanvas, 70);
        const rctx = rSetup.ctx;
        const rw = rSetup.width, rh = rSetup.height;
        const rPlotW = rw - pad.left - pad.right;
        const rPadTop = 8, rPadBot = 8;
        const rPlotH = rh - rPadTop - rPadBot;
        const rxOf = (i) => pad.left + ((i + 0.5) / n) * rPlotW;
        const ryOf = (v) => rPadTop + (1 - v / 100) * rPlotH;

        rctx.clearRect(0, 0, rw, rh);
        rctx.fillStyle = pal.dark ? 'rgba(2,132,199,0.12)' : 'rgba(2,132,199,0.07)';
        rctx.fillRect(pad.left, ryOf(30), rPlotW, ryOf(0) - ryOf(30));
        rctx.fillStyle = pal.dark ? 'rgba(234,88,12,0.12)' : 'rgba(234,88,12,0.07)';
        rctx.fillRect(pad.left, ryOf(100), rPlotW, ryOf(70) - ryOf(100));

        [30, 70].forEach((lv) => {
          const y = ryOf(lv);
          rctx.beginPath();
          rctx.strokeStyle = pal.grid;
          rctx.moveTo(pad.left, y);
          rctx.lineTo(pad.left + rPlotW, y);
          rctx.stroke();
          rctx.fillStyle = pal.text;
          rctx.font = '9.5px -apple-system, sans-serif';
          rctx.textAlign = 'left';
          rctx.fillText(lv === 70 ? '70 超买' : '30 超卖', pad.left + rPlotW + 4, y + 3);
        });

        rctx.beginPath();
        rctx.strokeStyle = pal.accent;
        rctx.lineWidth = 1.6;
        let started = false;
        ohlc.forEach((b, i) => {
          if (b.rsi14 == null) return;
          const x = rxOf(i), y = ryOf(b.rsi14);
          if (!started) { rctx.moveTo(x, y); started = true; }
          else rctx.lineTo(x, y);
        });
        rctx.stroke();

        if (activeIdx !== null && ohlc[activeIdx]) {
          rctx.beginPath();
          rctx.strokeStyle = pal.gridStrong;
          rctx.moveTo(rxOf(activeIdx), rPadTop);
          rctx.lineTo(rxOf(activeIdx), rPadTop + rPlotH);
          rctx.stroke();
        }
      }

      bindScrub(canvas, n, pad.left, plotW, draw);
    }

    draw(null);
  }

  global.DividendCharts = {
    renderGaugeSVG,
    animateGaugeSVG,
    renderHistoryTempChart,
    renderBondAnchorChart,
    renderSeesawChart,
    renderFibCandlestickChart,
  };
})(window);
