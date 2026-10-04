import { CheckCircle, Clock, Prohibit, XCircle } from '@phosphor-icons/react'
import type { CampaignStatus, RecipientStatus } from '@/shared/types/database'

// Badge de status de campanha (rascunho/agendada/enviando/concluida/pausada/erro).
// Compartilhado entre CampaignDetail.tsx e WhatsAppGroupDetail.tsx — evita
// duas cópias divergindo quando um novo status for adicionado no futuro.
export const campaignStatusConfig: Record<CampaignStatus, { label: string; variant: 'default' | 'cyan' | 'success' | 'destructive' | 'warning' | 'secondary' }> = {
  rascunho: { label: 'Rascunho', variant: 'secondary' },
  agendada: { label: 'Agendada', variant: 'warning' },
  enviando: { label: 'Enviando', variant: 'cyan' },
  concluida: { label: 'Concluída', variant: 'success' },
  pausada: { label: 'Pausada', variant: 'warning' },
  erro: { label: 'Erro', variant: 'destructive' },
}

// Ícone/label/cor de status de recipient. 'abriu'/'clicou' só ocorrem em
// recipients de e-mail — nunca em grupo de WhatsApp (que não tem tracking
// de abertura/clique) — mas ficam aqui porque o tipo RecipientStatus é
// compartilhado; quem consome só grupo nunca vai indexar essas chaves.
export const recipientStatusConfig: Record<RecipientStatus, { label: string; icon: React.ReactNode; color: string }> = {
  pendente:     { label: 'Pendente',    icon: <Clock size={12} />,       color: 'text-muted-foreground' },
  processando:  { label: 'Pendente',    icon: <Clock size={12} />,       color: 'text-muted-foreground' },
  enviado:      { label: 'Enviado',     icon: <CheckCircle size={12} />, color: 'text-green-500' },
  falhou:       { label: 'Falhou',      icon: <XCircle size={12} />,     color: 'text-destructive' },
  pulado:       { label: 'Pulado',      icon: <Prohibit size={12} />,    color: 'text-muted-foreground' },
  abriu:        { label: 'Abriu',       icon: <CheckCircle size={12} />, color: 'text-brand-cyan' },
  clicou:       { label: 'Clicou',      icon: <CheckCircle size={12} />, color: 'text-brand-blue' },
}
