# Deploying Quest v2 to pi-apps

pi-apps cannot reach GitHub with a key and holds no key to pi5, so code goes laptop -> pi5 -> pi-apps.

1. **Backup first** (on pi5): `~/bin/pull-piapps-dbs.sh` takes a fresh copy of `quest.db` into `/mnt/data/backups/quest/`.
2. **Build and pack** (laptop, repo root): `npm test && npm run typecheck && npm run build`, then
   `tar czf quest-update.tgz src dist package.json package-lock.json ecosystem.config.cjs README.md`.
3. **Ship and apply:**
   ```
   scp quest-update.tgz scripts/deploy/pi-apps-update.sh pi5:/tmp/
   ssh pi5 'scp -q /tmp/quest-update.tgz /tmp/pi-apps-update.sh pi-apps:/tmp/ && rm -f /tmp/quest-update.tgz /tmp/pi-apps-update.sh && ssh pi-apps "sudo -n bash /tmp/pi-apps-update.sh; rm -f /tmp/pi-apps-update.sh"'
   ```
   The script stops Quest, unpacks the new code beside the old, carries `.env` and the live database across, keeps the previous code at `/home/quest/quest.prev` (rollback: stop, swap the folders back, start), runs `npm ci --omit=dev`, restarts and saves pm2. New migrations run on start.
4. **Prove it live:** make an invite in NEURO (System -> Quest), then `node scripts/deploy/live-check.mjs <invite-token>` from a machine on the tailnet. It accepts the invite as a fresh `check-xxxxxx` player (printed), makes an adventurer, opens the WebSocket through Funnel `/quest/ws`, walks and reads the world, then (phase 2) creates the character fully, walks out until something attacks (capped at 8 minutes) and plays the fight to the end over the WebSocket, printing what happened (losing is a valid finish). No admin secret is used. `QUEST_URL=http://localhost:3002/quest` points it at a local server. Afterwards remove that player in NEURO.

Where things live on pi-apps: code + `.env` (0600) + `quest.db` in `/home/quest/quest`, logs in `/home/quest/logs`, pm2 under the `quest` account (`pm2-quest` systemd unit). Public port 3002 behind Funnel `/quest`; admin API 3012 bound to the tailnet address only, token shared with NEURO's `QUEST_ADMIN_TOKEN`.
