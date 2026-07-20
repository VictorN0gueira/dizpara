export type AuthType = 'none' | 'bearer' | 'basic' | 'custom_headers' | 'oauth_client_credentials'

export type AuthFields = {
  auth_type: AuthType
  bearer_token?: string
  basic_username?: string
  basic_password?: string
  custom_headers?: Array<{ name: string; value: string }>
  oauth_client_id?: string
  oauth_client_secret?: string
  oauth_token_url?: string
  oauth_scope?: string
}

export function validateAuthFields(fields: AuthFields): { valid: boolean; error?: string } {
  if (fields.auth_type === 'none') return { valid: true }

  if (fields.auth_type === 'bearer') {
    if (!fields.bearer_token?.trim()) return { valid: false, error: 'Informe o token de autenticação' }
    return { valid: true }
  }

  if (fields.auth_type === 'basic') {
    if (!fields.basic_username?.trim() || !fields.basic_password?.trim()) {
      return { valid: false, error: 'Informe usuário e senha' }
    }
    return { valid: true }
  }

  if (fields.auth_type === 'custom_headers') {
    const hasValidPair = (fields.custom_headers ?? []).some((h) => h.name.trim() && h.value.trim())
    if (!hasValidPair) return { valid: false, error: 'Informe pelo menos um header válido (nome e valor)' }
    return { valid: true }
  }

  // oauth_client_credentials
  if (!fields.oauth_token_url?.trim() || !fields.oauth_client_id?.trim() || !fields.oauth_client_secret?.trim()) {
    return { valid: false, error: 'Informe Token URL, Client ID e Client Secret' }
  }
  return { valid: true }
}

export function buildVaultSecretValue(fields: AuthFields): string | null {
  if (fields.auth_type === 'none') return null
  if (fields.auth_type === 'bearer') return fields.bearer_token ?? null
  if (fields.auth_type === 'basic') return `${fields.basic_username}:${fields.basic_password}`
  if (fields.auth_type === 'custom_headers') return JSON.stringify(fields.custom_headers ?? [])
  return JSON.stringify({ client_secret: fields.oauth_client_secret })
}
