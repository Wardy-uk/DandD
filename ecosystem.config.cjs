// pm2 on pi-apps: `pm2 start ecosystem.config.cjs` (Node 22.22 on PATH).
module.exports = {
  apps: [
    {
      name: 'quest',
      cwd: '/home/quest/quest',
      script: 'src/server/index.ts',
      interpreter: 'node',
      node_args: '--env-file=.env',
      env: { NODE_ENV: 'production' },
      out_file: '/home/quest/logs/out.log',
      error_file: '/home/quest/logs/err.log',
      merge_logs: true,
      time: true,
      max_memory_restart: '300M',
    },
  ],
};
