// Taxa de câmbio pra estimativa de custo em BRL nos painéis de superadmin
// (Places API, custo de IA). Não é uma cotação em tempo real — é só uma
// referência aproximada pro superadmin ter noção de ordem de grandeza.
// Ver Acessos/Custos/Custos - DizPARA pra origem do valor.
export const USD_TO_BRL = 5.75

export function formatBRL(usd: number): string {
  return (usd * USD_TO_BRL).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' })
}
