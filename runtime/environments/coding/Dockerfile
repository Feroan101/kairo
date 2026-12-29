ARG BASE_IMAGE=kairo-harness:local
FROM ${BASE_IMAGE}

USER root

RUN apt-get update \
    && apt-get install -y --no-install-recommends \
      bash \
      ca-certificates \
      curl \
      file \
      findutils \
      gawk \
      git \
      grep \
      jq \
      less \
      make \
      openssh-client \
      patch \
      procps \
      ripgrep \
      rsync \
      sed \
      tar \
      unzip \
      xz-utils \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /workspace
USER 10001:10001

CMD ["python", "-m", "kairo_harness", "--provider", "mock", "--task", "Confirm that the coding execution environment is ready."]
