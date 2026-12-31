# Deployment

## Frontend on Vercel

1. Import the repository into Vercel.
2. Set `VITE_API_URL` to the public backend URL, without a trailing slash.
3. Deploy with the standard Vite settings.

Example:

```text
VITE_API_URL=https://verity-api.example.com
```

The frontend uses this URL for API calls.

## Backend

The included `Dockerfile` builds the FastAPI backend and the frontend bundle. Deploy it to a persistent container host and mount durable storage at `/data`.

Required environment:

```text
VERITY_DATABASE_URL=sqlite:////data/verity.sqlite3
VERITY_ALLOWED_ORIGINS=https://your-vercel-project.vercel.app
```

For a custom frontend domain, include both URLs as a comma-separated list.

The backend health endpoint is:

```text
GET /api/health
```

Set the container to use at least one persistent disk mounted at `/data`. SQLite is suitable for a small challenge deployment with one API writer, but the disk and database must survive container replacement.
