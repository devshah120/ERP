# Geofencing: deployment and API reference

Geofencing is part of HRMS. Admins draw circles or polygons on a Leaflet / OpenStreetMap map, assign employees, and watch entries, exits and live positions. The Staffloom app reports the employee's GPS readings. The server works out every entry and exit itself. The architecture summary is in `DEVELOPMENT_GUIDE.md` (HRMS › Geofencing); this page covers running it.

## Screens and rights

| Screen | Path | Permission |
|---|---|---|
| Geofencing dashboard | `/hr/geofencing` | `hr-geofence-dashboard.view` |
| Geofences: list, create, edit, assign, activate, delete | `/hr/geofencing/fences`, `/new`, `/[id]`, `/[id]/edit` | `hr-geofences.view/create/edit/delete` (assigning is `edit`) |
| Live monitoring (positions, trail) | `/hr/geofencing/monitor` | `hr-geofence-monitor.view` |
| Entry / exit log (+ Excel, CSV) | `/hr/geofencing/events` | `hr-geofence-events.view` |
| Reports (+ Excel, CSV, PDF) | `/hr/geofencing/reports` | `hr-geofence-reports.view` |
| Tracking settings | `/hr/geofencing/settings` | `hr-geofence-settings.view/edit` |
| App: Work location | app `/hr/me/geofence` | `hr-self-geofence.view` |

`PERMISSIONS_VERSION` is 16. When a role first signs in or refreshes its token after the deploy, it gets `hr-self-geofence.view` if it already holds `hr-self.view`. New roles get the keys from the role editor (HR · Geofencing). Users restricted to some branches see only those branches' employees and geofences (plus geofences with no branch).

## Data (MongoDB, all scoped by `businessId`)

| Collection | Holds | Indexes / retention |
|---|---|---|
| `geofences` | shape (CIRCLE: centre + radius m; POLYGON: corners + centroid + bbox), purpose, branch, status, entry/exit switches, working hours, alert settings; soft-deleted | unique `code` per business |
| `geofenceassignments` | employee ↔ geofence | unique per pair |
| `geofencepresences` | the server's state per employee and geofence, plus the hysteresis memory | unique per pair |
| `geofenceevents` | confirmed ENTRY / EXIT: position, accuracy, corrected time, device time, server time, clock skew, delayed / initial / within-hours flags | unique `idempotencyKey` (append-only) |
| `locationpings` | the trail | unique reading id per employee; TTL on `expiresAt` = reading time + retention days |
| `employeelocations` | last position + phone status per employee (overwritten) | unique per employee |
| `geofencesettings` | per-workspace tracking rules | one per business |

No migration is needed: the collections and indexes are created on first use (Mongoose `autoIndex`). If `autoIndex` is off in production, run `syncIndexes()` for these models once, so the unique and TTL indexes exist.

## API

Every route answers `{ success, data, message }`. All are cookie-authenticated, check permissions on the server, and are scoped by tenant.

**Geofences** (`hr-geofences.*`)
- `GET /api/hr/geofences?page&pageSize&query&status&type&purpose&branchId&sortBy&sortDir`
- `POST /api/hr/geofences` with body `{ name, description, type, purpose, latitude, longitude, radius | polygon:[{lat,lng}], address, branchId, status, entryEnabled, exitEnabled, schedule:{days:[0-6],start,end}|null, notify:{onEntry,onExit,employee,manager,userIds,outsideAfterMinutes}, employeeIds? }`. The shape is validated on the server: radius 10 m–50 km; 3–200 polygon points; no self-crossing; at least 50 m².
- `GET | PUT | DELETE /api/hr/geofences/:id`. DELETE is a soft delete: assignments go and events stay.
- `POST /api/hr/geofences/:id/status` with body `{ status }`. Deactivating clears presence.
- `GET | POST /api/hr/geofences/:id/assignments` (POST body: `{ employeeIds }`), `DELETE /api/hr/geofences/:id/assignments/:employeeId`
- `GET /api/hr/geofences/:id/activity`: who is inside now and the latest 100 events
- `GET /api/hr/geofences/options`: branches, working employees and users for the pickers
- `GET /api/hr/geofences/geocode?q=`: place search (20 requests a minute per user)

**Monitoring and history**
- `GET /api/hr/geofences/dashboard`
- `GET /api/hr/geofences/monitor?geofenceId&branchId&state&health&query`: live positions (`hr-geofence-monitor.view`)
- `GET /api/hr/geofences/monitor/:employeeId?date=YYYY-MM-DD`: trail and events for one day
- `GET /api/hr/geofences/events?from&to&employeeId&geofenceId&branchId&eventType&page&pageSize[&format=xlsx|csv]`
- `GET /api/hr/geofences/reports?kind=employee|employee-day|geofence|branch|daily|weekly|monthly&from&to&employeeId&geofenceId&branchId&eventType[&format=xlsx|csv|pdf]`
- `GET | PUT /api/hr/geofences/settings`
- `POST /api/hr/geofences/sweep`: time-based alerts (see Cron)

**Employee (the app)** (`hr-self-geofence.view`)
- `GET /api/hr/self/geofence`: the employee's geofences with geometry and state, the tracking rules, the latest events
- `POST /api/hr/self/geofence/sync` (30 requests a minute per user) with body `{ deviceId, platform, appVersion, sentAt, permission: ALWAYS|WHILE_IN_USE|DENIED|DENIED_FOREVER|UNKNOWN, servicesEnabled, trackingEnabled, battery?, samples:[{ id, lat, lng, accuracy, speed, heading, recordedAt, mocked? }] }` (at most 500 samples). The reply lists accepted, duplicate and refused readings (with reasons), the new events, the presence per geofence and the current rules. The app adopts those rules on its next check-in.
- `GET /api/hr/self/geofence/events?page&pageSize`

### How a reading becomes an event

1. `sentAt − server time` gives the phone's clock offset. Under 60 s, it counts as network delay. Above that, every reading time is shifted by the offset, so a phone with a wrong clock still records the right time.
2. The server refuses a reading for any of these reasons: invalid coordinates or 0,0; mocked; more than 2 minutes in the future; older than `maxOfflineHours`; implying more than 250 m/s from the previous reading; a duplicate id within the batch.
3. The remaining readings are sorted by time and run, per assigned active geofence, against the stored presence. Inside means on or within the boundary. Outside means at least `exitBufferMeters` beyond it. A change needs `confirmReadings` readings in a row, unless one reading is certain even allowing for its accuracy. Readings less accurate than `maxAccuracyMeters`, or older than the last one applied, are ignored. All of this happens in one transaction, so two batches can't both move the state.
4. A confirmed change becomes an event, dated at the first confirming reading. Its key is `employee:geofence:type:readingId`, so a retried batch can never create it twice. Tracking that starts inside creates an `initial` ENTRY. Tracking that starts outside creates nothing.

## Notifications

Alerts are in-app notices (`Notification`, kind `GEOFENCE_ALERT`): the bell on the web, and Notifications in the app. Each geofence chooses whether to alert on arrival and on leaving, and whether to tell the employee, their reporting manager and named admins. It can also set "away longer than N minutes", within working hours. Entering a restricted area always alerts. Each alert is tied to one event, one stretch outside or one silence, so it is never sent twice. "Location tracking unavailable" fires once when a phone reports permission or GPS off or tracking stopped, and once when a tracked phone stays quiet longer than `trackingLostAfterMinutes` within working hours.

There are no push notifications yet: the backend has no FCM / APNs setup. The app shows a notice for each arrival or departure the server confirms while its Geofencing screen is open. Other alerts wait in the in-app inbox.

## Environment

The variables are listed in `.env.example`; all are optional.

- `NEXT_PUBLIC_MAP_TILE_URL`, `NEXT_PUBLIC_MAP_ATTRIBUTION`, `NEXT_PUBLIC_MAP_MAX_ZOOM`: web map tiles. The default is the public OpenStreetMap tile servers, which allow only light use and require visible attribution, which is always shown. For real load, point this at your own tile server or at a provider you have an agreement with. The app has the same switch at build time: `--dart-define=NEXORA_MAP_TILE_URL=…`.
- `GEOCODER_URL`, `GEOCODER_USER_AGENT`, `GEOCODER_EMAIL`: place search. The default is public Nominatim. The server already keeps to its policy: one request a second, answers cached for a day, an identifying User-Agent, search on submit only.
- `GEOFENCE_CRON_SECRET` (at least 16 characters): enables the cron sweep.

## Cron

Without a cron, the time-based alerts run only while someone has the dashboard or the live map open. Add one on the server:

```
*/5 * * * * curl -s -X POST -H "x-cron-secret: $GEOFENCE_CRON_SECRET" https://nexora.bondbyte.in/api/hr/geofences/sweep >/dev/null
```

## Deploy

1. Push to `main`: the existing workflow builds and reloads. `leaflet` is a new dependency, so `npm ci` runs because `package-lock.json` changed.
2. Set the environment variables above in the server's `.env` (optional) and add the cron.
3. Release the app with the new Android permissions. Google Play requires the background-location declaration (Play Console › App content › Location permissions): a video of the in-app disclosure and the work-site purpose. See `Nexora/docs/GEOFENCING.md`.

## Tests run

- `test/geofence.unit.test.ts` (14 tests): haversine, polygon inside / edge distance, concave polygon, shape validation (radius, bow-tie, minimum area), hysteresis (jitter in the band, inaccurate readings, certain readings, a change that wasn't confirmed, out-of-order readings), working hours in the workspace zone including overnight windows, phone-clock correction, refusal of future / stale / mocked / impossible / duplicate readings, visit pairing with missing entries or exits and overlapping geofences.
- `test/geofence.integration.test.ts` (5 tests, in-memory replica set): create circle and polygon; refuse a bad shape and a former employee; outside → entry → retried batch (no duplicate) → exit; notices sent; the self overview; the report gives 15 min inside; a branch-restricted user can't see another branch's geofence or people; deactivating clears presence and stops tracking.
- `test/permissions.test.ts`: every new menu entry has its own catalog key.
- App: `Nexora/test/geofence_test.dart` (the same geometry and detector cases on the phone).

Not run here: tests on real phones (background, process killed, reboot, GPS off, airplane mode) and an end-to-end run against a deployed server. See the checklist in `Nexora/docs/GEOFENCING.md`.
