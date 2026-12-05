# NTA API - GTFS Transit Data Service

A Node.js Express API that serves real-time transit information from Transport for Ireland's GTFS (General Transit Feed Specification) data feed. The service automatically updates GTFS data daily to ensure current schedule information is always available.

## Features

- **RESTful API** for querying transit routes, stops, and schedules
- **Automatic Daily Updates** of GTFS data from Transport for Ireland
- **Robust Error Handling** with automatic retry logic and rollback capabilities
- **Zero-Downtime Updates** - API remains available during data updates
- **Comprehensive Logging** for monitoring and troubleshooting

## Prerequisites

- Node.js (v14.21.1 or higher; Node.js 20 or newer recommended)
- npm (comes with Node.js)
- A supported prebuilt `better-sqlite3` binary, or a C++ build toolchain and Python
  for compiling it during installation (including on some Raspberry Pi systems).

## Installation

1. Clone the repository:
```bash
git clone <repository-url>
cd nta-api
```

2. Install dependencies:
```bash
npm install
```

3. Ensure the GTFS data directory exists with initial data files:
```
config/GTFS/
├── routes.txt
├── stops.txt
├── stop_times.txt
└── trips.txt
```

## Configuration

The application is configured via `config/config.json`. Here's the complete configuration structure:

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

#### GTFS Update Settings

- **`enabled`** (boolean, default: `true`)
  - Enable or disable automatic GTFS updates
  - Set to `false` to disable the update scheduler

- **`url`** (string, default: Transport for Ireland URL)
  - The URL to download the GTFS zip file from
  - Must point to a valid zip archive containing GTFS txt files

- **`schedule_interval_hours`** (number, default: `24`)
  - How often to check for and download GTFS updates (in hours)
  - Minimum recommended: 1 hour
  - Default: 24 hours (daily updates)

- **`retry_attempts`** (number, default: `3`)
  - Maximum number of retry attempts for failed downloads
  - After exhausting retries, the system logs an error and keeps existing data

- **`retry_delay_seconds`** (number, default: `300`)
  - Initial delay between retry attempts (in seconds)
  - Uses exponential backoff: delay doubles with each retry
  - Default: 300 seconds (5 minutes)

- **`gtfs_directory`** (string, default: `"./config/GTFS"`)
  - Directory where GTFS txt files are stored
  - Must contain: routes.txt, stops.txt, stop_times.txt, trips.txt
  - `calendar.txt` and `calendar_dates.txt` are retained when present and used
    to include only scheduled fallback trips that operate on the service date

- **`temp_directory`** (string, default: `"./temp"`)
  - Directory for temporary files during updates
  - Automatically created if it doesn't exist

- **`backup_directory`** (string, default: `"./temp/backup"`)
  - Directory for backup files during updates
  - Used for rollback if update fails

### Default Values

If any configuration value is missing or invalid, the system will use sensible defaults and log a warning. This ensures the application continues to function even with incomplete configuration.

## Running the Application

### Start the Server

```bash
npm start
```

The server starts on port `3000` by default. Set `PORT` to change the listen port.
At startup, the service validates and loads the local GTFS feed first. If it is
missing or invalid and GTFS auto-updates are enabled, it downloads and loads a
fresh feed before opening the API port. If the download fails, valid local data
is used as a fallback; without any usable feed, startup stops with an error.
If loading a freshly downloaded feed fails and there was no previous backup,
the downloaded files are retained for the next start, and the same feed is not
immediately indexed again. Check the original load error and any separate cache
cleanup warning in the logs.

Downloads and ZIP entries are streamed, and updates extract only the GTFS files
the app uses. Stop times are indexed in a disk-backed SQLite cache under the
project's `temp` directory; other GTFS datasets remain in memory. Allow enough
free disk space for the downloaded archive, extracted files and both the old and
new indexes during an update. Backup and staging files use hard links on supported
filesystems, avoiding duplicate feed data; cross-filesystem or unsupported links
fall back to copying. Do not edit the active GTFS files in place during an update:
the backup shares their contents until replacement completes. A completed
stop-time index is retained in `temp/persistent` and reused when its source file's
SHA-256 hash and index version
match and SQLite's quick check succeeds. Startup still validates the GTFS files
and reads the stop-times file to calculate its hash; changed or invalid indexes
are rebuilt. Persistent indexes and active per-process copies are hard links to
the same file, so they do not consume duplicate space. Filesystems without hard
link support fall back to rebuilding the temporary index, with a warning. The
compact index format is rebuilt once after upgrading. If that rebuild runs out of
space, a valid matching older index is retained and used with a warning.
An unclean termination can leave `gtfs-index-<pid>-*` directories in `temp`.
At startup and before updates, the app removes recognized
index caches, partial downloads, and recognized per-process update directories
only when their owning process is no longer running. It leaves active caches,
backups, and directories with unexpected contents untouched. Older unattributed
completed downloads and extracted files are not removed automatically.
It reports available disk space and warns if a rough estimate based on the current
feed suggests insufficient space, or less than 10% remains; the operation still
proceeds. Startup estimates assume an index rebuild even if the cached index can
be reused. The estimate allows six times the current stop-times file for the new
index and, for updates, space for downloaded, extracted, backed-up and staged files
even where hard links may reduce actual usage.
It is not a guarantee, especially if the feed grows or SQLite needs extra temporary
space. Code calling
`getStopTimes()` still loads all stop times into memory; use indexed lookups or
`getRecordCounts()` instead.

On Linux, start through the project script so it changes to the project directory
before loading `config/GTFS`:

```bash
chmod +x run.sh
./run.sh
```

### Using the Convenience Scripts

For Unix/Linux/Mac:
```bash
./run.sh
```

For Windows:
```bash
run.bat
```

## API Endpoints

The stop and trip endpoints share one on-demand NTA realtime feed. Concurrent
requests share a refresh, and upstream attempts are spaced at least 65 seconds
apart. The cooldown is saved to `temp/realtime-cooldown.json` across process
restarts; the feed itself is held in memory. An NTA 429 extends the cooldown
according to its `Retry-After` header when present. Do not delete the cooldown
file or use the same token from another process or service: either can cause
requests to exceed the NTA's per-token limit.

Successful responses (including 202 responses) include:

- `X-Realtime-Fetched-At`: UTC time when the feed was received.
- `X-Realtime-Age`: seconds since it was received.
- `X-Realtime-Stale`: `true` if the latest refresh failed or the feed is at
  least 65 seconds old; `false` otherwise.

The age measures time since receipt, not the age of the predictions at the
source. After a refresh fails, the last feed can still be used for up to five
minutes after receipt. When no usable feed is available, the API returns 503;
where a cooldown is active it includes a `Retry-After` header. Following a
restart, the in-memory feed is empty and requests can receive 503 until the
saved cooldown expires. If the cooldown file cannot be read or written, the
app reports the error and does not start a new upstream request.
If saving an extended 429 cooldown fails, it remains enforced in memory, but
cannot be guaranteed after a restart; the failure is logged.

### Get Trips for a Route

```
GET /trips/:route
```

Returns all trips for the specified route code.

**Example:**
```bash
curl http://localhost:3000/trips/1
```

### Get Stop Information

```
GET /stops/:code
```

Returns information about a specific stop by its stop code.
The response contains up to three arrivals within two hours. The requested
stop's name comes from the first GTFS stop matching the code. If there are no
arrivals, the 202 response includes `stop_code` and `stop_name`. Stop-specific
realtime predictions that have already departed are excluded. When a
realtime prediction is missing, GTFS trips active on that service date are
included as scheduled fallbacks (`real_time: false`) only if their scheduled
departure has not passed. This requires `calendar.txt` or `calendar_dates.txt`
from the GTFS feed. Separate trips on the same route can both be returned;
duplicate records for the same trip and service date are collapsed to the
earliest departure. The arrivals are followed by the current time as a plain
`HH:MM` string and a single metadata object such as `{"stop_name":"Aston Quay"}`.

**Example:**
```bash
curl http://localhost:3000/stops/8220DB000123
```

### Health Check

```
GET /health
```

Returns the process status and counts of loaded GTFS records.

## GTFS Auto-Update Mechanism

### How It Works

1. **Scheduled Download**: Every 24 hours (configurable), the system downloads the latest GTFS data
2. **Extraction**: The zip file is extracted to a temporary directory
3. **Validation**: All required files are checked for presence and valid CSV structure
4. **Backup**: Current GTFS files are backed up in a dedicated update directory
5. **Atomic Replacement**: All four GTFS files are replaced atomically (all or nothing)
6. **Data Reload**: New data is parsed and loaded into memory
7. **Cleanup**: This update's temporary files and backup are removed
8. **Logging**: Each step is logged with timestamps and status

### Manual Update Trigger

You can manually trigger a GTFS update for testing or immediate refresh:

```javascript
const gtfsUpdater = require('./gtfsUpdater');
gtfsUpdater.triggerUpdate();
```

### Update Safety Features

- **Validation Before Replacement**: Files are validated before any changes are made
- **Automatic Rollback**: A replacement or reload failure triggers an attempt to restore the previous state
- **Zero Downtime**: API continues serving requests during updates
- **Data Integrity**: Atomic file operations prevent partial updates
- **Error Recovery**: Failed updates preserve existing data and log detailed errors

If rollback or reloading the restored feed fails, the update's backup directory is
retained and its path is logged for manual recovery. Interrupted updates can also
leave backups or `.previous_*` directories; these are not automatically deleted.
Replacement refuses to remove unrelated or non-regular files in the GTFS directory.
Run only one updater process per GTFS directory.

## Logging

Application startup creates `logs/` if needed and appends logs to
`logs/logs.txt`, while continuing to write them to stdout/stderr. Ensure the
process has permission to write to the project directory. All application logs
use an ISO-8601 UTC timestamp and a consistent severity label:

The active log rotates at 10 MiB and retains three numbered backups. A log file
already larger than the limit at upgrade is retained as a backup until it ages out.

```
2026-12-04T12:00:00.000Z INFO Information message
2026-12-04T12:00:00.000Z WARN Warning message
2026-12-04T12:00:00.000Z ERROR Error message
```

Legacy timestamps and `-I-`/`-W-`/`-E-` prefixes from existing modules are
normalized by the logger. Multi-line details such as stack traces are indented
under their log entry.

### Update Process Logs

The update process logs include:
- Update start time and schedule frequency
- Each major step (download, extract, validate, backup, replace, reload)
- Success/failure status for each step
- Error details including type, message, and stack trace
- Completion summary with file sizes and record counts

**Example log output:**
```
Fri Nov 21 2025 10:00:00: -I- GTFS update started (scheduled every 24 hours)
Fri Nov 21 2025 10:00:05: -I- Download completed: 2.5 MB
Fri Nov 21 2025 10:00:06: -I- Extraction completed: 4 files extracted
Fri Nov 21 2025 10:00:07: -I- Validation passed: all required files present
Fri Nov 21 2025 10:00:08: -I- Backup created successfully
Fri Nov 21 2025 10:00:09: -I- Files replaced successfully
Fri Nov 21 2025 10:00:10: -I- Data reloaded: 150 routes, 3500 stops, 45000 stop_times, 2000 trips
Fri Nov 21 2025 10:00:11: -I- Cleanup completed
Fri Nov 21 2025 10:00:11: -I- GTFS update completed successfully
```

## Testing

### Run All Tests

```bash
npm test
```

Additional test and quality scripts:

```bash
npm run test:unit
npm run test:integration
npm run test:property
npm run lint
npm run format
npm run check
```

### Compare Live Departures

The regular suite includes a recorded TFI stop 7392 regression. To compare the
running API with the current TFI website, start the app separately, then run:

```bash
npm run test:live
```

This requires internet access and Google Chrome. Set `TFI_CHROMIUM_PATH` to an
installed Chromium-compatible browser executable to use another browser. The
check connects only to the local API on port `3000` (or `PORT`, if set), and
compares the first three departures in order, including destination, realtime
status and departure time. Times may differ by up to one minute to allow for
requests made at slightly different instants. It fails on mismatches, missing
departures or unavailable services; live predictions can change between
requests, so retry a mismatch before investigating it.

### Run Property-Based Tests Only

```bash
npm run test:property
```

### Test Structure

- **Unit Tests** (`tests/unit/`): Test individual components in isolation
- **Property Tests** (`tests/property/`): Verify correctness properties across many inputs
- **Integration Tests** (`tests/integration/`): Test complete workflows end-to-end

## Troubleshooting

### Update Failures

**Problem**: GTFS updates are failing repeatedly

**Solutions**:
1. Check network connectivity to Transport for Ireland's server
2. Verify the URL in config.json is correct and accessible
3. Check logs/logs.txt for specific error messages
4. Ensure sufficient disk space in temp directory
5. Verify write permissions for GTFS and temp directories

**Check logs**:
```bash
tail -f logs/logs.txt
```

### Missing or Corrupt Data

**Problem**: API returns empty or incorrect data

**Solutions**:
1. Verify GTFS files exist in config/GTFS directory
2. Check that files are valid CSV format with proper headers
3. Review logs for parsing errors during data load
4. Manually trigger an update to refresh data
5. Restore from backup if available

**Verify files**:
```bash
ls -lh config/GTFS/
head -n 5 config/GTFS/routes.txt
```

### High Memory Usage

**Problem**: Application consuming excessive memory

**Solutions**:
1. GTFS data files may be very large - this is normal for large transit systems
2. Consider increasing Node.js memory limit:
   ```bash
   node --max-old-space-size=4096 app.js
   ```
3. Monitor memory during updates - temporary spike is normal

### Download Timeouts

**Problem**: Downloads timing out or failing

**Solutions**:
1. Increase `retry_delay_seconds` in config.json
2. Increase `retry_attempts` for unreliable networks
3. Check if firewall is blocking outbound HTTPS connections
4. Verify Transport for Ireland's server is operational
5. Try downloading the URL manually to test connectivity

### Permission Errors

**Problem**: Cannot write to directories

**Solutions**:
1. Ensure the application has write permissions:
   ```bash
   chmod -R 755 config/GTFS temp logs
   ```
2. Check that directories exist and are writable
3. On Windows, run as administrator if needed

### Validation Failures

**Problem**: Downloaded files fail validation

**Solutions**:
1. Check logs for specific validation errors
2. Verify the source URL provides valid GTFS data
3. Manually inspect downloaded zip file in temp/downloads
4. Check if Transport for Ireland changed their data format
5. Existing data will be preserved - no action needed unless persistent

### API Not Responding During Updates

**Problem**: API becomes unresponsive during updates

**Solutions**:
1. This should not happen - updates are designed to be non-blocking
2. Check for errors in logs during update process
3. Verify sufficient system resources (CPU, memory)
4. Consider reducing update frequency if system is resource-constrained

## Directory Structure

```
nta-api/
├── app.js                  # Main Express application
├── gtfsData.js            # GTFS data loading and access module
├── gtfsUpdater.js         # Update orchestration module
├── downloadManager.js     # Download logic with retry
├── fileManager.js         # File operations (extract, validate, backup)
├── configLoader.js        # Configuration loading and validation
├── package.json           # Dependencies and scripts
├── config/
│   ├── config.json        # Application configuration
│   └── GTFS/              # GTFS data files
│       ├── routes.txt
│       ├── stops.txt
│       ├── stop_times.txt
│       └── trips.txt
├── logs/
│   └── logs.txt           # Application logs
├── temp/                  # Temporary files (gitignored)
│   ├── downloads/         # Downloaded zip files
│   └── backup/            # Backup files during updates
└── tests/
    ├── unit/              # Unit tests
    ├── property/          # Property-based tests
    └── integration/       # Integration tests
```

## Development

### Adding New Features

1. Update requirements in `.kiro/specs/gtfs-auto-update/requirements.md`
2. Update design in `.kiro/specs/gtfs-auto-update/design.md`
3. Add tasks to `.kiro/specs/gtfs-auto-update/tasks.md`
4. Implement features with tests
5. Update this README

### Code Quality

- Write unit tests for new components
- Write property-based tests for correctness properties
- Follow existing code style and patterns
- Add comprehensive error handling
- Update logs for new operations

## License

[Specify your license here]

## Support

For issues or questions:
1. Check the troubleshooting section above
2. Review logs/logs.txt for error details
3. Consult the design document in `.kiro/specs/gtfs-auto-update/design.md`
4. [Add your support contact information]
