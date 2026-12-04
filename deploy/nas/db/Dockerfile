# PostgreSQL 18 (same major version as the Render database, so its backups restore as-is)
# plus the restore and nightly backup scripts used by deploy/nas/docker-compose.yml.
FROM postgres:18-alpine
COPY ktech-restore.sh /usr/local/bin/ktech-restore
COPY ktech-backup-loop.sh /usr/local/bin/ktech-backup-loop
RUN chmod +x /usr/local/bin/ktech-restore /usr/local/bin/ktech-backup-loop
