(function () {
  const App = (window.ExpenseApp = window.ExpenseApp || {});

  App.DEFAULT_CATEGORIES = [
    { id: 'food', name: 'Food & Dining', icon: '🍽️', color: '#E07A5F' },
    { id: 'groceries', name: 'Groceries', icon: '🛒', color: '#2A9D8F' },
    { id: 'transport', name: 'Transport', icon: '🚇', color: '#3B82F6' },
    { id: 'housing', name: 'Housing & Rent', icon: '🏠', color: '#8B5CF6' },
    { id: 'utilities', name: 'Bills & Utilities', icon: '💡', color: '#F59E0B' },
    { id: 'shopping', name: 'Shopping', icon: '🛍️', color: '#EC4899' },
    { id: 'health', name: 'Health & Medical', icon: '🩺', color: '#10B981' },
    { id: 'entertainment', name: 'Entertainment', icon: '🎬', color: '#6366F1' },
    { id: 'travel', name: 'Travel', icon: '✈️', color: '#06B6D4' },
    { id: 'subscriptions', name: 'Subscriptions', icon: '📱', color: '#F97316' },
    { id: 'work', name: 'Work & Office', icon: '💼', color: '#64748B' },
    { id: 'education', name: 'Education', icon: '📚', color: '#14B8A6' },
    { id: 'other', name: 'Other', icon: '📌', color: '#94A3B8' }
  ];

  App.CURRENCIES = [
    { code: 'USD', symbol: '$', name: 'US Dollar', decimals: 2 },
    { code: 'SGD', symbol: 'S$', name: 'Singapore Dollar', decimals: 2 },
    { code: 'MYR', symbol: 'RM', name: 'Malaysian Ringgit', decimals: 2 },
    { code: 'EUR', symbol: '€', name: 'Euro', decimals: 2 },
    { code: 'GBP', symbol: '£', name: 'British Pound', decimals: 2 },
    { code: 'JPY', symbol: '¥', name: 'Japanese Yen', decimals: 0 },
    { code: 'CNY', symbol: '¥', name: 'Chinese Yuan', decimals: 2 },
    { code: 'HKD', symbol: 'HK$', name: 'Hong Kong Dollar', decimals: 2 },
    { code: 'TWD', symbol: 'NT$', name: 'Taiwan Dollar', decimals: 0 },
    { code: 'KRW', symbol: '₩', name: 'South Korean Won', decimals: 0 },
    { code: 'AUD', symbol: 'A$', name: 'Australian Dollar', decimals: 2 },
    { code: 'CAD', symbol: 'C$', name: 'Canadian Dollar', decimals: 2 },
    { code: 'CHF', symbol: 'CHF', name: 'Swiss Franc', decimals: 2 },
    { code: 'INR', symbol: '₹', name: 'Indian Rupee', decimals: 2 },
    { code: 'THB', symbol: '฿', name: 'Thai Baht', decimals: 2 },
    { code: 'IDR', symbol: 'Rp', name: 'Indonesian Rupiah', decimals: 0 },
    { code: 'VND', symbol: '₫', name: 'Vietnamese Dong', decimals: 0 },
    { code: 'PHP', symbol: '₱', name: 'Philippine Peso', decimals: 2 },
    { code: 'NZD', symbol: 'NZ$', name: 'New Zealand Dollar', decimals: 2 },
    { code: 'AED', symbol: 'AED', name: 'UAE Dirham', decimals: 2 }
  ];

  // Built-in offline fallback rates (units per 1 USD)
  App.DEFAULT_RATES_USD = {
    USD: 1,
    SGD: 1.34,
    MYR: 4.45,
    EUR: 0.92,
    GBP: 0.79,
    JPY: 152,
    CNY: 7.24,
    HKD: 7.78,
    TWD: 32.4,
    KRW: 1380,
    AUD: 1.54,
    CAD: 1.39,
    CHF: 0.88,
    INR: 84.5,
    THB: 34.5,
    IDR: 15800,
    VND: 25300,
    PHP: 58.2,
    NZD: 1.68,
    AED: 3.67
  };

  App.CATEGORY_KEYWORDS = {
    food: [
      'coffee', 'cafe', 'latte', 'tea', 'boba', 'lunch', 'dinner', 'breakfast',
      'brunch', 'ramen', 'sushi', 'pizza', 'burger', 'noodle', 'restaurant',
      'bakery', 'snack', 'drink', 'bar', 'starbucks', 'mcdonald', 'kfc', 'hawker',
      'kopi', 'meal', 'food', 'takeout', 'delivery', 'doordash', 'ubereats', 'foodpanda'
    ],
    groceries: [
      'grocery', 'groceries', 'supermarket', 'market', 'fruit', 'veggie', 'milk',
      'eggs', 'bread', 'fairprice', 'cold storage', 'costco', 'walmart', 'trader',
      'whole foods', 'aldi', 'tesco', 'giant', 'sheng siong', 'donki'
    ],
    transport: [
      'uber', 'grab', 'taxi', 'cab', 'bus', 'mrt', 'subway', 'train', 'metro',
      'gas', 'fuel', 'petrol', 'parking', 'toll', 'erp', 'lyft', 'gojek', 'commute', 'car'
    ],
    housing: ['rent', 'mortgage', 'condo', 'apartment', 'maintenance', 'furniture', 'ikea', 'repair'],
    utilities: ['electric', 'electricity', 'water', 'internet', 'wifi', 'broadband', 'phone bill', 'mobile', 'telco', 'utility', 'gas bill', 'sp group'],
    shopping: ['amazon', 'shopee', 'lazada', 'clothes', 'shirt', 'shoes', 'uniqlo', 'zara', 'electronics', 'gadget', 'mall', 'gift', 'shop'],
    health: ['pharmacy', 'doctor', 'clinic', 'dental', 'dentist', 'hospital', 'medicine', 'vitamin', 'gym', 'fitness', 'workout', 'watsons', 'guardian'],
    entertainment: ['movie', 'cinema', 'concert', 'game', 'steam', 'bowling', 'karaoke', 'museum', 'ticket', 'park'],
    travel: ['flight', 'airline', 'hotel', 'airbnb', 'luggage', 'visa', 'airport', 'resort', 'trip', 'booking'],
    subscriptions: ['netflix', 'spotify', 'icloud', 'youtube', 'chatgpt', 'openai', 'adobe', 'notion', 'prime', 'disney', 'subscription', 'membership'],
    work: ['office', 'stationery', 'coworking', 'domain', 'hosting', 'server', 'software', 'client', 'printing', 'business'],
    education: ['book', 'course', 'udemy', 'coursera', 'tuition', 'class', 'workshop', 'seminar', 'kindle']
  };

  App.DEFAULT_SETTINGS = {
    baseCurrency: 'USD',
    theme: 'auto', // 'auto' | 'light' | 'dark'
    autoSync: true,
    gdriveClientId: '',
    gdriveFolderName: 'ExpenseNotes',
    gdriveFolderId: '',
    gdriveFolderPath: '',
    ratesUSD: Object.assign({}, App.DEFAULT_RATES_USD),
    ratesUpdatedAt: null
  };

  // ---------- Utility Helpers ----------
  App.uid = function (prefix = 'id') {
    if (window.crypto && crypto.randomUUID) {
      return `${prefix}_${crypto.randomUUID().replace(/-/g, '').slice(0, 14)}`;
    }
    return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 9)}`;
  };

  App.todayISO = function () {
    const d = new Date();
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, '0');
    const day = String(d.getDate()).padStart(2, '0');
    return `${y}-${m}-${day}`;
  };

  App.offsetDateISO = function (daysDelta, baseDateISO) {
    const d = baseDateISO ? new Date(baseDateISO + 'T12:00:00') : new Date();
    d.setDate(d.getDate() + daysDelta);
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, '0');
    const day = String(d.getDate()).padStart(2, '0');
    return `${y}-${m}-${day}`;
  };

  App.monthKeyFromDate = function (isoDate) {
    return (isoDate || App.todayISO()).slice(0, 7); // YYYY-MM
  };

  App.shiftMonthKey = function (ym, delta) {
    const [y, m] = ym.split('-').map(Number);
    const d = new Date(y, m - 1 + delta, 1);
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
  };

  App.formatMonthLabel = function (ym) {
    const [y, m] = ym.split('-').map(Number);
    const d = new Date(y, m - 1, 1);
    return d.toLocaleDateString(undefined, { month: 'short', year: 'numeric' });
  };

  App.formatDateHeading = function (isoDate) {
    const today = App.todayISO();
    const yesterday = App.offsetDateISO(-1);
    const d = new Date(isoDate + 'T12:00:00');
    const readable = d.toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' });
    if (isoDate === today) return `Today — ${readable}`;
    if (isoDate === yesterday) return `Yesterday — ${readable}`;
    return readable;
  };

  App.daysInMonth = function (ym) {
    const [y, m] = ym.split('-').map(Number);
    return new Date(y, m, 0).getDate();
  };

  App.escapeHtml = function (str) {
    return String(str == null ? '' : str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  };

  App.parseTags = function (str) {
    if (!str) return [];
    const raw = Array.isArray(str) ? str.join(',') : String(str);
    const seen = new Set();
    const out = [];
    raw
      .split(/[\s,]+/)
      .map((t) => t.replace(/^#+/, '').trim().toLowerCase())
      .filter(Boolean)
      .forEach((t) => {
        if (!seen.has(t)) {
          seen.add(t);
          out.push(t);
        }
      });
    return out;
  };

  App.advanceRecurringDate = function (isoDate, frequency) {
    const [y, m, day] = isoDate.split('-').map(Number);
    const d = new Date(y, m - 1, day, 12, 0, 0);
    switch (frequency) {
      case 'daily':
        d.setDate(d.getDate() + 1);
        break;
      case 'weekly':
        d.setDate(d.getDate() + 7);
        break;
      case 'biweekly':
        d.setDate(d.getDate() + 14);
        break;
      case 'yearly':
        d.setFullYear(d.getFullYear() + 1);
        break;
      case 'monthly':
      default: {
        const targetMonth = d.getMonth() + 1;
        const targetYear = d.getFullYear() + Math.floor(targetMonth / 12);
        const modMonth = targetMonth % 12;
        const maxDay = new Date(targetYear, modMonth + 1, 0).getDate();
        d.setFullYear(targetYear, modMonth, Math.min(day, maxDay));
        break;
      }
    }
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  };
})();
