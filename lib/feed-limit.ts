// Per-IP limit for the free feed. Fails open: the route only reads public data.

import { Redis } from '@upstash/redis'

const url = process.env.UPSTASH_REDIS_REST_URL || process.env.KV_REST_API_URL
const token = process.env.UPSTASH_REDIS_REST_TOKEN || process.env.KV_REST_API_TOKEN
const redis = url && token ? new Redis({ url, token, retry: { retries: 1 } }) : null

export const FEED_RATE_LIMIT_PER_MINUTE = 60

export async function consumeFeedLimit(ip: string): Promise<{ limited: boolean; retryAfterSeconds: number }> {
  const now = Math.floor(Date.now() / 1000)
  const retryAfterSeconds = 60 - (now % 60)
  if (!redis) return { limited: false, retryAfterSeconds }
  try {
    const key = `feed:rl:ip:${ip}:${Math.floor(now / 60)}`
    const [count] = await redis.pipeline().incr(key).expire(key, 120).exec<[number, number]>()
    return { limited: count > FEED_RATE_LIMIT_PER_MINUTE, retryAfterSeconds }
  } catch (err) {
    console.error('[api/feed] rate limit store unavailable — allowing request', err)
    return { limited: false, retryAfterSeconds }
  }
}
