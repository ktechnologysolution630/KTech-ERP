#!/bin/sh
# Calls the ERP's Facebook post job every 15 minutes (it drafts and posts only when something is due).
while true; do
  if [ -n "${CRON_SECRET:-}" ] && [ -n "${FACEBOOK_PAGE_ID:-}" ] && [ -n "${FACEBOOK_PAGE_ACCESS_TOKEN:-}" ]; then
    if wget -q -T 300 -O /dev/null --header "Authorization: Bearer $CRON_SECRET" http://app:3000/api/cron/facebook-posts; then
      echo "$(date '+%F %T') facebook job ok"
    else
      echo "$(date '+%F %T') facebook job FAILED"
    fi
  fi
  sleep 900
done
