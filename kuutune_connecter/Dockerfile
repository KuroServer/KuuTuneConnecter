FROM node:24.11.1-alpine
ARG BUILD_VERSION
ARG BUILD_ARCH
LABEL io.hass.version="${BUILD_VERSION}" io.hass.type="app" io.hass.arch="${BUILD_ARCH}"
WORKDIR /app
COPY home-assistant.mjs discovery.mjs matter-direct.mjs matter-standalone.mjs cloud-inventory.mjs app.mjs panel.html panel.js ./
CMD ["node", "app.mjs"]
