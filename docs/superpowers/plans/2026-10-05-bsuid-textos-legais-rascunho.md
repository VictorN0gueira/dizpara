# BSUID — rascunho dos textos legais (`2026-10d-accept`)

> **Status: RASCUNHO. NADA disto está no código.** `TERMS_VERSION` continua `2026-10c-accept`; nenhuma página foi editada.
> Publicar = subir `TERMS_VERSION` = **todo usuário fica atrás do modal de re-aceite** (`TermsGate`). Só vai ao ar depois de:
> (1) OK do jurídico sobre o texto; (2) fato-checagem linha a linha contra o código (tabela da seção 4);
> (3) o dono confirmar a data de publicação. Não sou advogado: o texto abaixo é um rascunho conservador.
>
> Decisão do dono (05/10): D4 = "nova versão de termos com re-aceite `2026-10d-accept`". Se as Tasks 8–11/13 (preferências de
> notificação) saírem antes, elas usam a `10d` e esta vira `10e` (nunca sufixo de dia; só letra).

## 1. O que muda para o titular (em linguagem simples)

A Meta (WhatsApp) passou a poder esconder o telefone de quem adota um *nome de usuário*. Quando isso acontece, ela identifica a pessoa por
um código próprio (BSUID). O DizPara passa a guardar esse código e o `@usuário` junto do lead — só de leads que já existem —, para continuar
mostrando a conversa e permitindo parar os envios quando a pessoa pede ("PARAR"). Nada disso é criado para quem nunca foi lead.

## 2. Alterações propostas (texto exato)

### 2.1 Política de Privacidade — seção 2 ("Dados que coletamos"), acrescentar bullet em "Dados gerados pelo uso da plataforma…"

Depois do bullet "Se você conecta um número via API oficial do WhatsApp Business Platform (Meta Cloud API)…":

> • Se você conecta um número via API oficial do WhatsApp: quando um lead já cadastrado conversa com você por esse canal, a Meta pode enviar, no lugar do telefone, um identificador do usuário no escopo da empresa (BSUID — um código que a Meta gera para cada pessoa e que substitui o telefone quando ela adota um nome de usuário) e o nome de usuário (@usuário) dela. Guardamos esses identificadores junto ao lead, apenas para reconhecer a conversa, mostrar o histórico, respeitar pedidos de descadastro e enviar mensagens a esse contato. Não criamos um lead novo a partir de uma mensagem de quem não está cadastrado.

### 2.2 Política — seção 3 ("Para que usamos seus dados"), nenhuma alteração

A finalidade (prestação do serviço) já cobre. Só confirmar que o jurídico concorda.

### 2.3 Política — seção 5 (subprocessadores), acrescentar uma frase ao item Meta/WhatsApp

> … Para contatos que adotaram nome de usuário, a Meta também fornece o identificador (BSUID) e o @usuário descritos na seção 2.

### 2.4 Política — seção 8 ("Retenção de dados"), acrescentar bullet

> • Identificadores do WhatsApp (BSUID e @usuário): mantidos enquanto o lead existir e apagados quando o lead é excluído ou anonimizado — inclusive pela anonimização automática de leads sem atividade (acima) — e junto com a conta, na exclusão da conta. As mensagens associadas seguem os prazos de retenção de mensagens desta seção.

### 2.5 Política — seção 9 (direitos do titular), acrescentar ao final do parágrafo de "titular de dados de um lead"

> Se a única informação que você tem sobre a sua relação com um de nossos clientes é o seu nome de usuário do WhatsApp (e não o seu e-mail ou telefone), escreva para contato@vnone.com.br informando o @usuário e o nome da empresa que falou com você: o pedido é tratado manualmente, pois o formulário automático confirma a identidade pelo e-mail.

*(Esta frase documenta a decisão técnica de NÃO estender o formulário automático a `username`: ver Ruling da Task 28 no plano.)*

### 2.6 Ajuda — nova pergunta na seção de WhatsApp oficial

> **Por que alguns contatos aparecem sem telefone?**
> A Meta permite que as pessoas adotem um nome de usuário no WhatsApp e, nesse caso, deixa de informar o telefone dela às empresas. Quando isso acontece com um lead que você já tem, o DizPara reconhece a conversa por um identificador interno da Meta e mostra o @usuário no detalhe do lead. O histórico, o pedido de "PARAR" e as automações continuam funcionando. Algumas mensagens — como templates de autenticação — não podem ser enviadas a contatos sem telefone visível; nesse caso o envio aparece como falha permanente com o motivo "Contato sem telefone visível".

### 2.7 Termos de Uso — nenhuma alteração

Nenhuma obrigação nova do cliente ou do DizPara. Confirmar com o jurídico.

### 2.8 Constantes (mesmo commit da publicação)

- `src/shared/lib/termsVersion.ts`: `TERMS_VERSION = '2026-10d-accept'`; `TERMS_PUBLISHED_AT` = data de publicação (horário de Brasília); novo parágrafo no comentário da versão; em `TERMS_CHANGES` acrescentar:
  > 'WhatsApp oficial: quando um contato adota nome de usuário, guardamos o identificador dele (e o @usuário) junto do lead para reconhecer a conversa; apagados com o lead (Política, seções 2 e 8).'
- Datas "Última atualização" de `Termos.tsx` (2 pontos), `Privacidade.tsx` (2 pontos) e `LGPD.tsx` (1 ponto).
- Testes: `termsVersion.test.ts` (lista de versões publicadas, estritamente crescente), `supabase/tests/terms_acceptance_monotonic_test.sql`, `e2e/prod/terms-gate-layout.spec.ts` (o modal ganha 1 item em "O que mudou" — **reconferir a altura** em 375×667 e nos laptops com barra de favoritos).
- Prova antes de publicar (lição de 2026-10-03): dry-run em transação com `ROLLBACK` chamando `record_terms_acceptance` como usuário comum com a versão nova; e o aceite de teste pela interface com a conta de teste — **sem usar a conta real do dono** sem avisá-lo para fechar abas antigas.

## 3. Pontos para o jurídico decidir

1. Basta atualizar a Política (e a Ajuda) ou a mudança exige também aviso no Termos? (Não mexe em obrigação contratual.)
2. Base legal do BSUID/@usuário: execução de contrato (art. 7º, V) do cliente com seus leads + legítimo interesse (IX) para reconhecer e respeitar o descadastro — confirmar.
3. A frase 2.5 (pedido manual para quem só tem @usuário) atende ao art. 18 da LGPD no prazo de 15 dias? Alternativa: construir a busca por @usuário no formulário público (rejeitada hoje por segurança: o único identificador confirmado ali é o e-mail).
4. O @usuário aparece só na tela (detalhe do lead) e na exportação LGPD da conta — não em CSV de leads, API pública nem webhooks de saída. Confirmar que isso não precisa de menção própria.

## 4. Fato-checagem (cada afirmação do texto × evidência no código) — a rodar ANTES de publicar

| Afirmação | Evidência esperada | Estado |
|---|---|---|
| Só guardamos de lead já existente; mensagem de desconhecido é descartada, não cria lead | `meta-whatsapp-webhook/index.ts` (`CRM de prospecção -- nunca cria lead`); golden `bsuid: BSUID-only de contato DESCONHECIDO` | verificado nos testes |
| Guardamos BSUID e @usuário junto ao lead | `migrations/602` (`lead_whatsapp_identities`), `_shared/whatsapp/lead-identity.ts` | verificado nos testes |
| Mostramos o @usuário no detalhe do lead | `LeadDetailModal.tsx` + `useLeadWhatsappIdentity.ts` | tsc ok; **conferir na tela depois do deploy** |
| O BSUID nunca vai para a tela | `useLeadWhatsappIdentity.test.ts` (select só de `username, superseded_at, last_seen_at`) | verificado |
| Apagado quando o lead é excluído/anonimizado, inclusive automático | `migrations/603` (`erase_lead_data`) + `anonymize_inactive_leads()` chama `erase_lead_data` (migration 369) | **conferir ao vivo após aplicar 603** |
| Apagado junto com a conta | `ON DELETE CASCADE` de `org_id` e `lead_id` em 602 | dry-run da 602 passou (33 PASS); **conferir exclusão de org inteira ao vivo** |
| Fora de CSV, API pública e webhooks de saída | `api_lead_payload` (migration 576) não tem identidades; evento `message.received` sai com `phone: null` e sem BSUID | verificado em 07/10: `trg_api_webhooks_message_received` (migration 572) monta o payload campo a campo (sem BSUID/username; `phone` pode ser `null`); nenhuma referência a BSUID/identidades em `_shared/api` nem nas migrations 57x/58x. **Reconferir no diff final da Task 30.** |
| Entra na exportação LGPD da conta | `export-user-data` + `_shared/whatsapp/lgpd-export.ts` | verificado nos testes |
| Template de autenticação não vai para contato sem telefone | erro 131062 → `bsuid_unsupported`, permanente | verificado nos testes; **não exercitado ao vivo** |
| Pedido manual por e-mail para quem só tem @usuário | `contato@vnone.com.br` já consta na Política | confirmar que a caixa é monitorada |

## 5. O que NÃO está neste rascunho

- Nenhum texto sobre o webhook `user_preferences` da Meta (preferência de marketing do usuário): fora de escopo (§9 do spec).
- Nada sobre o botão `REQUEST_CONTACT_INFO` (pedir o telefone ao usuário): follow-up.
