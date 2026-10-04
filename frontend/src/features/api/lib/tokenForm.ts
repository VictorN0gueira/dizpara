import { z } from 'zod'

// Regras do formulário de criação de token. O servidor valida de novo (nome 1-100,
// escopos concedíveis, expiração 1-3650 dias): isto aqui é só pra dar o erro
// certo no campo certo antes de a requisição sair.

export const EXPIRY_OPTIONS = [
  { value: '7', label: '7 dias', days: 7 },
  { value: '30', label: '30 dias', days: 30 },
  { value: '365', label: '1 ano', days: 365 },
  { value: 'never', label: 'Sem expiração', days: null },
] as const

export const createTokenSchema = z.object({
  name: z.string().trim().min(1, 'Dê um nome ao token').max(100, 'Use no máximo 100 caracteres'),
  expiresIn: z.enum(['7', '30', '365', 'never']),
  scopes: z.array(z.string()).min(1, 'Selecione ao menos um escopo'),
})

export type CreateTokenForm = z.infer<typeof createTokenSchema>

/** Dias enviados ao servidor (`p_expires_in_days`); null = sem expiração. */
export function expiryDays(expiresIn: CreateTokenForm['expiresIn']): number | null {
  return EXPIRY_OPTIONS.find((option) => option.value === expiresIn)?.days ?? null
}

/** Valores iniciais do formulário. Validade padrão: 30 dias (nunca "sem expiração" por padrão). Objeto novo a cada chamada (o array de escopos não é compartilhado). */
export function defaultTokenForm(): CreateTokenForm {
  return { name: '', expiresIn: '30', scopes: [] }
}
