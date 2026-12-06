#!/bin/bash
# Quest v2 code update on pi-apps (run as root via sudo). Keeps .env and the live database;
# the previous code stays at /home/quest/quest.prev for a rollback.
set -euo pipefail
Q=/home/quest
[ -f /tmp/quest-update.tgz ] || { echo "no bundle; nothing changed"; exit 1; }
[ -f $Q/quest/.env ] || { echo "no live .env; refusing"; exit 1; }
sudo -u quest -H bash -lc 'pm2 stop quest >/dev/null'
rm -rf $Q/quest.new && install -d -o quest -g quest -m 750 $Q/quest.new
tar xzf /tmp/quest-update.tgz -C $Q/quest.new
cp -p $Q/quest/.env $Q/quest.new/.env
for f in quest.db quest.db-wal quest.db-shm; do [ -f $Q/quest/$f ] && cp -p $Q/quest/$f $Q/quest.new/$f; done
chown -R quest:quest $Q/quest.new && chmod 600 $Q/quest.new/.env
rm -rf $Q/quest.prev && mv $Q/quest $Q/quest.prev && mv $Q/quest.new $Q/quest
sudo -u quest -H bash -lc 'cd /home/quest/quest && npm ci --omit=dev --no-audit --no-fund 2>&1 | tail -1'
sudo -u quest -H bash -lc 'cd /home/quest/quest && pm2 restart quest --update-env >/dev/null && pm2 save --force >/dev/null'
sleep 6
sudo -u quest -H bash -lc 'pm2 jlist' | node -e 'const l=JSON.parse(require("fs").readFileSync(0));for(const p of l)console.log(p.name,p.pm2_env.status,"restarts",p.pm2_env.restart_time)'
grep "\[quest\]" $Q/logs/out.log | tail -2
tail -3 $Q/logs/err.log | grep -v ExperimentalWarning | grep -v trace-warnings || true
rm -f /tmp/quest-update.tgz
