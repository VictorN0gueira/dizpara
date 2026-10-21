import { useCallback } from 'react'
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { useOrg } from '@/app/providers/OrgContext'
import { apiRpc, type CreateTokenInput } from '../lib/apiRpc'
import type { CreatedApiToken, McpConnection, McpStatus } from '../lib/apiSchemas'
import { useApiErrorToast } from './useApiErrorToast'
import { useEphemeralAction } from './useEphemeralAction'

// Chaves ÚNICAS desta feature (grep em src/ antes de criar -- CLAUDE.md: duas
// useQuery com a mesma chave e queryFn diferente contaminam o cache uma da outra).
const connectionsKey = (orgId: string | undefined, includeRevoked: boolean) =>
  ['mcp-connections', orgId, includeRevoked] as const
const statusKey = (orgId: string | undefined) => ['mcp-status', orgId] as const

export function useMcpConnections(includeRevoked: boolean) {
  const { org } = useOrg()
  return useQuery<McpConnection[]>({
    queryKey: connectionsKey(org?.id, includeRevoked),
    queryFn: () => apiRpc.listMcpConnections(includeRevoked),
    enabled: !!org?.id,
    staleTime: 15_000,
    // Alternar "mostrar revogadas" troca a chave: mantém a lista anterior na tela até a nova chegar (sem piscar o esqueleto).
    placeholderData: keepPreviousData,
  })
}

/** Liga/desliga global, limite e uso do plano -- get_mcp_status já devolve o número pronto, sem espelho estático a manter. */
export function useMcpStatus() {
  const { org } = useOrg()
  return useQuery<McpStatus>({
    queryKey: statusKey(org?.id),
    queryFn: () => apiRpc.getMcpStatus(),
    enabled: !!org?.id,
    staleTime: 15_000,
  })
}

/** Cria a conexão. O segredo volta só na promessa de `run` -- nunca vai para o cache do React Query. */
export function useCreateMcpConnection() {
  const { org } = useOrg()
  const qc = useQueryClient()
  const action = useCallback((input: CreateTokenInput) => apiRpc.createMcpConnection(input), [])
  const refresh = useCallback(
    () => Promise.all([
      qc.invalidateQueries({ queryKey: ['mcp-connections', org?.id] }),
      qc.invalidateQueries({ queryKey: statusKey(org?.id) }),
    ]),
    [qc, org?.id],
  )
  return useEphemeralAction<CreateTokenInput, CreatedApiToken>(action, refresh)
}

export function useRevokeMcpConnection() {
  const { org } = useOrg()
  const qc = useQueryClient()
  const reportError = useApiErrorToast()
  return useMutation({
    mutationFn: (connectionId: string) => apiRpc.revokeToken(connectionId),
    onSuccess: () => {
      toast.success('Conexão revogada. O cliente que a usava para de funcionar imediatamente.')
      return Promise.all([
        qc.invalidateQueries({ queryKey: ['mcp-connections', org?.id] }),
        qc.invalidateQueries({ queryKey: statusKey(org?.id) }),
      ])
    },
    onError: reportError,
  })
}

export function useSetMcpEnabled() {
  const { org } = useOrg()
  const qc = useQueryClient()
  const reportError = useApiErrorToast()
  return useMutation({
    mutationFn: (enabled: boolean) => apiRpc.setMcpEnabled(enabled),
    onSuccess: (_data, enabled) => {
      toast.success(enabled ? 'MCP habilitado para esta organização.' : 'MCP desabilitado para esta organização.')
      return qc.invalidateQueries({ queryKey: statusKey(org?.id) })
    },
    onError: reportError,
  })
}
