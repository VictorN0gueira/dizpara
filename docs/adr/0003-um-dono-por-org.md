# 0003 — No máximo um `owner` por organização

**Status:** Aceito, vigente.

## Contexto

O role `owner` tem acesso total à organização, incluindo exclusão de conta e dados. Ter múltiplos owners numa mesma org cria ambiguidade de responsabilidade e superfície de ataque maior (qualquer owner comprometido = controle total).

## Decisão

Uma organização tem **no máximo um** `owner`, reforçado em duas camadas:

- Nas Edge Functions que criam/alteram role (`create_org_member`, `update_user_profile` em `admin-actions`) — checagem explícita antes de promover alguém a owner.
- Na UI do superadmin, confirmação extra antes de criar um usuário como "Dono" numa organização.

## Consequências

- **Positivo:** invariante de negócio clara — sempre existe exatamente um responsável final por org (ou zero, nunca dois).
- **Negativo:** transferir posse exige um passo explícito de "rebaixar o owner atual, promover o novo" — não existe "adicionar mais um dono" como atalho.
- Rebaixar/remover o owner sem promover outro deixa a org sem dono — cenário que a validação também trata (bloqueia ou exige substituto, conforme o fluxo).
