const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const Converter = require('../js/converter.js');
const HMRC_RATES = require('../js/hmrc-rates.js');
const ECB_RATES = require('../js/ecb-rates.js');

const fixture = (name) => readFileSync(path.join(__dirname, name), 'utf8');

function convert(openFile, closedFile, gbpPerUsdByMonth) {
  const open = Converter.readExport(fixture(openFile));
  const closed = Converter.readExport(fixture(closedFile));
  assert.equal(open.type, 'open');
  assert.equal(closed.type, 'closed');
  return Converter.toTsv(
    Converter.toTrades(open.lots, closed.lots),
    (date) => gbpPerUsdByMonth[date.slice(0, 7)],
  );
}

const OPEN_HEADER = 'Date acquired,Quantity,Cost basis,Cost basis/share,Value\n';
const CLOSED_HEADER = 'Date acquired,Quantity,Date sold or transferred,Proceeds,Cost basis,Gain/loss,Term\n';

test('matches the output of the original Python tool', () => {
  const rates = { '2023-08': 0.5, '2019-02': 2.0, '2022-04': 1.5 };
  assert.equal(convert('open.csv', 'closed.csv', rates), fixture('cgt.tsv'));
});

test('keeps fractional quantities', () => {
  const rates = { '2023-08': 0.5, '2020-03': 1.2, '2023-05': 0.8 };
  assert.equal(convert('open_fractional.csv', 'closed_fractional.csv', rates), [
    'B\t15/08/2023\tMSFT\t12.5\t150.0\t0\t0\r\n',
    'B\t15/03/2020\tMSFT\t7.5\t240.0\t0\t0\r\n',
    'S\t10/05/2023\tMSFT\t7.5\t240.0\t0\t0\r\n',
  ].join(''));
});

test('rejects files in GBP and files that are not lot exports', () => {
  assert.throws(() => Converter.readExport(`${OPEN_HEADER}Aug-31-2023,10,3000,300,1\nThe values are displayed in GBP\n`), /in GBP/);
  assert.throws(() => Converter.readExport('Name,Amount,Date\nx,1,2\n'), /isn’t a Fidelity/);
  assert.throws(() => Converter.readExport(''), /isn’t a Fidelity/);
});

test('reports rows it cannot read instead of dropping them', () => {
  const { lots, skipped } = Converter.readExport(
    `${CLOSED_HEADER}FEB/28/2019,10,APR/04/2022,1500,1000,500,Long\r\nFEB/30/2019,10,APR/04/2022,1500,1000,500,Long\r\nFEB/28/2019,10,APR/04/2022,"1,500",1000,500,Long\r\nFEB/28/2019,0,APR/04/2022,1500,1000,500,Long\r\n,\r\n`,
  );
  assert.equal(lots.length, 1);
  assert.deepEqual(skipped.map((row) => row.line), [3, 4, 5]);
});

test('parses quoted CSV fields', () => {
  assert.deepEqual(Converter.parseCsv('\uFEFFa,"b,""c"""\r\n,\nlast'), [['a', 'b,"c"'], ['', ''], ['last']]);
});

test('uses monthly HMRC rates from 2021 and daily ECB rates before', () => {
  assert.equal(Converter.ratePeriod('2021-01-01'), '2021-01');
  assert.equal(Converter.ratePeriod('2020-12-31'), '2020-12-31');

  const sources = { hmrc: { '2022-03': 1.3 }, ecb: { '2012-03-02': 1.59 }, manual: { '2030-01': 1.4 } };
  assert.equal(Converter.findRate('2022-03', sources).usdPerGbp, 1.3);
  assert.equal(Converter.findRate('2012-03-02', sources).usdPerGbp, 1.59);
  assert.deepEqual(Converter.findRate('2012-03-04', sources), { usdPerGbp: 1.59, source: 'ECB daily (2012-03-02)' });
  assert.equal(Converter.findRate('2030-01', sources).usdPerGbp, 1.4);
  assert.equal(Converter.findRate('2030-02', sources), null);
  assert.equal(Converter.findRate('1998-06-01', sources), null);
});

test('reads the USD rate from an HMRC file', () => {
  const entry = (code, rate) =>
    `<exchangeRate>\n<currencyCode>${code}</currencyCode>\n<rateNew>${rate}</rateNew>\n</exchangeRate>\n`;
  assert.equal(Converter.parseHmrcXml(entry('AED', 4.7333) + entry('USD', 1.2886) + entry('ZAR', 23.1)), 1.2886);
  assert.throws(() => Converter.parseHmrcXml(entry('AED', 4.7333)), /No USD rate/);
  assert.throws(() => Converter.parseHmrcXml('<html></html>'), /No USD rate/);
});

test('built-in rates have no gaps', () => {
  const months = Object.keys(HMRC_RATES);
  assert.equal(months[0], Converter.FIRST_HMRC_MONTH);
  months.forEach((month, i) => {
    const expected = new Date(Date.UTC(2021, i, 1)).toISOString().slice(0, 7);
    assert.equal(month, expected);
  });
  for (let day = Date.UTC(1999, 0, 4); day < Date.UTC(2021, 0, 1); day += 86400000) {
    const date = new Date(day).toISOString().slice(0, 10);
    assert.ok(Converter.findRate(date, { ecb: ECB_RATES }), `no ECB rate for ${date}`);
  }
  for (const rate of [...Object.values(HMRC_RATES), ...Object.values(ECB_RATES)]) {
    assert.ok(rate > 1 && rate < 2.2, `implausible rate ${rate}`);
  }
});
