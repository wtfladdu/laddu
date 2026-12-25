#!/usr/bin/env python3
"""Stands in for `codex app-server` in the benchmark's containers: same JSON-RPC, no model, no network."""
import json
import sys


def send(message):
    sys.stdout.write(json.dumps(message) + "\n")
    sys.stdout.flush()


MODELS = [
    {
        "model": f"bench-{n}",
        "displayName": f"Bench {n}",
        "description": "Benchmark model",
        "supportedReasoningEfforts": [{"reasoningEffort": e, "description": e} for e in ("low", "medium", "high")],
        "defaultReasoningEffort": "medium",
        "serviceTiers": [],
        "isDefault": n == 0,
    }
    for n in range(4)
]
for line in sys.stdin:
    message = json.loads(line)
    if "id" not in message or "method" not in message:
        continue
    method, params = message["method"], message.get("params") or {}
    result = {}
    if method == "account/read":
        result = {"account": {"type": "chatgpt", "email": "bench@example.com", "planType": "pro"}}
    elif method == "model/list":
        result = {"data": MODELS}
    elif method in ("thread/start", "thread/resume"):
        result = {"thread": {"id": params.get("threadId") or "bench-thread"}, "model": "bench-0"}
    elif method == "turn/start":
        result = {"turn": {"id": "bench-turn"}}
    send({"id": message["id"], "result": result})
    if method == "turn/start":
        base = {"threadId": params["threadId"]}
        text = "The benchmark answer is ready."
        # As a model writes a long answer: a word or so at a time.
        long = "Write it all out" in json.dumps(params["input"])
        words = [f"word {n} " for n in range(4000)] if long else [text]
        text = "".join(words)
        for word in words:
            send({"method": "item/agentMessage/delta", "params": {**base, "itemId": "a", "delta": word}})
        send({"method": "item/completed", "params": {**base, "item": {"id": "a", "type": "agentMessage", "text": text}}})
        send({"method": "turn/completed", "params": {**base, "turn": {"id": "bench-turn", "status": "completed", "error": None}}})
