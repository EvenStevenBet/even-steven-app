import { NextRequest, NextResponse } from 'next/server'
import { parseUnits, zeroAddress } from 'viem'
import { serverPublicClient } from '@/lib/server-client'
import { marketAbi, factoryAbi } from '@/lib/contracts'
import { FACTORY_ADDRESS } from '@/lib/chain'
import { formatZDisplay } from '@/lib/format'
import { clientIp } from '@/lib/abuse'
import { CORS, rateLimitFree, rpcError } from '@/lib/free-limit'
import { ttlCache } from '@/lib/ttl-cache'
import { quoteMarketEV } from '@/lib/payout'

export const dynamic = 'force-dynamic'

const FEE_PERCENT = BigInt(200) // bps — matches SportsbookMarket.FEE_PERCENT (2%)
const MIN_STAKE = BigInt(1_000_000) // 1 USDC, 6 decimals

// Free. The line and pools are cached for up to 60 seconds; the bet itself is
// priced on-chain when it lands (lockedZ in the POST /api/bet response).
export async function GET(request: NextRequest) {
  const limited = await rateLimitFree('quote', clientIp(request))
  if (limited) return limited
  try {
    return await handle(request)
  } catch (err) {
    return rpcError('quote', err)
  }
}

async function loadMarket(gameId: string) {
  const marketAddress = await serverPublicClient.readContract({
    address: FACTORY_ADDRESS,
    abi: factoryAbi,
    functionName: 'marketByGameId',
    args: [gameId],
  })
  if (marketAddress === zeroAddress) return null
  const [state, protocolSeedTotal] = await serverPublicClient.multicall({
    contracts: [
      { address: marketAddress, abi: marketAbi, functionName: 'getMarketState' },
      { address: marketAddress, abi: marketAbi, functionName: 'protocolSeedTotal' },
    ],
    allowFailure: false,
  })
  return { marketAddress, state, protocolSeedTotal, updatedAt: new Date().toISOString() }
}

const cache = ttlCache<Awaited<ReturnType<typeof loadMarket>>>(60_000)

const fail = (status: number, error: string) => NextResponse.json({ error }, { status, headers: CORS })

async function handle(request: NextRequest) {
  const { searchParams } = new URL(request.url)
  const gameId = searchParams.get('gameId')
  const side = searchParams.get('side')
  const stakeParam = searchParams.get('stake')

  if (!gameId || !side || !stakeParam) {
    return fail(400, 'gameId, side, and stake are all required')
  }
  if (side !== 'home' && side !== 'away') {
    return fail(400, 'side must be "home" or "away"')
  }

  let stake: bigint
  try {
    stake = parseUnits(stakeParam, 6)
  } catch {
    return fail(400, 'stake must be a valid decimal USDC amount')
  }
  if (stake < MIN_STAKE) {
    return fail(400, 'stake must be at least 1 USDC')
  }

  if (gameId.length > 100) return fail(400, 'gameId is too long')

  const { value: market, maxAgeSeconds } = await cache(gameId, () => loadMarket(gameId))
  if (!market) return fail(404, `no market found for gameId "${gameId}"`)
  const { marketAddress, state, protocolSeedTotal, updatedAt } = market

  const greaterThan = side === 'home'
  const [, currentZ, greaterPool, lessEqualPool, totalPool, isOpen] = state
  if (!isOpen) return fail(409, `market for gameId "${gameId}" is not open for betting`)

  // Computed here rather than via an extra getMarketEV RPC call — same
  // formula the v1.10 contract itself uses, reading this market's own
  // protocolSeedTotal rather than assuming a fixed seed. See lib/payout.ts.
  const { currentPayout, liquidPayout } = quoteMarketEV(
    { greaterPool, lessEqualPool, totalPool, protocolSeedTotal },
    stake,
    greaterThan,
  )
  const impliedVig = FEE_PERCENT
  const fee = (stake * FEE_PERCENT) / BigInt(10_000)
  const totalCost = stake + fee

  return NextResponse.json({
    marketAddress,
    gameId,
    side,
    greaterThan,
    stake: stake.toString(),
    fee: fee.toString(),
    totalCost: totalCost.toString(),
    currentZ: currentZ.toString(),
    currentZDisplay: formatZDisplay(currentZ),
    ev: {
      currentPayout: currentPayout.toString(),
      liquidPayout: liquidPayout.toString(),
      impliedVig: impliedVig.toString(),
      netProfitAtLiquidity: (liquidPayout - totalCost).toString(),
    },
    updatedAt,
    note: 'To place this bet, sign an EIP-3009 ReceiveWithAuthorization for totalCost (to = marketAddress) and POST it to /api/bet.',
  }, { headers: { ...CORS, 'Cache-Control': `public, max-age=0, s-maxage=${maxAgeSeconds}` } })
}
