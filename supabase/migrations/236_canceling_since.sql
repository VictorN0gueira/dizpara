-- CSB-001: Adiciona canceling_since para TTL de 10 min no lock de cancelamento.
-- Sem esse campo, um crash após status='canceling' deixa a org permanentemente
-- bloqueada de cancelar — nenhuma requisição futura consegue adquirir o lock.
-- Com o timestamp, cancel-subscription pode roubar locks com > 10 min de idade.
ALTER TABLE public.subscriptions
  ADD COLUMN IF NOT EXISTS canceling_since TIMESTAMPTZ;
