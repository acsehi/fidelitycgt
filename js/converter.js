// Turns Fidelity lot exports into trades for cgtcalculator.com.
// No DOM access here: this file is loaded by index.html and by the Node tests.
const Converter = (() => {
  const STOCK_NAME = 'MSFT';
  const FIRST_HMRC_MONTH = '2021-01'; // HMRC's service has nothing earlier, so those trades use ECB daily rates.
  const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];

  /** Splits CSV text into rows of fields, honouring quoted fields. */
  function parseCsv(text) {
    const rows = [];
    let row = [];
    let field = '';
    let quoted = false;
    const endRow = () => {
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
    };
    const source = text.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
    for (let i = 0; i < source.length; i++) {
      const c = source[i];
      if (quoted) {
        if (c !== '"') field += c;
        else if (source[i + 1] === '"') { field += '"'; i++; }
        else quoted = false;
      } else if (c === '"') quoted = true;
      else if (c === ',') { row.push(field); field = ''; }
      else if (c === '\n') endRow();
      else field += c;
    }
    if (field !== '' || row.length > 0) endRow();
    return rows;
  }

  /** "Aug-31-2023" or "AUG/31/2023" -> "2023-08-31". Returns null if it is not a real date. */
  function parseDate(text) {
    const match = /^([a-z]{3})[-/](\d{1,2})[-/](\d{4})$/i.exec((text || '').trim());
    if (!match) return null;
    const month = MONTHS.indexOf(match[1].toLowerCase());
    const day = Number(match[2]);
    const date = new Date(Date.UTC(Number(match[3]), month, day));
    if (month < 0 || date.getUTCMonth() !== month || date.getUTCDate() !== day) return null;
    return date.toISOString().slice(0, 10);
  }

  /** Strict decimal parse. Returns null for "-", blanks and anything else that is not a number. */
  function parseNumber(text) {
    const trimmed = (text || '').trim();
    return /^[+-]?(\d+\.?\d*|\.\d+)$/.test(trimmed) ? Number(trimmed) : null;
  }

  // Columns: Date acquired, Quantity, Cost basis, Cost basis/share, ...
  function readOpenLot(row) {
    const acquired = parseDate(row[0]);
    const quantity = parseNumber(row[1]);
    const costPerShare = parseNumber(row[3]);
    if (!acquired || !(quantity > 0) || costPerShare === null) return null;
    return { acquired, quantity, costPerShare };
  }

  // Columns: Date acquired, Quantity, Date sold or transferred, Proceeds, Cost basis, ...
  function readClosedLot(row) {
    const acquired = parseDate(row[0]);
    const quantity = parseNumber(row[1]);
    const sold = parseDate(row[2]);
    const proceeds = parseNumber(row[3]);
    const cost = parseNumber(row[4]);
    if (!acquired || !sold || !(quantity > 0) || proceeds === null || cost === null) return null;
    return { acquired, quantity, sold, proceeds, cost };
  }

  /**
   * Reads one Fidelity export and works out from its header which of the two it is.
   * Rows that look like lots but cannot be read are returned in `skipped`, never dropped silently.
   */
  function readExport(text) {
    const rows = parseCsv(text);

    for (const [first] of rows) {
      const currency = /^The values are displayed in ([A-Z]{3})/.exec(first);
      if (currency && currency[1] !== 'USD') {
        throw new Error(`This file is in ${currency[1]}. Select “Asset currency” in Fidelity and export it again in USD.`);
      }
    }

    const header = rows.find((row) => row[1] === 'Quantity');
    let type = null;
    if (header && header[2] === 'Date sold or transferred') type = 'closed';
    else if (header && header[3] === 'Cost basis/share') type = 'open';
    if (!type) {
      throw new Error('This isn’t a Fidelity “View open lots” or “View closed lots” export.');
    }

    const lots = [];
    const skipped = [];
    rows.forEach((row, index) => {
      if (row.length <= 2 || row[1] === 'Quantity') return;
      const lot = type === 'open' ? readOpenLot(row) : readClosedLot(row);
      if (lot) lots.push(lot);
      else skipped.push({ line: index + 1, text: row.join(',') });
    });
    return { type, lots, skipped };
  }

  /** Lists trades in USD: a buy for each open lot, then a buy and a sell for each closed lot. */
  function toTrades(openLots, closedLots) {
    const trades = openLots.map((lot) => (
      { action: 'B', date: lot.acquired, quantity: lot.quantity, priceUsd: lot.costPerShare }
    ));
    for (const lot of closedLots) {
      trades.push(
        { action: 'B', date: lot.acquired, quantity: lot.quantity, priceUsd: lot.cost / lot.quantity },
        { action: 'S', date: lot.sold, quantity: lot.quantity, priceUsd: lot.proceeds / lot.quantity },
      );
    }
    return trades;
  }

  /** The period whose rate applies to a trade: a month for HMRC rates, a day for ECB rates. */
  function ratePeriod(date) {
    const month = date.slice(0, 7);
    return month >= FIRST_HMRC_MONTH ? month : date;
  }

  const hmrcUrl = (month) =>
    `https://www.trade-tariff.service.gov.uk/api/v2/exchange_rates/files/monthly_xml_${month}.xml`;

  /** Reads USD per £1 from one of HMRC's monthly XML files. */
  function parseHmrcXml(xml) {
    const entries = xml.match(/<exchangeRate>[\s\S]*?<\/exchangeRate>/g) ?? [];
    const usd = entries.find((entry) => /<currencyCode>\s*USD\s*</.test(entry));
    const rate = Number(/<rateNew>\s*([\d.]+)\s*</.exec(usd)?.[1]);
    if (!(rate > 0)) throw new Error('No USD rate in the HMRC file');
    return rate;
  }

  /**
   * Finds the USD per £1 rate for a period, or null if there is none.
   * ECB rates exist for business days only, so other days use the last one before.
   */
  function findRate(period, { hmrc = {}, ecb = {}, manual = {} }) {
    if (manual[period]) return { usdPerGbp: manual[period], source: 'Entered by you' };
    if (period.length === 7) {
      return hmrc[period] ? { usdPerGbp: hmrc[period], source: 'HMRC monthly' } : null;
    }
    const day = new Date(`${period}T00:00:00Z`);
    for (let back = 0; back <= 7; back++) {
      const key = day.toISOString().slice(0, 10);
      if (ecb[key]) {
        return { usdPerGbp: ecb[key], source: back ? `ECB daily (${key})` : 'ECB daily' };
      }
      day.setUTCDate(day.getUTCDate() - 1);
    }
    return null;
  }

  // cgtcalculator.com gets the same text the original Python tool wrote, where a
  // whole-number price still shows a decimal ("150.0").
  const formatPrice = (n) => (Number.isInteger(n) ? n.toFixed(1) : String(n));

  /** Writes the tab-separated trade list. `gbpPerUsd` maps an ISO date to a rate. */
  function toTsv(trades, gbpPerUsd) {
    return trades.map((trade) => {
      const [year, month, day] = trade.date.split('-');
      const price = formatPrice(trade.priceUsd * gbpPerUsd(trade.date));
      return `${[trade.action, `${day}/${month}/${year}`, STOCK_NAME, trade.quantity, price, 0, 0].join('\t')}\r\n`;
    }).join('');
  }

  return { FIRST_HMRC_MONTH, parseCsv, readExport, toTrades, ratePeriod, hmrcUrl, parseHmrcXml, findRate, toTsv };
})();

if (typeof module !== 'undefined') module.exports = Converter;
