const plans = [
  ['Starter', 299, 2870, 1000, 696],
  ['Plus', 599, 5750, 3000, 864],
  ['Pro', 999, 8392, 6000, 892]
]

const channelRates = [
  ['Direct', 1290, 800000],
  ['Direct + 20% tax on card base', 1348, 800000],
  ['Discover', 3000, 0]
]

const usd = micros => (micros / 1_000_000).toFixed(6)
const percent = (part, total) => (100 * part / total).toFixed(2) + '%'

export function scenarios() {
  return plans.flatMap(([plan, monthly, annual, credits, micros]) =>
    [1, 12].flatMap(months => channelRates.map(([channel, bps, fixed]) => {
      const cents = months === 1 ? monthly : annual
      const gross = cents * 10000
      const fees = cents * bps + fixed
      const cost = credits * months * micros
      const full = gross - fees - cost
      return {
        plan, months, channel, credits: credits * months, price: usd(gross), fees: usd(fees),
        fullCost: usd(cost), profit50: usd(gross - fees - cost / 2),
        profit75: usd(gross - fees - cost * 3 / 4), profit100: usd(full),
        margin100: percent(full, gross), breakEven: usd(Math.ceil((cost + fixed) / (10000 - bps)) * 10000),
        priceFor20Percent: usd(Math.ceil((cost + fixed) / (8000 - bps)) * 10000)
      }
    })))
}

if (import.meta.main) {
  const rows = scenarios()
  if (process.argv.includes('--csv')) {
    console.log(Object.keys(rows[0]).join(','))
    for (const row of rows) console.log(Object.values(row).join(','))
  } else {
    console.table(rows)
    console.log('USD before fixed costs, refunds and payout costs. Trial allocation per eligible account:', usd(28 * 696))
  }
}
