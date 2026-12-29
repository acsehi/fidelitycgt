// Page behaviour. Conversion rules live in converter.js.
(() => {
  const byId = (id) => document.getElementById(id);
  const FILE_NAMES = { open: 'View open lots.csv', closed: 'View closed lots.csv' };

  const loaded = { open: null, closed: null }; // Latest parsed export of each type.
  const fetchedRates = {}; // USD per £1 for months newer than hmrc-rates.js, from HMRC.
  const manualRates = {}; // USD per £1 typed in by the user, by period.
  let errors = [];
  let latestUpdate = 0;

  const rateFor = (period) =>
    Converter.findRate(period, { hmrc: { ...HMRC_RATES, ...fetchedRates }, ecb: ECB_RATES, manual: manualRates });

  /** Asks HMRC for a month that isn't built in. On failure the user is asked for the rate instead. */
  async function fetchRate(month) {
    try {
      const response = await fetch(Converter.hmrcUrl(month), { signal: AbortSignal.timeout(10000) });
      if (response.ok) fetchedRates[month] = Converter.parseHmrcXml(await response.text());
    } catch (error) {
      console.warn(`Could not get the HMRC rate for ${month}:`, error);
    }
  }

  function element(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  }

  const plural = (count, word) => `${count} ${word}${count === 1 ? '' : 's'}`;

  const allTrades = () => Converter.toTrades(loaded.open?.lots ?? [], loaded.closed?.lots ?? []);
  const periodsOf = (trades) => [...new Set(trades.map((trade) => Converter.ratePeriod(trade.date)))].sort();
  const missingPeriods = () => periodsOf(allTrades()).filter((period) => !rateFor(period));

  async function addFiles(files) {
    const update = ++latestUpdate;
    errors = [];
    for (const file of files) {
      try {
        const parsed = Converter.readExport(await file.text());
        loaded[parsed.type] = parsed;
      } catch (error) {
        errors.push(`${file.name}: ${error.message}`);
      }
    }
    const months = missingPeriods().filter((period) => period.length === 7);
    if (months.length > 0) {
      byId('files-state').textContent = 'Getting exchange rates from HMRC…';
      await Promise.all(months.map(fetchRate));
      if (update !== latestUpdate) return; // More files were added meanwhile.
    }
    byId('files-state').textContent = '';
    render();
  }

  function renderFiles() {
    for (const type of Object.keys(loaded)) {
      const item = byId(`file-${type}`);
      const parsed = loaded[type];
      item.classList.toggle('ready', Boolean(parsed));
      item.querySelector('.state').textContent = parsed ? plural(parsed.lots.length, 'lot') : 'Not added';
    }
  }

  function renderMessages() {
    const box = byId('messages');
    box.replaceChildren(...errors.map((text) => element('div', 'error', text)));

    const added = Object.keys(loaded).filter((type) => loaded[type]);
    if (added.length === 1) {
      const missing = added[0] === 'open' ? 'closed' : 'open';
      box.append(element('div', 'warning',
        `Add “${FILE_NAMES[missing]}” too. Without it, trades are missing and your gain will be wrong.`));
    }
    for (const type of added) {
      const { skipped } = loaded[type];
      if (skipped.length === 0) continue;
      const warning = element('div', 'warning',
        `${plural(skipped.length, 'row')} in “${FILE_NAMES[type]}” could not be read and ${skipped.length === 1 ? 'is' : 'are'} not included:`);
      const list = element('ul');
      list.append(...skipped.map((row) => element('li', '', `Row ${row.line}: ${row.text}`)));
      warning.append(list);
      box.append(warning);
    }
  }

  function renderRatesNeeded(periods) {
    byId('rates-needed').hidden = periods.length === 0;
    byId('rates-fields').replaceChildren(...periods.map((period) => {
      const label = element('label', '', period);
      const input = element('input');
      input.name = period;
      input.type = 'number';
      input.inputMode = 'decimal';
      input.min = '0.5';
      input.max = '5';
      input.step = 'any';
      input.required = true;
      label.append(input);
      return label;
    }));
  }

  function renderResult(trades) {
    byId('result').hidden = trades.length === 0;
    if (trades.length === 0) return;

    const buys = trades.filter((trade) => trade.action === 'B').length;
    byId('summary').textContent =
      `${plural(buys, 'purchase')} and ${plural(trades.length - buys, 'sale')} converted to GBP.`;
    byId('output').value = Converter.toTsv(trades, (date) => 1 / rateFor(Converter.ratePeriod(date)).usdPerGbp);
    byId('copy-state').textContent = '';
    byId('rates-used').replaceChildren(...periodsOf(trades).map((period) => {
      const { usdPerGbp, source } = rateFor(period);
      const row = element('tr');
      row.append(element('td', '', period), element('td', 'num', String(usdPerGbp)), element('td', '', source));
      return row;
    }));
  }

  function render() {
    const trades = allTrades();
    const missing = missingPeriods();
    renderFiles();
    renderMessages();
    renderRatesNeeded(missing);
    // Never show a partial trade list: it would give a wrong gain.
    renderResult(missing.length === 0 ? trades : []);
  }

  byId('files').addEventListener('change', async (event) => {
    await addFiles([...event.target.files]);
    event.target.value = ''; // Lets the same file be chosen again after it is edited.
  });

  const drop = byId('drop');
  // Accept drops anywhere, so a near miss doesn't make the browser open the file instead.
  document.addEventListener('dragover', (event) => {
    event.preventDefault();
    drop.classList.add('over');
  });
  document.addEventListener('dragleave', (event) => {
    if (!event.relatedTarget) drop.classList.remove('over');
  });
  document.addEventListener('drop', (event) => {
    event.preventDefault();
    drop.classList.remove('over');
    if (event.dataTransfer.files.length > 0) addFiles([...event.dataTransfer.files]);
  });

  byId('rates-form').addEventListener('submit', (event) => {
    event.preventDefault();
    for (const [period, value] of new FormData(event.target)) manualRates[period] = Number(value);
    render();
  });

  byId('download').addEventListener('click', () => {
    const text = byId('output').value.replace(/\r?\n/g, '\r\n'); // Textareas drop the \r.
    const link = element('a');
    link.href = URL.createObjectURL(new Blob([text], { type: 'text/tab-separated-values' }));
    link.download = 'cgt.tsv';
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 1000);
  });

  byId('copy').addEventListener('click', async () => {
    const output = byId('output');
    try {
      await navigator.clipboard.writeText(output.value);
      byId('copy-state').textContent = 'Copied';
    } catch {
      output.select();
      byId('copy-state').textContent = 'Couldn’t copy. The text is selected, so press Ctrl+C or ⌘C.';
    }
  });
})();
