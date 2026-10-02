// Ids que ligam cada aba ao seu painel (aria-controls / aria-labelledby).
// `idBase` deve ser único por grupo de abas (use useId()).
export const tabId = (idBase: string, id: string): string => `${idBase}-tab-${id}`
export const panelId = (idBase: string, id: string): string => `${idBase}-panel-${id}`
