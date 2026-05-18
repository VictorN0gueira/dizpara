import { createClient } from '@supabase/supabase-js'
import type { Database } from '@/types/database'

const supabaseUrl = import.meta.env.VITE_SUPABASE_URL
const supabaseAnonKey = import.meta.env.VITE_SUPABASE_ANON_KEY

if (!supabaseUrl || !supabaseAnonKey) {
  throw new Error('Missing Supabase environment variables')
}

// Lazy proxy — creates the client once on first access
let _client: ReturnType<typeof createClient<Database>> | null = null

function getClient() {
  if (!_client) {
    _client = createClient<Database>(supabaseUrl, supabaseAnonKey, {
      auth: {
        autoRefreshToken: true,
        persistSession: true,
        detectSessionInUrl: true,
      },
    })
  }
  return _client
}

export const supabase = new Proxy({} as ReturnType<typeof createClient<Database>>, {
  get(_target, prop) {
    return getClient()[prop as keyof ReturnType<typeof createClient<Database>>]
  },
})

// Untyped client for insert/update/delete — cast results manually to your types
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export const db = getClient() as any
