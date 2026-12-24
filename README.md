# home — household environment dashboard

`home.xinutec.org`: indoor climate and air quality per room, plus Claude Code
usage. Readings go into MariaDB and are served by a public Angular/Material
dashboard.

The sensors are on the home LAN, which isis (in a datacenter) cannot reach, so
readings are pushed to the API rather than pulled: the IQAir AirVisual Pro by a
Mac poller, the Govee BLE thermometers by the Mac and a phone listening for
them. The Mac's pushers live in `xinutec-infra/mac-mini/`.

```
IQAir (SMB), Govee (BLE) ──▶ Mac / phone ──HTTPS POST /api/ingest──▶ home.xinutec.org
                                                                        │
                                                      MariaDB ◀── Hono API ──▶ Angular
```

## House

`doc/realistic-rendering.md` is the plan for a living room that renders like
its photos.

`/house` draws the hand-measured rooms and furniture in 3D from
`scenes/house.json`, served at `/api/house`; `scenes/README.md` is the format.
`scripts/house-plan.mjs` renders the same file with every furniture box
numbered, which is how somebody says *which* box is the tall cupboard: the
scene carries geometry and no labels.

```sh
./scripts/house-plan.mjs --room kitchen        > plan.svg   # top-down, split by height
./scripts/house-plan.mjs --room kitchen --iso  > iso.svg    # isometric
```

Numbering is by index in `scenes/house.json`. Use `--iso` when boxes stack: seen
from above, a wall unit lands on the base unit under it and the numbers collide.

`/house/:room/fitted` walks a room as photographed, not as measured: Gaussians
that observe fits to photos of the room (`observe/docs/11-house-from-photos-plan.md`),
drawn with WebGL 2 by `frontend/.../features/house/fitted*`. `/api/house/fitted`
lists the rooms that have a file and `/api/house/fitted/:room` serves one, from
`fitted/` beside the scene; each such room gets a second button on `/house`. A
file is megabytes and changes with every fit, so none is committed here:
`observe/scripts/room_publish.py` puts one on the server's volume, and
`scenes/fitted/` is git-ignored, for a copy to look at locally. Each room is in
its own frame, not the house's, so it is walked on its own.

## Android app

A full-screen WebView onto the dashboard: [`android/README.md`](android/README.md).

## Stack
- Backend: Hono + Kysely + MariaDB (TypeScript, Node 24). Serves the built
  Angular app and the JSON API. Migrations run on startup.
- Frontend: Angular + Material 3, Chart.js. Built into the same image.
- API writes, Bearer `INGEST_TOKEN`: `POST /api/ingest`, `/api/ingest/batch`,
  `/api/usage`. `POST /api/telemetry` needs a Nextcloud sign-in.
- API reads, public: `GET /api/devices`, `/api/measurements?from&to&device&limit`,
  `/api/receivers`, `/api/usage`.

## Deploy (isis k3s, namespace `home`)
The `k8s/…` manifests live in the home monorepo
(`code/kubes/home/k8s/`); run the manifest steps from that checkout.

First time:

1. DNS: `home` CNAME → `isis.xinutec.org` (in `code/dns/xinutec_org.tf`, `tofu apply`).
2. `kubes/deploy.sh home` from the kubes checkout: it creates the namespace
   and stops until the app's Secret holds every key the model declares.
3. `plan-run secrets --settings <xinutec-infra>/plan/settings.json --local-repo
   <kubes checkout> --values FILE --apply`, where FILE (mode 600) gives the two
   typed keys as `home.NC_CLIENT_ID=…` and `home.NC_CLIENT_SECRET=…` lines; the
   rest are generated. Then `kubes/deploy.sh home` again.
4. Point the pushers at it (the INGEST_TOKEN, read from the Secret, goes in the Mac Keychain), then
   enable their launchd timers.

Every change: push to `main` (CI builds `xinutec/home:latest`), then
`kubes/deploy.sh home` from the kubes checkout once that run is green.
