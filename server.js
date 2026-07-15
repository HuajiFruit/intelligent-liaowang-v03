const { createApp } = require('./src/app');

const HTTP_PORT = Number(process.env.PORT) || 3000;
const { app, database } = createApp();
const server = app.listen(HTTP_PORT, () => {
  console.log(`瞭望与问数系统已运行: http://localhost:${HTTP_PORT}`);
});

function shutdown() {
  server.close(() => {
    database.close();
    process.exit(0);
  });
}

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
