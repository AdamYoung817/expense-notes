(function () {
  const App = (window.ExpenseApp = window.ExpenseApp || {});

  const currencyMap = new Map(App.CURRENCIES.map((c) => [c.code, c]));

  function getCurrencyInfo(code) {
    return currencyMap.get(code) || { code: code || 'USD', symbol: code || '$', name: code || 'USD', decimals: 2 };
  }

  function formatMoney(amount, currencyCode = 'USD', opts = {}) {
    const info = getCurrencyInfo(currencyCode);
    const num = Number(amount) || 0;
    const decimals = opts.decimals !== undefined ? opts.decimals : info.decimals;
    const abs = Math.abs(num);
    const formatted = abs.toLocaleString(undefined, {
      minimumFractionDigits: decimals,
      maximumFractionDigits: decimals
    });
    const sign = num < 0 ? '-' : '';
    const space = info.symbol.length > 2 ? ' ' : '';
    return `${sign}${info.symbol}${space}${formatted}`;
  }

  // Returns how many `toCode` equal 1 `fromCode`
  function getExchangeRate(fromCode, toCode, ratesUSD) {
    if (!fromCode || !toCode || fromCode === toCode) return 1;
    const rates = ratesUSD || App.DEFAULT_RATES_USD;
    const fromRate = Number(rates[fromCode] || App.DEFAULT_RATES_USD[fromCode] || 1);
    const toRate = Number(rates[toCode] || App.DEFAULT_RATES_USD[toCode] || 1);
    if (!fromRate || !toRate) return 1;
    return toRate / fromRate;
  }

  function convert(amount, fromCode, toCode, ratesUSD, customRateToBase) {
    const num = Number(amount) || 0;
    if (fromCode === toCode) return num;
    if (customRateToBase && Number(customRateToBase) > 0) {
      return num * Number(customRateToBase);
    }
    return num * getExchangeRate(fromCode, toCode, ratesUSD);
  }

  // Computes expense value in the current reporting base currency
  function expenseInBase(expense, baseCurrency, ratesUSD) {
    if (!expense) return 0;
    if (expense.currency === baseCurrency) {
      return Number(expense.amount) || 0;
    }
    // If expense stored a snapshot rate for the current base currency, respect it
    if (expense.baseCurrencySnapshot === baseCurrency && expense.rateToBase > 0) {
      return (Number(expense.amount) || 0) * Number(expense.rateToBase);
    }
    return convert(expense.amount, expense.currency, baseCurrency, ratesUSD);
  }

  async function fetchLiveRates() {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 8000);
    try {
      const resp = await fetch('https://open.er-api.com/v6/latest/USD', {
        signal: controller.signal
      });
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      const json = await resp.json();
      if (!json || !json.rates) throw new Error('Invalid exchange rate response');

      const nextRates = Object.assign({}, App.DEFAULT_RATES_USD);
      App.CURRENCIES.forEach(({ code }) => {
        if (json.rates[code]) {
          nextRates[code] = Number(json.rates[code]);
        }
      });
      nextRates.USD = 1;
      return {
        ratesUSD: nextRates,
        updatedAt: new Date().toISOString()
      };
    } finally {
      clearTimeout(timer);
    }
  }

  App.Currency = {
    getCurrencyInfo,
    formatMoney,
    getExchangeRate,
    convert,
    expenseInBase,
    fetchLiveRates
  };
})();
