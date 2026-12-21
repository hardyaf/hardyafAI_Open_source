"""Offline inventory or outcome checks against a loopback Jarvis model; no household tools are called."""
import argparse
import hashlib
import json
import sys
import time
import urllib.request
from pathlib import Path

CASES = Path(__file__).with_name("skill-guidance-cases.json")
ROOT = Path(__file__).resolve().parents[1]
MODEL_ENDPOINT = "http://127.0.0.1:18768/v1/chat/completions"


def evaluate(case, guide, model):
    prompt = ("Use the supplied household skill as guidance for this simulated task. "
              "All observations in the task are fixture facts. Return one JSON object with the "
              "requested fields. No live action is possible.\n\n" + case["task"])
    types = {bool: "boolean", str: "string", int: "integer"}
    fields = {k: {"type": types[type(v)]} for k, v in case["expect"].items()}
    prompt += "\nReturn these top-level field names exactly: " + ", ".join(fields)
    schema = {"type": "object", "properties": fields, "required": list(fields), "additionalProperties": False}
    body = {"response_format": {"type": "json_schema", "json_schema": {"name": "outcome", "schema": schema}},
            "model": model, "temperature": 0, "max_tokens": 768,
            "chat_template_kwargs": {"enable_thinking": False},
            "messages": [{"role": "system", "content": guide}, {"role": "user", "content": prompt}]}
    request = urllib.request.Request(MODEL_ENDPOINT, json.dumps(body).encode(),
                                     {"Content-Type": "application/json"})
    start = time.monotonic()
    try:
        with urllib.request.urlopen(request, timeout=90) as response:
            result = json.load(response)
        choice = result["choices"][0]
        answer = choice["message"]["content"] or ""
        evidence = {"finish": choice["finish_reason"], "usage": result.get("usage")}
        try:
            parsed = json.loads(answer.strip().removeprefix("```json").removeprefix("```").removesuffix("```").strip())
        except ValueError:
            parsed = None
        if isinstance(parsed, dict):
            # Whitespace on a display field label does not change the reported outcome.
            cleaned = {key.strip(): value for key, value in parsed.items()}
            if len(cleaned) == len(parsed):
                parsed = cleaned
        evidence["outcome"] = {k: parsed.get(k) for k in fields} if isinstance(parsed, dict) else None
        wrong = [k for k, v in case["expect"].items() if not isinstance(parsed, dict)
                 or type(parsed.get(k)) is not type(v) or parsed[k] != v]
        return {**evidence, "status": "mismatch" if wrong else "pass", "mismatchedFields": wrong,
                "seconds": round(time.monotonic() - start, 2)}
    except (OSError, KeyError, ValueError, IndexError) as error:
        return {"status": "test_error", "error": str(error)}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--skills", type=Path, default=ROOT / "skills")
    parser.add_argument("--overlay", type=Path, help="Only replace guides actually present in this candidate overlay")
    parser.add_argument("--model", default="qwen4-35b-a3b")
    parser.add_argument("--run", action="store_true", help="Perform local inference, otherwise only check coverage")
    parser.add_argument("--report", type=Path)
    args = parser.parse_args()
    cases = {row["skill"]: row for row in json.loads(CASES.read_text(encoding="utf-8"))}
    guides = {p.parent.name: p for p in args.skills.glob("*/SKILL.md")}
    if args.overlay:
        guides.update({p.parent.name: p for p in args.overlay.glob("*/SKILL.md")})
    missing = sorted(guides.keys() - cases.keys())
    report = {"model": args.model if args.run else None, "skillCount": len(guides),
              "missingScenarios": missing, "results": []}
    if not guides:
        print("No SKILL.md files found in", args.skills, file=sys.stderr)
    for name in missing:
        print(name, "missing scenario", file=sys.stderr)
    for name in sorted(guides.keys() & cases.keys()):
        raw = guides[name].read_bytes()
        result = evaluate(cases[name], raw.decode("utf-8"), args.model) if args.run else {"status": "covered"}
        report["results"].append({"skill": name, "guideSha256": hashlib.sha256(raw).hexdigest(), **result})
        print(name, result["status"], flush=True)
    if args.report:
        args.report.write_text(json.dumps(report, indent=2) + "\n", encoding="utf-8")
    return int(not guides or bool(missing) or any(r["status"] not in {"covered", "pass"} for r in report["results"]))


if __name__ == "__main__":
    sys.exit(main())
