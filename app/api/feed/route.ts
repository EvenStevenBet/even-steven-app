import { NextRequest, NextResponse } from 'next/server'
import Papa from 'papaparse'
import { serverPublicClient } from '@/lib/server-client'
import { marketAbi, factoryAbi } from '@/lib/contracts'
import { FACTORY_ADDRESS, APP_URL } from '@/lib/chain'
import { clientIp } from '@/lib/abuse'
import { CORS, rateLimitFree, rpcError } from '@/lib/free-limit'
import { ttlCache } from '@/lib/ttl-cache'
import { closeTimes, feedMarkets, type FeedInput } from '@/lib/feed'

export const dynamic = 'force-dynamic'

const SCHEDULE_CSV = 'https://raw.githubusercontent.com/EvenStevenBet/even-steven/main/data/markets.csv'
const cache = ttlCache<Awaited<ReturnType<typeof load>>>(60_000)

async function schedule(): Promise<Map<string, string>> {
  try {
    const res = await fetch(SCHEDULE_CSV, { next: { revalidate: 300 } })
    if (!res.ok) throw new Error(`status ${res.status}`)
    const { data } = Papa.parse<{ gameId?: string; gameDate?: string }>(await res.text(), { header: true, skipEmptyLines: true })
    return closeTimes(data)
  } catch (err) {
    console.error('[api/feed] schedule unavailable; closeTime will be null', err)
    return new Map()
  }
}

async function load() {
  const open = await serverPublicClient.readContract({
    address: FACTORY_ADDRESS, abi: factoryAbi, functionName: 'getOpenMarkets',
  })
  // One refresh is two RPC requests: getOpenMarkets, then a single multicall.
  const [reads, times] = await Promise.all([
    open.length === 0 ? [] : serverPublicClient.multicall({
      contracts: open.flatMap(address => [
        { address, abi: marketAbi, functionName: 'getMarketState' } as const,
        { address, abi: marketAbi, functionName: 'protocolSeedTotal' } as const,
      ]),
      allowFailure: false,
      batchSize: 0, // never split into several requests
    }),
    schedule(),
  ])
  const inputs: FeedInput[] = open.map((address, i) => {
    const [gameId, z, greaterPool, lessEqualPool, , isOpen] = reads[2 * i] as readonly [string, bigint, bigint, bigint, bigint, boolean, boolean]
    return { address, gameId, z, greaterPool, lessEqualPool, isOpen, protocolSeedTotal: reads[2 * i + 1] as bigint }
  })
  return { markets: feedMarkets(inputs, times, APP_URL), updatedAt: new Date().toISOString() }
}

export async function GET(request: NextRequest) {
  const limited = await rateLimitFree('feed', clientIp(request))
  if (limited) return limited
  try {
    const { value, maxAgeSeconds } = await cache('feed', load)
    return NextResponse.json(value, {
      headers: { ...CORS, 'Cache-Control': `public, max-age=0, s-maxage=${maxAgeSeconds}` },
    })
  } catch (err) {
    return rpcError('feed', err)
  }
}
