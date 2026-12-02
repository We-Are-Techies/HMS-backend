# HMS with Docker

Run the commands below from the HMS directory with Docker and the Compose plugin available.

1. If `HMS-backend/.env` does not exist, copy `HMS-backend/.env.example` to `HMS-backend/.env`.
2. In that file, set `JWT_SECRET` to a random secret and choose an `ADMIN_DEFAULT_PASSWORD`. The admin credentials initialize the first admin in a fresh database.
3. Build and start the three containers.

   ```sh
   docker compose -p hms --env-file HMS-backend/.env -f HMS-backend/deploy/compose.yaml up --build -d
   docker compose -p hms --env-file HMS-backend/.env -f HMS-backend/deploy/compose.yaml ps
   ```

Open [the frontend](http://localhost:5173) or [Swagger](http://localhost:5173/api/docs). If port 5173 is in use, stop the local Vite server or set `HMS_FRONTEND_PORT=5174` in `HMS-backend/.env` and use port 5174.

Nginx serves the Vite build and forwards `/api` requests to NestJS. The backend connects to MongoDB through the Docker service name `mongo`. Compose publishes the frontend on the local machine and uses a fresh named MongoDB volume that persists across normal shutdowns. Existing records from a separate local MongoDB instance require an explicit import if you want to use them here.

```sh
docker compose -p hms --env-file HMS-backend/.env -f HMS-backend/deploy/compose.yaml logs -f
docker compose -p hms --env-file HMS-backend/.env -f HMS-backend/deploy/compose.yaml down
```

Re-run the start command with `--build` after changing application source. This setup is for local use over HTTP.
