// Dicionário versionado + testado de frases que indicam pedido de parar.
// Trocar palavras exige PR (não config por org) para dar rastro, revisão e teste.
//
// Lição 2026-10-05 (bug Erica): `text.includes('chega')` casou 'chegada' numa
// resposta de clínica — entradas de 1 palavra são SEMPRE 'exact-word' agora,
// garantido por teste em dictionary.test.ts.
//
// Lição 27/09: cliente citou "responda PARAR" (rodapé do próprio DizPara) e o
// substring casou — o detector agora remove o rodapé antes (strip-dizpara-footer).

export type OptOutLevel = 'optout' | 'pause' | 'flag'
export type OptOutMatchKind = 'exact-word' | 'substring'
export type OptOutCategory =
  | 'pedido_direto'
  | 'ameaca_legal'
  | 'bloqueio_anunciado'
  | 'acusacao_spam'
  | 'sem_interesse'
  | 'irritacao'

export interface DictionaryEntry {
  phrase: string
  kind: OptOutMatchKind
  level: OptOutLevel
  category: OptOutCategory
}

export const DICTIONARY: readonly DictionaryEntry[] = [
  // ─── OPTOUT (descadastra na hora) ───────────────────────────────────────────
  // 1 palavra: exact-word obrigatório (lição Erica)
  { phrase: 'parar',        kind: 'exact-word', level: 'optout', category: 'pedido_direto' },
  { phrase: 'pare',         kind: 'exact-word', level: 'optout', category: 'pedido_direto' },
  { phrase: 'stop',         kind: 'exact-word', level: 'optout', category: 'pedido_direto' },
  { phrase: 'sair',         kind: 'exact-word', level: 'optout', category: 'pedido_direto' },
  { phrase: 'remover',      kind: 'exact-word', level: 'optout', category: 'pedido_direto' },
  { phrase: 'cancelar',     kind: 'exact-word', level: 'optout', category: 'pedido_direto' },
  { phrase: 'cancela',      kind: 'exact-word', level: 'optout', category: 'pedido_direto' },
  { phrase: 'cancele',      kind: 'exact-word', level: 'optout', category: 'pedido_direto' },
  { phrase: 'descadastrar', kind: 'exact-word', level: 'optout', category: 'pedido_direto' },
  { phrase: 'descadastre',  kind: 'exact-word', level: 'optout', category: 'pedido_direto' },
  { phrase: 'descadastra',  kind: 'exact-word', level: 'optout', category: 'pedido_direto' },
  { phrase: 'unsubscribe',  kind: 'exact-word', level: 'optout', category: 'pedido_direto' },
  // Frases (2+ palavras): substring OK, com cuidado.
  // "nao quero mais" (sozinho) foi REMOVIDO: casa "não quero mais esperar", "não quero mais barato".
  // Fica só com contexto explícito.
  { phrase: 'nao quero receber',          kind: 'substring', level: 'optout', category: 'pedido_direto' },
  { phrase: 'nao quero mais mensagens',   kind: 'substring', level: 'optout', category: 'pedido_direto' },
  { phrase: 'nao quero mais nada disso',  kind: 'substring', level: 'optout', category: 'pedido_direto' },
  { phrase: 'me descadastra',             kind: 'substring', level: 'optout', category: 'pedido_direto' },
  { phrase: 'me descadastre',             kind: 'substring', level: 'optout', category: 'pedido_direto' },
  { phrase: 'me descadastrem',            kind: 'substring', level: 'optout', category: 'pedido_direto' },
  { phrase: 'me remova',                  kind: 'substring', level: 'optout', category: 'pedido_direto' },
  // REMOVIDAS por ambiguidade (revisor sênior, 2026-10-05):
  //   `me remove`     → casa "me remove dessa dor"
  //   `me retira`     → casa "me retira uma dúvida"
  //   `me tira`       → casa "me tira uma dúvida", "nosso time tira"
  //   `me exclui`     → casa "me excluiu da reunião"
  //   `cancela ai`    → casa "cancela ainda"
  // Mantidas só as formas COM contexto explícito de lista.
  { phrase: 'me tira dessa lista',        kind: 'substring', level: 'optout', category: 'pedido_direto' },
  { phrase: 'me tira daqui',              kind: 'substring', level: 'optout', category: 'pedido_direto' },
  { phrase: 'sair da lista',              kind: 'substring', level: 'optout', category: 'pedido_direto' },
  { phrase: 'cancelar inscricao',         kind: 'substring', level: 'optout', category: 'pedido_direto' },
  { phrase: 'descadastra ai',             kind: 'substring', level: 'optout', category: 'pedido_direto' },
  { phrase: 'remove meu numero',          kind: 'substring', level: 'optout', category: 'pedido_direto' },
  { phrase: 'remova meu numero',          kind: 'substring', level: 'optout', category: 'pedido_direto' },
  { phrase: 'tira meu numero',            kind: 'substring', level: 'optout', category: 'pedido_direto' },
  { phrase: 'tire meu numero',            kind: 'substring', level: 'optout', category: 'pedido_direto' },
  { phrase: 'retira meu numero',          kind: 'substring', level: 'optout', category: 'pedido_direto' },
  { phrase: 'retire meu numero',          kind: 'substring', level: 'optout', category: 'pedido_direto' },
  { phrase: 'exclui meu numero',          kind: 'substring', level: 'optout', category: 'pedido_direto' },
  { phrase: 'exclua meu numero',          kind: 'substring', level: 'optout', category: 'pedido_direto' },
  { phrase: 'apaga meu numero',           kind: 'substring', level: 'optout', category: 'pedido_direto' },
  { phrase: 'apague meu numero',          kind: 'substring', level: 'optout', category: 'pedido_direto' },
  { phrase: 'tira meu contato',           kind: 'substring', level: 'optout', category: 'pedido_direto' },
  { phrase: 'tire meu contato',           kind: 'substring', level: 'optout', category: 'pedido_direto' },
  { phrase: 'exclui meu contato',         kind: 'substring', level: 'optout', category: 'pedido_direto' },
  { phrase: 'exclua meu contato',         kind: 'substring', level: 'optout', category: 'pedido_direto' },
  { phrase: 'remove meu contato',         kind: 'substring', level: 'optout', category: 'pedido_direto' },
  { phrase: 'remova meu contato',         kind: 'substring', level: 'optout', category: 'pedido_direto' },
  { phrase: 'apaga meu contato',          kind: 'substring', level: 'optout', category: 'pedido_direto' },
  { phrase: 'apague meu contato',         kind: 'substring', level: 'optout', category: 'pedido_direto' },
  { phrase: 'numero errado',              kind: 'substring', level: 'optout', category: 'pedido_direto' },
  { phrase: 'me tire da lista',           kind: 'substring', level: 'optout', category: 'pedido_direto' },
  { phrase: 'me tirem da lista',          kind: 'substring', level: 'optout', category: 'pedido_direto' },
  { phrase: 'me retire',                  kind: 'substring', level: 'optout', category: 'pedido_direto' },
  { phrase: 'me exclua',                  kind: 'substring', level: 'optout', category: 'pedido_direto' },
  { phrase: 'descadastrem',               kind: 'exact-word', level: 'optout', category: 'pedido_direto' },
  { phrase: 'quero ser removido',         kind: 'substring', level: 'optout', category: 'pedido_direto' },
  { phrase: 'quero ser removida',         kind: 'substring', level: 'optout', category: 'pedido_direto' },
  { phrase: 'nao quero',                  kind: 'exact-word', level: 'optout', category: 'pedido_direto' },

  // ─── OPTOUT — ameaça legal (SUBIU de pause para optout) ─────────────────────
  { phrase: 'procon',                     kind: 'exact-word', level: 'optout', category: 'ameaca_legal' },
  { phrase: 'advogado',                   kind: 'exact-word', level: 'optout', category: 'ameaca_legal' },
  { phrase: 'anatel',                     kind: 'exact-word', level: 'optout', category: 'ameaca_legal' },
  { phrase: 'lgpd',                       kind: 'exact-word', level: 'optout', category: 'ameaca_legal' },
  { phrase: 'vou denunciar',              kind: 'substring',  level: 'optout', category: 'ameaca_legal' },
  { phrase: 'vou te denunciar',           kind: 'substring',  level: 'optout', category: 'ameaca_legal' },
  { phrase: 'vou processar',              kind: 'substring',  level: 'optout', category: 'ameaca_legal' },
  { phrase: 'vou te processar',           kind: 'substring',  level: 'optout', category: 'ameaca_legal' },
  // "direito do consumidor"/"orgao de defesa"/"ministerio publico" descem para PAUSE
  // porque também são termos profissionais ("Atendemos direito do consumidor",
  // "Trabalho no ministério público") — ambíguos sem verbo de ameaça.
  { phrase: 'direito do consumidor',      kind: 'substring',  level: 'pause',  category: 'ameaca_legal' },
  { phrase: 'orgao de defesa',            kind: 'substring',  level: 'pause',  category: 'ameaca_legal' },
  { phrase: 'ministerio publico',         kind: 'substring',  level: 'pause',  category: 'ameaca_legal' },

  // ─── PAUSE (pausa reversível) — frases inequívocas no meio ──────────────────
  { phrase: 'para de me mandar',          kind: 'substring', level: 'pause', category: 'pedido_direto' },
  { phrase: 'para de me enviar',          kind: 'substring', level: 'pause', category: 'pedido_direto' },
  { phrase: 'para de me chamar',          kind: 'substring', level: 'pause', category: 'pedido_direto' },
  { phrase: 'para de mandar',             kind: 'substring', level: 'pause', category: 'pedido_direto' },
  { phrase: 'para de enviar',             kind: 'substring', level: 'pause', category: 'pedido_direto' },
  { phrase: 'parem de me mandar',         kind: 'substring', level: 'pause', category: 'pedido_direto' },
  { phrase: 'parem de me enviar',         kind: 'substring', level: 'pause', category: 'pedido_direto' },
  { phrase: 'nao me mande',               kind: 'substring', level: 'pause', category: 'pedido_direto' },
  { phrase: 'nao me envie',               kind: 'substring', level: 'pause', category: 'pedido_direto' },
  { phrase: 'nao mande mais',             kind: 'substring', level: 'pause', category: 'pedido_direto' },
  { phrase: 'nao envie mais',             kind: 'substring', level: 'pause', category: 'pedido_direto' },
  { phrase: 'chega de mensagem',          kind: 'substring', level: 'pause', category: 'pedido_direto' },
  { phrase: 'chega de mensagens',         kind: 'substring', level: 'pause', category: 'pedido_direto' },
  { phrase: 'chega de me mandar',         kind: 'substring', level: 'pause', category: 'pedido_direto' },
  { phrase: 'ja falei que nao',           kind: 'substring', level: 'pause', category: 'pedido_direto' },
  { phrase: 'ja disse que nao',           kind: 'substring', level: 'pause', category: 'pedido_direto' },
  { phrase: 'nao insista',                kind: 'substring', level: 'pause', category: 'pedido_direto' },
  { phrase: 'nao insiste',                kind: 'substring', level: 'pause', category: 'pedido_direto' },
  { phrase: 'me deixa em paz',            kind: 'substring', level: 'pause', category: 'irritacao' },

  // ─── PAUSE — bloqueio anunciado ─────────────────────────────────────────────
  { phrase: 'vou bloquear',               kind: 'substring', level: 'pause', category: 'bloqueio_anunciado' },
  { phrase: 'vou te bloquear',            kind: 'substring', level: 'pause', category: 'bloqueio_anunciado' },
  { phrase: 'bloquear seu numero',        kind: 'substring', level: 'pause', category: 'bloqueio_anunciado' },
  { phrase: 'vou marcar como spam',       kind: 'substring', level: 'pause', category: 'bloqueio_anunciado' },
  { phrase: 'marcar como spam',           kind: 'substring', level: 'pause', category: 'bloqueio_anunciado' },
  { phrase: 'vou reportar',               kind: 'substring', level: 'pause', category: 'bloqueio_anunciado' },
  { phrase: 'denunciar numero',           kind: 'substring', level: 'pause', category: 'bloqueio_anunciado' },

  // ─── FLAG (só sinaliza, não pausa) — ambiguidade em pt-BR ───────────────────
  // "basta", "chega", "cansei" foram REMOVIDOS do dicionário (2026-10-05): como
  // palavras isoladas elas aparecem em contexto neutro ("basta enviar", "ordem
  // de chegada", "chega mais perto") e geravam falso positivo mesmo em FLAG,
  // enchendo a tela de notificações sem motivo. Só captamos "cansei" com frase
  // ("cansei disso tudo", "ja cansei de receber") se um dia alguém pedir — por
  // ora, confiamos nas frases 2+ palavras abaixo.
  { phrase: 'nao enche',                  kind: 'substring',  level: 'flag', category: 'irritacao' },
  { phrase: 'para de encher',             kind: 'substring',  level: 'flag', category: 'irritacao' },
  { phrase: 'insuportavel',               kind: 'exact-word', level: 'flag', category: 'irritacao' },
  { phrase: 'nao tenho interesse',        kind: 'substring',  level: 'flag', category: 'sem_interesse' },
  { phrase: 'sem interesse',              kind: 'substring',  level: 'flag', category: 'sem_interesse' },
  { phrase: 'nao me interessa',           kind: 'substring',  level: 'flag', category: 'sem_interesse' },
  { phrase: 'nao preciso',                kind: 'substring',  level: 'flag', category: 'sem_interesse' },
  { phrase: 'agradeco mas nao',           kind: 'substring',  level: 'flag', category: 'sem_interesse' },
  { phrase: 'obrigado mas nao',           kind: 'substring',  level: 'flag', category: 'sem_interesse' },
  { phrase: 'obrigada mas nao',           kind: 'substring',  level: 'flag', category: 'sem_interesse' },

  // ─── FLAG — acusação de spam (sinaliza, não pausa) ──────────────────────────
  { phrase: 'propaganda',                 kind: 'exact-word', level: 'flag', category: 'acusacao_spam' },
  { phrase: 'nao autorizei',              kind: 'substring',  level: 'flag', category: 'acusacao_spam' },
  { phrase: 'quem te deu meu contato',    kind: 'substring',  level: 'flag', category: 'acusacao_spam' },
  { phrase: 'de onde tirou meu numero',   kind: 'substring',  level: 'flag', category: 'acusacao_spam' },
  { phrase: 'como conseguiu meu numero',  kind: 'substring',  level: 'flag', category: 'acusacao_spam' },
] as const
