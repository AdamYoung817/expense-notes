(function () {
  const App = (window.ExpenseApp = window.ExpenseApp || {});

  function downloadBlob(blob, filename) {
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    setTimeout(() => {
      document.body.removeChild(a);
      URL.revokeObjectURL(url);
    }, 300);
  }

  // ---------- CSV Export (UTF-8 with BOM for Excel compatibility) ----------
  function csvCell(val) {
    let s = String(val == null ? '' : val);
    // Neutralize Excel formula injection if user note begins with =, +, -, @
    if (/^[=+\-@\t\r]/.test(s)) {
      s = `'${s}`;
    }
    if (/[",\r\n]/.test(s)) {
      return `"${s.replace(/"/g, '""')}"`;
    }
    return s;
  }

  function exportCSV(expenses, { categoriesMap, baseCurrency, ratesUSD, filename }) {
    const headers = [
      'Date',
      'Note',
      'Category',
      'Amount',
      'Currency',
      'Exchange Rate',
      `Amount (${baseCurrency})`,
      'Payment Method',
      'Tags',
      'Details',
      'Receipts'
    ];

    const rows = [headers.map(csvCell).join(',')];
    for (const e of expenses) {
      const cat = categoriesMap.get(e.categoryId);
      const baseAmt = App.Currency.expenseInBase(e, baseCurrency, ratesUSD);
      const rate =
        e.currency === baseCurrency
          ? 1
          : e.baseCurrencySnapshot === baseCurrency && e.rateToBase
          ? e.rateToBase
          : App.Currency.getExchangeRate(e.currency, baseCurrency, ratesUSD);

      rows.push(
        [
          e.date,
          e.note,
          cat ? cat.name : e.categoryId,
          Number(e.amount || 0).toFixed(App.Currency.getCurrencyInfo(e.currency).decimals),
          e.currency,
          Number(rate).toFixed(6),
          Number(baseAmt).toFixed(App.Currency.getCurrencyInfo(baseCurrency).decimals),
          e.paymentMethod || '',
          (e.tags || []).map((t) => `#${t}`).join(' '),
          e.details || '',
          (e.receiptIds || []).length
        ]
          .map(csvCell)
          .join(',')
      );
    }

    const bom = '\uFEFF';
    const blob = new Blob([bom + rows.join('\r\n')], { type: 'text/csv;charset=utf-8;' });
    downloadBlob(blob, filename || `expense-notes-${App.todayISO()}.csv`);
  }

  // ---------- Genuine Multi-Sheet Excel (.xlsx) Generator (Zero Dependencies) ----------
  const CRC_TABLE = (() => {
    const t = new Uint32Array(256);
    for (let n = 0; n < 256; n++) {
      let c = n;
      for (let k = 0; k < 8; k++) {
        c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      }
      t[n] = c >>> 0;
    }
    return t;
  })();

  function crc32(bytes) {
    let crc = 0xffffffff;
    for (let i = 0; i < bytes.length; i++) {
      crc = CRC_TABLE[(crc ^ bytes[i]) & 0xff] ^ (crc >>> 8);
    }
    return (crc ^ 0xffffffff) >>> 0;
  }

  function buildZip(entries) {
    const encoder = new TextEncoder();
    const localParts = [];
    const centralParts = [];
    let offset = 0;

    for (const entry of entries) {
      const nameBytes = encoder.encode(entry.name);
      const dataBytes = typeof entry.content === 'string' ? encoder.encode(entry.content) : entry.content;
      const crc = crc32(dataBytes);

      const local = new Uint8Array(30 + nameBytes.length);
      const lv = new DataView(local.buffer);
      lv.setUint32(0, 0x04034b50, true);
      lv.setUint16(4, 20, true); // version needed
      lv.setUint16(6, 0x0800, true); // UTF-8 flag
      lv.setUint16(8, 0, true); // STORE (no compression)
      lv.setUint16(10, 0, true); // mod time
      lv.setUint16(12, 0x5821, true); // mod date
      lv.setUint32(14, crc, true);
      lv.setUint32(18, dataBytes.length, true);
      lv.setUint32(22, dataBytes.length, true);
      lv.setUint16(26, nameBytes.length, true);
      lv.setUint16(28, 0, true);
      local.set(nameBytes, 30);

      localParts.push(local, dataBytes);

      const central = new Uint8Array(46 + nameBytes.length);
      const cv = new DataView(central.buffer);
      cv.setUint32(0, 0x02014b50, true);
      cv.setUint16(4, 20, true);
      cv.setUint16(6, 20, true);
      cv.setUint16(8, 0x0800, true);
      cv.setUint16(10, 0, true);
      cv.setUint16(12, 0, true);
      cv.setUint16(14, 0x5821, true);
      cv.setUint32(16, crc, true);
      cv.setUint32(20, dataBytes.length, true);
      cv.setUint32(24, dataBytes.length, true);
      cv.setUint16(28, nameBytes.length, true);
      cv.setUint16(30, 0, true);
      cv.setUint16(32, 0, true);
      cv.setUint16(34, 0, true);
      cv.setUint16(36, 0, true);
      cv.setUint32(38, 0, true);
      cv.setUint32(42, offset, true);
      central.set(nameBytes, 46);
      centralParts.push(central);

      offset += local.length + dataBytes.length;
    }

    const centralSize = centralParts.reduce((s, p) => s + p.length, 0);
    const eocd = new Uint8Array(22);
    const ev = new DataView(eocd.buffer);
    ev.setUint32(0, 0x06054b50, true);
    ev.setUint16(4, 0, true);
    ev.setUint16(6, 0, true);
    ev.setUint16(8, entries.length, true);
    ev.setUint16(10, entries.length, true);
    ev.setUint32(12, centralSize, true);
    ev.setUint32(16, offset, true);
    ev.setUint16(20, 0, true);

    return new Blob([...localParts, ...centralParts, eocd], {
      type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
    });
  }

  function xmlEscape(str) {
    return String(str == null ? '' : str)
      .replace(/[\x00-\x08\x0B\x0C\x0E-\x1F]/g, '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function colLetter(idx) {
    let s = '';
    let n = idx + 1;
    while (n > 0) {
      const rem = (n - 1) % 26;
      s = String.fromCharCode(65 + rem) + s;
      n = Math.floor((n - 1) / 26);
    }
    return s;
  }

  function buildWorksheetXml(rows, colWidths, intCols = new Set()) {
    const colsXml = colWidths
      .map((w, i) => `<col min="${i + 1}" max="${i + 1}" width="${w}" customWidth="1"/>`)
      .join('');

    const rowsXml = rows
      .map((row, rIdx) => {
        const rNum = rIdx + 1;
        const cells = row
          .map((cell, cIdx) => {
            const ref = `${colLetter(cIdx)}${rNum}`;
            const isHeader = rIdx === 0;
            if (typeof cell === 'number' && isFinite(cell)) {
              const style = isHeader ? 1 : intCols.has(cIdx) ? 3 : 2;
              return `<c r="${ref}" t="n" s="${style}"><v>${cell}</v></c>`;
            }
            const style = isHeader ? 1 : 0;
            return `<c r="${ref}" t="inlineStr" s="${style}"><is><t>${xmlEscape(cell)}</t></is></c>`;
          })
          .join('');
        return `<row r="${rNum}">${cells}</row>`;
      })
      .join('');

    return (
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
      `<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">` +
      `<cols>${colsXml}</cols>` +
      `<sheetData>${rowsXml}</sheetData>` +
      `</worksheet>`
    );
  }

  function buildExcelWorkbookBlob(expenses, { categoriesMap, budgets, selectedMonth, baseCurrency, ratesUSD }) {
    // Sheet 1: Expenses
    const sheet1Rows = [
      ['Date', 'Note', 'Category', 'Original Amount', 'Currency', `Amount (${baseCurrency})`, 'Payment Method', 'Tags', 'Details', 'Receipts']
    ];
    for (const e of expenses) {
      const cat = categoriesMap.get(e.categoryId);
      const baseAmt = Number(App.Currency.expenseInBase(e, baseCurrency, ratesUSD).toFixed(2));
      sheet1Rows.push([
        e.date || '',
        e.note || '',
        cat ? cat.name : e.categoryId || '',
        Number(e.amount || 0),
        e.currency || baseCurrency,
        baseAmt,
        e.paymentMethod || '',
        (e.tags || []).map((t) => `#${t}`).join(' '),
        e.details || '',
        (e.receiptIds || []).length
      ]);
    }

    // Sheet 2: Monthly Summary
    const monthTotals = new Map();
    for (const e of expenses) {
      const ym = App.monthKeyFromDate(e.date);
      const cur = monthTotals.get(ym) || { count: 0, total: 0, receipts: 0 };
      cur.count += 1;
      cur.total += App.Currency.expenseInBase(e, baseCurrency, ratesUSD);
      cur.receipts += (e.receiptIds || []).length;
      monthTotals.set(ym, cur);
    }
    const sheet2Rows = [['Month', 'Entries', `Total (${baseCurrency})`, `Avg per Entry (${baseCurrency})`, 'Receipts Attached']];
    Array.from(monthTotals.entries())
      .sort((a, b) => b[0].localeCompare(a[0]))
      .forEach(([ym, st]) => {
        sheet2Rows.push([
          ym,
          st.count,
          Number(st.total.toFixed(2)),
          Number((st.count ? st.total / st.count : 0).toFixed(2)),
          st.receipts
        ]);
      });

    // Sheet 3: Categories & Budgets
    const catMonth = new Map();
    const catAll = new Map();
    for (const e of expenses) {
      const amt = App.Currency.expenseInBase(e, baseCurrency, ratesUSD);
      catAll.set(e.categoryId, (catAll.get(e.categoryId) || 0) + amt);
      if (App.monthKeyFromDate(e.date) === selectedMonth) {
        catMonth.set(e.categoryId, (catMonth.get(e.categoryId) || 0) + amt);
      }
    }
    const budgetMap = new Map((budgets || []).filter((b) => !b.deletedAt).map((b) => [b.categoryId, Number(b.limit || 0)]));
    const sheet3Rows = [
      ['Category', `Spent (${selectedMonth})`, `Monthly Budget (${baseCurrency})`, 'Remaining / Overage', `All-Time Total (${baseCurrency})`]
    ];
    categoriesMap.forEach((cat, id) => {
      if (cat.deletedAt) return;
      const mSpent = Number((catMonth.get(id) || 0).toFixed(2));
      const allSpent = Number((catAll.get(id) || 0).toFixed(2));
      const lim = budgetMap.get(id) || 0;
      if (mSpent > 0 || allSpent > 0 || lim > 0) {
        sheet3Rows.push([
          cat.name,
          mSpent,
          lim > 0 ? lim : '',
          lim > 0 ? Number((lim - mSpent).toFixed(2)) : '',
          allSpent
        ]);
      }
    });

    const sheet1Xml = buildWorksheetXml(sheet1Rows, [13, 30, 18, 15, 10, 16, 16, 20, 30, 10], new Set([9]));
    const sheet2Xml = buildWorksheetXml(sheet2Rows, [14, 12, 18, 22, 18], new Set([1, 4]));
    const sheet3Xml = buildWorksheetXml(sheet3Rows, [22, 18, 22, 20, 20]);

    const contentTypes =
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
      `<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">` +
      `<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>` +
      `<Default Extension="xml" ContentType="application/xml"/>` +
      `<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>` +
      `<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>` +
      `<Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>` +
      `<Override PartName="/xl/worksheets/sheet2.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>` +
      `<Override PartName="/xl/worksheets/sheet3.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>` +
      `</Types>`;

    const rootRels =
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
      `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">` +
      `<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>` +
      `</Relationships>`;

    const wbXml =
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
      `<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">` +
      `<sheets>` +
      `<sheet name="Expenses" sheetId="1" r:id="rId1"/>` +
      `<sheet name="Monthly Summary" sheetId="2" r:id="rId2"/>` +
      `<sheet name="Categories &amp; Budgets" sheetId="3" r:id="rId3"/>` +
      `</sheets>` +
      `</workbook>`;

    const wbRels =
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
      `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">` +
      `<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>` +
      `<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet2.xml"/>` +
      `<Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet3.xml"/>` +
      `<Relationship Id="rId4" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>` +
      `</Relationships>`;

    const stylesXml =
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
      `<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">` +
      `<fonts count="2">` +
      `<font><sz val="11"/><name val="Calibri"/></font>` +
      `<font><b/><sz val="11"/><color rgb="FFFFFFFF"/><name val="Calibri"/></font>` +
      `</fonts>` +
      `<fills count="3">` +
      `<fill><patternFill patternType="none"/></fill>` +
      `<fill><patternFill patternType="gray125"/></fill>` +
      `<fill><patternFill patternType="solid"><fgColor rgb="FF0F766E"/><bgColor indexed="64"/></patternFill></fill>` +
      `</fills>` +
      `<borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>` +
      `<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>` +
      `<cellXfs count="4">` +
      `<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>` +
      `<xf numFmtId="0" fontId="1" fillId="2" borderId="0" xfId="0" applyFont="1" applyFill="1"/>` +
      `<xf numFmtId="4" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>` +
      `<xf numFmtId="3" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>` +
      `</cellXfs>` +
      `</styleSheet>`;

    return buildZip([
      { name: '[Content_Types].xml', content: contentTypes },
      { name: '_rels/.rels', content: rootRels },
      { name: 'xl/workbook.xml', content: wbXml },
      { name: 'xl/_rels/workbook.xml.rels', content: wbRels },
      { name: 'xl/styles.xml', content: stylesXml },
      { name: 'xl/worksheets/sheet1.xml', content: sheet1Xml },
      { name: 'xl/worksheets/sheet2.xml', content: sheet2Xml },
      { name: 'xl/worksheets/sheet3.xml', content: sheet3Xml }
    ]);
  }

  function exportExcel(expenses, ctx) {
    const blob = buildExcelWorkbookBlob(expenses, ctx);
    downloadBlob(blob, ctx.filename || `expense-notes-${App.todayISO()}.xlsx`);
  }

  // ---------- RFC 4180 CSV Import ----------
  function parseCSV(text) {
    const clean = String(text || '').replace(/^\uFEFF/, '');
    const rows = [];
    let row = [];
    let field = '';
    let inQuotes = false;

    for (let i = 0; i < clean.length; i++) {
      const ch = clean[i];
      if (inQuotes) {
        if (ch === '"') {
          if (clean[i + 1] === '"') {
            field += '"';
            i++;
          } else {
            inQuotes = false;
          }
        } else {
          field += ch;
        }
      } else {
        if (ch === '"') {
          inQuotes = true;
        } else if (ch === ',') {
          row.push(field.trim());
          field = '';
        } else if (ch === '\r') {
          if (clean[i + 1] === '\n') i++;
          row.push(field.trim());
          if (row.some(Boolean)) rows.push(row);
          row = [];
          field = '';
        } else if (ch === '\n') {
          row.push(field.trim());
          if (row.some(Boolean)) rows.push(row);
          row = [];
          field = '';
        } else {
          field += ch;
        }
      }
    }
    row.push(field.trim());
    if (row.some(Boolean)) rows.push(row);
    return rows;
  }

  function parseImportedCSVExpenses(text, { categories, baseCurrency, ratesUSD }) {
    const rows = parseCSV(text);
    if (rows.length < 2) throw new Error('CSV file needs a header row and at least one data row.');

    const headers = rows[0].map((h) => h.toLowerCase().trim());
    const findCol = (names) => headers.findIndex((h) => names.some((n) => h === n || h.includes(n)));

    const iDate = findCol(['date', 'day', 'time']);
    const iNote = findCol(['note', 'description', 'merchant', 'title', 'item', 'memo']);
    const iAmount = findCol(['original amount', 'amount', 'cost', 'price', 'total', 'spent']);
    const iCurr = findCol(['currency', 'curr']);
    const iCat = findCol(['category', 'type', 'group']);
    const iPay = findCol(['payment', 'method', 'account']);
    const iTags = findCol(['tag']);
    const iDetails = findCol(['detail', 'comment', 'remarks']);

    if (iAmount === -1) {
      throw new Error('Could not find an "Amount" column in your CSV.');
    }

    const catByName = new Map(categories.filter((c) => !c.deletedAt).map((c) => [c.name.toLowerCase(), c.id]));
    const validCurrencies = new Set(App.CURRENCIES.map((c) => c.code));
    const imported = [];
    const now = Date.now();

    for (let r = 1; r < rows.length; r++) {
      const cols = rows[r];
      const rawAmt = String(cols[iAmount] || '').replace(/[^0-9.\-]/g, '');
      const amount = Math.abs(parseFloat(rawAmt));
      if (!amount || isNaN(amount)) continue;

      let dateStr = iDate >= 0 ? cols[iDate] : '';
      if (!/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) {
        const parsed = new Date(dateStr);
        if (!isNaN(parsed.getTime())) {
          dateStr = `${parsed.getFullYear()}-${String(parsed.getMonth() + 1).padStart(2, '0')}-${String(parsed.getDate()).padStart(2, '0')}`;
        } else {
          dateStr = App.todayISO();
        }
      }

      const note = (iNote >= 0 && cols[iNote]) || 'Imported expense';
      const rawCurr = iCurr >= 0 ? String(cols[iCurr] || '').toUpperCase().trim() : '';
      const currency = validCurrencies.has(rawCurr) ? rawCurr : baseCurrency;

      const rawCat = iCat >= 0 ? String(cols[iCat] || '').toLowerCase().trim() : '';
      const categoryId =
        catByName.get(rawCat) ||
        App.Parser.guessCategory(`${note} ${rawCat}`, categories) ||
        'other';

      const rateToBase = App.Currency.getExchangeRate(currency, baseCurrency, ratesUSD);

      imported.push({
        id: App.uid('exp'),
        date: dateStr,
        note: note.replace(/^'/, ''),
        details: iDetails >= 0 ? (cols[iDetails] || '').replace(/^'/, '') : '',
        amount,
        currency,
        baseCurrencySnapshot: baseCurrency,
        rateToBase,
        categoryId,
        paymentMethod: (iPay >= 0 && cols[iPay]) || 'Card',
        tags: iTags >= 0 ? App.parseTags(cols[iTags]) : [],
        receiptIds: [],
        createdAt: now + r,
        updatedAt: now + r
      });
    }

    return imported;
  }

  // ---------- JSON Backup ----------
  async function exportJSONBackup(includeReceipts = true) {
    const data = await App.DB.exportDataset({ includeReceipts });
    const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
    downloadBlob(blob, `expense-notes-backup-${App.todayISO()}.json`);
  }

  App.Exporter = {
    exportCSV,
    exportExcel,
    buildExcelWorkbookBlob,
    parseImportedCSVExpenses,
    exportJSONBackup
  };
})();
