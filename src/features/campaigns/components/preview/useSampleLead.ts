// src/features/campaigns/components/preview/useSampleLead.ts
//
// Estado de "qual lead usar no preview". Sem leads reais passados (`leads`
// vazio), usa o MESMO exemplo hardcoded que WhatsAppPhonePreview.tsx já
// usava antes deste bloco (João Silva/São Paulo/Restaurante) -- 0 mudança
// visual pros 2 call sites migrados nesta bloc, que não passam leads
// reais ainda. Futuros blocos (4 estúdio / 6 wizard) plugam leads reais
// passando `leads` não-vazio.

import { useMemo, useState } from 'react'
import type { MessageVarsLead } from '@/shared/lib/messageVars'

export interface SampleLeadOption extends MessageVarsLead {
  id: string
  label: string
}

const DEFAULT_SAMPLE: SampleLeadOption = {
  id: '__default__',
  label: 'João Silva (exemplo)',
  name: 'João Silva',
  email: 'joao@email.com',
  phone: '(11) 98765-4321',
  city: 'São Paulo',
  category: 'Restaurante',
}

export function useSampleLead(leads: SampleLeadOption[] = []) {
  const options = useMemo(() => (leads.length > 0 ? leads : [DEFAULT_SAMPLE]), [leads])
  const [selectedId, setSelectedId] = useState(options[0].id)
  const lead = options.find(o => o.id === selectedId) ?? options[0]
  return { lead, options, selectedId, setSelectedId }
}
