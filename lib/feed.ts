// The free, read-only list of open markets served at GET /api/feed.
// Pure: the route does the chain and CSV reads and passes the results in.

import { parseGameId } from '@/lib/markets'
import { favoriteQuote, outcomeText } from '@/lib/line'
import { formatZDisplay } from '@/lib/format'

export interface FeedInput {
  address: `0x${string}`
  gameId: string
  z: bigint
  greaterPool: bigint
  lessEqualPool: bigint
  isOpen: boolean
  protocolSeedTotal: bigint
}

function usdc(raw: bigint): string {
  const cents = raw / BigInt(10_000)
  return `${cents / BigInt(100)}.${(cents % BigInt(100)).toString().padStart(2, '0')}`
}

const STRICT_UTC = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2})?Z$/

/** gameId -> gameDate from data/markets.csv (the file the kickoff closer times itself from). */
export function closeTimes(rows: { gameId?: string; gameDate?: string }[]): Map<string, string> {
  const out = new Map<string, string>()
  for (const r of rows) {
    const id = r.gameId?.trim()
    const date = r.gameDate?.trim() ?? ''
    if (id && STRICT_UTC.test(date) && !Number.isNaN(Date.parse(date))) out.set(id, date)
  }
  return out
}

export function feedMarkets(inputs: FeedInput[], times: Map<string, string>, appUrl: string) {
  return inputs.filter(m => m.isOpen).map(m => {
    const parsed = parseGameId(m.gameId)
    const home = parsed?.parsedHome ?? 'Home'
    const away = parsed?.parsedAway ?? 'Away'
    const seedPerSide = m.protocolSeedTotal / BigInt(2)
    const staked = (pool: bigint) => (pool > seedPerSide ? pool - seedPerSide : BigInt(0))
    const spread = Number(m.z) / 10_000
    return {
      gameId: m.gameId,
      sport: parsed?.parsedSport ?? null,
      homeTeam: home,
      awayTeam: away,
      marketAddress: m.address,
      url: `${appUrl}/market/${encodeURIComponent(m.gameId)}`,
      closeTime: times.get(m.gameId) ?? null,
      line: {
        z: m.z.toString(),
        homeSpread: formatZDisplay(-m.z),
        awaySpread: formatZDisplay(m.z),
        favorite: spread === 0 ? null : favoriteQuote(m.z, home, away).team,
        homeWinsIf: `${home} ${outcomeText(m.z, 'home')}`,
        awayWinsIf: `${away} ${outcomeText(m.z, 'away')}`,
      },
      // Bettor stakes in USDC. The protocol's seed is left out: it is never paid to anyone.
      pools: {
        home: usdc(staked(m.greaterPool)),
        away: usdc(staked(m.lessEqualPool)),
        total: usdc(staked(m.greaterPool) + staked(m.lessEqualPool)),
      },
    }
  })
}
