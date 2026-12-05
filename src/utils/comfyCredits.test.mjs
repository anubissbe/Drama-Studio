import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { COMFY_CREDITS_PER_USD, creditsFromComfyOrgBalancePayload } from './comfyCredits.js'

// Shape returned by https://api.comfy.org/customers/balance for an API key.
const balancePayload = {
  amount_cents: 2875.7083114,
  amount_micros: 2875.7083114,
  cloud_credit_balance_cents: 2875.7083114,
  cloud_credit_balance_micros: 2875.7083114,
}

test('converts a /customers/balance payload (cents) to credits', () => {
  const credits = creditsFromComfyOrgBalancePayload(balancePayload)
  assert.ok(Math.abs(credits - (2875.7083114 / 100) * COMFY_CREDITS_PER_USD) < 1e-9)
  assert.equal(Math.round(credits), 6068)
})

test('accepts the effective_balance_micros field the embedded session returns', () => {
  assert.equal(creditsFromComfyOrgBalancePayload({ effective_balance_micros: '100' }), COMFY_CREDITS_PER_USD)
})

test('prefers the effective balance, which subtracts pending charges', () => {
  const credits = creditsFromComfyOrgBalancePayload({
    amount_cents: 1000,
    amount_micros: 1000,
    effective_balance_cents: 800,
    effective_balance_micros: 800,
    pending_charges_cents: 200,
  })
  assert.equal(credits, 8 * COMFY_CREDITS_PER_USD)
})

test('zero is a real balance, missing fields are null', () => {
  assert.equal(creditsFromComfyOrgBalancePayload({ amount_micros: 0 }), 0)
  assert.equal(creditsFromComfyOrgBalancePayload({ id: 'x', status: 'active' }), null)
  assert.equal(creditsFromComfyOrgBalancePayload({ amount_micros: null }), null)
  assert.equal(creditsFromComfyOrgBalancePayload({ amount_micros: '' }), null)
  assert.equal(creditsFromComfyOrgBalancePayload(null), null)
})

test('the API-key balance lookup asks /customers/balance, not the session-only /api/user', () => {
  const source = readFileSync(new URL('../services/comfyui.js', import.meta.url), 'utf8')
  assert.match(source, /COMFY_ORG_BALANCE_URL = 'https:\/\/api\.comfy\.org\/customers\/balance'/)
  assert.doesNotMatch(source, /https:\/\/api\.comfy\.org\/api\/user/)
})
