(function () {
  const App = (window.ExpenseApp = window.ExpenseApp || {});

  // ---------- Application State ----------
  const state = {
    view: 'expenses',
    selectedMonth: App.monthKeyFromDate(App.todayISO()),
    settings: Object.assign({}, App.DEFAULT_SETTINGS),
    categories: [],
    expenses: [],
    budgets: [],
    recurring: [],
    receiptsMap: new Map(), // id -> receipt object
    pendingQuickReceipts: [], // receipts staged in Quick-Add composer
    pendingEditReceipts: [],  // receipt IDs staged in Edit Modal
    filters: {
      search: '',
      range: 'month',
      from: '',
      to: '',
      category: 'all',
      currency: 'all',
      sort: 'date-desc',
      hasReceipt: false
    },
    deferredInstallPrompt: null
  };

  const $ = (id) => document.getElementById(id);

  function activeCategories() {
    return state.categories.filter((c) => !c.deletedAt);
  }

  function categoriesMap() {
    const m = new Map();
    state.categories.forEach((c) => m.set(c.id, c));
    return m;
  }

  function activeExpenses() {
    return state.expenses.filter((e) => !e.deletedAt);
  }

  function activeBudgets() {
    return state.budgets.filter((b) => !b.deletedAt);
  }

  function activeRecurring() {
    return state.recurring.filter((r) => !r.deletedAt);
  }

  function fmtBase(amount) {
    return App.Currency.formatMoney(amount, state.settings.baseCurrency);
  }

  function inBase(exp) {
    return App.Currency.expenseInBase(exp, state.settings.baseCurrency, state.settings.ratesUSD);
  }

  // ---------- Toast Notifications ----------
  function showToast(message, opts = {}) {
    const container = $('toast-container');
    if (!container) return;
    const toast = document.createElement('div');
    toast.className = 'toast';
    toast.innerHTML = `<span>${App.escapeHtml(message)}</span>`;
    if (opts.actionLabel && opts.onAction) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'toast-action';
      btn.textContent = opts.actionLabel;
      btn.addEventListener('click', () => {
        opts.onAction();
        toast.remove();
      });
      toast.appendChild(btn);
    }
    container.appendChild(toast);
    setTimeout(() => {
      toast.style.opacity = '0';
      toast.style.transition = 'opacity 0.2s ease';
      setTimeout(() => toast.remove(), 220);
    }, opts.duration || 4000);
  }

  // ---------- Theme Handling ----------
  function applyTheme() {
    const pref = state.settings.theme || 'auto';
    const isDark =
      pref === 'dark' ||
      (pref === 'auto' && window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches);
    document.documentElement.dataset.theme = isDark ? 'dark' : 'light';
    const icon = isDark ? '☀️' : '🌙';
    if ($('theme-icon')) $('theme-icon').textContent = icon;
    if ($('btn-theme-toggle-mobile')) $('btn-theme-toggle-mobile').textContent = icon;
  }

  async function toggleTheme() {
    const currentIsDark = document.documentElement.dataset.theme === 'dark';
    state.settings = await App.DB.saveSettings({ theme: currentIsDark ? 'light' : 'dark' });
    applyTheme();
  }

  // ---------- Data Loading ----------
  async function reloadFromDB() {
    await App.DB.ensureSeedCategories();
    const [settings, categories, expenses, budgets, recurring, receipts] = await Promise.all([
      App.DB.getSettings(),
      App.DB.getAll('categories'),
      App.DB.getAll('expenses'),
      App.DB.getAll('budgets'),
      App.DB.getAll('recurring'),
      App.DB.getAll('receipts')
    ]);

    state.settings = settings;
    state.categories = categories;
    state.expenses = expenses;
    state.budgets = budgets;
    state.recurring = recurring;
    state.receiptsMap = new Map(receipts.filter((r) => !r.deletedAt).map((r) => [r.id, r]));
  }

  // ---------- Recurring Auto-Logger ----------
  async function processDueRecurring() {
    const today = App.todayISO();
    const rules = activeRecurring().filter((r) => r.active !== false && r.autoLog && r.nextDate && r.nextDate <= today);
    if (!rules.length) return 0;

    const existingKeys = new Set(
      state.expenses
        .filter((e) => e.recurringRuleId && e.recurringOccurrence)
        .map((e) => `${e.recurringRuleId}::${e.recurringOccurrence}`)
    );

    const newExpenses = [];
    const updatedRules = [];
    const now = Date.now();

    for (const rule of rules) {
      let nextDate = rule.nextDate;
      let count = 0;
      let ruleChanged = false;

      while (nextDate <= today && count < 12) {
        const key = `${rule.id}::${nextDate}`;
        if (!existingKeys.has(key)) {
          const rateToBase = App.Currency.getExchangeRate(
            rule.currency,
            state.settings.baseCurrency,
            state.settings.ratesUSD
          );
          newExpenses.push({
            id: App.uid('exp'),
            date: nextDate,
            note: rule.note,
            details: `Auto-logged from recurring (${rule.frequency})`,
            amount: Number(rule.amount),
            currency: rule.currency,
            baseCurrencySnapshot: state.settings.baseCurrency,
            rateToBase,
            categoryId: rule.categoryId,
            paymentMethod: rule.paymentMethod || 'Card',
            tags: rule.tags || [],
            receiptIds: [],
            recurringRuleId: rule.id,
            recurringOccurrence: nextDate,
            createdAt: now + count,
            updatedAt: now + count
          });
          existingKeys.add(key);
        }
        nextDate = App.advanceRecurringDate(nextDate, rule.frequency);
        ruleChanged = true;
        count++;
      }

      if (ruleChanged) {
        updatedRules.push(Object.assign({}, rule, { nextDate, lastLoggedDate: today, updatedAt: Date.now() }));
      }
    }

    if (newExpenses.length) await App.DB.putMany('expenses', newExpenses);
    if (updatedRules.length) await App.DB.putMany('recurring', updatedRules);

    if (newExpenses.length || updatedRules.length) {
      await reloadFromDB();
      App.DriveSync.scheduleAutoSync();
    }
    return newExpenses.length;
  }

  // ---------- Populate Select Dropdowns ----------
  function populateDropdowns() {
    const cats = activeCategories();
    const catOptions = cats
      .map((c) => `<option value="${App.escapeHtml(c.id)}">${App.escapeHtml(c.icon)} ${App.escapeHtml(c.name)}</option>`)
      .join('');

    ['qa-category', 'edit-category', 'rec-category'].forEach((id) => {
      const el = $(id);
      if (!el) return;
      const prev = el.value;
      el.innerHTML = catOptions;
      if (prev && cats.some((c) => c.id === prev)) el.value = prev;
    });

    const filterCat = $('filter-category');
    if (filterCat) {
      const prev = filterCat.value || 'all';
      filterCat.innerHTML = `<option value="all">All Categories</option>${catOptions}`;
      filterCat.value = prev;
    }

    const budgetCat = $('budget-category');
    if (budgetCat) {
      const prev = budgetCat.value;
      budgetCat.innerHTML = `<option value="__overall__">🎯 Overall Monthly Budget</option>${catOptions}`;
      if (prev) budgetCat.value = prev;
    }

    const currOptions = App.CURRENCIES.map(
      (c) => `<option value="${c.code}">${c.code} (${c.symbol}) — ${c.name}</option>`
    ).join('');
    const shortCurrOptions = App.CURRENCIES.map((c) => `<option value="${c.code}">${c.code} (${c.symbol})</option>`).join('');

    ['qa-currency', 'edit-currency', 'rec-currency'].forEach((id) => {
      const el = $(id);
      if (!el) return;
      const prev = el.value || state.settings.baseCurrency;
      el.innerHTML = shortCurrOptions;
      el.value = prev;
    });

    const baseSel = $('settings-base-currency');
    if (baseSel) {
      baseSel.innerHTML = currOptions;
      baseSel.value = state.settings.baseCurrency;
    }

    const filterCurr = $('filter-currency');
    if (filterCurr) {
      const used = new Set(activeExpenses().map((e) => e.currency));
      const prev = filterCurr.value || 'all';
      filterCurr.innerHTML =
        `<option value="all">All Currencies</option>` +
        App.CURRENCIES.filter((c) => used.size === 0 || used.has(c.code) || c.code === state.settings.baseCurrency)
          .map((c) => `<option value="${c.code}">${c.code} (${c.symbol})</option>`)
          .join('');
      filterCurr.value = prev;
    }

    if ($('sidebar-base-currency')) {
      $('sidebar-base-currency').textContent = `Base: ${state.settings.baseCurrency}`;
    }
    if ($('analytics-currency-note')) {
      $('analytics-currency-note').textContent = `All amounts converted to ${state.settings.baseCurrency}`;
    }
    if ($('budget-currency-label')) {
      $('budget-currency-label').textContent = state.settings.baseCurrency;
    }
    if ($('rates-base-code')) {
      $('rates-base-code').textContent = state.settings.baseCurrency;
    }
  }

  // ---------- Filtering Expenses ----------
  function getFilteredExpenses() {
    const all = activeExpenses();
    const f = state.filters;
    const q = f.search.trim().toLowerCase();
    const catMap = categoriesMap();
    const today = App.todayISO();
    const last30Start = App.offsetDateISO(-29, today);
    const curYear = today.slice(0, 4);

    let list = all.filter((e) => {
      if (f.range === 'month') {
        if (App.monthKeyFromDate(e.date) !== state.selectedMonth) return false;
      } else if (f.range === 'last30') {
        if (e.date < last30Start || e.date > today) return false;
      } else if (f.range === 'year') {
        if (!e.date.startsWith(curYear)) return false;
      } else if (f.range === 'custom') {
        if (f.from && e.date < f.from) return false;
        if (f.to && e.date > f.to) return false;
      }

      if (f.category !== 'all' && e.categoryId !== f.category) return false;
      if (f.currency !== 'all' && e.currency !== f.currency) return false;
      if (f.hasReceipt && !(e.receiptIds && e.receiptIds.length > 0)) return false;

      if (q) {
        const cat = catMap.get(e.categoryId);
        const hay = [
          e.note,
          e.details,
          e.paymentMethod,
          e.currency,
          cat ? cat.name : '',
          (e.tags || []).map((t) => `#${t}`).join(' ')
        ]
          .join(' ')
          .toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });

    list.sort((a, b) => {
      switch (f.sort) {
        case 'date-asc':
          return a.date.localeCompare(b.date) || (a.createdAt || 0) - (b.createdAt || 0);
        case 'amount-desc':
          return inBase(b) - inBase(a);
        case 'amount-asc':
          return inBase(a) - inBase(b);
        case 'date-desc':
        default:
          return b.date.localeCompare(a.date) || (b.createdAt || 0) - (a.createdAt || 0);
      }
    });

    return list;
  }

  function hasActiveNonDefaultFilters() {
    const f = state.filters;
    return Boolean(f.search || f.category !== 'all' || f.currency !== 'all' || f.hasReceipt || f.range !== 'month');
  }

  // ---------- Render Month Switchers & Banners ----------
  function renderMonthLabels() {
    const label = App.formatMonthLabel(state.selectedMonth);
    ['expenses-month-label', 'analytics-month-label', 'budgets-month-label'].forEach((id) => {
      if ($(id)) $(id).textContent = label;
    });
  }

  function renderGlobalBanners() {
    const wrap = $('global-banners');
    if (!wrap) return;
    const banners = [];

    if (!navigator.onLine) {
      banners.push(`
        <div class="banner banner-info">
          <span>📡 You're offline — all notes and receipts are saved locally and will sync automatically when you're back online.</span>
        </div>
      `);
    }

    // Check due manual recurring reminders
    const today = App.todayISO();
    const dueManual = activeRecurring().filter((r) => r.active !== false && !r.autoLog && r.nextDate && r.nextDate <= today);
    const recBadge = $('badge-recurring');
    if (recBadge) {
      if (dueManual.length > 0) {
        recBadge.textContent = String(dueManual.length);
        recBadge.classList.remove('hidden');
      } else {
        recBadge.classList.add('hidden');
      }
    }

    if (dueManual.length > 0 && state.view !== 'recurring') {
      banners.push(`
        <div class="banner banner-info">
          <span>🔁 ${dueManual.length} recurring ${dueManual.length === 1 ? 'expense is' : 'expenses are'} due for confirmation.</span>
          <button type="button" class="btn btn-soft btn-xs" id="banner-goto-rec">Review</button>
        </div>
      `);
    }

    // Check current-month budget warnings (>= 80%)
    const currentMonth = App.monthKeyFromDate(today);
    const mExpenses = activeExpenses().filter((e) => App.monthKeyFromDate(e.date) === currentMonth);
    const totalSpent = mExpenses.reduce((s, e) => s + inBase(e), 0);
    const catTotals = new Map();
    mExpenses.forEach((e) => catTotals.set(e.categoryId, (catTotals.get(e.categoryId) || 0) + inBase(e)));

    const catMap = categoriesMap();
    const alerts = [];
    for (const b of activeBudgets()) {
      const limit = Number(b.limit || 0);
      if (limit <= 0) continue;
      const spent = b.categoryId === '__overall__' ? totalSpent : catTotals.get(b.categoryId) || 0;
      const pct = (spent / limit) * 100;
      if (pct >= 100) {
        const name = b.categoryId === '__overall__' ? 'Overall budget' : (catMap.get(b.categoryId)?.name || 'Category');
        alerts.push({ level: 'danger', text: `${name} exceeded (${Math.round(pct)}% — ${fmtBase(spent)} / ${fmtBase(limit)})` });
      } else if (pct >= 80) {
        const name = b.categoryId === '__overall__' ? 'Overall budget' : (catMap.get(b.categoryId)?.name || 'Category');
        alerts.push({ level: 'warn', text: `${name} at ${Math.round(pct)}% (${fmtBase(spent)} / ${fmtBase(limit)})` });
      }
    }

    const bBadge = $('badge-budgets');
    if (bBadge) {
      if (alerts.length > 0) {
        bBadge.textContent = String(alerts.length);
        bBadge.classList.remove('hidden');
      } else {
        bBadge.classList.add('hidden');
      }
    }

    if (alerts.length > 0 && state.view === 'expenses') {
      const top = alerts.find((a) => a.level === 'danger') || alerts[0];
      const extra = alerts.length > 1 ? ` (+${alerts.length - 1} more)` : '';
      banners.push(`
        <div class="banner ${top.level === 'danger' ? 'banner-danger' : 'banner-warn'}">
          <span>🎯 ${App.escapeHtml(top.text)}${extra}</span>
          <button type="button" class="btn btn-soft btn-xs" id="banner-goto-budgets">View Budgets</button>
        </div>
      `);
    }

    wrap.innerHTML = banners.join('');
    if ($('banner-goto-rec')) $('banner-goto-rec').addEventListener('click', () => switchView('recurring'));
    if ($('banner-goto-budgets')) $('banner-goto-budgets').addEventListener('click', () => switchView('budgets'));
  }

  // ---------- VIEW 1: EXPENSES ----------
  function renderExpensesView() {
    const monthExps = activeExpenses().filter((e) => App.monthKeyFromDate(e.date) === state.selectedMonth);
    const prevMonth = App.shiftMonthKey(state.selectedMonth, -1);
    const prevExps = activeExpenses().filter((e) => App.monthKeyFromDate(e.date) === prevMonth);

    const monthTotal = monthExps.reduce((s, e) => s + inBase(e), 0);
    const prevTotal = prevExps.reduce((s, e) => s + inBase(e), 0);

    $('kpi-month-total').textContent = fmtBase(monthTotal);
    if (prevTotal > 0) {
      const diffPct = ((monthTotal - prevTotal) / prevTotal) * 100;
      const sign = diffPct >= 0 ? '+' : '';
      $('kpi-month-delta').textContent = `${sign}${diffPct.toFixed(0)}% vs ${App.formatMonthLabel(prevMonth)}`;
    } else {
      $('kpi-month-delta').textContent = `No spending in ${App.formatMonthLabel(prevMonth)}`;
    }

    // Overall monthly budget KPI
    const overallBudget = activeBudgets().find((b) => b.categoryId === '__overall__');
    const bar = $('kpi-budget-bar');
    if (overallBudget && Number(overallBudget.limit) > 0) {
      const lim = Number(overallBudget.limit);
      const pct = Math.min(100, (monthTotal / lim) * 100);
      const rem = lim - monthTotal;
      $('kpi-budget-remaining').textContent = rem >= 0 ? `${fmtBase(rem)} left` : `${fmtBase(Math.abs(rem))} over`;
      bar.style.width = `${pct.toFixed(1)}%`;
      bar.className = `mini-progress-bar ${monthTotal > lim ? 'over' : pct >= 80 ? 'warn' : ''}`;
    } else {
      $('kpi-budget-remaining').textContent = 'Set a budget →';
      bar.style.width = '0%';
      bar.className = 'mini-progress-bar';
    }

    $('kpi-entry-count').textContent = String(monthExps.length);
    const todayYm = App.monthKeyFromDate(App.todayISO());
    const daysElapsed =
      state.selectedMonth === todayYm
        ? Math.max(1, Number(App.todayISO().slice(8, 10)))
        : App.daysInMonth(state.selectedMonth);
    $('kpi-daily-avg').textContent = `Avg ${fmtBase(monthTotal / daysElapsed)} / day`;

    // Filtered list
    const filtered = getFilteredExpenses();
    const filteredTotal = filtered.reduce((s, e) => s + inBase(e), 0);
    $('filter-summary-text').textContent = `${filtered.length} ${filtered.length === 1 ? 'note' : 'notes'} • ${fmtBase(filteredTotal)}`;

    $('filter-clear-btn').classList.toggle('hidden', !hasActiveNonDefaultFilters());
    $('filter-receipt-only').classList.toggle('active', state.filters.hasReceipt);
    $('filter-custom-dates').classList.toggle('hidden', state.filters.range !== 'custom');

    const listEl = $('expense-list');
    if (filtered.length === 0) {
      const anyAtAll = activeExpenses().length > 0;
      listEl.innerHTML = `
        <div class="empty-state">
          <div class="empty-state-icon">${anyAtAll ? '🔎' : '📝'}</div>
          <h3>${anyAtAll ? 'No matching expense notes' : 'No expense notes yet'}</h3>
          <p class="muted">${
            anyAtAll
              ? 'Try clearing filters or switching to another month.'
              : 'Type something like <strong>Coffee 4.50 #work</strong> above and press Enter, or load a sample month to explore.'
          }</p>
          ${
            !anyAtAll
              ? `<button type="button" class="btn btn-soft mt-sm" id="btn-empty-load-sample">✨ Load Sample Month</button>`
              : `<button type="button" class="btn btn-soft mt-sm" id="btn-empty-reset-filters">Reset Filters</button>`
          }
        </div>
      `;
      if ($('btn-empty-load-sample')) $('btn-empty-load-sample').addEventListener('click', loadSampleData);
      if ($('btn-empty-reset-filters')) $('btn-empty-reset-filters').addEventListener('click', resetFilters);
      return;
    }

    const catMap = categoriesMap();

    // Group by date when sorted by date; flat card when sorted by amount
    const groupByDate = state.filters.sort === 'date-desc' || state.filters.sort === 'date-asc';
    if (!groupByDate) {
      listEl.innerHTML = `<div class="date-group-card">${filtered.map((e) => renderExpenseRowHtml(e, catMap, true)).join('')}</div>`;
    } else {
      const groups = new Map();
      for (const e of filtered) {
        if (!groups.has(e.date)) groups.set(e.date, []);
        groups.get(e.date).push(e);
      }

      listEl.innerHTML = Array.from(groups.entries())
        .map(([date, items]) => {
          const daySum = items.reduce((s, e) => s + inBase(e), 0);
          return `
            <div class="date-group">
              <div class="date-group-header">
                <span>${App.escapeHtml(App.formatDateHeading(date))}</span>
                <span class="tabular">${App.escapeHtml(fmtBase(daySum))}</span>
              </div>
              <div class="date-group-card">
                ${items.map((e) => renderExpenseRowHtml(e, catMap, false)).join('')}
              </div>
            </div>
          `;
        })
        .join('');
    }

    // Bind row interactions
    listEl.querySelectorAll('.expense-row').forEach((row) => {
      const id = row.dataset.id;
      row.addEventListener('click', (ev) => {
        if (ev.target.closest('button')) return;
        openEditExpenseModal(id);
      });
    });

    listEl.querySelectorAll('.btn-row-edit').forEach((btn) => {
      btn.addEventListener('click', (ev) => {
        ev.stopPropagation();
        openEditExpenseModal(btn.dataset.id);
      });
    });

    listEl.querySelectorAll('.btn-row-delete').forEach((btn) => {
      btn.addEventListener('click', (ev) => {
        ev.stopPropagation();
        softDeleteExpense(btn.dataset.id);
      });
    });

    listEl.querySelectorAll('.receipt-badge-btn').forEach((btn) => {
      btn.addEventListener('click', (ev) => {
        ev.stopPropagation();
        const exp = state.expenses.find((x) => x.id === btn.dataset.id);
        if (exp && exp.receiptIds && exp.receiptIds.length) {
          App.Receipts.openLightboxByIds(exp.receiptIds, 0, `${exp.note} (${exp.date})`);
        }
      });
    });
  }

  function renderExpenseRowHtml(e, catMap, showDate) {
    const cat = catMap.get(e.categoryId) || { name: 'Other', icon: '📌', color: '#94A3B8' };
    const baseAmt = inBase(e);
    const isForeign = e.currency && e.currency !== state.settings.baseCurrency;
    const rcptCount = (e.receiptIds || []).length;
    const tagsHtml = (e.tags || [])
      .map((t) => `<span class="tag-pill">#${App.escapeHtml(t)}</span>`)
      .join('');

    return `
      <div class="expense-row" data-id="${App.escapeHtml(e.id)}">
        <div class="cat-avatar" style="background:${App.escapeHtml(cat.color)}22;color:${App.escapeHtml(cat.color)}">
          ${App.escapeHtml(cat.icon)}
        </div>
        <div class="expense-main">
          <div class="expense-title-line">
            <span class="expense-note">${App.escapeHtml(e.note)}</span>
            ${e.recurringRuleId ? `<span class="tag-pill" title="Logged from recurring rule">🔁</span>` : ''}
            ${
              rcptCount > 0
                ? `<button type="button" class="receipt-badge-btn" data-id="${App.escapeHtml(e.id)}" title="View receipt photo">📎 ${rcptCount}</button>`
                : ''
            }
          </div>
          <div class="expense-meta">
            <span>${App.escapeHtml(cat.name)}</span>
            ${showDate ? `<span>• ${App.escapeHtml(e.date)}</span>` : ''}
            ${e.paymentMethod ? `<span>• ${App.escapeHtml(e.paymentMethod)}</span>` : ''}
            ${e.details ? `<span>• ${App.escapeHtml(e.details.slice(0, 48))}${e.details.length > 48 ? '…' : ''}</span>` : ''}
            ${tagsHtml}
          </div>
        </div>
        <div class="expense-right">
          <span class="expense-amount tabular">${App.escapeHtml(fmtBase(baseAmt))}</span>
          ${
            isForeign
              ? `<span class="expense-amount-orig tabular">${App.escapeHtml(App.Currency.formatMoney(e.amount, e.currency))} (${App.escapeHtml(e.currency)})</span>`
              : ''
          }
        </div>
        <div class="expense-row-actions">
          <button type="button" class="btn-icon btn-row-edit" data-id="${App.escapeHtml(e.id)}" title="Edit">✏️</button>
          <button type="button" class="btn-icon btn-row-delete" data-id="${App.escapeHtml(e.id)}" title="Delete">🗑️</button>
        </div>
      </div>
    `;
  }

  // ---------- VIEW 2: ANALYTICS & CHARTS ----------
  function renderAnalyticsView() {
    const ym = state.selectedMonth;
    const prevYm = App.shiftMonthKey(ym, -1);
    const all = activeExpenses();
    const monthExps = all.filter((e) => App.monthKeyFromDate(e.date) === ym);
    const prevExps = all.filter((e) => App.monthKeyFromDate(e.date) === prevYm);

    const total = monthExps.reduce((s, e) => s + inBase(e), 0);
    const prevTotal = prevExps.reduce((s, e) => s + inBase(e), 0);

    $('an-total').textContent = fmtBase(total);
    if (prevTotal > 0) {
      const pct = ((total - prevTotal) / prevTotal) * 100;
      $('an-vs-last').textContent = `${pct >= 0 ? '+' : ''}${pct.toFixed(1)}% vs ${App.formatMonthLabel(prevYm)} (${fmtBase(prevTotal)})`;
    } else {
      $('an-vs-last').textContent = `${monthExps.length} expense ${monthExps.length === 1 ? 'note' : 'notes'}`;
    }

    const totalDays = App.daysInMonth(ym);
    const todayIso = App.todayISO();
    const isCurrentMonth = ym === App.monthKeyFromDate(todayIso);
    const daysElapsed = isCurrentMonth ? Math.max(1, Number(todayIso.slice(8, 10))) : totalDays;
    const dailyAvg = total / daysElapsed;
    $('an-daily-avg').textContent = fmtBase(dailyAvg);
    $('an-projected').textContent = isCurrentMonth
      ? `Projected month-end: ${fmtBase(dailyAvg * totalDays)}`
      : `Across ${totalDays} days`;

    // Category breakdown
    const catMap = categoriesMap();
    const catTotals = new Map();
    for (const e of monthExps) {
      catTotals.set(e.categoryId, (catTotals.get(e.categoryId) || 0) + inBase(e));
    }
    const catItems = Array.from(catTotals.entries())
      .map(([id, amount]) => {
        const c = catMap.get(id) || { id, name: 'Other', icon: '📌', color: '#94A3B8' };
        return { id, name: c.name, icon: c.icon, color: c.color, amount };
      })
      .sort((a, b) => b.amount - a.amount);

    if (catItems.length > 0) {
      $('an-top-cat').textContent = `${catItems[0].icon} ${catItems[0].name}`;
      $('an-top-cat-amt').textContent = `${fmtBase(catItems[0].amount)} (${Math.round((catItems[0].amount / total) * 100)}%)`;
    } else {
      $('an-top-cat').textContent = '—';
      $('an-top-cat-amt').textContent = 'No spending yet';
    }

    let maxExp = null;
    for (const e of monthExps) {
      if (!maxExp || inBase(e) > inBase(maxExp)) maxExp = e;
    }
    if (maxExp) {
      $('an-max-amt').textContent = fmtBase(inBase(maxExp));
      $('an-max-note').textContent = `${maxExp.note} (${maxExp.date})`;
    } else {
      $('an-max-amt').textContent = fmtBase(0);
      $('an-max-note').textContent = '—';
    }

    // Chart 1: Category Donut
    App.Charts.renderCategoryDonut($('chart-category-donut'), catItems, total, state.settings.baseCurrency, (catId) => {
      state.filters.category = catId;
      state.filters.range = 'month';
      $('filter-category').value = catId;
      $('filter-range').value = 'month';
      switchView('expenses');
    });

    // Chart 2: 6-Month Trend
    const trendMonths = [];
    for (let i = -5; i <= 0; i++) {
      const mKey = App.shiftMonthKey(ym, i);
      const exps = all.filter((e) => App.monthKeyFromDate(e.date) === mKey);
      trendMonths.push({
        ym: mKey,
        label: App.formatMonthLabel(mKey),
        total: exps.reduce((s, e) => s + inBase(e), 0),
        count: exps.length
      });
    }
    const nonZeroMonths = trendMonths.filter((m) => m.total > 0);
    const sixMonthAvg = nonZeroMonths.length
      ? nonZeroMonths.reduce((s, m) => s + m.total, 0) / nonZeroMonths.length
      : 0;
    $('trend-avg-label').textContent = sixMonthAvg > 0 ? `Avg ${fmtBase(sixMonthAvg)}/mo` : '';
    App.Charts.renderMonthlyTrend(
      $('chart-monthly-trend'),
      trendMonths,
      ym,
      state.settings.baseCurrency,
      (clickedYm) => {
        state.selectedMonth = clickedYm;
        renderAll();
      }
    );

    // Chart 3: Daily Bars
    const dayMap = new Map();
    for (const e of monthExps) {
      const dayNum = Number(e.date.slice(8, 10));
      const cur = dayMap.get(dayNum) || { total: 0, count: 0 };
      cur.total += inBase(e);
      cur.count += 1;
      dayMap.set(dayNum, cur);
    }
    const daysData = [];
    for (let d = 1; d <= totalDays; d++) {
      const dateStr = `${ym}-${String(d).padStart(2, '0')}`;
      const st = dayMap.get(d) || { total: 0, count: 0 };
      daysData.push({ day: d, date: dateStr, total: st.total, count: st.count, isToday: dateStr === todayIso });
    }
    const activeDays = daysData.filter((d) => d.total > 0).length;
    $('daily-chart-sub').textContent = `${activeDays} active spending ${activeDays === 1 ? 'day' : 'days'} in ${App.formatMonthLabel(ym)}`;
    App.Charts.renderDailyBars($('chart-daily-bars'), daysData, dailyAvg, state.settings.baseCurrency);

    // Breakdowns: Payment methods & Currencies
    const payMap = new Map();
    const curMap = new Map();
    for (const e of monthExps) {
      const pm = e.paymentMethod || 'Other';
      payMap.set(pm, (payMap.get(pm) || 0) + inBase(e));
      const cur = curMap.get(e.currency) || { orig: 0, base: 0 };
      cur.orig += Number(e.amount || 0);
      cur.base += inBase(e);
      curMap.set(e.currency, cur);
    }

    const bdEl = $('analytics-breakdowns');
    if (monthExps.length === 0) {
      bdEl.innerHTML = `<p class="muted">Add expenses to see payment method and multi-currency breakdowns.</p>`;
    } else {
      const payHtml = Array.from(payMap.entries())
        .sort((a, b) => b[1] - a[1])
        .map(([pm, amt]) => {
          const pct = total > 0 ? (amt / total) * 100 : 0;
          return `
            <div class="breakdown-item">
              <div class="breakdown-head">
                <span>${App.escapeHtml(pm)}</span>
                <span class="tabular"><strong>${App.escapeHtml(fmtBase(amt))}</strong> (${Math.round(pct)}%)</span>
              </div>
              <div class="mini-progress"><div class="mini-progress-bar" style="width:${pct.toFixed(1)}%"></div></div>
            </div>
          `;
        })
        .join('');

      const curHtml = Array.from(curMap.entries())
        .sort((a, b) => b[1].base - a[1].base)
        .map(([code, vals]) => `
          <div class="row-between" style="font-size:13px;">
            <span><strong>${App.escapeHtml(code)}</strong> — ${App.escapeHtml(App.Currency.formatMoney(vals.orig, code))}</span>
            <span class="muted-sm tabular">≈ ${App.escapeHtml(fmtBase(vals.base))}</span>
          </div>
        `)
        .join('');

      bdEl.innerHTML = `${payHtml}<div class="divider-sm"></div><strong style="font-size:12.5px;color:var(--text-muted);">CURRENCIES USED</strong>${curHtml}`;
    }

    // Monthly Receipts Gallery
    const galleryEl = $('analytics-receipts-gallery');
    const rcptTiles = [];
    for (const e of monthExps) {
      for (const rId of e.receiptIds || []) {
        const r = state.receiptsMap.get(rId);
        if (r) rcptTiles.push({ receipt: r, expense: e });
      }
    }
    $('analytics-receipts-count').textContent = `${rcptTiles.length} ${rcptTiles.length === 1 ? 'receipt' : 'receipts'}`;
    if (rcptTiles.length === 0) {
      galleryEl.innerHTML = `<p class="muted" style="grid-column:1/-1;">No receipt photos attached for ${App.escapeHtml(App.formatMonthLabel(ym))}.</p>`;
    } else {
      galleryEl.innerHTML = rcptTiles
        .map(
          (t, idx) => `
          <div class="gallery-tile" data-idx="${idx}">
            <img src="${t.receipt.thumbUrl || t.receipt.dataUrl}" alt="${App.escapeHtml(t.expense.note)}" loading="lazy" />
            <div class="gallery-tile-cap">${App.escapeHtml(t.expense.note)}</div>
          </div>
        `
        )
        .join('');
      galleryEl.querySelectorAll('.gallery-tile').forEach((tile) => {
        tile.addEventListener('click', () => {
          const idx = Number(tile.dataset.idx);
          const item = rcptTiles[idx];
          App.Receipts.openLightboxItems(
            rcptTiles.map((x) => x.receipt),
            idx,
            `${item.expense.note} • ${item.expense.date}`
          );
        });
      });
    }
  }

  // ---------- VIEW 3: BUDGETS ----------
  function renderBudgetsView() {
    const ym = state.selectedMonth;
    const monthExps = activeExpenses().filter((e) => App.monthKeyFromDate(e.date) === ym);
    const totalSpent = monthExps.reduce((s, e) => s + inBase(e), 0);
    const catTotals = new Map();
    monthExps.forEach((e) => catTotals.set(e.categoryId, (catTotals.get(e.categoryId) || 0) + inBase(e)));

    const budgets = activeBudgets();
    const overall = budgets.find((b) => b.categoryId === '__overall__');
    const hero = $('overall-budget-card');

    const totalDays = App.daysInMonth(ym);
    const todayIso = App.todayISO();
    const remainingDays =
      ym === App.monthKeyFromDate(todayIso) ? Math.max(1, totalDays - Number(todayIso.slice(8, 10)) + 1) : 0;

    if (overall && Number(overall.limit) > 0) {
      const lim = Number(overall.limit);
      const pct = (totalSpent / lim) * 100;
      const rem = lim - totalSpent;
      const cls = pct >= 100 ? 'over' : pct >= 80 ? 'warn' : '';
      const statusCls = pct >= 100 ? 'status-over' : pct >= 80 ? 'status-warn' : 'status-ok';
      const statusTxt =
        rem >= 0
          ? `${fmtBase(rem)} remaining${remainingDays ? ` (${fmtBase(rem / remainingDays)}/day left)` : ''}`
          : `Over budget by ${fmtBase(Math.abs(rem))}`;

      hero.innerHTML = `
        <div class="row-between">
          <div>
            <span class="kpi-label">Overall Monthly Budget (${App.escapeHtml(App.formatMonthLabel(ym))})</span>
            <div style="font-size:22px;font-weight:700;margin-top:4px;" class="tabular">
              ${App.escapeHtml(fmtBase(totalSpent))} <span class="muted" style="font-size:15px;font-weight:500;">of ${App.escapeHtml(fmtBase(lim))}</span>
            </div>
          </div>
          <button type="button" class="btn btn-soft btn-sm" id="btn-edit-overall-budget">Edit Limit</button>
        </div>
        <div class="budget-progress-track">
          <div class="budget-progress-fill ${cls}" style="width:${Math.min(100, pct).toFixed(1)}%"></div>
        </div>
        <div class="budget-numbers">
          <span class="${statusCls}">${App.escapeHtml(statusTxt)}</span>
          <span class="tabular"><strong>${Math.round(pct)}%</strong> used</span>
        </div>
      `;
      $('btn-edit-overall-budget').addEventListener('click', () => openBudgetModal(overall));
    } else {
      hero.innerHTML = `
        <div class="row-between" style="flex-wrap:wrap;gap:12px;">
          <div>
            <h2 style="margin:0 0 4px;">Set an Overall Monthly Budget</h2>
            <p class="muted">You've spent <strong>${App.escapeHtml(fmtBase(totalSpent))}</strong> in ${App.escapeHtml(App.formatMonthLabel(ym))}. Set a target to track your daily safe-to-spend pace.</p>
          </div>
          <button type="button" class="btn btn-primary" id="btn-setup-overall-budget">Set Overall Budget</button>
        </div>
      `;
      $('btn-setup-overall-budget').addEventListener('click', () => openBudgetModal(null, '__overall__'));
    }

    // Category budgets
    const grid = $('category-budgets-grid');
    const catBudgets = budgets.filter((b) => b.categoryId !== '__overall__');
    const catMap = categoriesMap();

    if (catBudgets.length === 0) {
      grid.innerHTML = `
        <div class="empty-state" style="grid-column:1/-1;">
          <div class="empty-state-icon">🎯</div>
          <h3>No category budgets set</h3>
          <p class="muted">Add limits for categories like Food &amp; Dining, Shopping, or Transport to stay on track.</p>
        </div>
      `;
      return;
    }

    grid.innerHTML = catBudgets
      .map((b) => {
        const cat = catMap.get(b.categoryId) || { name: b.categoryId, icon: '📌', color: '#94A3B8' };
        const lim = Number(b.limit || 0);
        const spent = catTotals.get(b.categoryId) || 0;
        const pct = lim > 0 ? (spent / lim) * 100 : 0;
        const rem = lim - spent;
        const cls = pct >= 100 ? 'over' : pct >= 80 ? 'warn' : '';
        const statusCls = pct >= 100 ? 'status-over' : pct >= 80 ? 'status-warn' : 'status-ok';
        return `
          <div class="card budget-card">
            <div class="budget-card-head">
              <span class="budget-cat-title">${App.escapeHtml(cat.icon)} ${App.escapeHtml(cat.name)}</span>
              <button type="button" class="btn btn-ghost btn-xs btn-edit-cat-budget" data-id="${App.escapeHtml(b.id)}">Edit</button>
            </div>
            <div class="budget-numbers tabular">
              <strong>${App.escapeHtml(fmtBase(spent))}</strong>
              <span>Limit: ${App.escapeHtml(fmtBase(lim))}</span>
            </div>
            <div class="mini-progress" style="height:8px;">
              <div class="mini-progress-bar ${cls}" style="width:${Math.min(100, pct).toFixed(1)}%"></div>
            </div>
            <div class="budget-numbers" style="font-size:12px;">
              <span class="${statusCls}">${rem >= 0 ? `${App.escapeHtml(fmtBase(rem))} left` : `${App.escapeHtml(fmtBase(Math.abs(rem)))} over`}</span>
              <span class="tabular">${Math.round(pct)}%</span>
            </div>
          </div>
        `;
      })
      .join('');

    grid.querySelectorAll('.btn-edit-cat-budget').forEach((btn) => {
      btn.addEventListener('click', () => {
        const b = budgets.find((x) => x.id === btn.dataset.id);
        if (b) openBudgetModal(b);
      });
    });
  }

  // ---------- VIEW 4: RECURRING EXPENSES ----------
  function monthlyEquivalent(rule) {
    const baseAmt = App.Currency.convert(rule.amount, rule.currency, state.settings.baseCurrency, state.settings.ratesUSD);
    switch (rule.frequency) {
      case 'daily': return baseAmt * 30.4375;
      case 'weekly': return (baseAmt * 52) / 12;
      case 'biweekly': return (baseAmt * 26) / 12;
      case 'yearly': return baseAmt / 12;
      case 'monthly':
      default: return baseAmt;
    }
  }

  function renderRecurringView() {
    const rules = activeRecurring().sort((a, b) => (a.nextDate || '').localeCompare(b.nextDate || ''));
    const activeRules = rules.filter((r) => r.active !== false);
    const today = App.todayISO();
    const soonDate = App.offsetDateISO(7, today);

    const estMonthly = activeRules.reduce((s, r) => s + monthlyEquivalent(r), 0);
    const dueSoonCount = activeRules.filter((r) => r.nextDate && r.nextDate <= soonDate).length;

    $('rec-kpi-count').textContent = String(activeRules.length);
    $('rec-kpi-due').textContent = `${dueSoonCount} due within 7 days`;
    $('rec-kpi-monthly').textContent = fmtBase(estMonthly);
    $('rec-kpi-yearly').textContent = fmtBase(estMonthly * 12);

    // Due manual confirmations box
    const dueManual = activeRules.filter((r) => !r.autoLog && r.nextDate && r.nextDate <= today);
    const dueBox = $('recurring-due-box');
    if (dueManual.length > 0) {
      dueBox.classList.remove('hidden');
      dueBox.innerHTML = `
        <div class="card" style="margin-bottom:14px;border-left:4px solid var(--warning);">
          <div class="card-header">
            <h2>⏰ Due for Confirmation (${dueManual.length})</h2>
          </div>
          <div style="display:flex;flex-direction:column;gap:8px;">
            ${dueManual
              .map(
                (r) => `
                <div class="row-between" style="flex-wrap:wrap;gap:8px;">
                  <div>
                    <strong>${App.escapeHtml(r.note)}</strong>
                    <span class="muted-sm"> — ${App.escapeHtml(App.Currency.formatMoney(r.amount, r.currency))} • Due ${App.escapeHtml(r.nextDate)}</span>
                  </div>
                  <div class="btn-group">
                    <button type="button" class="btn btn-primary btn-xs btn-rec-log-now" data-id="${App.escapeHtml(r.id)}">Log Expense</button>
                    <button type="button" class="btn btn-ghost btn-xs btn-rec-skip" data-id="${App.escapeHtml(r.id)}">Skip Cycle</button>
                  </div>
                </div>
              `
              )
              .join('')}
          </div>
        </div>
      `;
    } else {
      dueBox.classList.add('hidden');
      dueBox.innerHTML = '';
    }

    const listEl = $('recurring-list');
    if (rules.length === 0) {
      listEl.innerHTML = `
        <div class="empty-state">
          <div class="empty-state-icon">🔁</div>
          <h3>No recurring expenses yet</h3>
          <p class="muted">Track rent, internet, phone bills, gym memberships, and subscriptions automatically.</p>
        </div>
      `;
      return;
    }

    const catMap = categoriesMap();
    listEl.innerHTML = rules
      .map((r) => {
        const cat = catMap.get(r.categoryId) || { name: 'Other', icon: '📌', color: '#94A3B8' };
        const isPaused = r.active === false;
        const isDue = !isPaused && r.nextDate && r.nextDate <= today;
        const freqLabel = r.frequency.charAt(0).toUpperCase() + r.frequency.slice(1);
        const baseAmt = App.Currency.convert(r.amount, r.currency, state.settings.baseCurrency, state.settings.ratesUSD);

        return `
          <div class="card recurring-row ${isPaused ? 'paused' : ''}">
            <div class="recurring-left">
              <div class="cat-avatar" style="background:${App.escapeHtml(cat.color)}22;color:${App.escapeHtml(cat.color)}">
                ${App.escapeHtml(cat.icon)}
              </div>
              <div>
                <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
                  <strong>${App.escapeHtml(r.note)}</strong>
                  <span class="badge badge-gray">${App.escapeHtml(freqLabel)}</span>
                  <span class="badge ${r.autoLog ? 'badge-teal' : 'badge-amber'}">${r.autoLog ? 'Auto-log' : 'Remind'}</span>
                  ${isPaused ? `<span class="badge badge-gray">Paused</span>` : ''}
                  ${isDue ? `<span class="badge badge-red">Due</span>` : ''}
                </div>
                <div class="muted-sm">
                  Next: <strong>${App.escapeHtml(r.nextDate)}</strong> • ${App.escapeHtml(cat.name)} • ${App.escapeHtml(r.paymentMethod || 'Card')}
                </div>
              </div>
            </div>
            <div class="recurring-right">
              <div style="text-align:right;">
                <div class="tabular" style="font-weight:700;font-size:15px;">${App.escapeHtml(App.Currency.formatMoney(r.amount, r.currency))}</div>
                ${
                  r.currency !== state.settings.baseCurrency
                    ? `<div class="muted-sm tabular">≈ ${App.escapeHtml(fmtBase(baseAmt))}</div>`
                    : ''
                }
              </div>
              <div class="btn-group">
                <button type="button" class="btn btn-soft btn-xs btn-rec-log-now" data-id="${App.escapeHtml(r.id)}" title="Log an occurrence now">Log Now</button>
                <button type="button" class="btn btn-ghost btn-xs btn-rec-toggle" data-id="${App.escapeHtml(r.id)}">${isPaused ? 'Resume' : 'Pause'}</button>
                <button type="button" class="btn btn-ghost btn-xs btn-rec-edit" data-id="${App.escapeHtml(r.id)}">Edit</button>
              </div>
            </div>
          </div>
        `;
      })
      .join('');

    document.querySelectorAll('.btn-rec-log-now').forEach((btn) => {
      btn.addEventListener('click', () => logRecurringNow(btn.dataset.id));
    });
    document.querySelectorAll('.btn-rec-skip').forEach((btn) => {
      btn.addEventListener('click', () => skipRecurringCycle(btn.dataset.id));
    });
    document.querySelectorAll('.btn-rec-toggle').forEach((btn) => {
      btn.addEventListener('click', () => toggleRecurringActive(btn.dataset.id));
    });
    document.querySelectorAll('.btn-rec-edit').forEach((btn) => {
      btn.addEventListener('click', () => {
        const rule = rules.find((r) => r.id === btn.dataset.id);
        if (rule) openRecurringModal(rule);
      });
    });
  }

  async function logRecurringNow(ruleId) {
    const rule = state.recurring.find((r) => r.id === ruleId);
    if (!rule) return;
    const occDate = rule.nextDate && rule.nextDate <= App.todayISO() ? rule.nextDate : App.todayISO();
    const rateToBase = App.Currency.getExchangeRate(rule.currency, state.settings.baseCurrency, state.settings.ratesUSD);
    const now = Date.now();

    await App.DB.putOne('expenses', {
      id: App.uid('exp'),
      date: occDate,
      note: rule.note,
      details: `Logged from recurring (${rule.frequency})`,
      amount: Number(rule.amount),
      currency: rule.currency,
      baseCurrencySnapshot: state.settings.baseCurrency,
      rateToBase,
      categoryId: rule.categoryId,
      paymentMethod: rule.paymentMethod || 'Card',
      tags: rule.tags || [],
      receiptIds: [],
      recurringRuleId: rule.id,
      recurringOccurrence: occDate,
      createdAt: now,
      updatedAt: now
    });

    const nextDate = App.advanceRecurringDate(rule.nextDate || occDate, rule.frequency);
    await App.DB.putOne('recurring', Object.assign({}, rule, { nextDate, lastLoggedDate: occDate, updatedAt: now }));
    await reloadFromDB();
    renderAll();
    App.DriveSync.scheduleAutoSync();
    showToast(`Logged "${rule.note}" — next due ${nextDate}`);
  }

  async function skipRecurringCycle(ruleId) {
    const rule = state.recurring.find((r) => r.id === ruleId);
    if (!rule) return;
    const nextDate = App.advanceRecurringDate(rule.nextDate, rule.frequency);
    await App.DB.putOne('recurring', Object.assign({}, rule, { nextDate, updatedAt: Date.now() }));
    await reloadFromDB();
    renderAll();
    App.DriveSync.scheduleAutoSync();
    showToast(`Skipped cycle — next due ${nextDate}`);
  }

  async function toggleRecurringActive(ruleId) {
    const rule = state.recurring.find((r) => r.id === ruleId);
    if (!rule) return;
    const nextActive = rule.active === false;
    await App.DB.putOne('recurring', Object.assign({}, rule, { active: nextActive, updatedAt: Date.now() }));
    await reloadFromDB();
    renderAll();
    App.DriveSync.scheduleAutoSync();
    showToast(nextActive ? `Resumed "${rule.note}"` : `Paused "${rule.note}"`);
  }

  // ---------- VIEW 5: GOOGLE DRIVE SYNC & SETTINGS ----------
  function renderSyncStatusUI(status) {
    const st = status || App.DriveSync.getStatus();

    let dotClass = 'local';
    let shortLabel = 'Saved locally';
    let mobileLabel = 'Local';
    let modeTitle = 'Local Browser Storage (Offline-First)';
    let modeDesc = 'Your notes and receipts are stored offline in this browser. Connect a Google Drive option below to keep them saved in Google Drive.';

    if (st.isSyncing) {
      dotClass = 'syncing';
      shortLabel = 'Syncing Drive...';
      mobileLabel = 'Syncing';
    } else if (st.lastError) {
      dotClass = 'error';
      shortLabel = 'Sync attention needed';
      mobileLabel = 'Error';
    } else if (st.mode === 'gdrive-cloud') {
      dotClass = 'synced';
      shortLabel = st.pendingChanges ? 'Drive (saving...)' : 'Synced: Google Drive';
      mobileLabel = 'Drive ✓';
      modeTitle = 'Google Drive Cloud Sync Active';
      const folderDisplay = state.settings.gdriveFolderPath || `My Drive / ${state.settings.gdriveFolderName || 'ExpenseNotes'}`;
      modeDesc = `Two-way syncing expenses & receipts to ${folderDisplay}.`;
    } else if (st.mode === 'local-server') {
      dotClass = 'synced';
      shortLabel = 'Auto-saved to Drive';
      mobileLabel = 'Drive ✓';
      modeTitle = 'Auto-Saving Directly to Google Drive Folder';
      modeDesc = `Connected to local launcher — every change automatically saves to ${st.localServerDataDir}`;
    } else if (st.mode === 'fsa-folder') {
      dotClass = 'synced';
      shortLabel = `Folder: ${st.fsaFolderName}`;
      mobileLabel = 'Folder ✓';
      modeTitle = `Direct Google Drive Folder Linked (${st.fsaFolderName})`;
      modeDesc = 'Auto-saving expense-notes.json & receipts directly to your linked desktop folder.';
    } else if (st.gdriveNeedsReconnect) {
      dotClass = 'syncing';
      shortLabel = 'Reconnect Drive';
      mobileLabel = 'Reconnect';
      modeTitle = 'Google Drive Session Paused (1-Tap Reconnect)';
      const folderDisplay = state.settings.gdriveFolderPath || `My Drive / ${state.settings.gdriveFolderName || 'ExpenseNotes'}`;
      modeDesc = `Your 1-hour browser session expired. Tap Sync or Reconnect to resume syncing with ${folderDisplay} (all local changes are safe).`;
    }

    ['sync-dot-desktop', 'sync-dot-mobile', 'sync-dot-main'].forEach((id) => {
      if ($(id)) $(id).className = `${id === 'sync-dot-main' ? 'sync-dot-lg' : 'sync-dot'} ${dotClass}`;
    });
    if ($('sync-label-desktop')) $('sync-label-desktop').textContent = shortLabel;
    if ($('sync-label-mobile')) $('sync-label-mobile').textContent = mobileLabel;
    if ($('sync-mode-title')) $('sync-mode-title').textContent = modeTitle;
    if ($('sync-mode-desc')) $('sync-mode-desc').textContent = st.lastError ? `Last error: ${st.lastError}` : modeDesc;

    if ($('sync-last-time')) {
      $('sync-last-time').textContent = st.lastSyncAt
        ? `Last saved to Google Drive: ${new Date(st.lastSyncAt).toLocaleString()}`
        : 'Not yet synced to Google Drive';
    }

    // Local Server box
    const serverBox = $('local-server-box');
    if (serverBox) {
      serverBox.classList.toggle('connected', st.localServerAvailable);
      $('local-server-status').textContent = st.localServerAvailable
        ? '✅ Local Google Drive Companion Connected'
        : 'ℹ️ Local Companion Launcher Not Running';
      $('local-server-detail').innerHTML = st.localServerAvailable
        ? `Auto-saving directly to <code>${App.escapeHtml(st.localServerDataDir)}</code> (synced to Google Drive by Google Drive for Desktop).`
        : `Run <code>Start Expense Notes.command</code> (macOS) or <code>Start Expense Notes.bat</code> (Windows) inside the app folder to auto-save directly into Google Drive with zero setup.`;
    }

    // FSA folder controls
    if ($('fsa-status-text')) {
      if (!st.fsaSupported) {
        $('fsa-status-text').textContent = 'Available in desktop Chrome & Edge browsers.';
        $('btn-fsa-link-folder').disabled = true;
      } else if (st.fsaLinked && st.fsaPermission === 'granted') {
        $('fsa-status-text').textContent = `✅ Linked to folder "${st.fsaFolderName}" — auto-saving enabled.`;
        $('btn-fsa-reconnect').classList.add('hidden');
        $('btn-fsa-unlink').classList.remove('hidden');
      } else if (st.fsaLinked) {
        $('fsa-status-text').textContent = `Folder "${st.fsaFolderName}" remembered — click Reconnect Folder to resume saving.`;
        $('btn-fsa-reconnect').classList.remove('hidden');
        $('btn-fsa-unlink').classList.remove('hidden');
      } else {
        $('fsa-status-text').textContent = 'Pick any folder inside your Google Drive to auto-save expense-notes.json & receipts.';
        $('btn-fsa-reconnect').classList.add('hidden');
        $('btn-fsa-unlink').classList.add('hidden');
      }
    }

    // Google Drive Cloud Auth controls
    if ($('gdrive-auth-status')) {
      const minsLeft = st.gdriveTokenExpiry ? Math.max(1, Math.round((st.gdriveTokenExpiry - Date.now()) / 60000)) : 0;
      $('gdrive-auth-status').textContent = st.gdriveSignedIn
        ? `✅ ${st.gdriveEmail || 'Signed in'}${minsLeft ? ` (~${minsLeft}m left)` : ''}`
        : st.gdriveNeedsReconnect
        ? `⏸️ Session paused (${st.gdriveEmail || 'tap Reconnect'})`
        : 'Not signed in';
      $('btn-gdrive-signin').textContent = st.gdriveNeedsReconnect ? 'Reconnect Google Drive' : 'Sign in with Google';
      $('btn-gdrive-signin').classList.toggle('hidden', st.gdriveSignedIn);
      $('btn-gdrive-sync').classList.toggle('hidden', !st.gdriveSignedIn);
      $('btn-gdrive-signout').classList.toggle('hidden', !st.gdriveSignedIn && !st.gdriveWasConnected);
    }
    if ($('gdrive-folder-path')) {
      $('gdrive-folder-path').textContent = state.settings.gdriveFolderPath
        ? state.settings.gdriveFolderPath
        : `My Drive / ${state.settings.gdriveFolderName || 'ExpenseNotes'} (default)`;
    }
    if ($('btn-gdrive-pick-folder')) {
      $('btn-gdrive-pick-folder').textContent = state.settings.gdriveFolderId ? 'Change Folder' : 'Pick Folder';
    }
  }

  function renderSettingsView() {
    renderSyncStatusUI();

    $('setting-auto-sync').checked = state.settings.autoSync !== false;
    $('gdrive-client-id').value = state.settings.gdriveClientId || '';
    $('current-origin-code').textContent =
      window.location.origin && window.location.origin !== 'null'
        ? window.location.origin
        : 'http://localhost:8765';

    // Exchange Rates Editor
    const base = state.settings.baseCurrency;
    const baseRateUSD = Number(state.settings.ratesUSD[base] || 1);
    $('rates-updated-label').textContent = state.settings.ratesUpdatedAt
      ? `Updated ${new Date(state.settings.ratesUpdatedAt).toLocaleDateString()}`
      : 'Built-in offline defaults';

    const ratesEl = $('rates-editor-list');
    ratesEl.innerHTML = App.CURRENCIES.filter((c) => c.code !== base)
      .map((c) => {
        const unitRate = Number(state.settings.ratesUSD[c.code] || App.DEFAULT_RATES_USD[c.code] || 1) / baseRateUSD;
        const displayVal = unitRate >= 100 ? unitRate.toFixed(2) : unitRate.toFixed(4);
        return `
          <div class="rate-item">
            <span>${c.code}</span>
            <input type="number" step="any" min="0.00001" data-rate-code="${c.code}" value="${displayVal}" />
          </div>
        `;
      })
      .join('');

    ratesEl.querySelectorAll('input[data-rate-code]').forEach((inp) => {
      inp.addEventListener('change', async () => {
        const code = inp.dataset.rateCode;
        const val = parseFloat(inp.value);
        if (!val || val <= 0) return;
        const nextRates = Object.assign({}, state.settings.ratesUSD);
        nextRates[code] = val * Number(state.settings.ratesUSD[state.settings.baseCurrency] || 1);
        state.settings = await App.DB.saveSettings({ ratesUSD: nextRates });
        updateQuickFxPreview();
        renderAll();
        App.DriveSync.scheduleAutoSync();
        showToast(`Updated ${code} rate`);
      });
    });

    // Manage Categories Chips
    const catList = $('categories-manage-list');
    catList.innerHTML = activeCategories()
      .map(
        (c) => `
        <span class="cat-manage-pill">
          <span>${App.escapeHtml(c.icon)} ${App.escapeHtml(c.name)}</span>
          ${
            !c.isDefault
              ? `<button type="button" class="cat-manage-del" data-cat-id="${App.escapeHtml(c.id)}" title="Remove category">✕</button>`
              : ''
          }
        </span>
      `
      )
      .join('');

    catList.querySelectorAll('.cat-manage-del').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const id = btn.dataset.catId;
        const cat = state.categories.find((c) => c.id === id);
        if (!cat) return;
        await App.DB.putOne('categories', Object.assign({}, cat, { deletedAt: Date.now(), updatedAt: Date.now() }));
        await reloadFromDB();
        renderAll();
        App.DriveSync.scheduleAutoSync();
        showToast(`Removed category "${cat.name}"`);
      });
    });
  }

  // ---------- Master Render ----------
  function renderAll() {
    populateDropdowns();
    renderMonthLabels();
    renderGlobalBanners();
    renderExpensesView();
    if (state.view === 'analytics') renderAnalyticsView();
    if (state.view === 'budgets') renderBudgetsView();
    if (state.view === 'recurring') renderRecurringView();
    if (state.view === 'sync') renderSettingsView();
    updateQuickFxPreview();
  }

  function switchView(viewName) {
    state.view = viewName;
    document.querySelectorAll('.view').forEach((v) => v.classList.toggle('active', v.id === `view-${viewName}`));
    document.querySelectorAll('[data-view]').forEach((btn) => btn.classList.toggle('active', btn.dataset.view === viewName));
    renderAll();
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }

  // ---------- Quick-Add Composer Logic ----------
  function updateQuickFxPreview() {
    const curr = $('qa-currency').value || state.settings.baseCurrency;
    const base = state.settings.baseCurrency;
    const row = $('qa-fx-row');
    if (curr === base) {
      row.classList.add('hidden');
      return;
    }
    row.classList.remove('hidden');
    $('qa-fx-from').textContent = curr;
    $('qa-fx-to').textContent = base;
    if (!$('qa-fx-rate').dataset.manual || $('qa-fx-rate').dataset.forCurr !== curr) {
      const rate = App.Currency.getExchangeRate(curr, base, state.settings.ratesUSD);
      $('qa-fx-rate').value = Number(rate.toFixed(6));
      $('qa-fx-rate').dataset.forCurr = curr;
      delete $('qa-fx-rate').dataset.manual;
    }
    const amt = parseFloat($('qa-amount').value) || 0;
    const r = parseFloat($('qa-fx-rate').value) || 1;
    $('qa-fx-converted').textContent = `≈ ${App.Currency.formatMoney(amt * r, base)}`;
  }

  function updateEditFxPreview() {
    const curr = $('edit-currency').value || state.settings.baseCurrency;
    const base = state.settings.baseCurrency;
    const row = $('edit-fx-row');
    if (curr === base) {
      row.classList.add('hidden');
      return;
    }
    row.classList.remove('hidden');
    $('edit-fx-from').textContent = curr;
    $('edit-fx-to').textContent = base;
    const amt = parseFloat($('edit-amount').value) || 0;
    const r = parseFloat($('edit-fx-rate').value) || App.Currency.getExchangeRate(curr, base, state.settings.ratesUSD);
    $('edit-fx-converted').textContent = `≈ ${App.Currency.formatMoney(amt * r, base)}`;
  }

  function renderQuickReceiptPreviews() {
    const box = $('qa-receipt-previews');
    box.innerHTML = state.pendingQuickReceipts
      .map(
        (r, idx) => `
        <div class="receipt-thumb-item" data-idx="${idx}">
          <img src="${r.thumbUrl}" alt="Attached receipt" />
          <button type="button" class="receipt-thumb-remove" data-remove="${idx}" aria-label="Remove receipt">✕</button>
        </div>
      `
      )
      .join('');

    box.querySelectorAll('.receipt-thumb-remove').forEach((btn) => {
      btn.addEventListener('click', (ev) => {
        ev.stopPropagation();
        state.pendingQuickReceipts.splice(Number(btn.dataset.remove), 1);
        renderQuickReceiptPreviews();
      });
    });
    box.querySelectorAll('.receipt-thumb-item').forEach((item) => {
      item.addEventListener('click', () => {
        App.Receipts.openLightboxItems(state.pendingQuickReceipts, Number(item.dataset.idx), 'Attached Receipt');
      });
    });
  }

  async function addQuickReceiptFiles(files) {
    for (const file of Array.from(files || [])) {
      if (!file.type.startsWith('image/')) continue;
      try {
        const processed = await App.Receipts.processReceiptFile(file);
        state.pendingQuickReceipts.push(processed);
      } catch (err) {
        showToast(err.message);
      }
    }
    renderQuickReceiptPreviews();
  }

  function handleSmartInputChange() {
    const raw = $('qa-smart-input').value;
    const preview = $('qa-parsed-preview');
    if (!raw.trim()) {
      preview.classList.add('hidden');
      preview.innerHTML = '';
      return;
    }

    const parsed = App.Parser.parseQuickNote(raw, {
      baseCurrency: state.settings.baseCurrency,
      categories: activeCategories()
    });
    if (!parsed) return;

    if (parsed.amount !== null) $('qa-amount').value = parsed.amount;
    if (parsed.currency) $('qa-currency').value = parsed.currency;
    if (parsed.note) $('qa-note').value = parsed.note;
    if (parsed.categoryId) $('qa-category').value = parsed.categoryId;
    if (parsed.date) $('qa-date').value = parsed.date;
    if (parsed.paymentMethod) $('qa-payment').value = parsed.paymentMethod;
    if (parsed.tags.length) $('qa-tags').value = parsed.tags.map((t) => `#${t}`).join(' ');

    updateQuickFxPreview();

    const chips = [];
    if (parsed.amount !== null) {
      chips.push(`<span class="preview-chip">💵 ${App.escapeHtml(App.Currency.formatMoney(parsed.amount, parsed.currency || state.settings.baseCurrency))}</span>`);
    }
    if (parsed.note) chips.push(`<span class="preview-chip">📝 ${App.escapeHtml(parsed.note)}</span>`);
    if (parsed.categoryId) {
      const cat = categoriesMap().get(parsed.categoryId);
      if (cat) chips.push(`<span class="preview-chip">${App.escapeHtml(cat.icon)} ${App.escapeHtml(cat.name)}</span>`);
    }
    if (parsed.date) chips.push(`<span class="preview-chip">📅 ${App.escapeHtml(parsed.date)}</span>`);
    if (parsed.paymentMethod) chips.push(`<span class="preview-chip">💳 ${App.escapeHtml(parsed.paymentMethod)}</span>`);
    parsed.tags.forEach((t) => chips.push(`<span class="preview-chip">#${App.escapeHtml(t)}</span>`));

    if (chips.length) {
      preview.innerHTML = `<span>Detected:</span> ${chips.join('')}`;
      preview.classList.remove('hidden');
    } else {
      preview.classList.add('hidden');
    }
  }

  async function handleQuickAddSubmit(ev) {
    ev.preventDefault();

    // Ensure smart input parsed if user typed and immediately hit Enter
    if ($('qa-smart-input').value.trim() && (!$('qa-amount').value || !$('qa-note').value)) {
      handleSmartInputChange();
    }

    const amount = parseFloat($('qa-amount').value);
    const note = ($('qa-note').value || $('qa-smart-input').value || '').trim();
    if (!amount || isNaN(amount) || amount <= 0) {
      showToast('Please enter an expense amount (e.g., "Coffee 4.50").');
      $('qa-amount').focus();
      return;
    }

    const currency = $('qa-currency').value || state.settings.baseCurrency;
    const base = state.settings.baseCurrency;
    const rateToBase =
      currency === base
        ? 1
        : parseFloat($('qa-fx-rate').value) || App.Currency.getExchangeRate(currency, base, state.settings.ratesUSD);

    const date = $('qa-date').value || App.todayISO();
    const categoryId = $('qa-category').value || 'other';
    const paymentMethod = $('qa-payment').value || 'Card';
    const tags = App.parseTags($('qa-tags').value);
    const details = ($('qa-details').value || '').trim();

    // Persist staged receipt images first
    const receiptIds = [];
    if (state.pendingQuickReceipts.length) {
      await App.DB.putMany('receipts', state.pendingQuickReceipts);
      state.pendingQuickReceipts.forEach((r) => receiptIds.push(r.id));
    }

    const now = Date.now();
    const expense = {
      id: App.uid('exp'),
      date,
      note: note || 'Expense note',
      details,
      amount,
      currency,
      baseCurrencySnapshot: base,
      rateToBase,
      categoryId,
      paymentMethod,
      tags,
      receiptIds,
      createdAt: now,
      updatedAt: now
    };

    await App.DB.putOne('expenses', expense);

    // Switch selectedMonth if user added an expense into another month while viewing month filter
    if (state.filters.range === 'month' && App.monthKeyFromDate(date) !== state.selectedMonth) {
      state.selectedMonth = App.monthKeyFromDate(date);
    }

    // Reset composer cleanly
    $('qa-smart-input').value = '';
    $('qa-amount').value = '';
    $('qa-note').value = '';
    $('qa-tags').value = '';
    $('qa-details').value = '';
    $('qa-currency').value = state.settings.baseCurrency;
    $('qa-date').value = App.todayISO();
    $('qa-parsed-preview').classList.add('hidden');
    delete $('qa-fx-rate').dataset.manual;
    state.pendingQuickReceipts = [];
    renderQuickReceiptPreviews();

    await reloadFromDB();
    renderAll();
    App.DriveSync.scheduleAutoSync();
    showToast(`Added "${expense.note}" (${App.Currency.formatMoney(amount, currency)})`);
  }

  // ---------- Edit Expense Modal ----------
  async function openEditExpenseModal(id) {
    const exp = state.expenses.find((e) => e.id === id);
    if (!exp) return;

    $('edit-id').value = exp.id;
    $('edit-amount').value = exp.amount;
    $('edit-currency').value = exp.currency || state.settings.baseCurrency;
    const rate =
      exp.currency === state.settings.baseCurrency
        ? 1
        : exp.baseCurrencySnapshot === state.settings.baseCurrency && exp.rateToBase
        ? exp.rateToBase
        : App.Currency.getExchangeRate(exp.currency, state.settings.baseCurrency, state.settings.ratesUSD);
    $('edit-fx-rate').value = Number(Number(rate).toFixed(6));
    $('edit-category').value = exp.categoryId || 'other';
    $('edit-date').value = exp.date || App.todayISO();
    $('edit-note').value = exp.note || '';
    $('edit-payment').value = exp.paymentMethod || 'Card';
    $('edit-tags').value = (exp.tags || []).map((t) => `#${t}`).join(' ');
    $('edit-details').value = exp.details || '';

    state.pendingEditReceipts = [...(exp.receiptIds || [])];
    renderEditReceiptPreviews();
    updateEditFxPreview();
    $('modal-expense').classList.remove('hidden');
  }

  function renderEditReceiptPreviews() {
    const box = $('edit-receipt-previews');
    box.innerHTML = state.pendingEditReceipts
      .map((rId, idx) => {
        const r = state.receiptsMap.get(rId);
        if (!r) return '';
        return `
          <div class="receipt-thumb-item" data-idx="${idx}">
            <img src="${r.thumbUrl || r.dataUrl}" alt="Receipt" />
            <button type="button" class="receipt-thumb-remove" data-remove="${idx}" aria-label="Remove">✕</button>
          </div>
        `;
      })
      .join('');

    box.querySelectorAll('.receipt-thumb-remove').forEach((btn) => {
      btn.addEventListener('click', (ev) => {
        ev.stopPropagation();
        state.pendingEditReceipts.splice(Number(btn.dataset.remove), 1);
        renderEditReceiptPreviews();
      });
    });

    box.querySelectorAll('.receipt-thumb-item').forEach((item) => {
      item.addEventListener('click', () => {
        App.Receipts.openLightboxByIds(state.pendingEditReceipts, Number(item.dataset.idx), $('edit-note').value || 'Receipt');
      });
    });
  }

  async function saveEditedExpense(ev) {
    ev.preventDefault();
    const id = $('edit-id').value;
    const orig = state.expenses.find((e) => e.id === id);
    if (!orig) return;

    const amount = parseFloat($('edit-amount').value);
    if (!amount || amount <= 0) return;
    const currency = $('edit-currency').value;
    const base = state.settings.baseCurrency;
    const rateToBase =
      currency === base
        ? 1
        : parseFloat($('edit-fx-rate').value) || App.Currency.getExchangeRate(currency, base, state.settings.ratesUSD);

    const updated = Object.assign({}, orig, {
      amount,
      currency,
      baseCurrencySnapshot: base,
      rateToBase,
      categoryId: $('edit-category').value,
      date: $('edit-date').value,
      note: $('edit-note').value.trim(),
      paymentMethod: $('edit-payment').value,
      tags: App.parseTags($('edit-tags').value),
      details: $('edit-details').value.trim(),
      receiptIds: [...state.pendingEditReceipts],
      updatedAt: Date.now()
    });

    await App.DB.putOne('expenses', updated);
    $('modal-expense').classList.add('hidden');
    await reloadFromDB();
    renderAll();
    App.DriveSync.scheduleAutoSync();
    showToast('Expense updated');
  }

  async function softDeleteExpense(id) {
    const exp = state.expenses.find((e) => e.id === id);
    if (!exp) return;
    const backup = Object.assign({}, exp);
    await App.DB.putOne('expenses', Object.assign({}, exp, { deletedAt: Date.now(), updatedAt: Date.now() }));
    $('modal-expense').classList.add('hidden');
    await reloadFromDB();
    renderAll();
    App.DriveSync.scheduleAutoSync();

    showToast(`Deleted "${exp.note}"`, {
      actionLabel: 'Undo',
      duration: 6000,
      onAction: async () => {
        const restored = Object.assign({}, backup, { updatedAt: Date.now() });
        delete restored.deletedAt;
        await App.DB.putOne('expenses', restored);
        await reloadFromDB();
        renderAll();
        App.DriveSync.scheduleAutoSync();
      }
    });
  }

  async function duplicateEditedExpense() {
    const id = $('edit-id').value;
    const orig = state.expenses.find((e) => e.id === id);
    if (!orig) return;
    const now = Date.now();
    const copy = Object.assign({}, orig, {
      id: App.uid('exp'),
      date: App.todayISO(),
      receiptIds: [],
      createdAt: now,
      updatedAt: now
    });
    delete copy.recurringRuleId;
    delete copy.recurringOccurrence;
    await App.DB.putOne('expenses', copy);
    $('modal-expense').classList.add('hidden');
    await reloadFromDB();
    renderAll();
    App.DriveSync.scheduleAutoSync();
    showToast(`Duplicated "${copy.note}" for today`);
  }

  // ---------- Budget Modal ----------
  function openBudgetModal(budget = null, defaultCat = null) {
    populateDropdowns();
    $('modal-budget-title').textContent = budget ? 'Edit Monthly Budget' : 'Set Monthly Budget';
    $('budget-edit-id').value = budget ? budget.id : '';
    $('budget-category').value = budget ? budget.categoryId : defaultCat || '__overall__';
    $('budget-category').disabled = Boolean(budget);
    $('budget-limit').value = budget ? budget.limit : '';
    $('btn-budget-delete').classList.toggle('hidden', !budget);
    $('modal-budget').classList.remove('hidden');
    setTimeout(() => $('budget-limit').focus(), 40);
  }

  async function saveBudgetForm(ev) {
    ev.preventDefault();
    const categoryId = $('budget-category').value;
    const limit = parseFloat($('budget-limit').value);
    if (!limit || limit <= 0) return;

    const id = categoryId === '__overall__' ? 'budget_overall' : `budget_${categoryId}`;
    await App.DB.putOne('budgets', {
      id,
      categoryId,
      limit,
      updatedAt: Date.now()
    });
    $('modal-budget').classList.add('hidden');
    await reloadFromDB();
    renderAll();
    App.DriveSync.scheduleAutoSync();
    showToast('Budget saved');
  }

  async function deleteBudgetModalItem() {
    const id = $('budget-edit-id').value;
    const b = state.budgets.find((x) => x.id === id);
    if (!b) return;
    await App.DB.putOne('budgets', Object.assign({}, b, { deletedAt: Date.now(), updatedAt: Date.now() }));
    $('modal-budget').classList.add('hidden');
    await reloadFromDB();
    renderAll();
    App.DriveSync.scheduleAutoSync();
    showToast('Budget removed');
  }

  // ---------- Recurring Modal ----------
  function openRecurringModal(rule = null) {
    populateDropdowns();
    $('modal-recurring-title').textContent = rule ? 'Edit Recurring Expense' : 'Add Recurring Expense';
    $('rec-id').value = rule ? rule.id : '';
    $('rec-note').value = rule ? rule.note : '';
    $('rec-amount').value = rule ? rule.amount : '';
    $('rec-currency').value = rule ? rule.currency : state.settings.baseCurrency;
    $('rec-category').value = rule ? rule.categoryId : 'subscriptions';
    $('rec-frequency').value = rule ? rule.frequency : 'monthly';
    $('rec-next-date').value = rule ? rule.nextDate : App.todayISO();
    $('rec-payment').value = rule ? rule.paymentMethod : 'Card';
    $('rec-tags').value = rule ? (rule.tags || []).map((t) => `#${t}`).join(' ') : '';
    $('rec-autolog').checked = rule ? Boolean(rule.autoLog) : true;
    $('btn-rec-delete').classList.toggle('hidden', !rule);
    $('modal-recurring').classList.remove('hidden');
    setTimeout(() => $('rec-note').focus(), 40);
  }

  async function saveRecurringForm(ev) {
    ev.preventDefault();
    const id = $('rec-id').value || App.uid('rec');
    const existing = state.recurring.find((r) => r.id === id);
    const amount = parseFloat($('rec-amount').value);
    if (!amount || amount <= 0) return;

    const record = Object.assign({}, existing || {}, {
      id,
      note: $('rec-note').value.trim(),
      amount,
      currency: $('rec-currency').value,
      categoryId: $('rec-category').value,
      frequency: $('rec-frequency').value,
      nextDate: $('rec-next-date').value,
      paymentMethod: $('rec-payment').value,
      tags: App.parseTags($('rec-tags').value),
      autoLog: $('rec-autolog').checked,
      active: existing ? existing.active !== false : true,
      updatedAt: Date.now()
    });
    delete record.deletedAt;

    await App.DB.putOne('recurring', record);
    $('modal-recurring').classList.add('hidden');
    await reloadFromDB();
    const logged = await processDueRecurring();
    renderAll();
    App.DriveSync.scheduleAutoSync();
    showToast(logged ? `Saved & auto-logged ${logged} due entry` : 'Recurring rule saved');
  }

  async function deleteRecurringModalItem() {
    const id = $('rec-id').value;
    const r = state.recurring.find((x) => x.id === id);
    if (!r) return;
    await App.DB.putOne('recurring', Object.assign({}, r, { deletedAt: Date.now(), updatedAt: Date.now() }));
    $('modal-recurring').classList.add('hidden');
    await reloadFromDB();
    renderAll();
    App.DriveSync.scheduleAutoSync();
    showToast('Recurring rule deleted');
  }

  // ---------- Sample Data Loader ----------
  async function loadSampleData() {
    const base = state.settings.baseCurrency;
    const today = App.todayISO();
    const curYm = App.monthKeyFromDate(today);
    const prevYm = App.shiftMonthKey(curYm, -1);
    const now = Date.now();

    const sampleEntries = [
      { d: `${curYm}-02`, note: 'Monthly Apartment Rent', amount: 1450, curr: base, cat: 'housing', pay: 'Bank Transfer', tags: ['fixed'] },
      { d: `${curYm}-03`, note: 'Whole Foods Groceries', amount: 96.4, curr: base, cat: 'groceries', pay: 'Card', tags: ['home'] },
      { d: `${curYm}-04`, note: 'Morning Oat Latte', amount: 5.5, curr: base, cat: 'food', pay: 'Digital Wallet', tags: ['coffee'] },
      { d: `${curYm}-06`, note: 'Fiber Internet Bill', amount: 59.99, curr: base, cat: 'utilities', pay: 'Card', tags: ['fixed'] },
      { d: `${curYm}-08`, note: 'Lunch with Design Team', amount: 34.8, curr: base, cat: 'food', pay: 'Card', tags: ['work', 'reimbursable'] },
      { d: `${curYm}-10`, note: 'Metro Transit Top-up', amount: 40, curr: base, cat: 'transport', pay: 'Digital Wallet', tags: ['commute'] },
      { d: `${curYm}-12`, note: 'Tokyo Ramen Shop (Trip)', amount: 1450, curr: 'JPY', cat: 'food', pay: 'Card', tags: ['travel'] },
      { d: `${curYm}-15`, note: 'Spotify & Cloud Storage', amount: 16.99, curr: base, cat: 'subscriptions', pay: 'Card', tags: ['subscription'] },
      { d: `${curYm}-18`, note: 'Pharmacy Vitamins', amount: 28.5, curr: base, cat: 'health', pay: 'Card', tags: [] },
      { d: `${curYm}-20`, note: 'Weekend Cinema Tickets', amount: 32, curr: base, cat: 'entertainment', pay: 'Digital Wallet', tags: ['weekend'] },
      { d: `${curYm}-22`, note: 'Supermarket Restock', amount: 82.15, curr: base, cat: 'groceries', pay: 'Card', tags: ['home'] },
      { d: `${curYm}-24`, note: 'Uniqlo Linen Shirt', amount: 49.9, curr: base, cat: 'shopping', pay: 'Card', tags: [] },
      { d: today, note: 'Specialty Coffee & Croissant', amount: 9.75, curr: base, cat: 'food', pay: 'Digital Wallet', tags: ['coffee'] },
      // Previous month sample for trend comparison
      { d: `${prevYm}-02`, note: 'Monthly Apartment Rent', amount: 1450, curr: base, cat: 'housing', pay: 'Bank Transfer', tags: ['fixed'] },
      { d: `${prevYm}-09`, note: 'Monthly Groceries', amount: 215, curr: base, cat: 'groceries', pay: 'Card', tags: ['home'] },
      { d: `${prevYm}-16`, note: 'Restaurants & Cafes', amount: 148, curr: base, cat: 'food', pay: 'Card', tags: [] },
      { d: `${prevYm}-21`, note: 'Transport & Rides', amount: 74, curr: base, cat: 'transport', pay: 'Digital Wallet', tags: [] }
    ];

    const expObjs = sampleEntries.map((s, idx) => ({
      id: App.uid('exp'),
      date: s.d > today ? today : s.d,
      note: s.note,
      details: idx === 4 ? 'Team lunch — keep receipt for Q4 expense claim' : '',
      amount: s.amount,
      currency: s.curr,
      baseCurrencySnapshot: base,
      rateToBase: App.Currency.getExchangeRate(s.curr, base, state.settings.ratesUSD),
      categoryId: s.cat,
      paymentMethod: s.pay,
      tags: s.tags,
      receiptIds: [],
      createdAt: now + idx,
      updatedAt: now + idx
    }));

    const sampleBudgets = [
      { id: 'budget_overall', categoryId: '__overall__', limit: 2400, updatedAt: now },
      { id: 'budget_food', categoryId: 'food', limit: 250, updatedAt: now },
      { id: 'budget_groceries', categoryId: 'groceries', limit: 350, updatedAt: now },
      { id: 'budget_shopping', categoryId: 'shopping', limit: 150, updatedAt: now }
    ];

    const nextMonthFirst = `${App.shiftMonthKey(curYm, 1)}-01`;
    const sampleRecurring = [
      {
        id: App.uid('rec'),
        note: 'Apartment Rent',
        amount: 1450,
        currency: base,
        categoryId: 'housing',
        frequency: 'monthly',
        nextDate: nextMonthFirst,
        paymentMethod: 'Bank Transfer',
        tags: ['fixed'],
        autoLog: false,
        active: true,
        updatedAt: now
      },
      {
        id: App.uid('rec'),
        note: 'Fiber Internet',
        amount: 59.99,
        currency: base,
        categoryId: 'utilities',
        frequency: 'monthly',
        nextDate: `${App.shiftMonthKey(curYm, 1)}-06`,
        paymentMethod: 'Card',
        tags: ['fixed'],
        autoLog: true,
        active: true,
        updatedAt: now
      },
      {
        id: App.uid('rec'),
        note: 'Music & Cloud Bundle',
        amount: 16.99,
        currency: base,
        categoryId: 'subscriptions',
        frequency: 'monthly',
        nextDate: `${App.shiftMonthKey(curYm, 1)}-15`,
        paymentMethod: 'Card',
        tags: ['subscription'],
        autoLog: true,
        active: true,
        updatedAt: now
      }
    ];

    await Promise.all([
      App.DB.putMany('expenses', expObjs),
      App.DB.putMany('budgets', sampleBudgets),
      App.DB.putMany('recurring', sampleRecurring)
    ]);

    state.selectedMonth = curYm;
    await reloadFromDB();
    renderAll();
    App.DriveSync.scheduleAutoSync();
    showToast('Loaded sample expenses, budgets & recurring bills!');
  }

  function resetFilters() {
    state.filters = {
      search: '',
      range: 'month',
      from: '',
      to: '',
      category: 'all',
      currency: 'all',
      sort: 'date-desc',
      hasReceipt: false
    };
    $('filter-search').value = '';
    $('filter-range').value = 'month';
    $('filter-category').value = 'all';
    $('filter-currency').value = 'all';
    $('filter-sort').value = 'date-desc';
    $('filter-from').value = '';
    $('filter-to').value = '';
    renderExpensesView();
  }

  // ---------- Export / Import Helpers ----------
  function doExportCSV(filteredOnly = false) {
    const list = filteredOnly ? getFilteredExpenses() : activeExpenses().sort((a, b) => b.date.localeCompare(a.date));
    App.Exporter.exportCSV(list, {
      categoriesMap: categoriesMap(),
      baseCurrency: state.settings.baseCurrency,
      ratesUSD: state.settings.ratesUSD
    });
    showToast(`Exported ${list.length} expense notes to CSV`);
  }

  function doExportExcel(filteredOnly = false) {
    const list = filteredOnly ? getFilteredExpenses() : activeExpenses().sort((a, b) => b.date.localeCompare(a.date));
    App.Exporter.exportExcel(list, {
      categoriesMap: categoriesMap(),
      budgets: activeBudgets(),
      selectedMonth: state.selectedMonth,
      baseCurrency: state.settings.baseCurrency,
      ratesUSD: state.settings.ratesUSD
    });
    showToast(`Exported multi-sheet Excel workbook (.xlsx)`);
  }

  // ---------- Event Binding ----------
  function bindEvents() {
    // Navigation
    document.querySelectorAll('[data-view]').forEach((btn) => {
      btn.addEventListener('click', () => switchView(btn.dataset.view));
    });

    // Month switchers (synced across views)
    const shiftMonth = (delta) => {
      state.selectedMonth = App.shiftMonthKey(state.selectedMonth, delta);
      renderAll();
    };
    const jumpTodayMonth = () => {
      state.selectedMonth = App.monthKeyFromDate(App.todayISO());
      renderAll();
    };

    ['expenses', 'analytics', 'budgets'].forEach((prefix) => {
      $(`${prefix}-month-prev`).addEventListener('click', () => shiftMonth(-1));
      $(`${prefix}-month-next`).addEventListener('click', () => shiftMonth(1));
      $(`${prefix}-month-label`).addEventListener('click', jumpTodayMonth);
    });

    // KPI Budget card click jumps to Budgets view
    $('kpi-budget-remaining').parentElement.style.cursor = 'pointer';
    $('kpi-budget-remaining').parentElement.addEventListener('click', () => switchView('budgets'));

    // Theme toggles
    $('btn-theme-toggle').addEventListener('click', toggleTheme);
    $('btn-theme-toggle-mobile').addEventListener('click', toggleTheme);

    // Quick exports
    $('btn-quick-export-xlsx').addEventListener('click', () => doExportExcel(false));
    $('btn-quick-export-csv').addEventListener('click', () => doExportCSV(false));
    $('btn-export-filtered-csv').addEventListener('click', () => doExportCSV(true));
    $('btn-export-filtered-xlsx').addEventListener('click', () => doExportExcel(true));

    // Quick-Add Composer
    $('qa-smart-input').addEventListener('input', handleSmartInputChange);
    $('quick-add-form').addEventListener('submit', handleQuickAddSubmit);
    $('qa-toggle-details').addEventListener('click', () => {
      const area = $('qa-extra-area');
      const hidden = area.classList.toggle('hidden');
      $('qa-toggle-details').setAttribute('aria-expanded', String(!hidden));
      $('qa-toggle-details').textContent = hidden ? 'Details ▾' : 'Details ▴';
    });

    $('qa-currency').addEventListener('change', () => {
      delete $('qa-fx-rate').dataset.manual;
      updateQuickFxPreview();
    });
    $('qa-amount').addEventListener('input', updateQuickFxPreview);
    $('qa-fx-rate').addEventListener('input', () => {
      $('qa-fx-rate').dataset.manual = '1';
      updateQuickFxPreview();
    });

    // Receipt inputs, drag-drop, and clipboard paste
    $('qa-receipt-input').addEventListener('change', (ev) => {
      addQuickReceiptFiles(ev.target.files);
      ev.target.value = '';
    });
    $('qa-receipt-camera').addEventListener('change', (ev) => {
      addQuickReceiptFiles(ev.target.files);
      ev.target.value = '';
    });

    const dz = $('qa-dropzone');
    dz.addEventListener('dragover', (ev) => {
      ev.preventDefault();
      dz.classList.add('dragover');
    });
    dz.addEventListener('dragleave', () => dz.classList.remove('dragover'));
    dz.addEventListener('drop', (ev) => {
      ev.preventDefault();
      dz.classList.remove('dragover');
      if (ev.dataTransfer && ev.dataTransfer.files) {
        addQuickReceiptFiles(ev.dataTransfer.files);
      }
    });

    document.addEventListener('paste', (ev) => {
      if (state.view !== 'expenses') return;
      const items = ev.clipboardData && ev.clipboardData.items;
      if (!items) return;
      const files = [];
      for (const item of items) {
        if (item.type && item.type.startsWith('image/')) {
          const f = item.getAsFile();
          if (f) files.push(f);
        }
      }
      if (files.length) {
        addQuickReceiptFiles(files);
        showToast(`Pasted ${files.length} receipt ${files.length === 1 ? 'image' : 'images'}`);
      }
    });

    // Filters
    $('filter-search').addEventListener('input', (ev) => {
      state.filters.search = ev.target.value;
      renderExpensesView();
    });
    $('filter-range').addEventListener('change', (ev) => {
      state.filters.range = ev.target.value;
      renderExpensesView();
    });
    $('filter-from').addEventListener('change', (ev) => {
      state.filters.from = ev.target.value;
      renderExpensesView();
    });
    $('filter-to').addEventListener('change', (ev) => {
      state.filters.to = ev.target.value;
      renderExpensesView();
    });
    $('filter-category').addEventListener('change', (ev) => {
      state.filters.category = ev.target.value;
      renderExpensesView();
    });
    $('filter-currency').addEventListener('change', (ev) => {
      state.filters.currency = ev.target.value;
      renderExpensesView();
    });
    $('filter-sort').addEventListener('change', (ev) => {
      state.filters.sort = ev.target.value;
      renderExpensesView();
    });
    $('filter-receipt-only').addEventListener('click', () => {
      state.filters.hasReceipt = !state.filters.hasReceipt;
      renderExpensesView();
    });
    $('filter-clear-btn').addEventListener('click', resetFilters);

    // Edit Expense Modal
    $('edit-expense-form').addEventListener('submit', saveEditedExpense);
    $('edit-currency').addEventListener('change', () => {
      const rate = App.Currency.getExchangeRate($('edit-currency').value, state.settings.baseCurrency, state.settings.ratesUSD);
      $('edit-fx-rate').value = Number(rate.toFixed(6));
      updateEditFxPreview();
    });
    $('edit-amount').addEventListener('input', updateEditFxPreview);
    $('edit-fx-rate').addEventListener('input', updateEditFxPreview);
    $('btn-edit-delete').addEventListener('click', () => softDeleteExpense($('edit-id').value));
    $('btn-edit-duplicate').addEventListener('click', duplicateEditedExpense);
    $('edit-receipt-input').addEventListener('change', async (ev) => {
      for (const file of Array.from(ev.target.files || [])) {
        if (!file.type.startsWith('image/')) continue;
        try {
          const rec = await App.Receipts.processReceiptFile(file);
          await App.DB.putOne('receipts', rec);
          state.receiptsMap.set(rec.id, rec);
          state.pendingEditReceipts.push(rec.id);
        } catch (err) {
          showToast(err.message);
        }
      }
      ev.target.value = '';
      renderEditReceiptPreviews();
    });

    // Budgets Modal
    $('btn-add-budget').addEventListener('click', () => openBudgetModal());
    $('budget-form').addEventListener('submit', saveBudgetForm);
    $('btn-budget-delete').addEventListener('click', deleteBudgetModalItem);

    // Recurring Modal
    $('btn-add-recurring').addEventListener('click', () => openRecurringModal());
    $('recurring-form').addEventListener('submit', saveRecurringForm);
    $('btn-rec-delete').addEventListener('click', deleteRecurringModalItem);

    // Add Category Modal
    $('btn-add-category').addEventListener('click', () => {
      $('cat-name').value = '';
      $('cat-icon').value = '🏷️';
      $('modal-category').classList.remove('hidden');
      setTimeout(() => $('cat-name').focus(), 40);
    });
    $('category-form').addEventListener('submit', async (ev) => {
      ev.preventDefault();
      const name = $('cat-name').value.trim();
      if (!name) return;
      await App.DB.putOne('categories', {
        id: App.uid('cat'),
        name,
        icon: ($('cat-icon').value || '🏷️').trim(),
        color: $('cat-color').value || '#0F766E',
        isDefault: false,
        updatedAt: Date.now()
      });
      $('modal-category').classList.add('hidden');
      await reloadFromDB();
      renderAll();
      App.DriveSync.scheduleAutoSync();
      showToast(`Added category "${name}"`);
    });

    // Close Modals
    document.querySelectorAll('[data-close]').forEach((btn) => {
      btn.addEventListener('click', () => $(btn.dataset.close).classList.add('hidden'));
    });
    document.querySelectorAll('.modal-backdrop').forEach((bd) => {
      bd.addEventListener('click', (ev) => {
        if (ev.target === bd) bd.classList.add('hidden');
      });
    });

    // Sync Pills & Manual Sync Trigger
    const handleSyncClick = async () => {
      const st = App.DriveSync.getStatus();
      // 1-tap quick reconnect if the 1-hour browser OAuth token expired
      if (st.gdriveNeedsReconnect && state.settings.gdriveClientId) {
        try {
          await App.DriveSync.signInGDrive(state.settings.gdriveClientId);
          const res = await App.DriveSync.syncNow();
          if (res && res.merged) {
            await reloadFromDB();
            await processDueRecurring();
            renderAll();
          }
          showToast('Reconnected & synced with Google Drive ✓');
        } catch (err) {
          showToast(err.message);
        }
        return;
      }
      if (st.mode === 'local-browser') {
        switchView('sync');
        return;
      }
      try {
        const res = await App.DriveSync.syncNow();
        if (res && res.merged) {
          await reloadFromDB();
          await processDueRecurring();
          renderAll();
        }
        showToast('Synced with Google Drive ✓');
      } catch (err) {
        showToast(err.message);
      }
    };
    $('sync-pill-desktop').addEventListener('click', handleSyncClick);
    $('sync-pill-mobile').addEventListener('click', handleSyncClick);
    $('btn-sync-now-main').addEventListener('click', handleSyncClick);

    // Settings & Google Drive Sync Controls
    $('setting-auto-sync').addEventListener('change', async (ev) => {
      state.settings = await App.DB.saveSettings({ autoSync: ev.target.checked });
      showToast(ev.target.checked ? 'Auto-save enabled' : 'Auto-save paused');
    });

    $('btn-fsa-link-folder').addEventListener('click', async () => {
      try {
        const res = await App.DriveSync.linkFSAFolder();
        if (res && res.merged) await reloadFromDB();
        renderAll();
        showToast('Google Drive folder linked & synced ✓');
      } catch (err) {
        if (err.name !== 'AbortError') showToast(err.message);
      }
    });

    $('btn-fsa-reconnect').addEventListener('click', async () => {
      try {
        const res = await App.DriveSync.reconnectFSAFolder();
        if (res && res.merged) await reloadFromDB();
        renderAll();
        showToast('Reconnected folder & synced ✓');
      } catch (err) {
        showToast(err.message);
      }
    });

    $('btn-fsa-unlink').addEventListener('click', async () => {
      await App.DriveSync.unlinkFSAFolder();
      showToast('Unlinked local folder');
    });

    $('gdrive-client-id').addEventListener('change', async (ev) => {
      state.settings = await App.DB.saveSettings({ gdriveClientId: ev.target.value.trim() });
    });

    // ---------- Google Drive Folder Picker Controller ----------
    const picker = {
      stack: [{ id: 'root', name: 'My Drive' }],
      search: '',
      searchTimer: null
    };

    function pickerCurrentFolder() {
      return picker.stack[picker.stack.length - 1] || { id: 'root', name: 'My Drive' };
    }

    function pickerCurrentPath() {
      return picker.stack.map((s) => s.name).join(' / ');
    }

    function renderPickerBreadcrumbs() {
      const el = $('gdrive-picker-breadcrumbs');
      if (picker.search) {
        el.innerHTML = `<span class="muted-sm">Search results for "<strong>${App.escapeHtml(picker.search)}</strong>"</span>
          <button type="button" class="picker-crumb" id="btn-picker-clear-search">Clear</button>`;
        const clr = $('btn-picker-clear-search');
        if (clr) {
          clr.addEventListener('click', () => {
            picker.search = '';
            $('gdrive-picker-search').value = '';
            loadPickerFolders();
          });
        }
        return;
      }

      el.innerHTML = picker.stack
        .map((crumb, idx) => {
          const isLast = idx === picker.stack.length - 1;
          const sep = idx > 0 ? `<span class="picker-crumb-sep">›</span>` : '';
          return `${sep}<button type="button" class="picker-crumb ${isLast ? 'current' : ''}" data-crumb-idx="${idx}">${App.escapeHtml(crumb.name)}</button>`;
        })
        .join('');

      el.querySelectorAll('.picker-crumb:not(.current)').forEach((btn) => {
        btn.addEventListener('click', () => {
          const idx = Number(btn.dataset.crumbIdx);
          picker.stack = picker.stack.slice(0, idx + 1);
          loadPickerFolders();
        });
      });
    }

    async function loadPickerFolders() {
      const listEl = $('gdrive-picker-list');
      const current = pickerCurrentFolder();
      $('gdrive-picker-current-label').textContent = pickerCurrentPath();
      renderPickerBreadcrumbs();
      listEl.innerHTML = `<div class="picker-empty">Loading folders from Google Drive...</div>`;

      try {
        const folders = await App.DriveSync.listGDriveFolders(current.id, picker.search);
        if (!folders.length) {
          listEl.innerHTML = `<div class="picker-empty">${
            picker.search
              ? 'No folders match that search.'
              : 'No subfolders here. Tap <strong>✓ Use This Folder</strong> below to save right here, or tap <strong>+ New</strong> to create a subfolder.'
          }</div>`;
          return;
        }

        listEl.innerHTML = folders
          .map(
            (f) => `
            <button type="button" class="picker-row" data-folder-id="${App.escapeHtml(f.id)}" data-folder-name="${App.escapeHtml(f.name)}">
              <span class="picker-row-left">
                <span aria-hidden="true">📁</span>
                <span class="picker-row-name">${App.escapeHtml(f.name)}</span>
              </span>
              <span class="picker-row-arrow" aria-hidden="true">›</span>
            </button>
          `
          )
          .join('');

        listEl.querySelectorAll('.picker-row').forEach((row) => {
          row.addEventListener('click', async () => {
            const id = row.dataset.folderId;
            const name = row.dataset.folderName;
            if (picker.search) {
              picker.search = '';
              $('gdrive-picker-search').value = '';
              const fullPath = await App.DriveSync.resolveGDriveFolderPath(id);
              const parts = fullPath.split(' / ');
              picker.stack = [{ id: 'root', name: 'My Drive' }];
              if (parts.length > 1) {
                picker.stack.push({ id, name: parts.slice(1).join(' / ') });
              }
            } else {
              picker.stack.push({ id, name });
            }
            loadPickerFolders();
          });
        });
      } catch (err) {
        listEl.innerHTML = `<div class="picker-empty">${App.escapeHtml(err.message || 'Could not load folders.')}</div>`;
      }
    }

    async function applyPickedGDriveFolder(id, name, path) {
      state.settings = await App.DB.saveSettings({
        gdriveFolderId: id,
        gdriveFolderName: name || 'ExpenseNotes',
        gdriveFolderPath: path || name || 'My Drive'
      });
      $('modal-gdrive-picker').classList.add('hidden');
      renderSettingsView();
      try {
        const res = await App.DriveSync.syncNow();
        if (res && res.merged) {
          await reloadFromDB();
          await processDueRecurring();
          renderAll();
        }
        showToast(`Saving to ${state.settings.gdriveFolderPath} ✓`);
      } catch (err) {
        showToast(err.message);
      }
    }

    async function openGDriveFolderPicker() {
      const st = App.DriveSync.getStatus();
      if (!st.gdriveSignedIn) {
        const clientId = $('gdrive-client-id').value.trim();
        if (!clientId) {
          showToast('Paste your Google OAuth Client ID and sign in first.');
          $('gdrive-client-id').focus();
          return;
        }
        state.settings = await App.DB.saveSettings({ gdriveClientId: clientId });
        try {
          await App.DriveSync.signInGDrive(clientId);
        } catch (err) {
          showToast(err.message);
          return;
        }
      }

      picker.stack = [{ id: 'root', name: 'My Drive' }];
      picker.search = '';
      $('gdrive-picker-search').value = '';
      $('gdrive-new-folder-row').classList.add('hidden');
      $('gdrive-new-folder-name').value = '';
      $('gdrive-paste-link').value = '';
      $('modal-gdrive-picker').classList.remove('hidden');
      loadPickerFolders();
    }

    $('btn-gdrive-pick-folder').addEventListener('click', openGDriveFolderPicker);

    $('gdrive-picker-search').addEventListener('input', (ev) => {
      picker.search = ev.target.value.trim();
      clearTimeout(picker.searchTimer);
      picker.searchTimer = setTimeout(() => loadPickerFolders(), 280);
    });

    $('btn-gdrive-new-folder-toggle').addEventListener('click', () => {
      const row = $('gdrive-new-folder-row');
      const isHidden = row.classList.toggle('hidden');
      if (!isHidden) $('gdrive-new-folder-name').focus();
    });

    $('btn-gdrive-new-folder-create').addEventListener('click', async () => {
      const name = $('gdrive-new-folder-name').value.trim();
      if (!name) {
        $('gdrive-new-folder-name').focus();
        return;
      }
      const btn = $('btn-gdrive-new-folder-create');
      btn.disabled = true;
      try {
        const parent = pickerCurrentFolder();
        const created = await App.DriveSync.createGDriveFolder(name, parent.id);
        $('gdrive-new-folder-name').value = '';
        $('gdrive-new-folder-row').classList.add('hidden');
        picker.search = '';
        $('gdrive-picker-search').value = '';
        picker.stack.push({ id: created.id, name: created.name });
        showToast(`Created folder "${created.name}"`);
        loadPickerFolders();
      } catch (err) {
        showToast(err.message);
      } finally {
        btn.disabled = false;
      }
    });

    $('btn-gdrive-use-link').addEventListener('click', async () => {
      const raw = $('gdrive-paste-link').value.trim();
      const btn = $('btn-gdrive-use-link');
      btn.disabled = true;
      try {
        const resolved = await App.DriveSync.resolveGDriveFolderByInput(raw);
        await applyPickedGDriveFolder(resolved.id, resolved.name, resolved.path);
      } catch (err) {
        showToast(err.message);
      } finally {
        btn.disabled = false;
      }
    });

    $('btn-gdrive-picker-select').addEventListener('click', async () => {
      const current = pickerCurrentFolder();
      await applyPickedGDriveFolder(current.id, current.name, pickerCurrentPath());
    });

    $('btn-gdrive-signin').addEventListener('click', async () => {
      const clientId = $('gdrive-client-id').value.trim();
      state.settings = await App.DB.saveSettings({ gdriveClientId: clientId });
      try {
        await App.DriveSync.signInGDrive(clientId);
        if (!state.settings.gdriveFolderId) {
          showToast('Signed in! Now pick the Google Drive folder to save your notes.');
          openGDriveFolderPicker();
          return;
        }
        const res = await App.DriveSync.syncNow();
        if (res && res.merged) {
          await reloadFromDB();
          await processDueRecurring();
          renderAll();
        }
        showToast('Signed in & synced with Google Drive ✓');
      } catch (err) {
        showToast(err.message);
      }
    });

    $('btn-gdrive-sync').addEventListener('click', handleSyncClick);
    $('btn-gdrive-signout').addEventListener('click', async () => {
      await App.DriveSync.signOutGDrive();
      showToast('Signed out of Google Drive');
    });

    $('btn-copy-origin').addEventListener('click', async () => {
      const txt = $('current-origin-code').textContent;
      try {
        await navigator.clipboard.writeText(txt);
        showToast(`Copied ${txt}`);
      } catch (_) {
        showToast('Select and copy the URL shown');
      }
    });

    // Multi-currency Settings
    $('settings-base-currency').addEventListener('change', async (ev) => {
      state.settings = await App.DB.saveSettings({ baseCurrency: ev.target.value });
      $('qa-currency').value = state.settings.baseCurrency;
      renderAll();
      App.DriveSync.scheduleAutoSync();
      showToast(`Base currency changed to ${state.settings.baseCurrency}`);
    });

    $('btn-refresh-rates').addEventListener('click', async () => {
      const btn = $('btn-refresh-rates');
      btn.disabled = true;
      btn.textContent = 'Updating...';
      try {
        const res = await App.Currency.fetchLiveRates();
        state.settings = await App.DB.saveSettings({
          ratesUSD: res.ratesUSD,
          ratesUpdatedAt: res.updatedAt
        });
        renderAll();
        App.DriveSync.scheduleAutoSync();
        showToast('Live exchange rates updated ✓');
      } catch (err) {
        showToast('Could not fetch live rates (offline?). Using saved rates.');
      } finally {
        btn.disabled = false;
        btn.textContent = 'Refresh Live Rates';
      }
    });

    // Exports & Imports
    $('btn-export-xlsx').addEventListener('click', () => doExportExcel(false));
    $('btn-export-csv').addEventListener('click', () => doExportCSV(false));
    $('btn-export-json').addEventListener('click', async () => {
      await App.Exporter.exportJSONBackup($('export-include-receipts').checked);
      showToast('Downloaded JSON backup');
    });

    $('input-import-csv').addEventListener('change', async (ev) => {
      const file = ev.target.files && ev.target.files[0];
      ev.target.value = '';
      if (!file) return;
      try {
        const text = await file.text();
        const items = App.Exporter.parseImportedCSVExpenses(text, {
          categories: activeCategories(),
          baseCurrency: state.settings.baseCurrency,
          ratesUSD: state.settings.ratesUSD
        });
        if (!items.length) throw new Error('No valid expense rows found in CSV.');
        await App.DB.putMany('expenses', items);
        await reloadFromDB();
        renderAll();
        App.DriveSync.scheduleAutoSync();
        showToast(`Imported ${items.length} expenses from CSV ✓`);
      } catch (err) {
        showToast(err.message);
      }
    });

    $('input-import-json').addEventListener('change', async (ev) => {
      const file = ev.target.files && ev.target.files[0];
      ev.target.value = '';
      if (!file) return;
      try {
        const text = await file.text();
        const data = JSON.parse(text);
        await App.DB.mergeDataset(data);
        await reloadFromDB();
        await processDueRecurring();
        renderAll();
        App.DriveSync.scheduleAutoSync();
        showToast('Restored & merged JSON backup ✓');
      } catch (err) {
        showToast('Invalid backup JSON file.');
      }
    });

    $('btn-load-sample').addEventListener('click', loadSampleData);
    $('btn-clear-all').addEventListener('click', async () => {
      if (!confirm('Clear all local expenses, budgets, recurring rules, and receipts? (You can export a JSON backup first.)')) {
        return;
      }
      await App.DB.clearUserData();
      await reloadFromDB();
      renderAll();
      App.DriveSync.scheduleAutoSync();
      showToast('All data cleared');
    });

    // Keyboard Shortcuts
    document.addEventListener('keydown', (ev) => {
      const inField = ['INPUT', 'TEXTAREA', 'SELECT'].includes(document.activeElement.tagName);
      if (ev.key === 'Escape') {
        document.querySelectorAll('.modal-backdrop:not(.hidden)').forEach((m) => m.classList.add('hidden'));
        return;
      }
      if (inField) return;
      if (ev.key === '/') {
        ev.preventDefault();
        if (state.view !== 'expenses') switchView('expenses');
        $('filter-search').focus();
      } else if (ev.key.toLowerCase() === 'n') {
        ev.preventDefault();
        if (state.view !== 'expenses') switchView('expenses');
        $('qa-smart-input').focus();
      }
    });

    // PWA Install Prompt
    window.addEventListener('beforeinstallprompt', (ev) => {
      ev.preventDefault();
      state.deferredInstallPrompt = ev;
      $('btn-install-pwa').classList.remove('hidden');
      $('btn-install-pwa-mobile').classList.remove('hidden');
    });

    const triggerInstall = async () => {
      if (!state.deferredInstallPrompt) return;
      state.deferredInstallPrompt.prompt();
      const { outcome } = await state.deferredInstallPrompt.userChoice;
      state.deferredInstallPrompt = null;
      $('btn-install-pwa').classList.add('hidden');
      $('btn-install-pwa-mobile').classList.add('hidden');
      if (outcome === 'accepted') showToast('Expense Notes installed!');
    };
    $('btn-install-pwa').addEventListener('click', triggerInstall);
    $('btn-install-pwa-mobile').addEventListener('click', triggerInstall);
  }

  // ---------- Register Service Worker ----------
  function registerServiceWorker() {
    if ('serviceWorker' in navigator && (window.location.protocol === 'https:' || window.location.hostname === 'localhost' || window.location.hostname === '127.0.0.1')) {
      navigator.serviceWorker
        .register('./sw.js', { updateViaCache: 'none' })
        .then((reg) => {
          reg.update().catch(() => {});
        })
        .catch((err) => {
          console.warn('Service Worker registration skipped:', err);
        });
    }
  }

  // ---------- Boot ----------
  async function boot() {
    await App.DB.openDB();
    await reloadFromDB();
    applyTheme();
    App.Receipts.bindLightboxControls();
    bindEvents();

    // Initialize quick-add defaults
    $('qa-date').value = App.todayISO();
    populateDropdowns();
    $('qa-currency').value = state.settings.baseCurrency;

    // Subscribe to Drive Sync status changes
    App.DriveSync.onStatusChange((st) => renderSyncStatusUI(st));

    // Render immediately from offline IndexedDB (zero wait!)
    renderAll();

    // Register PWA Service Worker
    registerServiceWorker();

    // Connect Google Drive sync (local companion server or granted FSA folder)
    const syncRes = await App.DriveSync.init();
    if (syncRes && syncRes.merged) {
      await reloadFromDB();
    }

    // Auto-log any due recurring expenses
    const autoLogged = await processDueRecurring();
    renderAll();
    if (autoLogged > 0) {
      showToast(`Auto-logged ${autoLogged} due recurring ${autoLogged === 1 ? 'expense' : 'expenses'}`);
    }
  }

  document.addEventListener('DOMContentLoaded', boot);
})();
