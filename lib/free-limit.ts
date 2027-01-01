// Per-IP limits for the free read-only routes. Fails open: they only read public data.

import { NextResponse } from 'next/server'
import { Redis } from '@upstash/redis'

const url = process.env.UPSTASH_REDIS_REST_URL || process.env.KV_REST_API_URL
const token = process.env.UPSTASH_REDIS_REST_TOKEN || process.env.KV_REST_API_TOKEN
const redis = url && token ? new Redis({ url, token, retry: { retries: 1 } }) : null

export const FREE_RATE_LIMIT_PER_MINUTE = 60
export const CORS = { 'Access-Control-Allow-Origin': '*' }

/** Counts one call for (route, ip). Returns the 429 response when over the limit, else null. */
export async function rateLimitFree(route: 'feed' | 'quote' | 'status', ip: string): Promise<NextResponse | null> {
  if (!redis) return null
  const now = Math.floor(Date.now() / 1000)
  try {
    const key = `${route}:rl:ip:${ip}:${Math.floor(now / 60)}`
    const [count] = await redis.pipeline().incr(key).expire(key, 120).exec<[number, number]>()
    if (count <= FREE_RATE_LIMIT_PER_MINUTE) return null
    return NextResponse.json(
      { error: 'RateLimited', message: `more than ${FREE_RATE_LIMIT_PER_MINUTE} requests per minute from this IP` },
      { status: 429, headers: { ...CORS, 'Retry-After': String(60 - (now % 60)) } },
    )
  } catch (err) {
    console.error(`[api/${route}] rate limit store unavailable — allowing request`, err)
    return null
  }
}

/** viem errors carry the RPC URL, key included: log and return the short message only. */
export function rpcError(route: string, err: unknown): NextResponse {
  console.error(`[api/${route}] chain read failed`, (err as { shortMessage?: string }).shortMessage ?? 'unknown error')
  return NextResponse.json(
    { error: 'RpcError', message: 'could not read the chain; try again shortly' },
    { status: 503, headers: CORS },
  )
}
