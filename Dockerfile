# Sightline runs on Node.js 22. Do not switch this image to Bun.
FROM node:22-bookworm-slim

WORKDIR /app

# Source only. The database and credential files are mounted at run time
# and must not be copied into the image.
COPY package.json ./
COPY src ./src

# The official Node image defaults to the unprivileged `node` user.
# Bind-mounted data and config directories on Docker Desktop are often
# created as root, and Windows mounts reject chown. Run as root so
# Sightline can create data/sightline.sqlite, config/credentials.json,
# and config/halo.json on the host.
USER root

ENV SIGHTLINE_HOST=0.0.0.0 \
    SIGHTLINE_PORT=3847 \
    SIGHTLINE_CONFIG_DIR=/app/config \
    SIGHTLINE_DATA=/app/data/sightline.sqlite

EXPOSE 3847

CMD ["node", "--disable-warning=ExperimentalWarning", "src/server.js"]
