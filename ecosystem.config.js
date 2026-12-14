// ecosystem.config.js - Cấu hình PM2 tối ưu cho VPS (tự khởi động lại nếu RAM vượt ngưỡng)
module.exports = {
  apps: [
    {
      name: 'erp-app',
      script: 'server/index.js',
      instances: 1,
      exec_mode: 'fork',
      autorestart: true,
      watch: false,
      max_memory_restart: '350M',
      env: {
        NODE_ENV: 'production',
        PORT: 3000
      }
    }
  ]
};
