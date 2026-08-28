import { Router } from 'express';
import fs from 'fs';
import path from 'path';
import type { Database } from 'sql.js';
import { authMiddleware, requireAuth } from './auth.js';

const root = process.env.DND_VAULT_PATH || '/mnt/data/dnd-campaign-git';
const campaignDir = path.resolve(root, 'Projects', 'D&D');

export function createCampaignVaultRoutes(db: Database): Router {
  const router = Router();
  router.use(authMiddleware(db));

  router.get('/overview', requireAuth, (_req: any, res) => {
    try {
      const read = (name: string) => {
        const file = path.resolve(campaignDir, name);
        if (!file.startsWith(campaignDir + path.sep)) throw new Error('Invalid campaign path');
        return fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';
      };
      res.json({ ok: true, data: {
        campaign: read('Campaign.md'),
        currentState: read('Current State.md'),
        openThreads: read('Open Threads.md'),
      } });
    } catch {
      res.status(503).json({ ok: false, error: 'Git-backed campaign vault is unavailable' });
    }
  });

  return router;
}
