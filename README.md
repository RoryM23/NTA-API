# NTA API - Transport for Ireland GTFS Service

A production-grade Node.js Express API that serves real-time and scheduled transit information from Transport for Ireland's GTFS (General Transit Feed Specification) data feed. The service features automatic daily data updates, comprehensive real-time prediction support, and robust error handling.

## Features

- 🚌 **Real-Time Predictions** - Current arrival predictions via NTA real-time feed with caching and throttling
- 📅 **GTFS Schedule Data** - Routes, stops, and stop times from Transport for Ireland
- 🔄 **Automatic Updates** - Scheduled daily updates with zero-downtime deployment
- 🛡️ **Reliability** - Atomic updates, automatic rollback, fallback to scheduled data when real-time unavailable
- 📊 **Comprehensive Logging** - Detailed logs with ISO-8601 timestamps and automatic rotation
- ⚡ **Efficient Indexing** - SQLite disk-backed index for fast stop time lookups

## Quick Start

### Prerequisites

- **Node.js** v14.21.1+ (v20+ recommended)
- **npm** (included with Node.js)
- **C++ Build Tools** (optional, for compiling `better-sqlite3` if prebuilt binary unavailable)

### Installation

```bash
# Clone and install
git clone <repository-url>
cd nta-api
npm install

# Verify installation
npm run check
```

### Running

```bash
# Production
npm start

# Development (auto-reload on file changes)
npm run start:dev
```

The API starts on `http://localhost:3000` by default. Set the `PORT` environment variable to change it.

**On Linux**, use the convenience script which handles directory changes:
```bash
chmod +x run.sh
./run.sh
```

### Exposing the API with an existing ngrok agent

The Linux launcher can start the existing ngrok configuration alongside the
API. This is opt-in; `./run.sh` alone still starts only the API. If you set
`PORT`, use that port in the ngrok configuration below.

Add the API to the existing agent configuration rather than starting a second
agent. Run `ngrok config check` to find and validate the configuration file;
use the same `--config` option as your existing agent if it uses a custom
file. Add the following entry to the existing section for your configuration
version, preserving its other entries and credentials:

For a version 3 configuration, add this item under `endpoints`:

```yaml
  - name: nta-api
    upstream:
      url: http://127.0.0.1:3000
```

For a version 2 configuration, add this entry under `tunnels`:

```yaml
  nta-api:
    proto: http
    addr: 127.0.0.1:3000
```

If the existing endpoint was started directly from the command line rather
than defined in the configuration, add its equivalent configuration too.
Configure distinct public domains as needed for multiple endpoints; availability
depends on the ngrok account. See the [ngrok agent configuration documentation](https://ngrok.com/docs/gateway/agent/config/)
for endpoint and domain options.

Validate with `ngrok config check`, then stop the manually running agent before
starting the launcher. Stopping it briefly interrupts its existing tunnels.
The launcher will not find or stop an existing agent:

```bash
NGROK_ENABLED=1 ./run.sh
# If the existing agent uses a custom configuration:
NGROK_ENABLED=1 NGROK_CONFIG="/absolute/path/to/ngrok.yml" ./run.sh
```

The launcher validates the configuration and starts **every** configured
endpoint with `ngrok start --all`, including the existing ones. Ensure the
configuration includes `nta-api`; the launcher does not add it. Both processes
stop when the launcher is stopped or either process exits, so existing tunnels
also stop. Use the
ngrok agent separately if they must remain available independently of the API.
The launcher prints timestamped messages for configuration checks, process
launch, unexpected exit, and shutdown. A launched process does not confirm
tunnel connectivity: check ngrok's local inspection interface (normally
`http://127.0.0.1:4040`) or dashboard for the endpoint's public URL, then
request `<public-url>/health` to verify that the API is reachable. Launcher and
ngrok output goes to the terminal, not the API's rotating log file.

**Security:** The API endpoints have no authentication. Anyone with access to
the public URL can call them; configure suitable ngrok access controls before
exposing the service. Keep the ngrok configuration and credentials outside
the repository. The local ngrok inspection interface may retain request data.

## Configuration

Application configuration is defined in `config/config.json`:

```json
{
  "api_key": "your_api_key_here",
  "gtfs_update": {
    "enabled": true,
    "url": "https://www.transportforireland.ie/transitData/Data/GTFS_Realtime.zip",
    "schedule_interval_hours": 24,
    "retry_attempts": 3,
    "retry_delay_seconds": 300,
    "gtfs_directory": "./config/GTFS",
    "temp_directory": "./temp",
    "backup_directory": "./temp/backup"
  }
}
```

### Configuration Options

| Option | Type | Default | Description |
|--------|------|---------|-------------|
| `enabled` | boolean | `true` | Enable/disable automatic GTFS updates |
| `url` | string | TFI URL | URL to download GTFS zip file from |
| `schedule_interval_hours` | number | `24` | Hours between update checks (minimum: 1) |
| `retry_attempts` | number | `3` | Maximum retry attempts for failed downloads |
| `retry_delay_seconds` | number | `300` | Initial delay between retries (doubles exponentially) |
| `gtfs_directory` | string | `./config/GTFS` | Location of GTFS data files |
| `temp_directory` | string | `./temp` | Location for temporary files during updates |
| `backup_directory` | string | `./temp/backup` | Location for backup files during updates |

**Note:** Missing or invalid configuration values use sensible defaults and log a warning. This ensures the application continues functioning even with incomplete configuration.

### Initial Setup

Ensure your GTFS directory contains these required files:
```
config/GTFS/
├── routes.txt          (required)
├── stops.txt           (required)
├── stop_times.txt      (required)
├── trips.txt           (required)
├── calendar.txt        (optional, used for scheduled fallback trips)
└── calendar_dates.txt  (optional, used for service date exceptions)
```

## API Endpoints

### Get Trips for a Route

```
GET /trips/:route
```

Returns up to 3 real-time trip updates for the specified route.

**Example:**
```bash
curl http://localhost:3000/trips/1
```

**Response (HTTP 200):**
```json
[
  {
    "trip": {
      "trip_id": "000401R20261208",
      "route_id": "10001",
      "direction_id": 1,
      "start_time": "14:00:00",
      "start_date": "20261208"
    },
    "stop_time_update": [
      {
        "stop_sequence": 1,
        "stop_id": "8220DB000001",
        "arrival": {
          "time": 1733681400,
          "delay": 0
        },
        "departure": {
          "time": 1733681400,
          "delay": 0
        }
      },
      {
        "stop_sequence": 2,
        "stop_id": "8220DB000123",
        "arrival": {
          "time": 1733681800,
          "delay": 120
        },
        "departure": {
          "time": 1733681800,
          "delay": 120
        }
      }
    ]
  }
]
```

**Response when no trips found (HTTP 202):**
```json
{
  "message": "No trips found for route"
}
```

---

### Get Stop Arrivals

```
GET /stops/:code
```

Returns up to 3 arrivals within 2 hours for a specific stop.

**Example:**
```bash
curl http://localhost:3000/stops/8220DB000123
```

**Response (HTTP 200):**
```json
[
  {
    "trip_id": "000401R20261208",
    "stop_id": "8220DB000123",
    "route_id": "10001",
    "route_name": "1",
    "stop_headsign": "Connolly Station",
    "operating_day": "2026-12-08",
    "departure_time": "14:30",
    "mins_to_departure": "5 min",
    "real_time": true
  },
  {
    "trip_id": "000402R20261208",
    "stop_id": "8220DB000123",
    "route_id": "10001",
    "route_name": "1",
    "stop_headsign": "Connolly Station",
    "operating_day": "2026-12-08",
    "departure_time": "14:45",
    "mins_to_departure": "20 min",
    "real_time": true
  },
  {
    "trip_id": "000403S20261208",
    "stop_id": "8220DB000123",
    "route_id": "10001",
    "route_name": "1",
    "stop_headsign": "Connolly Station",
    "operating_day": "2026-12-08",
    "departure_time": "15:00",
    "mins_to_departure": "35 min",
    "real_time": false
  },
  "14:25",
  {
    "stop_name": "Aston Quay"
  }
]
```

**Response Format:**
- Positions 0-2: Up to 3 arrival objects
- Last index - 1: Current time as `HH:MM` string
- Last index: Metadata object with stop name

**Response when no arrivals found (HTTP 202):**
```json
{
  "message": "No realtime arrivals within two hours of the current time",
  "stop_code": "8220DB000123",
  "stop_name": "Aston Quay"
}
```

**Response Headers:**
- `X-Realtime-Fetched-At`: `2026-12-08T14:25:30.000Z` - UTC timestamp when feed was received
- `X-Realtime-Age`: `12` - Seconds since feed was received
- `X-Realtime-Stale`: `false` - `true` if feed is stale (>65s old or last refresh failed)
- `Cache-Control`: `no-store` - Prevent caching

**Note:** The service shares one on-demand NTA real-time feed across concurrent requests. The cooldown is persisted in `temp/realtime-cooldown.json` to maintain rate limits across restarts.

---

### Health Check

```
GET /health
```

Returns API status and counts of loaded GTFS records.

**Example:**
```bash
curl http://localhost:3000/health
```

**Response (HTTP 200):**
```json
{
  "status": "ok",
  "gtfs": {
    "routes": 150,
    "stops": 3500,
    "stop_times": 45000,
    "trips": 2000
  }
}
```

**Response Fields:**
- `status` - `"ok"` indicates the API is healthy
- `gtfs` - Counts of loaded GTFS records:
  - `routes` - Number of transit routes
  - `stops` - Number of stops
  - `stop_times` - Number of stop-time records
  - `trips` - Number of trips

## Automatic GTFS Updates

The service automatically downloads and updates GTFS data on a schedule (default: every 24 hours).

### How It Works

1. **Scheduled Download** - Downloads latest GTFS zip from Transport for Ireland
2. **Extraction** - Extracts only the required GTFS files to a temporary directory
3. **Validation** - Verifies all required files are present and valid CSV format
4. **Backup** - Creates backup of current GTFS files before making any changes
5. **Atomic Replacement** - Replaces all GTFS files simultaneously (all or nothing)
6. **Data Reload** - Reloads and re-indexes the new GTFS data
7. **Cleanup** - Removes temporary files and cleanup directories

### Update Safety

- ✅ **Validation Before Replacement** - Files are validated before any changes
- ✅ **Automatic Rollback** - Failed updates restore the previous version
- ✅ **Zero Downtime** - API continues serving requests during updates
- ✅ **Atomic Operations** - Prevents partial or corrupt updates
- ✅ **Data Integrity** - Hard links used when available to avoid duplication

### Manual Update

To manually trigger an update:

```javascript
const gtfsUpdater = require('./gtfsUpdater');
gtfsUpdater.triggerUpdate();
```

### Recovery

If an update fails:
- Existing data is preserved and continues to be served
- Backup directory is retained at the path shown in logs for manual recovery if needed
- Interrupted updates may leave `.previous_*` directories - these are not automatically deleted
- The app will retry on the next scheduled update

## Logging

The application logs to both console and file:

- **Console** - Real-time output to stdout/stderr
- **File** - Persistent logs in `logs/logs.txt` (auto-created on startup)

All API requests, including those forwarded by ngrok, are logged with their
method, path, response status and duration. Interrupted responses are marked
`aborted`. Request logs omit query strings, headers and bodies; paths can still
contain sensitive data. They do not identify which requests came through ngrok.

### Log Format

All logs use ISO-8601 UTC timestamps with consistent severity labels:

```
2026-12-04T12:00:00.000Z INFO Information message
2026-12-04T12:00:00.000Z WARN Warning message
2026-12-04T12:00:00.000Z ERROR Error message
```

### Log Rotation

- **Size Limit** - 10 MiB per file
- **Backups** - Up to 3 numbered backups retained (logs.txt.1, logs.txt.2, logs.txt.3)
- **Legacy Support** - Old log formats are normalized to the standard format

### Update Logs

Update steps are logged with start time, duration, file sizes, and record counts:

```
2025-11-21T10:00:00.000Z INFO GTFS update started (scheduled every 24 hours)
2025-11-21T10:00:05.000Z INFO Download completed: 2.5 MB
2025-11-21T10:00:06.000Z INFO Extraction completed: 4 files extracted
2025-11-21T10:00:07.000Z INFO Validation passed: all required files present
2025-11-21T10:00:08.000Z INFO Backup created successfully
2025-11-21T10:00:09.000Z INFO Files replaced successfully
2025-11-21T10:00:10.000Z INFO Data reloaded: 150 routes, 3500 stops, 45000 stop_times, 2000 trips
2025-11-21T10:00:11.000Z INFO GTFS update completed successfully
```

**View logs:**
```bash
tail -f logs/logs.txt
```

## Testing

The project includes comprehensive unit, property-based, and integration tests.

### Run All Tests

```bash
npm test
```

### Test Suites

| Command | Purpose |
|---------|---------|
| `npm test` | Run all tests |
| `npm run test:unit` | Unit tests for individual components |
| `npm run test:property` | Property-based tests for correctness |
| `npm run test:integration` | End-to-end workflow tests |
| `npm run test:live` | Compare API against live TFI website |

### Live Comparison Test

To verify the API against Transport for Ireland's current live website:

```bash
npm run test:live
```

**Requirements:**
- Running API on `http://localhost:3000` (or set `PORT` environment variable)
- Internet connection
- Google Chrome or Chromium-compatible browser
- Optional: Set `TFI_CHROMIUM_PATH` to use an alternative browser

**What it verifies:**
- First 3 departures at stop 7392 (Dublin Aston Quay)
- Destination names match
- Real-time status matches
- Departure times within ±1 minute

### Code Quality

```bash
npm run lint     # Check code style
npm run format   # Auto-format code
npm run check    # Run lint + all tests
```

## Troubleshooting

### GTFS Updates Failing

**Check these first:**
1. Verify network connectivity to Transport for Ireland
2. Confirm the download URL in `config/config.json` is accessible
3. Ensure sufficient disk space in the `temp/` directory
4. Verify write permissions: `chmod -R 755 config/GTFS temp logs`

**Review logs:**
```bash
tail -f logs/logs.txt
```

---

### API Returns Empty or Incorrect Data

**Verify data files:**
```bash
ls -lh config/GTFS/
head -n 5 config/GTFS/routes.txt
```

**Solutions:**
1. Check that all required GTFS files exist in `config/GTFS/`
2. Verify files are valid CSV format with proper headers
3. Review logs for parsing errors during startup
4. Trigger manual update: `node -e "require('./gtfsUpdater').triggerUpdate()"`

---

### High Memory Usage

This is normal with large transit systems. GTFS data is loaded into memory for fast access.

**To increase Node.js memory limit:**
```bash
node --max-old-space-size=4096 app.js
```

---

### Download Timeouts

**Solutions:**
1. Increase retry delay in config: `"retry_delay_seconds": 600`
2. Increase retry attempts: `"retry_attempts": 5`
3. Check firewall rules (may be blocking outbound HTTPS)
4. Verify Transport for Ireland's server is operational
5. Test download manually: `curl -L https://www.transportforireland.ie/transitData/Data/GTFS_Realtime.zip`

---

### Permission Errors

**Fix directory permissions:**
```bash
chmod -R 755 config/GTFS temp logs
```

**On Windows**, run as administrator if needed.

---

### Real-Time Feed Unavailable (503 responses)

**Causes:**
- Cooldown active after rate-limit (NTA returns 429)
- No cached feed available after restart
- Failed to read/write cooldown file

**Solutions:**
1. Wait for cooldown to expire (check logs for timeout duration)
2. Verify `temp/realtime-cooldown.json` is readable/writable
3. Check API key is valid in `config/config.json`
4. Review logs for NTA feed errors

## Project Structure

```
nta-api/
├── app.js                      # Express server and route handlers
├── gtfsData.js                 # GTFS data loading and querying
├── gtfsUpdater.js              # Update orchestration
├── downloadManager.js          # Download with retry logic
├── fileManager.js              # File operations (extract, validate, backup)
├── realtimeFeed.js             # NTA real-time feed caching
├── configLoader.js             # Configuration loading
├── logger.js                   # Logging with rotation
├── storageManager.js           # Storage and disk space utilities
├── package.json                # Dependencies and scripts
│
├── config/
│   ├── config.json             # Application configuration
│   └── GTFS/                   # GTFS data files (created on first run)
│       ├── routes.txt
│       ├── stops.txt
│       ├── stop_times.txt
│       └── trips.txt
│
├── logs/                       # Application logs (auto-created)
│   └── logs.txt
│
├── temp/                       # Temporary files (not committed)
│   ├── downloads/              # Downloaded GTFS zips
│   ├── backup/                 # Backup during updates
│   ├── persistent/             # Cached GTFS indexes
│   └── realtime-cooldown.json  # NTA feed rate-limit state
│
└── tests/
    ├── unit/                   # Unit tests
    ├── property/               # Property-based tests
    ├── integration/            # End-to-end tests
    └── live/                   # Live comparison tests
```

## Development

### Setup Development Environment

```bash
# Install dependencies
npm install

# Start with auto-reload (watches for file changes)
npm run start:dev

# In another terminal, run tests
npm test
```

### Code Quality

```bash
# Check code style
npm run lint

# Auto-format code
npm run format

# Lint and test everything
npm run check
```

### Adding Features

1. Create tests first (test-driven development)
2. Implement the feature
3. Run `npm run check` to verify
4. Update this README if needed

### Key Modules

- **`gtfsData.js`** - Loads GTFS files and provides query methods
- **`gtfsUpdater.js`** - Coordinates the update process
- **`realtimeFeed.js`** - Manages NTA real-time feed with caching and rate limiting
- **`downloadManager.js`** - Handles downloads with retry and exponential backoff
- **`fileManager.js`** - File extraction, validation, and backup operations
- **`logger.js`** - Structured logging with rotation and timestamp normalization

## License & Support

**License:** ISC

**For issues or questions:**
1. Check the [Troubleshooting](#troubleshooting) section above
2. Review `logs/logs.txt` for error details
3. Check design documentation in `.kiro/specs/gtfs-auto-update/design.md`
4. Open an issue on GitHub with logs and reproduction steps

---

## Implementation Notes

### Performance Characteristics

- **Stop Lookups:** O(1) with SQLite index
- **Trip Queries:** O(n) filtered memory scan  
- **Real-Time Feed:** Cached, shared across concurrent requests
- **Update Frequency:** Configurable (default: daily)

### Resource Requirements

- **Disk Space:** At least 3× the GTFS zip file size for extraction + indexing + backups
- **Memory:** Varies by transit system size; typically 500MB-2GB
- **Network:** One download per update cycle (can be bandwidth-intensive)

### Known Limitations

- One updater process per GTFS directory
- Real-time feed rate-limited by NTA (cooldown enforced across restarts)
- Stop times loaded into memory when using `getStopTimes()` - use indexed lookups instead
- Filesystems without hard link support will use more disk space during updates
