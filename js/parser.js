(function () {
  const App = (window.ExpenseApp = window.ExpenseApp || {});

  const SYMBOL_PATTERNS = [
    { re: /\b(?:SG\$|S\$)\s*([0-9][0-9,]*(?:\.[0-9]+)?)/i, code: 'SGD' },
    { re: /\b(?:HK\$)\s*([0-9][0-9,]*(?:\.[0-9]+)?)/i, code: 'HKD' },
    { re: /\b(?:NT\$)\s*([0-9][0-9,]*(?:\.[0-9]+)?)/i, code: 'TWD' },
    { re: /\b(?:NZ\$)\s*([0-9][0-9,]*(?:\.[0-9]+)?)/i, code: 'NZD' },
    { re: /\b(?:US\$)\s*([0-9][0-9,]*(?:\.[0-9]+)?)/i, code: 'USD' },
    { re: /\b(?:A\$|AU\$)\s*([0-9][0-9,]*(?:\.[0-9]+)?)/i, code: 'AUD' },
    { re: /\b(?:C\$|CA\$)\s*([0-9][0-9,]*(?:\.[0-9]+)?)/i, code: 'CAD' },
    { re: /\bRM\s*([0-9][0-9,]*(?:\.[0-9]+)?)/i, code: 'MYR' },
    { re: /\bRp\.?\s*([0-9][0-9,]*(?:\.[0-9]+)?)/i, code: 'IDR' },
    { re: /€\s*([0-9][0-9,]*(?:\.[0-9]+)?)/, code: 'EUR' },
    { re: /£\s*([0-9][0-9,]*(?:\.[0-9]+)?)/, code: 'GBP' },
    { re: /¥\s*([0-9][0-9,]*(?:\.[0-9]+)?)/, code: 'JPY' },
    { re: /₩\s*([0-9][0-9,]*(?:\.[0-9]+)?)/, code: 'KRW' },
    { re: /₹\s*([0-9][0-9,]*(?:\.[0-9]+)?)/, code: 'INR' },
    { re: /฿\s*([0-9][0-9,]*(?:\.[0-9]+)?)/, code: 'THB' },
    { re: /₱\s*([0-9][0-9,]*(?:\.[0-9]+)?)/, code: 'PHP' },
    { re: /₫\s*([0-9][0-9,]*(?:\.[0-9]+)?)/, code: 'VND' },
    { re: /\$\s*([0-9][0-9,]*(?:\.[0-9]+)?)/, code: '$' }
  ];

  const ISO_CODES = App.CURRENCIES.map((c) => c.code);
  const ISO_BEFORE_RE = new RegExp(`\\b(${ISO_CODES.join('|')})\\s*([0-9][0-9,]*(?:\\.[0-9]+)?)\\b`, 'i');
  const ISO_AFTER_RE = new RegExp(`\\b([0-9][0-9,]*(?:\\.[0-9]+)?)\\s*(${ISO_CODES.join('|')})\\b`, 'i');
  const PLAIN_NUM_GLOBAL_RE = /(?:^|\s)([0-9][0-9,]*(?:\.[0-9]{1,2})?)(?=\s|$)/g;

  const PAYMENT_MAP = {
    cash: 'Cash',
    card: 'Card',
    credit: 'Card',
    debit: 'Card',
    visa: 'Card',
    mastercard: 'Card',
    amex: 'Card',
    wallet: 'Digital Wallet',
    applepay: 'Digital Wallet',
    googlepay: 'Digital Wallet',
    paynow: 'Digital Wallet',
    paylah: 'Digital Wallet',
    grabpay: 'Digital Wallet',
    bank: 'Bank Transfer',
    transfer: 'Bank Transfer'
  };

  const DOLLAR_CURRENCIES = new Set(['USD', 'SGD', 'AUD', 'CAD', 'HKD', 'NZD', 'TWD']);

  function guessCategory(text, categories) {
    const lower = (text || '').toLowerCase();
    // Match custom category names directly first
    for (const cat of categories || []) {
      if (cat.deletedAt) continue;
      if (lower.includes(cat.name.toLowerCase())) {
        return cat.id;
      }
    }
    for (const [catId, words] of Object.entries(App.CATEGORY_KEYWORDS)) {
      for (const word of words) {
        if (lower.includes(word)) {
          return catId;
        }
      }
    }
    return null;
  }

  function parseQuickNote(rawInput, { baseCurrency = 'USD', categories = [] } = {}) {
    let text = String(rawInput || '').trim();
    if (!text) return null;

    const result = {
      amount: null,
      currency: null,
      note: '',
      categoryId: null,
      date: null,
      tags: [],
      paymentMethod: null
    };

    // 1. Extract #tags
    const tags = [];
    text = text.replace(/#([a-zA-Z0-9_-]+)/g, (_, tag) => {
      tags.push(tag.toLowerCase());
      return ' ';
    });
    result.tags = Array.from(new Set(tags));

    // 2. Extract @payment method
    text = text.replace(/@([a-zA-Z0-9_-]+)/g, (match, token) => {
      const mapped = PAYMENT_MAP[token.toLowerCase()];
      if (mapped) {
        result.paymentMethod = mapped;
        return ' ';
      }
      return match;
    });

    // 3. Extract simple date keywords (yesterday / today / YYYY-MM-DD)
    const isoMatch = text.match(/\b(\d{4}-\d{2}-\d{2})\b/);
    if (isoMatch) {
      result.date = isoMatch[1];
      text = text.replace(isoMatch[0], ' ');
    } else if (/\byesterday\b/i.test(text)) {
      result.date = App.offsetDateISO(-1);
      text = text.replace(/\byesterday\b/i, ' ');
    } else if (/\btoday\b/i.test(text)) {
      result.date = App.todayISO();
      text = text.replace(/\btoday\b/i, ' ');
    }

    // 4. Extract currency + amount
    let matchedAmount = false;

    for (const pat of SYMBOL_PATTERNS) {
      const m = text.match(pat.re);
      if (m) {
        const val = parseFloat(m[1].replace(/,/g, ''));
        if (!isNaN(val) && val > 0) {
          result.amount = val;
          result.currency = pat.code === '$'
            ? (DOLLAR_CURRENCIES.has(baseCurrency) ? baseCurrency : 'USD')
            : pat.code;
          text = text.replace(m[0], ' ');
          matchedAmount = true;
          break;
        }
      }
    }

    if (!matchedAmount) {
      const mBefore = text.match(ISO_BEFORE_RE);
      if (mBefore) {
        const val = parseFloat(mBefore[2].replace(/,/g, ''));
        if (!isNaN(val) && val > 0) {
          result.currency = mBefore[1].toUpperCase();
          result.amount = val;
          text = text.replace(mBefore[0], ' ');
          matchedAmount = true;
        }
      }
    }

    if (!matchedAmount) {
      const mAfter = text.match(ISO_AFTER_RE);
      if (mAfter) {
        const val = parseFloat(mAfter[1].replace(/,/g, ''));
        if (!isNaN(val) && val > 0) {
          result.amount = val;
          result.currency = mAfter[2].toUpperCase();
          text = text.replace(mAfter[0], ' ');
          matchedAmount = true;
        }
      }
    }

    if (!matchedAmount) {
      const candidates = [];
      let m;
      PLAIN_NUM_GLOBAL_RE.lastIndex = 0;
      while ((m = PLAIN_NUM_GLOBAL_RE.exec(text)) !== null) {
        const val = parseFloat(m[1].replace(/,/g, ''));
        if (!isNaN(val) && val > 0) {
          candidates.push({
            raw: m[0],
            token: m[1],
            val,
            index: m.index,
            hasDecimal: m[1].includes('.')
          });
        }
      }
      if (candidates.length > 0) {
        // Prefer the last decimal number (e.g. "2 coffees 9.50" -> 9.50), else last standalone number
        const decimalCandidates = candidates.filter((c) => c.hasDecimal);
        const chosen = decimalCandidates.length
          ? decimalCandidates[decimalCandidates.length - 1]
          : candidates[candidates.length - 1];
        result.amount = chosen.val;
        result.currency = baseCurrency;
        text = text.slice(0, chosen.index) + ' ' + text.slice(chosen.index + chosen.raw.length);
        matchedAmount = true;
      }
    }

    // 5. Remaining text is the Note / Merchant
    result.note = text.replace(/\s+/g, ' ').replace(/^[-–—:,\s]+|[-–—:,\s]+$/g, '').trim();

    // 6. Auto-suggest category from note + tags
    result.categoryId = guessCategory(`${result.note} ${result.tags.join(' ')}`, categories);

    return result;
  }

  App.Parser = {
    parseQuickNote,
    guessCategory
  };
})();
