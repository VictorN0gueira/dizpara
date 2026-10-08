#!/usr/bin/env python3
"""Gera references/routes.md da skill `dizpara-leads` a partir de docs/api/openapi.json.

A referência da skill é DERIVADA do contrato (nunca escrita à mão), para não divergir da API. Rode depois de regenerar o openapi.json:

    python3 integrations/claude-skill-dizpara-leads/scripts/gen_reference.py

Sem dependências além da biblioteca padrão. Saída em UTF-8.
"""
import json
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[3]
SPEC = ROOT / "docs" / "api" / "openapi.json"
OUT = Path(__file__).resolve().parents[1] / "references" / "routes.md"
METHODS = ("get", "post", "put", "patch", "delete")


def first_sentence(text: str) -> str:
    """Primeira frase do resumo, sem markdown pesado, para caber numa linha da tabela."""
    clean = re.sub(r"\s+", " ", (text or "").strip())
    cut = re.split(r"(?<=[.!?])\s", clean, maxsplit=1)[0]
    return cut.replace("|", "\\|")[:220]


def scope_of(op: dict) -> str:
    m = re.search(r"Escopo(?:s)? necess[áa]rios?: ([^\n]+?)\.(?:\n|$)", op.get("description", ""))
    return m.group(1).strip("` ") if m else "—"


def body_fields(op: dict) -> str:
    body = (op.get("requestBody") or {}).get("content", {}).get("application/json", {}).get("schema", {})
    props = body.get("properties") or {}
    required = set(body.get("required") or [])
    if not props:
        return ""
    return ", ".join(f"`{name}`{'*' if name in required else ''}" for name in props)


def params(op: dict) -> str:
    out = []
    for p in op.get("parameters") or []:
        if p.get("in") == "header":
            continue
        out.append(f"`{p['name']}`{'*' if p.get('required') else ''}")
    return ", ".join(out)


def needs_idempotency(op: dict) -> bool:
    return any(p.get("name", "").lower() == "idempotency-key" and p.get("required") for p in op.get("parameters") or [])


def main() -> int:
    spec = json.loads(SPEC.read_text(encoding="utf-8"))
    lines = [
        "# Rotas da API pública do DizPara (gerado de docs/api/openapi.json — não edite à mão)",
        "",
        f"Base: `{spec['servers'][0]['url']}` · Auth: `Authorization: Bearer $DIZPARA_TOKEN` · `*` = obrigatório · "
        "**IDEM** = exige o header `Idempotency-Key` (rota que gasta cota).",
        "",
        "| Rota | O que faz | Escopo | Query/params | Corpo (JSON) |",
        "|---|---|---|---|---|",
    ]
    for path in sorted(spec["paths"]):
        for method in METHODS:
            op = spec["paths"][path].get(method)
            if not op:
                continue
            tag = " **IDEM**" if needs_idempotency(op) else ""
            lines.append(
                f"| `{method.upper()} {path}`{tag} | {first_sentence(op.get('summary', ''))} | {scope_of(op)} | {params(op) or '—'} | {body_fields(op) or '—'} |"
            )
    OUT.parent.mkdir(parents=True, exist_ok=True)
    OUT.write_text("\n".join(lines) + "\n", encoding="utf-8")
    print(f"{OUT.relative_to(ROOT)}: {len(lines) - 6} operações")
    return 0


if __name__ == "__main__":
    sys.exit(main())
