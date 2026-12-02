db.getSiblingDB('varma_nursing_home').createUser({
  user: 'hms_app',
  pwd: process.env.MONGO_APP_PASSWORD,
  roles: [{ role: 'readWrite', db: 'varma_nursing_home' }],
});
