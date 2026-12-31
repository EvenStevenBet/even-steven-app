import { test } from 'node:test'
import assert from 'node:assert/strict'

const { feedMarkets, closeTimes } = await import('@/lib/feed')

const GAME = 'NFL-2027-01-03-HOME-Bears-AWAY-Lions'
const market = (over = {}) => ({
  address: '0x1111111111111111111111111111111111111111',
  gameId: GAME, z: 45000n, greaterPool: 11_500_000n, lessEqualPool: 1_000_000n,
  isOpen: true, protocolSeedTotal: 2_000_000n, ...over,
})

test('line, pools, close time and link for an open market', () => {
  const times = closeTimes([{ gameId: GAME, gameDate: '2027-01-03T18:00:00Z' }])
  const [m] = feedMarkets([market()], times, 'https://evensteven.bet')
  assert.equal(m.homeTeam, 'Bears')
  assert.equal(m.line.homeSpread, '-4.5')
  assert.equal(m.line.awaySpread, '4.5')
  assert.equal(m.line.favorite, 'Bears')
  assert.equal(m.line.homeWinsIf, 'Bears win by 5 or more')
  assert.deepEqual(m.pools, { home: '10.50', away: '0.00', total: '10.50' })
  assert.equal(m.closeTime, '2027-01-03T18:00:00Z')
  assert.equal(m.url, `https://evensteven.bet/market/${GAME}`)
})

test('closed markets are left out; an unknown or loose date gives a null close time', () => {
  const times = closeTimes([{ gameId: GAME, gameDate: '2027-01-03' }])
  assert.equal(feedMarkets([market({ isOpen: false })], times, 'x').length, 0)
  assert.equal(feedMarkets([market()], times, 'x')[0].closeTime, null)
})

test('pick’em has no favorite', () => {
  const [m] = feedMarkets([market({ z: 0n })], new Map(), 'x')
  assert.equal(m.line.favorite, null)
  assert.equal(m.line.homeSpread, '0')
})
