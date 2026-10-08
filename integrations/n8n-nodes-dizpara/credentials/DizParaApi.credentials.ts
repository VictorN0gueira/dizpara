import type { IAuthenticateGeneric, ICredentialTestRequest, ICredentialType, INodeProperties } from 'n8n-workflow'

// Credencial do DizPara: um token Bearer (`dzp_live_…`) criado em "API e Integrações → Tokens". O token pertence a UM usuário e só tem
// os escopos marcados na criação (menor privilégio) — crie um token por integração, com validade. O N8N guarda o valor criptografado;
// ele nunca aparece nos logs de execução nem no JSON do workflow.
export class DizParaApi implements ICredentialType {
  name = 'dizParaApi'
  displayName = 'DizPara API'
  documentationUrl = 'https://dizpara.com/ajuda'

  properties: INodeProperties[] = [
    {
      displayName: 'Token da API',
      name: 'apiToken',
      type: 'string',
      typeOptions: { password: true },
      default: '',
      required: true,
      description: 'Token criado em API e Integrações → Tokens no DizPara (começa com dzp_live_). Copie na hora: ele não é mostrado de novo.',
    },
    {
      displayName: 'URL base',
      name: 'baseUrl',
      type: 'string',
      default: 'https://api.dizpara.com/v1',
      description: 'Só https. Mude apenas se o DizPara pedir.',
    },
  ]

  authenticate: IAuthenticateGeneric = {
    type: 'generic',
    properties: {
      headers: {
        Authorization: '=Bearer {{$credentials.apiToken}}',
      },
    },
  }

  // GET /me responde 200 com os dados da organização quando o token vale; 401 se ausente, revogado ou expirado.
  test: ICredentialTestRequest = {
    request: {
      baseURL: '={{$credentials.baseUrl}}',
      url: '/me',
    },
  }
}
