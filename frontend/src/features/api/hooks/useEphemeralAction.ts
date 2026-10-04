import { useCallback, useRef, useState } from 'react'

/**
 * Executa uma ação assíncrona cujo RESULTADO é um segredo (token `dzp_live_...`,
 * segredo de webhook `whsec_...`) sem passar pelo cache do React Query.
 *
 * Por que não `useMutation`: o MutationCache guarda `data` (e as variáveis) da
 * mutação em memória até o garbage collect -- o segredo ficaria num cache
 * global, fora do controle do modal que deveria ser o único dono dele. Aqui o
 * resultado só existe na promessa devolvida a quem chamou `run` (que o põe em
 * estado local do modal e o descarta ao fechar). `onSuccess` roda antes de
 * `run` resolver, para invalidar as listas (que NÃO carregam o segredo).
 *
 * Duas garantias que importam porque a ação é irreversível no servidor (o token
 * já foi criado, ou o segredo antigo já foi invalidado):
 *  - uma falha em `onSuccess` (ex.: o refetch da lista) NUNCA descarta o resultado;
 *  - `run` não reentra: um segundo disparo enquanto o primeiro está em andamento
 *    é recusado (o estado `isPending` é assíncrono, por isso o ref).
 */
export function useEphemeralAction<TInput, TResult>(
  action: (input: TInput) => Promise<TResult>,
  onSuccess?: () => Promise<unknown> | void,
) {
  const [isPending, setIsPending] = useState(false)
  const running = useRef(false)

  const run = useCallback(
    async (input: TInput): Promise<TResult> => {
      if (running.current) throw new Error('Ação já em andamento.')
      running.current = true
      setIsPending(true)
      try {
        const result = await action(input)
        try {
          await onSuccess?.()
        } catch {
          // A lista atualiza no próximo refetch; o segredo, não: já foi gerado.
        }
        return result
      } finally {
        running.current = false
        setIsPending(false)
      }
    },
    [action, onSuccess],
  )

  return { run, isPending }
}
