#!/usr/bin/env bash
# Runs on GitHub, before a deploy: waits for the server to accept a connection, so that a short
# network problem does not fail it. A refused key will not fix itself, so that is not retried.
set -u
tries=5
for try in $(seq 1 $tries); do
  if error="$(ssh server true 2>&1)"; then
    echo "Connected"
    exit 0
  fi
  case "$error" in
    *"Permission denied"*) echo "PROBLEM: the server refused the key. Check VPS_USER and VPS_SSH_KEY"; exit 1 ;;
    *"Host key verification failed"*) echo "PROBLEM: the server's identity does not match VPS_KNOWN_HOSTS"; exit 1 ;;
  esac
  echo "No connection (try $try of $tries)"
  [ "$try" = "$tries" ] || sleep "${RETRY_WAIT:-15}"
done
echo "PROBLEM: the server could not be reached. Is it on, and does its firewall allow SSH from GitHub?"
exit 1
