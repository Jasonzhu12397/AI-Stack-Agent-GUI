# Ollama CPU runtime

This profile runs Ollama on the existing control-plane host without a GPU.
It is an inference runtime only; Ollama does not train or fine-tune models.

- Endpoint is bound to `127.0.0.1:11434` and is not exposed publicly.
- Default smoke model: `qwen2.5:1.5b` (Q4, roughly 1 GB on disk).
- Memory guards: one loaded model, one parallel request, 4096 context tokens.
- Data lives in `/opt/ollama`.

Install or refresh:

```bash
python3 deploy/ollama/deploy_ollama.py
```

The script also writes `OLLAMA_BASE_URL=http://127.0.0.1:11434/v1` and
`OLLAMA_MODEL=qwen2.5:1.5b` into `/etc/aiagent-v2.env`, then restarts the
control-plane service so the model catalog can advertise the local model.
