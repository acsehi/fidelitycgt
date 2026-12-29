# Fidelity UK capital gains tax converter for MSFT employees

Converts your MSFT share history from Fidelity into GBP trades that http://cgtcalculator.com/ can read, using historical exchange rates.

It is a static web page. There is nothing to install or build, and your files are never uploaded.

## Instructions

1. Download this repository (**Code > Download ZIP**), extract it and open `index.html` in a browser.
2. Log in to Fidelity and go to https://netbenefitsww.fidelity.com/mybenefitsww/stockplans/navigation/PositionSummary#/
3. Select "View share details" for your MSFT stocks.
4. Select "Asset currency" to show transactions in USD.
5. Export data from the "Current shares" and "Previously held shares" tabs. Make sure both are in USD. The files are:
    - `View open lots.csv`
    - `View closed lots.csv`
6. Add both files to the page.
7. Download `cgt.tsv`, or copy the trades, and load them into http://cgtcalculator.com/, which calculates the gain in each tax year.

To simulate a hypothetical sale, copy an existing sale line in the trades box and change it to your planned sale.

## ESPP

If you bought ESPP stocks, their Fair Market Value will be used. This will overestimate your gains by 11% for ESPP shares. You can manually fix this in the output, or you can just accept that your reported capital gains are 0-10% less than what was calculated.

## Exchange rates

| Trade date | Rate used |
| --- | --- |
| January 2021 onwards | [HMRC monthly rate](https://www.trade-tariff.service.gov.uk/exchange_rates) |
| 1999 to 2020 | ECB daily reference rate, or the last one before it for weekends and holidays |

HMRC's rates service has no data before January 2021.

Rates are built in. If a trade is in a month newer than the built-in rates, the page asks HMRC for that month's rate, sending only the month. If that fails, it asks you to enter the rate. The page lists every rate it used.

To build in newer HMRC rates, run `node scripts/update-hmrc-rates.mjs`.

## Development

- `index.html`, `style.css`: the page
- `js/app.js`: page behaviour
- `js/converter.js`: reads the Fidelity files and converts trades, with no page code
- `js/hmrc-rates.js`, `js/ecb-rates.js`: built-in rates, in USD per £1

Run the tests with Node.js 22 or later. There are no dependencies:

```bash
node --test
```

To host the page, serve the repository from any static host, such as GitHub Pages.

## Disclaimer

Although this tool has been tested comprehensively the owners of this tool accept no responsibility for any errors.
