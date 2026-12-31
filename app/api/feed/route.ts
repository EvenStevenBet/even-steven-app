import { NextRequest, NextResponse } from 'next/server'
import Papa from 'papaparse'
import { serverPublicClient } from '@/lib/server-client'
import { marketAbi, factoryAbi } from '@/lib/contracts'
import { FACTORY_ADDRESS, APP_URL } from '@/lib/chain'
import { clientIp } from '@/lib/abuse'
import { consumeFeedLimit, FEED_RATE_LIMIT_PER_MINUTE } from '@/lib/feed-limit'
import { closeTimes, feedMarkets, type FeedInput } from '@/lib/feed'

export const dynamic = 'force-dynamic'

const SCHEDULE_CSV = 'https://raw.githubusercontent.com/EvenStevenBet/even-steven/main/data/markets.csv'
const TTL_MS = 30_000
const CORS = { 'Access-Control-Allow-Origin': '*' }

let cached: { at: number; body: { markets: ReturnType<typeof feedMarkets>; updatedAt: string } } | null = null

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
  const [states, seeds, times] = await Promise.all([
    serverPublicClient.multicall({
      contracts: open.map(address => ({ address, abi: marketAbi, functionName: 'getMarketState' }) as const),
      allowFailure: false,
    }),
    serverPublicClient.multicall({
      contracts: open.map(address => ({ address, abi: marketAbi, functionName: 'protocolSeedTotal' }) as const),
      allowFailure: false,
    }),
    schedule(),
  ])
  const inputs: FeedInput[] = open.map((address, i) => {
    const [gameId, z, greaterPool, lessEqualPool, , isOpen] = states[i]
    return { address, gameId, z, greaterPool, lessEqualPool, isOpen, protocolSeedTotal: seeds[i] }
  })
  return { markets: feedMarkets(inputs, times, APP_URL), updatedAt: new Date().toISOString() }
}

export async function GET(request: NextRequest) {
  const limit = await consumeFeedLimit(clientIp(request))
  if (limit.limited) {
    return NextResponse.json(
      { error: 'RateLimited', message: `more than ${FEED_RATE_LIMIT_PER_MINUTE} requests per minute from this IP` },
      { status: 429, headers: { ...CORS, 'Retry-After': String(limit.retryAfterSeconds) } },
    )
  }
  try {
    if (!cached || Date.now() - cached.at > TTL_MS) cached = { at: Date.now(), body: await load() }
  } catch (err) {
    // viem errors carry the RPC URL, key included: log the short message only.
    console.error('[api/feed] chain read failed', (err as { shortMessage?: string }).shortMessage ?? 'unknown error')
    return NextResponse.json({ error: 'RpcError', message: 'could not read the chain; try again shortly' }, { status: 503, headers: CORS })
  }
  return NextResponse.json(cached.body, {
    headers: { ...CORS, 'Cache-Control': 'public, s-maxage=30, stale-while-revalidate=30' },
  })
}
