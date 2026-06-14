// Catálogo curado de nichos agrupados por modelo de negócio (B2B / B2C).
//
// A API do Google Maps categoriza por TIPO de estabelecimento, não por modelo de
// negócio. Então, em vez de "filtrar por B2B/B2C" (que a fonte não suporta), damos
// ao usuário sugestões de nichos já agrupadas — resolve a dor de "não sei o que
// buscar para achar o tipo de cliente certo". Usado no buscador de leads e no Radar.

export interface NicheGroup {
  key: 'b2b' | 'b2c'
  label: string
  hint: string
  niches: string[]
}

export const NICHE_CATEGORIES: NicheGroup[] = [
  {
    key: 'b2b',
    label: 'Vende para empresas (B2B)',
    hint: 'Negócios cujo cliente é outra empresa',
    niches: [
      'Distribuidora', 'Indústria', 'Atacadista', 'Agência de marketing',
      'Escritório de contabilidade', 'Empresa de TI', 'Transportadora',
      'Gráfica', 'Fornecedor de equipamentos', 'Consultoria empresarial',
      'Importadora', 'Empresa de logística',
    ],
  },
  {
    key: 'b2c',
    label: 'Vende para o consumidor (B2C)',
    hint: 'Negócios que atendem o consumidor final',
    niches: [
      'Restaurante', 'Salão de beleza', 'Academia', 'Clínica odontológica',
      'Loja de roupas', 'Petshop', 'Barbearia', 'Padaria',
      'Lanchonete', 'Oficina mecânica', 'Clínica de estética', 'Imobiliária',
    ],
  },
]
