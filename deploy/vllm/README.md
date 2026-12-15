# Local vLLM OpenAI-compatible endpoint

This stack requires an NVIDIA GPU. The Tencent control plane is CPU-only with
3 GiB RAM, so vLLM must run on a GPU host or on a GPU worker pool.

Start it on the GPU host:

```bash
cp .env.example .env
docker compose up -d
curl -H "Authorization: Bearer local-vllm" http://127.0.0.1:8000/v1/models
```

Then register it in the AI Gateway as provider `vllm` with base URL
`http://<gpu-host>:8000/v1`, model `qwen2.5-7b-instruct` and the same API key.
