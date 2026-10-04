import { WEBHOOK_SIGNATURE_TOLERANCE_SECONDS as TOLERANCE } from './apiConstants'

// Snippets de verificação da assinatura de webhook (HMAC-SHA256 de `${t}.${corpo}`
// com o segredo do endpoint; header `X-DizPara-Signature: t=<unix>,v1=<hex>`).
// O segredo NUNCA é colado no código de exemplo: os trechos leem de uma variável
// de ambiente, que é a prática que queremos ensinar. Evitamos crases e `${...}`
// dentro dos snippets pra não precisar de escapes que atrapalham a leitura.

export type VerifyLanguage = 'node' | 'python' | 'php'

export const VERIFY_LANGUAGES: ReadonlyArray<{ id: VerifyLanguage; label: string }> = [
  { id: 'node', label: 'Node.js' },
  { id: 'python', label: 'Python' },
  { id: 'php', label: 'PHP' },
]

const NODE = `import crypto from 'node:crypto'

const SEGREDO = process.env.DIZPARA_WEBHOOK_SECRET // whsec_...
const TOLERANCIA_SEGUNDOS = ${TOLERANCE}

// rawBody = corpo BRUTO (string), exatamente como chegou, antes de qualquer JSON.parse.
export function assinaturaValida(rawBody, header) {
  const partes = Object.fromEntries(
    String(header ?? '').split(',').map((p) => p.trim().split('=')),
  )
  const ts = partes.t
  if (!/^[0-9]+$/.test(ts ?? '') || !partes.v1) return false
  if (Math.abs(Date.now() / 1000 - Number(ts)) > TOLERANCIA_SEGUNDOS) return false // replay

  const esperado = crypto
    .createHmac('sha256', SEGREDO)
    .update([ts, rawBody].join('.'))
    .digest('hex')
  const a = Buffer.from(esperado)
  const b = Buffer.from(partes.v1)
  return a.length === b.length && crypto.timingSafeEqual(a, b)
}

// Express:
// app.post('/webhook', express.raw({ type: 'application/json' }), (req, res) => {
//   const raw = req.body.toString('utf8')
//   if (!assinaturaValida(raw, req.get('X-DizPara-Signature'))) return res.sendStatus(401)
//   const evento = JSON.parse(raw)
//   res.sendStatus(200) // responda 2xx em até 10 s; processe o evento depois
// })`

const PYTHON = `import hashlib
import hmac
import os
import time

SEGREDO = os.environ["DIZPARA_WEBHOOK_SECRET"]  # whsec_...
TOLERANCIA_SEGUNDOS = ${TOLERANCE}


def assinatura_valida(raw_body: bytes, header: str) -> bool:
    """raw_body = corpo BRUTO (bytes), exatamente como chegou."""
    partes = dict(p.strip().split("=", 1) for p in (header or "").split(",") if "=" in p)
    ts, v1 = partes.get("t", ""), partes.get("v1", "")
    if not (ts.isascii() and ts.isdecimal()) or not v1:
        return False
    if abs(time.time() - int(ts)) > TOLERANCIA_SEGUNDOS:
        return False  # replay

    esperado = hmac.new(
        SEGREDO.encode(), ts.encode() + b"." + raw_body, hashlib.sha256
    ).hexdigest()
    return hmac.compare_digest(esperado.encode(), v1.encode())


# Flask:
# if not assinatura_valida(request.get_data(), request.headers.get("X-DizPara-Signature")):
#     return "", 401
# evento = request.get_json()
# return "", 200  # responda 2xx em até 10 s; processe o evento depois`

const PHP = `<?php
const TOLERANCIA_SEGUNDOS = ${TOLERANCE};

function assinaturaValida(string $rawBody, ?string $header, string $segredo): bool {
    $partes = [];
    foreach (explode(',', (string) $header) as $item) {
        [$chave, $valor] = array_pad(explode('=', trim($item), 2), 2, '');
        $partes[$chave] = $valor;
    }
    $ts = $partes['t'] ?? '';
    $v1 = $partes['v1'] ?? '';
    if ($ts === '' || !ctype_digit($ts) || $v1 === '') return false;
    if (abs(time() - (int) $ts) > TOLERANCIA_SEGUNDOS) return false; // replay

    $esperado = hash_hmac('sha256', $ts . '.' . $rawBody, $segredo);
    return hash_equals($esperado, $v1);
}

$segredo = getenv('DIZPARA_WEBHOOK_SECRET'); // whsec_...
if ($segredo === false || $segredo === '') {
    http_response_code(500); // sem segredo configurado, nunca valide (uma chave vazia seria forjável)
    exit;
}
$rawBody = file_get_contents('php://input'); // corpo BRUTO
$header = $_SERVER['HTTP_X_DIZPARA_SIGNATURE'] ?? null;

if (!assinaturaValida($rawBody, $header, $segredo)) {
    http_response_code(401);
    exit;
}
$evento = json_decode($rawBody, true);
http_response_code(200); // responda 2xx em até 10 s; processe o evento depois`

export const VERIFY_SAMPLES: Record<VerifyLanguage, string> = {
  node: NODE,
  python: PYTHON,
  php: PHP,
}
