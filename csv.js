/* CSVプレビュー: pure parser. No network, storage, or HTML injection. */
(function (root) {
  'use strict';
  function detectDelimiter(text) {
    // Count delimiters in the first LOGICAL record, not the first physical
    // line: a quoted header cell may legitimately contain CR/LF.
    let quoted = false, commas = 0, tabs = 0;
    for (let i = 0; i < text.length; i++) {
      const ch = text[i];
      if (ch === '"') {
        if (quoted && text[i + 1] === '"') i++;
        else quoted = !quoted;
      } else if (!quoted) {
        if (ch === '\n' || ch === '\r') break;
        if (ch === ',') commas++;
        if (ch === '\t') tabs++;
      }
    }
    return tabs > commas ? '\t' : ',';
  }
  function parseDelimited(raw, maxRows = 201) {
    if (typeof raw !== 'string') throw new TypeError('テキストを指定してください');
    const text = raw.replace(/^\uFEFF/, '');
    const sep = detectDelimiter(text);
    const rows = [];
    let row = [], cell = '', state = 0, truncated = false;
    // states: 0=field start, 1=unquoted, 2=quoted, 3=after quote
    function field() { row.push(cell); cell = ''; state = 0; if (row.length > 50) throw new Error('51列以上のCSVは非対応です'); }
    function finish() { field(); rows.push(row); row = []; if (rows.length > maxRows) truncated = true; }
    for (let i = 0; i < text.length && !truncated; i++) {
      const c = text[i];
      if (state === 2) {
        if (c === '"' && text[i + 1] === '"') { cell += '"'; i++; }
        else if (c === '"') state = 3;
        else cell += c;
      } else if (c === sep) {
        field();
      } else if (c === '\r' || c === '\n') {
        if (c === '\r' && text[i + 1] === '\n') i++;
        finish();
      } else if (state === 0 && c === '"') {
        state = 2;
      } else if (state === 3) {
        throw new Error('引用符の直後に余分な文字があります');
      } else if (c === '"') {
        throw new Error('引用符はフィールド先頭のみ使用できます');
      } else {
        cell += c; state = 1;
      }
    }
    if (!truncated) {
      if (state === 2) throw new Error('引用符が閉じられていません');
      if (state !== 0 || cell || row.length) finish();
    }
    return { rows: rows.slice(0, maxRows), truncated, delimiter: sep };
  }
  function filterRecords(records, query, columnIndex = null) {
    if (!Array.isArray(records)) throw new TypeError('行の配列が必要です');
    if (columnIndex !== null && (!Number.isInteger(columnIndex) || columnIndex < 0 || columnIndex >= 50)) {
      throw new TypeError('検索する列が不正です');
    }
    const tokens = String(query ?? '').normalize('NFKC').toLocaleLowerCase().trim().split(/\s+/u).filter(Boolean);
    if (!tokens.length) return records.slice();
    return records.filter(row => {
      if (!Array.isArray(row)) throw new TypeError('行の形式が不正です');
      const value = columnIndex === null ? row.join(' ') : String(row[columnIndex] ?? '');
      const text = value.normalize('NFKC').toLocaleLowerCase();
      return tokens.every(token => text.includes(token));
    });
  }
  // Stable, locale-aware sorting for the previewed rows only.
  // Empty cells stay at the end in both directions; source data is unchanged.
  function sortRecords(records, columnIndex, direction = 'asc') {
    if (!Array.isArray(records) || !Number.isInteger(columnIndex) ||
        columnIndex < 0 || columnIndex >= 50 || !['asc', 'desc'].includes(direction)) {
      throw new TypeError('並べ替え条件が不正です');
    }
    const collator = new Intl.Collator('ja', { numeric: true, sensitivity: 'base' });
    const sign = direction === 'desc' ? -1 : 1;
    const numericPattern = /^[+-]?(?:[0-9]+(?:\.[0-9]*)?|\.[0-9]+)(?:[eE][+-]?[0-9]+)?$/;
    function decimal(value) {
      if (!/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$/.test(value)) return null;
      const negative = value.startsWith('-');
      const digits = value.replace(/^[+-]/, '').split('.');
      const scale = (digits[1] || '').length;
      if (scale > 100) return null;
      const coefficient = BigInt(digits.join('')) * (negative ? -1n : 1n);
      return { coefficient, scale };
    }
    return records.map((row, index) => {
      if (!Array.isArray(row)) throw new TypeError('行の形式が不正です');
      const value = String(row[columnIndex] ?? '').trim();
      const number = numericPattern.test(value) ? Number(value) : NaN;
      return { row, index, value, number, decimal: decimal(value) };
    }).sort((a, b) => {
      if (!a.value && b.value) return 1;
      if (a.value && !b.value) return -1;
      // Signed integers, decimals and scientific notation sort by their
      // actual value. Natural-language/mixed columns keep Japanese collation.
      const numeric = Number.isFinite(a.number) && Number.isFinite(b.number);
      const exactDecimals = a.decimal !== null && b.decimal !== null;
      const difference = (exactDecimals
        ? (() => {
            const scale = Math.max(a.decimal.scale, b.decimal.scale);
            const left = a.decimal.coefficient * 10n ** BigInt(scale - a.decimal.scale);
            const right = b.decimal.coefficient * 10n ** BigInt(scale - b.decimal.scale);
            return left < right ? -1 : left > right ? 1 : 0;
          })()
        : numeric ? (a.number < b.number ? -1 : a.number > b.number ? 1 : 0)
        : collator.compare(a.value, b.value)) * sign;
      return difference || a.index - b.index;
    }).map(entry => entry.row);
  }
  // Count empty cells in the currently displayed rows; no data leaves the device.
  function columnStats(headers, records) {
    if (!Array.isArray(headers) || !Array.isArray(records) || !headers.length || headers.length > 50) {
      throw new TypeError('列見出しと行の配列が必要です');
    }
    return headers.map((name, index) => {
      let blank = 0;
      for (const row of records) {
        if (!Array.isArray(row) || row.length > headers.length) throw new Error('列数が不正です');
        if (String(row[index] ?? '').trim() === '') blank++;
      }
      return { name: String(name), blank, filled: records.length - blank };
    });
  }
  // Keep only rows with missing or whitespace-only cells, including short rows.
  function filterIncompleteRows(headers, records) {
    if (!Array.isArray(headers) || !Array.isArray(records) || !headers.length || headers.length > 50) {
      throw new TypeError('列見出しと行の配列が必要です');
    }
    return records.filter(row => {
      if (!Array.isArray(row) || row.length > headers.length) throw new Error('列数が不正です');
      return headers.some((_, index) => String(row[index] ?? '').trim() === '');
    });
  }
  // Show all occurrences of exact duplicate rows within the loaded preview.
  // Comparison includes missing trailing cells as blanks, and does not mutate input.
  function filterDuplicateRows(headers, records) {
    if (!Array.isArray(headers) || !Array.isArray(records) || !headers.length || headers.length > 50) {
      throw new TypeError('列見出しと行の配列が必要です');
    }
    const keys = records.map(row => {
      if (!Array.isArray(row) || row.length > headers.length) throw new Error('列数が不正です');
      return JSON.stringify(headers.map((_, index) => String(row[index] ?? '')));
    });
    const counts = new Map();
    for (const key of keys) counts.set(key, (counts.get(key) || 0) + 1);
    return records.filter((_, index) => counts.get(keys[index]) > 1);
  }
  // Keep the first occurrence of each exact row. The source and order are unchanged.
  // Missing trailing cells compare as empty, matching duplicate-row filtering.
  function dedupeRecords(headers, records) {
    if (!Array.isArray(headers) || !Array.isArray(records) || !headers.length || headers.length > 50) {
      throw new TypeError('列見出しと行の配列が必要です');
    }
    const seen = new Set();
    return records.filter(row => {
      if (!Array.isArray(row) || row.length > headers.length) throw new Error('列数が不正です');
      const key = JSON.stringify(headers.map((_, index) => String(row[index] ?? '')));
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
  }
  // Validate CSV structure before rendering. Never silently discard extra cells.
  function auditStructure(headers, records) {
    if (!Array.isArray(headers) || !headers.length || headers.length > 50 || !Array.isArray(records))
      throw new TypeError('見出しと行の配列が必要です');
    const seen = new Set();
    let emptyHeaders = 0, duplicateHeaders = 0;
    for (const header of headers) {
      const name = String(header ?? '').normalize('NFKC').trim().toLocaleLowerCase();
      if (!name) emptyHeaders++;
      else if (seen.has(name)) duplicateHeaders++;
      else seen.add(name);
    }
    let shortRows = 0, extraRows = 0, firstExtraRow = null;
    records.forEach((row, index) => {
      if (!Array.isArray(row)) throw new TypeError('行の形式が不正です');
      if (row.length < headers.length) shortRows++;
      if (row.length > headers.length) {
        extraRows++;
        if (firstExtraRow === null) firstExtraRow = index + 2;
      }
    });
    return { emptyHeaders, duplicateHeaders, shortRows, extraRows, firstExtraRow };
  }
  // Export only visible records; neutralize spreadsheet formulas on export.
  // Original in-memory data remains unchanged.
  function serializeCsv(headers, records) {
    if (!Array.isArray(headers) || !Array.isArray(records)) throw new TypeError('表の配列が必要です');
    if (!headers.length || headers.length > 50) throw new Error('列数が不正です');
    function cell(value) {
      let text = String(value ?? '');
      // Some spreadsheet importers ignore leading Unicode format/combining
      // characters and normalize compatibility symbols before formula parsing.
      let offset = 0;
      while (offset < text.length && (text[offset].trim() === '' || /[\p{Cc}\p{Cf}\p{Mn}\p{Me}]/u.test(text[offset]))) offset++;
      const visible = text.slice(offset).normalize('NFKC');
      const numeric = /^[+-]?(?:[0-9]+(?:\.[0-9]*)?|\.[0-9]+)(?:[eE][+-]?[0-9]+)?$/.test(visible);
      if (/^[=+\-@]/.test(visible) && !numeric) text = "'" + text;
      return '"' + text.replace(/"/g, '""') + '"';
    }
    const lines = [headers.map(cell).join(',')];
    for (const row of records) {
      if (!Array.isArray(row) || row.length > headers.length) throw new Error('列数が不正です');
      lines.push(headers.map((_, i) => cell(row[i] ?? '')).join(','));
    }
    return '\uFEFF' + lines.join('\r\n') + '\r\n';
  }
  const api = { parseDelimited, detectDelimiter, filterRecords, sortRecords, filterIncompleteRows, filterDuplicateRows, dedupeRecords, serializeCsv, columnStats, auditStructure };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.CsvPreview = api;
})(typeof window !== 'undefined' ? window : globalThis);
