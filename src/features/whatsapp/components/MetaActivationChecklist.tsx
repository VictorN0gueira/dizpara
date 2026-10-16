// src/features/whatsapp/components/MetaActivationChecklist.tsx
//
// Checklist proativo de ativação da conexão Meta (Bloco 5, Fase 3) -- lê
// billing_status/waba_health (migration 532, populados por
// check-whatsapp-status/meta-embedded-signup-callback/meta-token-refresh).
// Convive com o banner REATIVO de pagamento já existente em Connections.tsx
// (hasBillingIssue, baseado em error_kind='billing_not_configured' de envios
// que já falharam) -- este aqui é o sinal ANTES da falha.
import { useQuery } from '@tanstack/react-query'
import { CheckCircle, Warning, Circle } from '@phosphor-icons/react'
import { supabase } from '@/shared/lib/supabase'
import { extractMetaHealthErrors, formatMetaHealthErrorLabel } from '@/shared/lib/metaHealthErrors'
import type { DbWhatsAppInstance } from '@/shared/types/database'

interface Props {
  instance: DbWhatsAppInstance
}

export function MetaActivationChecklist({ instance }: Props) {
  const { data: hasApprovedTemplate } = useQuery({
    queryKey: ['whatsapp-has-approved-template', instance.id],
    queryFn: async () => {
      const { count } = await supabase
        .from('whatsapp_templates')
        .select('id', { count: 'exact', head: true })
        .eq('instance_id', instance.id)
        .eq('status', 'approved')
      return (count ?? 0) > 0
    },
  })

  const billingOk = instance.billing_status === 'ok'
  const billingUnknown = instance.billing_status === 'unknown'
  const allDone = billingOk && hasApprovedTemplate === true

  // waba_health já vem com o payload completo da Graph API (toda consulta de
  // saúde grava rawHealth em whatsapp_instances.waba_health) -- extrai o
  // error_code real, se a Meta tiver mandado um, em vez de só o balde
  // ok/limited/blocked/missing. Nenhuma chamada nova à Meta é necessária.
  const metaHealthErrors = extractMetaHealthErrors(instance.waba_health)
  const specificErrorLabel = metaHealthErrors[0] ? formatMetaHealthErrorLabel(metaHealthErrors[0]) : null

  // Selo compacto quando tudo certo -- não ocupa espaço permanente no card
  // de uma conexão que já está 100% configurada.
  if (allDone) {
    return (
      <div className="flex items-center gap-1.5 text-[11px] text-green-700 dark:text-green-400">
        <CheckCircle size={13} weight="fill" />
        Conexão totalmente ativada
      </div>
    )
  }

  return (
    <div className="rounded-xl border border-border bg-muted/20 px-3.5 py-2.5 space-y-1.5">
      <p className="text-[11px] font-semibold text-muted-foreground">Checklist de ativação</p>
      <ChecklistItem done label="Conectado" />
      <ChecklistItem
        done={billingOk}
        pending={billingUnknown}
        label={
          billingUnknown
            ? 'Pagamento — verificando…'
            : billingOk
              ? 'Pagamento configurado'
              // billing_status só é literalmente sobre pagamento em 'missing'
              // (erro 141006 confirmado -- _shared/whatsapp/waba-health.ts).
              // 'blocked'/'limited' vêm de can_send_message BLOCKED/LIMITED
              // sem esse erro específico -- podem ser qualidade/política, não
              // necessariamente pagamento. Achado de honestidade 2026-09-30:
              // rotular os 3 como "Pagamento pendente" seria impreciso.
              : instance.billing_status === 'missing'
                ? 'Pagamento pendente no WhatsApp Manager'
                // 'limited'/'blocked' sem código específico reconhecido caem
                // nos textos genéricos de sempre; com código (ex.: 141010 =
                // negócio não verificado), specificErrorLabel substitui por
                // um motivo real em vez de um balde genérico.
                : specificErrorLabel ?? (
                    instance.billing_status === 'limited'
                      ? 'Limite de mensagens restrito pela Meta'
                      : 'Restrição de envio detectada pela Meta'
                  )
        }
        action={!billingOk && !billingUnknown ? (
          <a
            href="https://business.facebook.com/wa/manage/home/"
            target="_blank"
            rel="noopener noreferrer"
            className="text-[11px] font-semibold text-brand-blue hover:underline"
          >
            Configurar
          </a>
        ) : undefined}
      />
      <ChecklistItem
        done={hasApprovedTemplate === true}
        label={hasApprovedTemplate === true ? '1º template aprovado' : 'Aguardando 1º template aprovado'}
      />
      <p className="text-[10px] text-muted-foreground/80 pt-0.5">
        Cadastre o pagamento em Real (BRL) — a Meta exige moeda local até 30/06/2027.
      </p>
    </div>
  )
}

function ChecklistItem({ done, pending, label, action }: { done: boolean; pending?: boolean; label: string; action?: React.ReactNode }) {
  return (
    <div className="flex items-center justify-between gap-2">
      <div className="flex items-center gap-1.5 text-[11px]">
        {done
          ? <CheckCircle size={13} weight="fill" className="text-green-600 flex-shrink-0" />
          : pending
            ? <Circle size={13} className="text-muted-foreground flex-shrink-0" />
            : <Warning size={13} weight="fill" className="text-amber-500 flex-shrink-0" />
        }
        <span className={done ? 'text-foreground' : 'text-muted-foreground'}>{label}</span>
      </div>
      {action}
    </div>
  )
}
