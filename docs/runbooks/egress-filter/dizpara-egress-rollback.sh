#!/bin/bash
# Remove o filtro de egress (desfaz exatamente o que dizpara-egress-apply instala). Idempotente: rodar sem filtro nao faz nada.
# Ordem importa: primeiro tira o salto do DOCKER-USER, depois esvazia e apaga as cadeias (a DIZPARA-EGRESS referencia a -BLOCK).
IPT="iptables -w 5"
while $IPT -D DOCKER-USER -j DIZPARA-EGRESS 2>/dev/null; do :; done
$IPT -F DIZPARA-EGRESS 2>/dev/null
$IPT -X DIZPARA-EGRESS 2>/dev/null
$IPT -F DIZPARA-EGRESS-BLOCK 2>/dev/null
$IPT -X DIZPARA-EGRESS-BLOCK 2>/dev/null
echo "[egress] filtro removido"
exit 0
