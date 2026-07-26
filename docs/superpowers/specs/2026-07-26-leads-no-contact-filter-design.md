# Filtro "Sem contato" na tela de Leads

## Contexto

A tela `/leads` já tem os filtros `hasEmailFilter`/`hasPhoneFilter` ("Tem e-mail"/"Tem telefone"), e o predicado que monta a query (`src/lib/leadFilters.ts:69-72`) já suporta o inverso (`hasEmail === false` → `email IS NULL`, `hasPhone === false` → `phone IS NULL`) — só a interface nunca expôs essa opção. Não existe hoje nenhuma forma de encontrar, de uma vez, os leads que não têm nenhum canal de contato (nem e-mail, nem telefone) para revisar e excluir.

A exclusão em si já existe e não muda: exclusão individual (ícone de lixeira por linha) e em massa (botão "Excluir" na barra de ações quando há leads selecionados).

## Decisão

- "Sem contato" significa **e-mail ausente E telefone ausente** (`email IS NULL AND phone IS NULL`) — não "falta pelo menos um dos dois". Um lead com e-mail mas sem telefone continua contatável e não deve aparecer neste filtro.
- "Telefone" aqui é a coluna `phone` (mesma coisa que o filtro "Tem telefone" já usa hoje) — não a validação de WhatsApp (`whatsapp_valid`). Não entra nenhuma lógica nova de WhatsApp válido/inválido nesta mudança.
- Nenhuma mudança de backend, RPC ou schema — a query já suporta os dois valores `false` simultâneos; falta só expor isso na UI.
- Reaproveita 100% a exclusão individual e em massa já existentes — nenhuma tela, modal ou confirmação nova.

## Mudanças

### 1. Novo estado `noContactFilter` em `Leads.tsx`

Terceiro `useState<boolean>`, ao lado de `hasEmailFilter`/`hasPhoneFilter`, seguindo o mesmo padrão de persistência na URL (`?noContact=true`) já usado pelos outros dois.

### 2. Novo chip "Sem contato"

Renderizado ao lado dos chips "Tem e-mail"/"Tem telefone" existentes (`Leads.tsx` por volta da linha 1751-1768). Comportamento:

- Ao ativar "Sem contato": desliga `hasEmailFilter` e `hasPhoneFilter` (se estiverem ativos) e liga `noContactFilter`.
- Ao ativar "Tem e-mail" ou "Tem telefone": desliga `noContactFilter` (se estiver ativo).
- Mutuamente exclusivos — nunca ativos ao mesmo tempo, para não gerar uma combinação contraditória (ex: "tem e-mail" + "sem contato" resultaria em zero linhas, de forma confusa para o usuário).

### 3. Wiring no objeto de filtros

Nos 3 pontos onde `hasEmailFilter`/`hasPhoneFilter` já são passados para a query/contagem/export (`Leads.tsx:489-490, 1398-1399, 1447-1448`) e no objeto de regras da Smart List (`Leads.tsx:994-995`): quando `noContactFilter` estiver ativo, passar `hasEmail: false, hasPhone: false` em vez do valor de `hasEmailFilter`/`hasPhoneFilter`. `applyLeadFilters` já trata esse par de valores corretamente (`src/lib/leadFilters.ts:69-72`) — nenhuma mudança nesse arquivo.

### 4. Dependências de query

Adicionar `noContactFilter` ao array de dependências do `queryKey` (`Leads.tsx:464`) e ao efeito que sincroniza a URL (`Leads.tsx:292`), para o filtro persistir ao recarregar a página e invalidar a query corretamente ao mudar.

## Testes / verificação

1. Criar (ou usar) um lead sem `email` e sem `phone`; ativar "Sem contato" e confirmar que ele aparece na lista.
2. Confirmar que um lead só sem telefone (mas com e-mail) **não** aparece com "Sem contato" ativo.
3. Ativar "Tem e-mail" e depois clicar "Sem contato" — confirmar que "Tem e-mail" desliga sozinho (e vice-versa).
4. Recarregar a página com "Sem contato" ativo na URL — confirmar que o filtro persiste.
5. Selecionar todos os leads filtrados e usar o botão "Excluir" em massa — confirmar que funciona sem mudança (infraestrutura já existente).
6. Excluir um lead individualmente pelo ícone de lixeira na linha — confirmar que funciona sem mudança.
7. "Salvar como Smart List" com "Sem contato" ativo — confirmar que a Smart List salva e reaplica o filtro corretamente.
