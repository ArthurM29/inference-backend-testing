#!/bin/sh
# Creates the RSA key shared by all auth-service replicas in k8s (once; gitignored).
set -e
KEY="$(dirname "$0")/../k8s/secrets/jwt-private.pem"
mkdir -p "$(dirname "$KEY")"
if [ ! -f "$KEY" ]; then
  openssl genpkey -algorithm RSA -pkeyopt rsa_keygen_bits:2048 -out "$KEY" 2>/dev/null
  echo "generated $KEY"
fi
