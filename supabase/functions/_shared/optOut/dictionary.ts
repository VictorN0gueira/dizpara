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
  // Frases (2+ palavras): substring OK
  { phrase: 'nao quero mais',             kind: 'substring', level: 'optout', category: 'pedido_direto' },
  { phrase: 'nao quero receber',          kind: 'substring', level: 'optout', category: 'pedido_direto' },
  { phrase: 'nao quero mais mensagens',   kind: 'substring', level: 'optout', category: 'pedido_direto' },
  { phrase: 'nao quero mais nada',        kind: 'substring', level: 'optout', category: 'pedido_direto' },
  { phrase: 'me descadastra',             kind: 'substring', level: 'optout', category: 'pedido_direto' },
  { phrase: 'me descadastre',             kind: 'substring', level: 'optout', category: 'pedido_direto' },
  { phrase: 'me descadastrem',            kind: 'substring', level: 'optout', category: 'pedido_direto' },
  { phrase: 'me remova',                  kind: 'substring', level: 'optout', category: 'pedido_direto' },
  { phrase: 'me remove',                  kind: 'substring', level: 'optout', category: 'pedido_direto' },
  { phrase: 'me retira',                  kind: 'substring', level: 'optout', category: 'pedido_direto' },
  { phrase: 'me tira',                    kind: 'substring', level: 'optout', category: 'pedido_direto' },
  { phrase: 'me tira dessa lista',        kind: 'substring', level: 'optout', category: 'pedido_direto' },
  { phrase: 'me exclui',                  kind: 'substring', level: 'optout', category: 'pedido_direto' },
  { phrase: 'me tira daqui',              kind: 'substring', level: 'optout', category: 'pedido_direto' },
  { phrase: 'sair da lista',              kind: 'substring', level: 'optout', category: 'pedido_direto' },
  { phrase: 'cancelar inscricao',         kind: 'substring', level: 'optout', category: 'pedido_direto' },
  { phrase: 'cancela ai',                 kind: 'substring', level: 'optout', category: 'pedido_direto' },
  { phrase: 'descadastra ai',             kind: 'substring', level: 'optout', category: 'pedido_direto' },
  { phrase: 'remove meu numero',          kind: 'substring', level: 'optout', category: 'pedido_direto' },
  { phrase: 'tira meu numero',            kind: 'substring', level: 'optout', category: 'pedido_direto' },
  { phrase: 'exclui meu numero',          kind: 'substring', level: 'optout', category: 'pedido_direto' },

  // ─── OPTOUT — ameaça legal (SUBIU de pause para optout) ─────────────────────
  { phrase: 'procon',                     kind: 'exact-word', level: 'optout', category: 'ameaca_legal' },
  { phrase: 'advogado',                   kind: 'exact-word', level: 'optout', category: 'ameaca_legal' },
  { phrase: 'anatel',                     kind: 'exact-word', level: 'optout', category: 'ameaca_legal' },
  { phrase: 'lgpd',                       kind: 'exact-word', level: 'optout', category: 'ameaca_legal' },
  { phrase: 'vou denunciar',              kind: 'substring',  level: 'optout', category: 'ameaca_legal' },
  { phrase: 'vou te denunciar',           kind: 'substring',  level: 'optout', category: 'ameaca_legal' },
  { phrase: 'vou processar',              kind: 'substring',  level: 'optout', category: 'ameaca_legal' },
  { phrase: 'vou te processar',           kind: 'substring',  level: 'optout', category: 'ameaca_legal' },
  { phrase: 'direito do consumidor',      kind: 'substring',  level: 'optout', category: 'ameaca_legal' },
  { phrase: 'orgao de defesa',            kind: 'substring',  level: 'optout', category: 'ameaca_legal' },
  { phrase: 'ministerio publico',         kind: 'substring',  level: 'optout', category: 'ameaca_legal' },

  // ─── PAUSE (pausa reversível) — frases inequívocas no meio ──────────────────
  { phrase: 'para de me mandar',          kind: 'substring', level: 'pause', category: 'pedido_direto' },
  { phrase: 'para de me enviar',          kind: 'substring', level: 'pause', category: 'pedido_direto' },
  { phrase: 'para de me chamar',          kind: 'substring', level: 'pause', category: 'pedido_direto' },
  { phrase: 'pra de me manda',            kind: 'substring', level: 'pause', category: 'pedido_direto' },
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
