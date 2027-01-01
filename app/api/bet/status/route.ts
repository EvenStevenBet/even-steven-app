import { NextRequest, NextResponse } from 'next/server'
import { BaseError, ContractFunctionRevertedError, ContractFunctionZeroDataError, isAddress } from 'viem'
import { serverPublicClient } from '@/lib/server-client'
import { marketAbi } from '@/lib/contracts'
import { formatZDisplay } from '@/lib/format'
import { clientIp } from '@/lib/abuse'
import { CORS, rateLimitFree, rpcError } from '@/lib/free-limit'

export const dynamic = 'force-dynamic'

const MAX_BETS = 100
const HEADERS = { ...CORS, 'Cache-Control': 'no-store' }

// Free and never cached: a stale answer right after a bet would read as "no bet"
// and invite the caller to bet a second time.
export async function GET(request: NextRequest) {
  const limited = await rateLimitFree('status', clientIp(request))
  if (limited) return limited
  try {
    return await handle(request)
  } catch (err) {
    // No code, or no getBetsByAddress, at that address: the caller's mistake.
    const notAMarket = err instanceof BaseError && err.walk(e =>
      e instanceof ContractFunctionZeroDataError || e instanceof ContractFunctionRevertedError) !== null
    if (notAMarket) return fail(404, 'marketAddress is not an Even Steven market')
    return rpcError('status', err)
  }
}

const fail = (status: number, error: string) => NextResponse.json({ error }, { status, headers: HEADERS })

async function handle(request: NextRequest) {
  const { searchParams } = new URL(request.url)
  const marketAddressParam = searchParams.get('marketAddress')
  const bettorParam = searchParams.get('bettor')

  if (!marketAddressParam || !isAddress(marketAddressParam)) {
    return fail(400, 'marketAddress is required and must be a valid address')
  }
  if (!bettorParam || !isAddress(bettorParam)) {
    return fail(400, 'bettor is required and must be a valid address')
  }

  const marketAddress = marketAddressParam
  const bettor = bettorParam

  const betIds = await serverPublicClient.readContract({
    address: marketAddress,
    abi: marketAbi,
    functionName: 'getBetsByAddress',
    args: [bettor],
  })

  // Anyone can name any contract here, so bound the work: the newest MAX_BETS only.
  const shown = betIds.slice(-MAX_BETS)

  const betResults = await serverPublicClient.multicall({
    contracts: shown.map(betId => ({
      address: marketAddress,
      abi: marketAbi,
      functionName: 'getBet' as const,
      args: [betId] as const,
    })),
    allowFailure: true,
  })

  const bets = shown.map((betId, i) => {
    const result = betResults[i]
    if (result.status === 'failure') {
      return { betId: betId.toString(), error: 'failed to read bet' }
    }
    const bet = result.result
    return {
      betId: betId.toString(),
      side: bet.greaterThan ? 'home' : 'away',
      greaterThan: bet.greaterThan,
      stake: bet.stake.toString(),
      lockedZ: bet.lockedZ.toString(),
      lockedZDisplay: formatZDisplay(bet.lockedZ),
      claimed: bet.claimed,
    }
  })

  return NextResponse.json({
    marketAddress,
    bettor,
    totalBets: betIds.length,
    bets,
  }, { headers: HEADERS })
}
