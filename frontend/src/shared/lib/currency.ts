// Taxa de câmbio pra estimativa de custo em BRL nos painéis de superadmin
// (Places API, custo de IA). Não é uma cotação em tempo real — é só uma
// referência aproximada pro superadmin ter noção de ordem de grandeza.
// Ver Acessos/Custos/Custos - DizPARA pra origem do valor.
export const USD_TO_BRL = 5.75

export function formatBRL(usd: number): string {
  const brl = usd * USD_TO_BRL
  // Modelos baratos (ex: gpt-4o-mini) custam frações de centavo por chamada —
  // com só 2 casas decimais, qualquer valor abaixo de meio centavo arredonda
  // pra "R$ 0,00" e passa a impressão de que a chamada não foi contabilizada
  // (achado real: usuário testou "Qualificação manual de leads" e viu R$0,00
  // tanto por ponto de uso quanto por org, achando que não tinha registrado,
  // quando na verdade o custo real era ~R$0,0012 por chamada). Mostra mais
  // casas decimais só nesse caso raro, sem afetar valores "normais".
  if (brl > 0 && brl < 0.005) {
    return brl.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL', minimumFractionDigits: 4, maximumFractionDigits: 4 })
  }
  return brl.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' })
}
