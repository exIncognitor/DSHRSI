"""Select a local DSH provider or an explicitly configured JSON-over-stdin adapter."""
import json
import os
import subprocess


def transport(provider, *, retry_free=False):
    configured = os.environ.get("DSHRSI_BENCH_ADAPTER")
    if configured:
        command = json.loads(configured)
        if not isinstance(command, list) or not command or not all(isinstance(s, str) and s for s in command):
            raise ValueError("DSHRSI_BENCH_ADAPTER must be a JSON argument array")
        identity = ("hms-free", "deepseek-v4.1-flash-free") if provider == "free" else ("deepseek-account", "deepseek-flash")

        def invoke(payload, label):
            del label
            proc = subprocess.run(command, input=json.dumps(payload, ensure_ascii=False).encode(),
                                  capture_output=True, timeout=170)
            if proc.returncode:
                raise RuntimeError("Model adapter failed")
            result = json.loads(proc.stdout)
            if (result.get("provider"), result.get("model")) != identity:
                raise ValueError("Adapter identity differs from the study")
            return result

        return invoke
    try:
        if provider == "free":
            import free_inference
            return free_inference.dispatch if retry_free else free_inference._attempt
        from inference import dispatch
        return dispatch
    except ModuleNotFoundError as exc:
        raise RuntimeError("For live inference, configure DSHRSI_BENCH_ADAPTER. Offline replay needs no adapter.") from exc
