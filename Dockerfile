# mt-bloodpanel
# Two stages: the first has the Blood compiler, the second only the finished program.
FROM debian:trixie-slim AS build
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates curl git clang lld libc6-dev \
    && rm -rf /var/lib/apt/lists/*

# Blood is pre-alpha and changes every few days, so the version and its checksum are pinned.
ARG BLOOD_VERSION=0.0.23
ARG BLOOD_SHA256=22bc7b4896607dfc0d69dab91db54416b94367b81646e77d12054f682866ec9a
RUN curl -fsSL -o /tmp/blood.tar.gz "https://github.com/anomalyco/blood/releases/download/v${BLOOD_VERSION}/blood-${BLOOD_VERSION}-linux-x86_64.tar.gz" \
    && echo "${BLOOD_SHA256}  /tmp/blood.tar.gz" | sha256sum -c - \
    && mkdir /opt/blood && tar -xzf /tmp/blood.tar.gz -C /opt/blood && rm /tmp/blood.tar.gz
ENV PATH=/opt/blood:$PATH

WORKDIR /src
COPY . .
# A failing test stops the build, so it can never reach the running container.
# The mount keeps Blood's cache on the server between builds. Without it, any changed file makes
# Docker start this step over, and Blood compiles its whole standard library and UI again.
RUN --mount=type=cache,target=/root/.cache/blood \
    blood pkg fetch && blood test && ./build.sh

FROM debian:trixie-slim
COPY --from=build /src/dist /app
ENV WEB_DIR=/app/web FONTS_DIR=/app/fonts
# compose.yml picks the real account. This is the fallback.
USER nobody
EXPOSE 8081
HEALTHCHECK --interval=30s --timeout=5s --retries=3 --start-period=5s CMD ["/app/server", "--health"]
CMD ["/app/server"]
