#!/bin/sh
# Portable live-integration fixture, never installed into the user's PATH.
# Mount an isolated home for this process without changing HOME or host files.
set -eu
: "${CLAIMSPAN_OLLAMA_RUNTIME:?}"
: "${CLAIMSPAN_OLLAMA_TEST_HOME:?}"
: "${CLAIMSPAN_OLLAMA_TEST_MODELS:?}"
: "${CLAIMSPAN_OLLAMA_PID_FILE:?}"
: "${CLAIMSPAN_OLLAMA_USER_HOME:?}"
if [ "${1:-}" = serve ]; then
    printf '%s\n' "$$" > "$CLAIMSPAN_OLLAMA_PID_FILE"
fi
exec bwrap --ro-bind / / --dev-bind /dev /dev --bind "$CLAIMSPAN_OLLAMA_TEST_HOME" "$CLAIMSPAN_OLLAMA_USER_HOME" \
    --tmpfs /tmp --ro-bind "$CLAIMSPAN_OLLAMA_RUNTIME" /tmp/ollama \
    --bind "$CLAIMSPAN_OLLAMA_TEST_MODELS" /tmp/models \
    --setenv OLLAMA_MODELS /tmp/models --setenv OLLAMA_NO_CLOUD 1 \
    --setenv OLLAMA_CONTEXT_LENGTH 2048 --setenv OLLAMA_MAX_LOADED_MODELS 1 \
    --setenv OLLAMA_NUM_PARALLEL 1 --setenv OLLAMA_KEEP_ALIVE 30s \
    /tmp/ollama/bin/ollama "$@"
