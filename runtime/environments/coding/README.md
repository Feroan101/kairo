# Kairo Coding Execution Environment

This image extends the base Kairo harness image with common command-line tools used by coding workloads.

It keeps the same security baseline as the base image:

- non-root runtime user (`10001:10001`)
- no privileged mode or host runtime socket
- worker-enforced read-only root filesystem, dropped capabilities, `no-new-privileges`, resource limits, and `none` network by default
- `/workspace` as the execution working directory

Build:

```sh
docker build -f runtime/base/Dockerfile -t kairo-harness:local .
docker build -f runtime/environments/coding/Dockerfile -t kairo-harness-coding:local .
```

Use with the worker by setting `KAIRO_RUNTIME_IMAGE=kairo-harness-coding:local` (and include it in `KAIRO_ALLOWED_RUNTIME_IMAGES` when using a custom allowlist).
