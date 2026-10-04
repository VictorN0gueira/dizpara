import { useCallback, useMemo } from 'react'
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { useOrg } from '@/app/providers/OrgContext'
import { apiRpc, type CreateTokenInput } from '../lib/apiRpc'
import type { ApiToken, CreatedApiToken } from '../lib/apiSchemas'
import { useApiErrorToast } from './useApiErrorToast'
import { useEphemeralAction } from './useEphemeralAction'

// Chaves ÚNICAS desta feature (grep em src/ antes de criar -- CLAUDE.md: duas
// useQuery com a mesma chave e queryFn diferente contaminam o cache uma da outra).
const tokensKey = (orgId: string | undefined, includeRevoked: boolean) =>
  ['api-tokens', orgId, includeRevoked] as const
const grantableKey = (orgId: string | undefined) => ['api-grantable-scopes', orgId] as const

export function useApiTokens(includeRevoked: boolean) {
  const { org } = useOrg()
  return useQuery<ApiToken[]>({
    queryKey: tokensKey(org?.id, includeRevoked),
    queryFn: () => apiRpc.listTokens(includeRevoked),
    enabled: !!org?.id,
    staleTime: 15_000,
    // Alternar "mostrar revogados" troca a chave: mantém a lista anterior na tela até a nova chegar (sem piscar o esqueleto).
    placeholderData: keepPreviousData,
  })
}

/** Escopos que ESTE usuário pode conceder hoje (autoridade do banco). */
export function useGrantableScopes() {
  const { org } = useOrg()
  const query = useQuery<string[]>({
    queryKey: grantableKey(org?.id),
    queryFn: () => apiRpc.listGrantableScopes(),
    enabled: !!org?.id,
    staleTime: 60_000,
  })
  const grantable = useMemo<ReadonlySet<string>>(() => new Set(query.data ?? []), [query.data])
  return { grantable, ...query }
}

/** Cria o token. O segredo volta só na promessa de `run` -- nunca vai para o cache do React Query. */
export function useCreateApiToken() {
  const { org } = useOrg()
  const qc = useQueryClient()
  const action = useCallback((input: CreateTokenInput) => apiRpc.createToken(input), [])
  const refresh = useCallback(() => qc.invalidateQueries({ queryKey: ['api-tokens', org?.id] }), [qc, org?.id])
  return useEphemeralAction<CreateTokenInput, CreatedApiToken>(action, refresh)
}

export function useRevokeApiToken() {
  const { org } = useOrg()
  const qc = useQueryClient()
  const reportError = useApiErrorToast()
  return useMutation({
    mutationFn: (tokenId: string) => apiRpc.revokeToken(tokenId),
    onSuccess: () => {
      toast.success('Token revogado. A integração que o usava parou de funcionar.')
      return qc.invalidateQueries({ queryKey: ['api-tokens', org?.id] })
    },
    onError: reportError,
  })
}
