const fees = {
  gumroadRate: 0.10,
  gumroadFixed: 0.50,
  cardRate: 0.029,
  cardFixed: 0.30,
  taxOnCard: 0.20,
  openRouterFunding: 0.055
}

const plans = [
  { id: 'starter', price: 2.99, credits: 1000, targetCost: 1.90, yearlyDiscount: 0.20 },
  { id: 'plus', price: 5.99, credits: 3000, targetCost: 4.20, yearlyDiscount: 0.20 },
  { id: 'pro', price: 9.99, credits: 6000, targetCost: 7.50, yearlyDiscount: 0.30 }
]

const trialUsd = 0.02

const paymentFees = (price) =>
  price * fees.gumroadRate + fees.gumroadFixed + price * (1 + fees.taxOnCard) * fees.cardRate + fees.cardFixed

const floorTo = (value, step) => Math.floor(value / step) * step
const usd = (value) => '$' + value.toFixed(2)

const rows = plans.map((plan) => {
  const creditUsd = floorTo((plan.targetCost - paymentFees(plan.price)) / plan.credits, 1e-6)
  const usage = creditUsd * plan.credits
  const total = usage + paymentFees(plan.price)
  const yearlyPrice = Math.round(plan.price * 12 * (1 - plan.yearlyDiscount) * 100) / 100
  const yearlyTotal = usage * 12 + paymentFees(yearlyPrice)
  return {
    plan: plan.id,
    creditUsd: creditUsd.toFixed(6),
    openRouterPerCredit: (creditUsd / (1 + fees.openRouterFunding)).toFixed(9),
    customerUsage: usd(usage),
    fees: usd(paymentFees(plan.price)),
    totalCost: usd(total),
    profit: usd(plan.price - total),
    yearlyPrice: usd(yearlyPrice),
    yearlyTotalCost: usd(yearlyTotal),
    yearlyProfit: usd(yearlyPrice - yearlyTotal)
  }
})

const starterCredit = Number(rows[0].creditUsd)
const trialCredits = Math.floor(trialUsd / starterCredit)

console.table(rows)
console.log('trial credits:', trialCredits, 'cost', '$' + (trialCredits * starterCredit).toFixed(4))
