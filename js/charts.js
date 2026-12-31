(function () {
  const App = (window.ExpenseApp = window.ExpenseApp || {});

  function renderCategoryDonut(container, items, total, baseCurrency, onSelectCategory) {
    if (!container) return;
    if (!items || items.length === 0 || total <= 0) {
      container.innerHTML = `<div class="muted" style="padding:28px 0;text-align:center;width:100%;">No spending recorded for this month yet.</div>`;
      return;
    }

    const size = 190;
    const cx = size / 2;
    const cy = size / 2;
    const r = 68;
    const strokeW = 26;
    const circ = 2 * Math.PI * r;

    let offset = 0;
    const segments = items.map((item) => {
      const frac = item.amount / total;
      const len = Math.max(0.5, frac * circ);
      const gap = items.length > 1 ? 2.2 : 0;
      const seg = {
        item,
        dasharray: `${Math.max(0.5, len - gap)} ${circ}`,
        dashoffset: -offset
      };
      offset += len;
      return seg;
    });

    const circlesSvg = segments
      .map(
        (s, idx) => `
      <circle
        class="donut-seg"
        data-idx="${idx}"
        cx="${cx}" cy="${cy}" r="${r}"
        fill="none"
        stroke="${App.escapeHtml(s.item.color)}"
        stroke-width="${strokeW}"
        stroke-dasharray="${s.dasharray}"
        stroke-dashoffset="${s.dashoffset}"
        transform="rotate(-90 ${cx} ${cy})"
        style="cursor:pointer;transition:stroke-width 0.14s ease, opacity 0.14s ease;"
      >
        <title>${App.escapeHtml(s.item.name)}: ${App.escapeHtml(App.Currency.formatMoney(s.item.amount, baseCurrency))} (${Math.round((s.item.amount / total) * 100)}%)</title>
      </circle>`
      )
      .join('');

    const legendHtml = items
      .map((item, idx) => {
        const pct = Math.round((item.amount / total) * 100);
        return `
        <div class="legend-row" data-idx="${idx}" data-cat="${App.escapeHtml(item.id)}">
          <span class="legend-dot" style="background:${App.escapeHtml(item.color)}"></span>
          <span class="legend-name">${App.escapeHtml(item.icon)} ${App.escapeHtml(item.name)}</span>
          <span class="legend-pct tabular">${pct}%</span>
          <span class="legend-amt tabular">${App.escapeHtml(App.Currency.formatMoney(item.amount, baseCurrency))}</span>
        </div>`;
      })
      .join('');

    container.innerHTML = `
      <div class="donut-svg-wrap">
        <svg viewBox="0 0 ${size} ${size}" width="${size}" height="${size}">
          <circle cx="${cx}" cy="${cy}" r="${r}" fill="none" stroke="var(--bg-subtle)" stroke-width="${strokeW}" />
          ${circlesSvg}
        </svg>
        <div class="donut-center">
          <span class="donut-center-label" id="donut-c-label">Total</span>
          <span class="donut-center-val tabular" id="donut-c-val">${App.escapeHtml(App.Currency.formatMoney(total, baseCurrency))}</span>
        </div>
      </div>
      <div class="donut-legend">${legendHtml}</div>
    `;

    const cLabel = container.querySelector('#donut-c-label');
    const cVal = container.querySelector('#donut-c-val');
    const segEls = container.querySelectorAll('.donut-seg');
    const legEls = container.querySelectorAll('.legend-row');

    const highlight = (idx) => {
      const item = items[idx];
      if (!item) return;
      cLabel.textContent = item.name;
      cVal.textContent = App.Currency.formatMoney(item.amount, baseCurrency);
      segEls.forEach((el, i) => {
        el.setAttribute('stroke-width', i === idx ? String(strokeW + 4) : String(strokeW));
        el.style.opacity = i === idx ? '1' : '0.45';
      });
    };

    const reset = () => {
      cLabel.textContent = 'Total';
      cVal.textContent = App.Currency.formatMoney(total, baseCurrency);
      segEls.forEach((el) => {
        el.setAttribute('stroke-width', String(strokeW));
        el.style.opacity = '1';
      });
    };

    segEls.forEach((el) => {
      const idx = Number(el.dataset.idx);
      el.addEventListener('mouseenter', () => highlight(idx));
      el.addEventListener('mouseleave', reset);
      el.addEventListener('click', () => onSelectCategory && onSelectCategory(items[idx].id));
    });

    legEls.forEach((el) => {
      const idx = Number(el.dataset.idx);
      el.addEventListener('mouseenter', () => highlight(idx));
      el.addEventListener('mouseleave', reset);
      el.addEventListener('click', () => onSelectCategory && onSelectCategory(items[idx].id));
    });
  }

  function renderDailyBars(container, daysData, dailyAvg, baseCurrency) {
    if (!container) return;
    if (!daysData || daysData.length === 0) {
      container.innerHTML = `<div class="muted" style="padding:28px 0;text-align:center;">No daily spending data.</div>`;
      return;
    }

    const W = 760;
    const H = 215;
    const padL = 56;
    const padR = 16;
    const padT = 18;
    const padB = 30;
    const plotW = W - padL - padR;
    const plotH = H - padT - padB;

    const maxVal = Math.max(10, ...daysData.map((d) => d.total), dailyAvg || 0);
    const niceMax = niceCeil(maxVal);

    const gridLines = [0, 0.25, 0.5, 0.75, 1]
      .map((frac) => {
        const val = niceMax * frac;
        const y = padT + plotH - frac * plotH;
        const label = compactNumber(val);
        return `
          <line x1="${padL}" y1="${y}" x2="${W - padR}" y2="${y}" stroke="var(--border)" stroke-width="1" stroke-dasharray="${frac === 0 ? '' : '3 3'}" />
          <text x="${padL - 8}" y="${y + 4}" text-anchor="end" font-size="10.5" fill="var(--text-muted)">${App.escapeHtml(label)}</text>
        `;
      })
      .join('');

    const step = plotW / daysData.length;
    const barW = Math.max(5, Math.min(18, step * 0.68));

    const bars = daysData
      .map((d, idx) => {
        const h = (d.total / niceMax) * plotH;
        const x = padL + idx * step + (step - barW) / 2;
        const y = padT + plotH - h;
        const isTick = d.day === 1 || d.day % 5 === 0 || d.day === daysData.length;
        const fill = d.total > 0 ? (d.isToday ? 'var(--warning)' : 'var(--accent)') : 'var(--bg-subtle)';
        const barH = d.total > 0 ? Math.max(2, h) : 2;
        const barY = d.total > 0 ? padT + plotH - barH : padT + plotH - 2;
        return `
          <g class="chart-bar">
            <rect x="${x.toFixed(1)}" y="${barY.toFixed(1)}" width="${barW.toFixed(1)}" height="${barH.toFixed(1)}" rx="3" fill="${fill}">
              <title>${App.escapeHtml(d.date)}: ${App.escapeHtml(App.Currency.formatMoney(d.total, baseCurrency))} (${d.count} ${d.count === 1 ? 'note' : 'notes'})</title>
            </rect>
            ${
              isTick
                ? `<text x="${(x + barW / 2).toFixed(1)}" y="${H - 10}" text-anchor="middle" font-size="10.5" fill="var(--text-muted)">${d.day}</text>`
                : ''
            }
          </g>
        `;
      })
      .join('');

    let avgLine = '';
    if (dailyAvg > 0) {
      const ay = padT + plotH - (dailyAvg / niceMax) * plotH;
      avgLine = `
        <line x1="${padL}" y1="${ay.toFixed(1)}" x2="${W - padR}" y2="${ay.toFixed(1)}" stroke="var(--warning)" stroke-width="1.5" stroke-dasharray="5 4" />
        <text x="${W - padR - 4}" y="${Math.max(padT + 10, ay - 5).toFixed(1)}" text-anchor="end" font-size="10.5" font-weight="600" fill="var(--warning)">
          Avg ${App.escapeHtml(App.Currency.formatMoney(dailyAvg, baseCurrency))}/d
        </text>
      `;
    }

    container.innerHTML = `
      <svg class="chart-svg" viewBox="0 0 ${W} ${H}" preserveAspectRatio="xMidYMid meet">
        ${gridLines}
        ${bars}
        ${avgLine}
      </svg>
    `;
  }

  function renderMonthlyTrend(container, monthsData, selectedMonth, baseCurrency, onSelectMonth) {
    if (!container) return;
    if (!monthsData || monthsData.length === 0) {
      container.innerHTML = `<div class="muted" style="padding:28px 0;text-align:center;">No monthly history yet.</div>`;
      return;
    }

    const W = 460;
    const H = 215;
    const padL = 50;
    const padR = 16;
    const padT = 24;
    const padB = 30;
    const plotW = W - padL - padR;
    const plotH = H - padT - padB;

    const maxVal = Math.max(10, ...monthsData.map((m) => m.total));
    const niceMax = niceCeil(maxVal);

    const gridLines = [0, 0.5, 1]
      .map((frac) => {
        const y = padT + plotH - frac * plotH;
        return `
          <line x1="${padL}" y1="${y}" x2="${W - padR}" y2="${y}" stroke="var(--border)" stroke-width="1" stroke-dasharray="${frac === 0 ? '' : '3 3'}" />
          <text x="${padL - 8}" y="${y + 4}" text-anchor="end" font-size="10.5" fill="var(--text-muted)">${App.escapeHtml(compactNumber(niceMax * frac))}</text>
        `;
      })
      .join('');

    const step = plotW / monthsData.length;
    const barW = Math.min(38, step * 0.54);

    const bars = monthsData
      .map((m, idx) => {
        const h = (m.total / niceMax) * plotH;
        const x = padL + idx * step + (step - barW) / 2;
        const barH = m.total > 0 ? Math.max(3, h) : 2;
        const y = padT + plotH - barH;
        const active = m.ym === selectedMonth;
        const fill = active ? 'var(--accent)' : 'var(--border-strong)';
        const shortLabel = m.label.split(' ')[0];
        return `
          <g class="chart-bar trend-bar" data-ym="${App.escapeHtml(m.ym)}">
            <rect x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="${barW.toFixed(1)}" height="${barH.toFixed(1)}" rx="5" fill="${fill}">
              <title>${App.escapeHtml(m.label)}: ${App.escapeHtml(App.Currency.formatMoney(m.total, baseCurrency))} (${m.count} notes)</title>
            </rect>
            ${
              m.total > 0
                ? `<text x="${(x + barW / 2).toFixed(1)}" y="${Math.max(12, y - 6).toFixed(1)}" text-anchor="middle" font-size="10" font-weight="${active ? '700' : '500'}" fill="${active ? 'var(--accent-text)' : 'var(--text-secondary)'}">${App.escapeHtml(compactNumber(m.total))}</text>`
                : ''
            }
            <text x="${(x + barW / 2).toFixed(1)}" y="${H - 10}" text-anchor="middle" font-size="11" font-weight="${active ? '700' : '500'}" fill="${active ? 'var(--text)' : 'var(--text-muted)'}">${App.escapeHtml(shortLabel)}</text>
          </g>
        `;
      })
      .join('');

    container.innerHTML = `
      <svg class="chart-svg" viewBox="0 0 ${W} ${H}" preserveAspectRatio="xMidYMid meet">
        ${gridLines}
        ${bars}
      </svg>
    `;

    container.querySelectorAll('.trend-bar').forEach((el) => {
      el.addEventListener('click', () => {
        if (onSelectMonth) onSelectMonth(el.dataset.ym);
      });
    });
  }

  function niceCeil(val) {
    if (val <= 0) return 10;
    const exp = Math.pow(10, Math.floor(Math.log10(val)));
    const f = val / exp;
    let nice = 10;
    if (f <= 1) nice = 1;
    else if (f <= 2) nice = 2;
    else if (f <= 2.5) nice = 2.5;
    else if (f <= 5) nice = 5;
    return nice * exp;
  }

  function compactNumber(n) {
    if (n >= 1000000) return `${(n / 1000000).toFixed(1)}M`;
    if (n >= 1000) return `${(n / 1000).toFixed(n >= 10000 ? 0 : 1)}k`;
    return Math.round(n).toString();
  }

  App.Charts = {
    renderCategoryDonut,
    renderDailyBars,
    renderMonthlyTrend
  };
})();
