// Fonte única dos nomes de variáveis de interpolação exibidos na UI, por
// escopo. Antes desta extração, CampaignCreateModal.tsx e Automations.tsx
// declaravam essas listas localmente e podiam divergir silenciosamente (ex.:
// adicionar {empresa} em um lugar sem lembrar do outro) — Fase 5 do plano de
// "Mensagens Interativas do WhatsApp" consolida aqui, sem mudar nenhum
// comportamento visual (cada consumidor troca a declaração local por um
// import do mesmo array).
//
// Cada escopo é resolvido por um motor de substituição DIFERENTE — não são
// a mesma lista fatiada, são conjuntos de variáveis genuinamente distintos:
//   - CAMPAIGN_BODY_VARIABLES     → supabase/functions/_shared/message-vars.ts
//                                    (interpolateMessageBody, usado pelo envio
//                                    de campanhas/sequências)
//   - AUTOMATION_*_VARIABLES      → trigger-processor (ação de automação),
//                                    que enxerga status/score/tags do lead mas
//                                    NÃO cidade/empresa/data/hora
//
// (As variáveis de fluxo — FLOW_VARS, em src/features/automations/components/flow-editor/
// types.ts — já vivem centralizadas num único arquivo consumido por 3
// componentes; não fazem parte da duplicação que esta fase resolve.)

export interface CampaignBodyVariable {
  tag: string
  label: string
  desc: string
  leadOnly?: boolean
}

// Espelha exatamente o que _shared/message-vars.ts (interpolateMessageBody)
// sabe interpolar. Adicionar uma variável aqui SEM adicionar lá — ou
// vice-versa — é o tipo de drift que esta extração existe para prevenir;
// o teste de equivalência de message-vars.test.ts + o teste que trava este
// array (messageVariables.test.ts) são a rede de segurança para isso.
export const CAMPAIGN_BODY_VARIABLES: CampaignBodyVariable[] = [
  { tag: '{nome}', label: 'Nome', desc: 'Nome do lead', leadOnly: true },
  { tag: '{email}', label: 'Email', desc: 'Email do lead', leadOnly: true },
  { tag: '{telefone}', label: 'Telefone', desc: 'Telefone do lead', leadOnly: true },
  { tag: '{cidade}', label: 'Cidade', desc: 'Cidade do lead', leadOnly: true },
  { tag: '{empresa}', label: 'Empresa', desc: 'Categoria/empresa', leadOnly: true },
  { tag: '{data}', label: 'Data', desc: 'Data atual (DD/MM/AAAA)' },
  { tag: '{hora}', label: 'Hora', desc: 'Hora atual (HH:MM)' },
]

// Variáveis disponíveis nas ações de automação (Automations.tsx) — resolvidas
// pelo trigger-processor, não pelo send-whatsapp.
export const AUTOMATION_WHATSAPP_VARIABLES: string[] = ['{nome}', '{email}', '{telefone}', '{status}', '{score}', '{tags}']
export const AUTOMATION_EMAIL_VARIABLES: string[] = ['{nome}', '{email}', '{status}', '{score}']
export const AUTOMATION_NOTE_VARIABLES: string[] = ['{nome}', '{email}', '{status}', '{score}', '{tags}']

// Fase 3 (Bloco 2a): extraído de CampaignCreateModal.tsx:1186-1192 pra ser
// reusado por template-bindings.ts (defaultBindings precisa do mesmo
// vocabulário variável->campo do lead). Mesmo mapa, agora com um único
// dono -- CampaignCreateModal.tsx passa a importar em vez de redeclarar.
export const VAR_TO_COLUMN: Record<string, { col: 'name' | 'email' | 'phone' | 'city' | 'category'; label: string }> = {
  nome:     { col: 'name',     label: 'nome' },
  empresa:  { col: 'category', label: 'empresa' },
  cidade:   { col: 'city',     label: 'cidade' },
  email:    { col: 'email',    label: 'e-mail' },
  telefone: { col: 'phone',    label: 'telefone' },
}
