#!/usr/bin/env bash
set -eu
case "${1:-}" in
  '') [[ $# == 0 ]] && exec /usr/local/sbin/holang-oa-cloud --rollback ;;
  --restore-data) [[ $# == 2 ]] && exec /usr/local/sbin/holang-oa-cloud --restore-data "$2" ;;
  --resume) [[ $# == 1 ]] && exec /usr/local/sbin/holang-oa-cloud --resume ;;
esac
echo 'Usage: sudo bash rollback.sh [--restore-data VERIFIED_ID | --resume]' >&2
exit 2
